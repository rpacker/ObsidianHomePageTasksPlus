/**
 * Talks to HoboZoho, the time tracking and invoicing app on this computer.
 *
 * The vault owns the tickets, so the list is sent there. HoboZoho owns the
 * time, so entries, the running timer and what is still to be billed are read
 * from it. There are no keys: HoboZoho only answers to this computer, and the
 * address is held to this computer too, so nothing can leave it.
 *
 * Nothing here touches Obsidian: the web call is handed in, so all of it is
 * tested with fakes, and against a real HoboZoho.
 */

import { formatMinutes, ownsNote, type TimeEntry, type Unbilled } from "./timeLog";
import type { Ticket } from "./types";

export interface HttpRequest {
	url: string;
	method: "GET" | "POST" | "PUT";
	body?: string;
	contentType?: string;
}

export interface HttpResponse {
	status: number;
	/** The parsed body, or null when it is not JSON. */
	json: unknown;
}

/** Makes one web request. Resolves for any HTTP status, rejects when nothing answers. */
export type Http = (req: HttpRequest) => Promise<HttpResponse>;

export const DEFAULT_ADDRESS = "http://localhost:4747";

/** An address on this computer, tidied up. Anything else becomes the default. */
export function localAddress(value: unknown): string {
	if (typeof value !== "string") return DEFAULT_ADDRESS;
	const raw = value.trim();
	try {
		const url = new URL(/^https?:\/\//i.test(raw) ? raw : `http://${raw}`);
		return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
			? url.origin
			: DEFAULT_ADDRESS;
	} catch {
		return DEFAULT_ADDRESS;
	}
}

export interface Timer {
	/** Unix seconds. */
	startedAt: number;
	client: string;
	project: string;
	notes: string;
	ticket: { path: string; name: string } | null;
}

/** Everything read in one go. */
export interface TimeLog {
	projects: string[];
	entries: TimeEntry[];
	timer: Timer | null;
	unbilled: Unbilled;
}

/** The tickets as HoboZoho wants them. */
export interface TicketList {
	tickets: { path: string; name: string; tags: string[]; open: boolean }[];
	general: { tag: string; name: string }[];
}

type Json = Record<string, unknown>;
const object = (value: unknown): Json | null =>
	value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Json)
		: null;
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const count = (value: unknown): number =>
	typeof value === "number" && Number.isFinite(value) ? value : 0;
const texts = (value: unknown): string[] =>
	Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

/** One entry, or null when it has no usable day. */
export function toEntry(raw: unknown): TimeEntry | null {
	const item = object(raw);
	if (!item || !/^\d{4}-\d{2}-\d{2}$/.test(text(item.date))) return null;
	const ticket = object(item.ticket);
	return {
		date: text(item.date),
		minutes: count(item.seconds) / 60,
		project: text(item.project),
		notes: text(item.notes),
		ticket: ticket && {
			path: text(ticket.path),
			tags: texts(ticket.tags),
			name: text(ticket.name),
		},
	};
}

/** The reply to a reading, or null when it is not HoboZoho's. */
export function toLog(json: unknown): TimeLog | null {
	const body = object(json);
	if (!body || !Array.isArray(body.entries)) return null;
	const timer = object(body.timer);
	const ticket = object(timer?.ticket);
	const unbilled = object(body.unbilled);
	return {
		projects: texts(body.projects),
		entries: body.entries.map(toEntry).filter((e): e is TimeEntry => e !== null),
		timer: timer && {
			startedAt: count(timer.startedAt),
			client: text(timer.client),
			project: text(timer.project),
			notes: text(timer.notes),
			ticket: ticket && { path: text(ticket.path), name: text(ticket.name) },
		},
		unbilled: {
			minutes: count(unbilled?.seconds) / 60,
			cents: count(unbilled?.cents),
		},
	};
}

/** True when the running timer is on this ticket. */
export const timerOn = (timer: Timer | null, ticket: Ticket): boolean =>
	timer?.ticket ? ownsNote(ticket, timer.ticket.path) : false;

/** The status bar's text: `PTO time off · 1h 5m`. */
export function timerLabel(timer: Timer, now = Date.now()): string {
	const what = timer.ticket?.name || timer.project;
	return `${what} · ${formatMinutes(Math.floor((now / 1000 - timer.startedAt) / 60))}`;
}

/** The settings that matter here, for the vault that is open. */
export interface HoboSettings {
	address: string;
	/** The HoboZoho client this vault is about. Empty switches it off. */
	client: string;
	/** Project for a timer on a ticket that has no time yet. Empty lets HoboZoho choose. */
	project: string;
	/** The vault's name, so its tickets are told apart from another vault's. */
	vault: string;
}

export type HoboState =
	/** No client picked for this vault. */
	| { kind: "off" }
	/** Nothing has been read yet. */
	| { kind: "idle" }
	| { kind: "ok"; at: number; count: number }
	| { kind: "error"; at: number; message: string };

/** It is on this computer, so a reading costs nothing. This only stops a storm. */
export const FRESH_MS = 30 * 1000;
export const RETRY_MS = 10 * 1000;

const clockTime = (at: number): string =>
	new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** The state in a sentence, for the settings page and the command. */
export function describeState(state: HoboState, clock = clockTime): string {
	switch (state.kind) {
		case "off":
			return "Off in this vault. Pick a client to switch it on.";
		case "idle":
			return "Not read yet.";
		case "ok":
			return `${state.count} time ${state.count === 1 ? "entry" : "entries"} read at ${clock(state.at)}.`;
		case "error":
			return state.message;
	}
}

/**
 * Keeps the last reading in memory. {@link refresh} never throws: what went
 * wrong is kept in {@link state}, and the last good reading stays in use.
 */
export class HoboZoho {
	private last: TimeLog | null = null;
	private lastState: HoboState = { kind: "idle" };
	private running: Promise<boolean> | null = null;
	private list: string | null = null;
	/** The list as HoboZoho last took it, so an unchanged one is not sent again. */
	private sent: string | null = null;

	constructor(
		private deps: { settings: () => HoboSettings; http: Http; now?: () => number },
	) {}

	private now(): number {
		return (this.deps.now ?? Date.now)();
	}

	get enabled(): boolean {
		return this.deps.settings().client !== "";
	}

	get state(): HoboState {
		return this.enabled ? this.lastState : { kind: "off" };
	}

	/** The last reading. Null when off, or before the first. */
	get log(): TimeLog | null {
		return this.enabled ? this.last : null;
	}

	/** What to say on the home page when the last reading failed. Empty otherwise. */
	get problem(): string {
		return this.state.kind === "error" ? this.state.message : "";
	}

	/** Forget everything, after a setting that decides what is read changes. */
	reset(): void {
		this.last = null;
		this.sent = null;
		this.lastState = { kind: "idle" };
	}

	/** The vault's tickets, to be sent with the next reading if they changed. */
	setTickets(list: TicketList): void {
		this.list = JSON.stringify(list);
	}

	/**
	 * Read again if the last reading is stale, or whatever its age with
	 * `force`. Tickets that changed go first, and make any reading stale.
	 * Resolves true when there is something new to show.
	 */
	refresh(force = false): Promise<boolean> {
		if (!this.enabled) return Promise.resolve(false);
		if (this.running) return this.running;
		const state = this.lastState;
		if (!force && "at" in state) {
			const wait =
				state.kind === "error" ? RETRY_MS : this.list === this.sent ? FRESH_MS : 0;
			if (this.now() - state.at < wait) return Promise.resolve(false);
		}
		const before = this.fingerprint();
		this.running = this.read()
			.then(() => this.fingerprint() !== before)
			.finally(() => {
				this.running = null;
			});
		return this.running;
	}

	/** Start a timer on a ticket. Throws with the reason when it cannot. */
	async start(ticket: Ticket): Promise<void> {
		const { client, vault, project } = this.deps.settings();
		await this.sendTickets(true);
		await this.call("POST", "timer/start", { client, vault, project, path: ticket.notePath });
		await this.settle();
	}

	/** Stop the running timer, whatever it is on. */
	async stop(notes: string): Promise<void> {
		await this.call("POST", "timer/stop", { notes });
		await this.settle();
	}

	/** The clients to pick from in the settings, with their projects. */
	async clients(): Promise<{ name: string; projects: string[] }[]> {
		const body = object(await this.call("GET", "clients"));
		if (!Array.isArray(body?.clients)) throw new Error(this.stranger());
		return body.clients.map((raw) => {
			const item = object(raw);
			return { name: text(item?.name), projects: texts(item?.projects) };
		});
	}

	/** A reading that began before a change may have missed it, so wait it out and read again. */
	private async settle(): Promise<void> {
		await this.running;
		await this.refresh(true);
	}

	private fingerprint(): string {
		return JSON.stringify([this.last, this.lastState.kind, this.problem]);
	}

	private async read(): Promise<void> {
		try {
			await this.sendTickets();
			const { client } = this.deps.settings();
			const log = toLog(await this.call("GET", `time?client=${encodeURIComponent(client)}`));
			if (!log) throw new Error(this.stranger());
			this.last = log;
			this.lastState = { kind: "ok", at: this.now(), count: log.entries.length };
		} catch (err) {
			this.lastState = {
				kind: "error",
				at: this.now(),
				message: err instanceof Error ? err.message : String(err),
			};
		}
	}

	private async sendTickets(force = false): Promise<void> {
		const list = this.list;
		if (list === null || (!force && list === this.sent)) return;
		const { client, vault } = this.deps.settings();
		await this.call("PUT", "tickets", { client, vault, ...(JSON.parse(list) as TicketList) });
		this.sent = list;
	}

	private stranger(): string {
		return `Something other than HoboZoho answered at ${this.deps.settings().address}, or it needs updating.`;
	}

	private async call(method: HttpRequest["method"], path: string, body?: unknown): Promise<unknown> {
		const { address } = this.deps.settings();
		let res: HttpResponse;
		try {
			res = await this.deps.http({
				url: `${address}/api/${path}`,
				method,
				...(body === undefined
					? {}
					: { body: JSON.stringify(body), contentType: "application/json" }),
			});
		} catch {
			throw new Error(`HoboZoho isn't running at ${address}.`);
		}
		if (res.status >= 400) {
			const said = text(object(res.json)?.error);
			throw new Error(said || (res.status === 404 ? this.stranger() : `HoboZoho answered with an error (HTTP ${res.status}).`));
		}
		return res.json;
	}
}
