/**
 * Time logged in Zoho Books, shared out between tickets.
 *
 * Read only: a token request, then "list time entries". The credentials are
 * read from a file outside the vault, so nothing secret is kept in the
 * plugin's settings, which sync with the vault.
 *
 * An entry counts toward a ticket when its notes carry the ticket's tag:
 * `#pto` for a ticket whose frontmatter says `zoho: pto`. A ticket's name with
 * dashes (`#pto-time-off`) works without that line, and so does a Zoho task
 * named after the ticket. Work that belongs to no ticket, such as server
 * upkeep, has general tags of its own (`#server`), listed in the settings.
 *
 * Nothing here touches Obsidian: the web call and the file read are handed in,
 * so all of it is tested with fakes.
 *
 * The credentials are only ever sent to Zoho's own sign-in address, which is
 * built from a fixed list of data centres and never from free text.
 */

import type { Ticket } from "./types";

// ----------------------------------------------------------------- reading

export interface HttpRequest {
	url: string;
	method: "GET" | "POST";
	headers?: Record<string, string>;
	body?: string;
	contentType?: string;
}

export interface HttpResponse {
	status: number;
	/** The parsed body, or null when it is not JSON. */
	json: unknown;
}

/** Makes one web request. Resolves for any HTTP status. */
export type Http = (req: HttpRequest) => Promise<HttpResponse>;

export interface ZohoCredentials {
	clientId: string;
	clientSecret: string;
	refreshToken: string;
	orgId: string;
}

/** One time entry, as much of it as the plugin uses. */
export interface TimeEntry {
	/** ISO day the time was logged against. */
	date: string;
	minutes: number;
	task: string;
	project: string;
	customer: string;
	notes: string;
}

/**
 * Read `KEY=value` lines, as a shell would: `export` is optional, quotes are
 * dropped, and blank lines and `#` comments are skipped.
 */
export function parseEnvFile(text: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim().replace(/^export\s+/, "");
		const eq = line.indexOf("=");
		if (!line || line.startsWith("#") || eq < 1) continue;
		const value = line.slice(eq + 1).trim();
		const quoted = /^(["'])(.*)\1$/.exec(value);
		out[line.slice(0, eq).trim()] = quoted ? quoted[2] : value;
	}
	return out;
}

const CREDENTIAL_KEYS: [keyof ZohoCredentials, string][] = [
	["clientId", "ZOHO_CLIENT_ID"],
	["clientSecret", "ZOHO_CLIENT_SECRET"],
	["refreshToken", "ZOHO_REFRESH_TOKEN"],
	["orgId", "ZOHO_ORG_ID"],
];

/** The credentials in an env file. Throws, naming what is missing. */
export function credentialsFrom(env: Record<string, string>): ZohoCredentials {
	const missing = CREDENTIAL_KEYS.filter(([, name]) => !env[name]).map(
		([, name]) => name,
	);
	if (missing.length > 0) {
		throw new Error(
			`The credentials file has no ${missing.join(", ")}.`,
		);
	}
	const out = {} as ZohoCredentials;
	for (const [field, name] of CREDENTIAL_KEYS) out[field] = env[name];
	return out;
}

/** Zoho's `HH:mm` as minutes. Anything else is no time at all. */
export function minutesOf(logTime: unknown): number {
	const match = /^\s*(\d+):(\d{1,2})(?::\d{1,2})?\s*$/.exec(String(logTime ?? ""));
	return match ? Number(match[1]) * 60 + Number(match[2]) : 0;
}

const text = (value: unknown): string =>
	typeof value === "string" ? value : "";

/** One item of Zoho's `time_entries`, or null when it has no usable day. */
export function toEntry(raw: unknown): TimeEntry | null {
	if (!raw || typeof raw !== "object") return null;
	const item = raw as Record<string, unknown>;
	const date = /^\d{4}-\d{2}-\d{2}/.exec(text(item.log_date))?.[0];
	if (!date) return null;
	return {
		date,
		minutes: minutesOf(item.log_time),
		task: text(item.task_name),
		project: text(item.project_name),
		customer: text(item.customer_name),
		notes: text(item.notes),
	};
}

/** What Zoho said went wrong, without anything that was sent to it. */
function zohoError(res: HttpResponse, doing: string): Error {
	const body = (res.json ?? {}) as Record<string, unknown>;
	const said = text(body.message) || text(body.error) || `HTTP ${res.status}`;
	return new Error(`Zoho would not ${doing}: ${said.slice(0, 200)}`);
}

export interface AccessToken {
	value: string;
	/** Where the API lives for this account, e.g. `https://www.zohoapis.com`. */
	apiDomain: string;
	/** Seconds the token is good for. */
	expiresIn: number;
}

/**
 * Zoho's data centres, by the ending of their addresses. The setting is one
 * of these and nothing else, because it decides where the credentials go.
 */
export const DATA_CENTERS: Record<string, string> = {
	com: "United States (.com)",
	eu: "Europe (.eu)",
	in: "India (.in)",
	"com.au": "Australia (.com.au)",
	jp: "Japan (.jp)",
};

/** A data centre from the list, or `com` for anything else. */
export function dataCenter(value: unknown): string {
	return typeof value === "string" &&
		Object.prototype.hasOwnProperty.call(DATA_CENTERS, value)
		? value
		: "com";
}

/** Trade the refresh token for a short-lived access token. */
export async function fetchAccessToken(
	http: Http,
	creds: ZohoCredentials,
	center: string,
): Promise<AccessToken> {
	const dc = dataCenter(center);
	// In the body, not the address: addresses end up in logs.
	const body = new URLSearchParams({
		grant_type: "refresh_token",
		client_id: creds.clientId,
		client_secret: creds.clientSecret,
		refresh_token: creds.refreshToken,
	}).toString();
	const res = await http({
		url: `https://accounts.zoho.${dc}/oauth/v2/token`,
		method: "POST",
		body,
		contentType: "application/x-www-form-urlencoded",
	});
	const json = (res.json ?? {}) as Record<string, unknown>;
	const value = text(json.access_token);
	if (res.status >= 400 || !value) throw zohoError(res, "sign in");
	return {
		value,
		// Worked out here, not taken from the reply, so the token can only
		// ever go to Zoho.
		apiDomain: `https://www.zohoapis.${dc}`,
		expiresIn: typeof json.expires_in === "number" ? json.expires_in : 3600,
	};
}

/** Pages are 200 entries; this many is ten thousand, years of work. */
export const MAX_PAGES = 50;

/**
 * Every time entry of the organisation, oldest pages first as Zoho sends
 * them. `truncated` is true when there were more than {@link MAX_PAGES}.
 */
export async function fetchTimeEntries(
	http: Http,
	token: AccessToken,
	orgId: string,
): Promise<{ entries: TimeEntry[]; truncated: boolean }> {
	const entries: TimeEntry[] = [];
	for (let page = 1; page <= MAX_PAGES; page++) {
		const query = new URLSearchParams({
			organization_id: orgId,
			page: String(page),
			per_page: "200",
		});
		const res = await http({
			url: `${token.apiDomain}/books/v3/projects/timeentries?${query}`,
			method: "GET",
			headers: { Authorization: `Zoho-oauthtoken ${token.value}` },
		});
		const json = (res.json ?? {}) as Record<string, unknown>;
		if (res.status >= 400 || !Array.isArray(json.time_entries)) {
			throw zohoError(res, "list the time entries");
		}
		for (const raw of json.time_entries) {
			const entry = toEntry(raw);
			if (entry) entries.push(entry);
		}
		// Documented as a list holding one object; sent as the object itself.
		const context = (
			Array.isArray(json.page_context) ? json.page_context[0] : json.page_context
		) as Record<string, unknown> | undefined;
		if (context?.has_more_page !== true) return { entries, truncated: false };
	}
	return { entries, truncated: true };
}

// ---------------------------------------------------------------- matching

/**
 * A tag or a name as it is compared: lower case, no `#`, and anything that is
 * not a letter or a digit turned into a dash. `PTO time off` and
 * `#pto-time-off` come out the same.
 */
export function timeTag(value: string): string {
	return value
		.trim()
		.toLowerCase()
		.replace(/^#+/, "")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

/** The tags that count toward a ticket: its own codes, then its name. */
export function ticketTags(ticket: Ticket): string[] {
	const tags = [...ticket.timeTags.map(timeTag), timeTag(ticket.key)];
	return [...new Set(tags.filter(Boolean))];
}

/** The `#tags` written in an entry's notes. `#12` is a number, not a tag. */
export function noteTags(notes: string): string[] {
	const out: string[] = [];
	for (const match of notes.matchAll(/(?:^|[^\w#&])#([A-Za-z][\w/-]*)/g)) {
		const tag = timeTag(match[1]);
		if (tag && !out.includes(tag)) out.push(tag);
	}
	return out;
}

/** Minutes inside the window, and minutes ever. */
export interface TimeSpent {
	week: number;
	total: number;
}

export interface TimeReport {
	/** First and last day of "this week", both inclusive. */
	from: string;
	to: string;
	/** Tickets with any time at all, most time this week first. */
	rows: { ticket: Ticket; time: TimeSpent }[];
	/** General tags with any time at all: work that belongs to no ticket. */
	general: { tag: string; time: TimeSpent }[];
	/** Entries with no tag and no task that names a ticket. */
	untagged: TimeSpent;
	/** Tags that are neither a ticket's nor general, most time this week first. */
	unknown: { tag: string; time: TimeSpent }[];
	/** Everything logged. */
	all: TimeSpent;
	/** Entries in the window that carry more than one known tag. */
	shared: number;
}

const none = (): TimeSpent => ({ week: 0, total: 0 });

const byTime = (a: { time: TimeSpent }, b: { time: TimeSpent }): number =>
	b.time.week - a.time.week || b.time.total - a.time.total;

/**
 * Share the entries out between the tickets and the general tags.
 *
 * Tags in the notes decide. An entry with none that are known goes by its
 * task name, so a Zoho task named after a ticket works too, and one with a
 * general tag as a word of its name ("Curare Meeting"). An entry with two
 * known tags is split evenly between them. `general` are the tags for work
 * that belongs to no ticket; a ticket's own tag wins over one of those. Any
 * other tag is kept apart, so a typo shows up instead of vanishing into
 * "untagged".
 */
export function allotTime(
	entries: TimeEntry[],
	tickets: Ticket[],
	from: string,
	to: string,
	general: string[] = [],
): TimeReport {
	const owners = new Map<string, Ticket[]>();
	for (const ticket of tickets) {
		for (const tag of ticketTags(ticket)) {
			const list = owners.get(tag) ?? [];
			if (!list.includes(ticket)) list.push(ticket);
			owners.set(tag, list);
		}
	}
	const loose = new Set(
		general.map(timeTag).filter((tag) => tag && !owners.has(tag)),
	);
	/** The tickets and general tags these tags stand for. */
	const known = (tags: string[]): (Ticket | string)[] => {
		const out = new Set<Ticket | string>();
		for (const tag of tags) {
			for (const ticket of owners.get(tag) ?? []) out.add(ticket);
			if (loose.has(tag)) out.add(tag);
		}
		return [...out];
	};

	const spent = new Map<Ticket | string, TimeSpent>();
	const unknown = new Map<string, TimeSpent>();
	const untagged = none();
	const all = none();
	let shared = 0;

	for (const entry of entries) {
		const inWeek = entry.date >= from && entry.date <= to;
		const add = (time: TimeSpent, minutes: number): void => {
			time.total += minutes;
			if (inWeek) time.week += minutes;
		};
		add(all, entry.minutes);

		const tags = noteTags(entry.notes);
		let named = known(tags);
		if (named.length === 0) {
			const task = timeTag(entry.task);
			named = known([task]);
			// "Curare Meeting" is a meeting: a general tag that is a whole
			// word of the task's name stands for the task.
			if (named.length === 0) {
				named = [...loose].filter((tag) => `-${task}-`.includes(`-${tag}-`));
			}
		}

		if (named.length > 0) {
			if (named.length > 1 && inWeek) shared++;
			for (const target of named) {
				const time = spent.get(target) ?? none();
				add(time, entry.minutes / named.length);
				spent.set(target, time);
			}
		} else if (tags.length > 0) {
			for (const tag of tags) {
				const time = unknown.get(tag) ?? none();
				add(time, entry.minutes / tags.length);
				unknown.set(tag, time);
			}
		} else {
			add(untagged, entry.minutes);
		}
	}

	const rows: TimeReport["rows"] = [];
	const other: TimeReport["general"] = [];
	for (const [target, time] of spent) {
		if (typeof target === "string") other.push({ tag: target, time });
		else rows.push({ ticket: target, time });
	}

	return {
		from,
		to,
		rows: rows.sort(byTime),
		general: other.sort(byTime),
		untagged,
		unknown: [...unknown].map(([tag, time]) => ({ tag, time })).sort(byTime),
		all,
		shared,
	};
}

/** Put each ticket's time on the ticket. One with none logged gets zeros. */
export function attachTime(tickets: Ticket[], report: TimeReport): void {
	const spent = new Map(report.rows.map((row) => [row.ticket, row.time]));
	for (const ticket of tickets) ticket.time = spent.get(ticket) ?? none();
}

/** Entries of one project or customer. An empty name keeps them all. */
export function ofProject(entries: TimeEntry[], name: string): TimeEntry[] {
	const wanted = name.trim().toLowerCase();
	if (!wanted) return entries;
	return entries.filter(
		(entry) =>
			entry.project.toLowerCase().includes(wanted) ||
			entry.customer.toLowerCase().includes(wanted),
	);
}

// ----------------------------------------------------------------- wording

/** `1h 30m`, `45m`, `12h`. Rounded to the minute; no time at all is `0h`. */
export function formatMinutes(minutes: number): string {
	const whole = Math.max(0, Math.round(minutes));
	const hours = Math.floor(whole / 60);
	const rest = whole % 60;
	if (hours === 0) return rest === 0 ? "0h" : `${rest}m`;
	return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}

/**
 * An estimate from frontmatter, in minutes: `20` and `20h` are hours, and
 * `1h 30m`, `90m` and `1:30` are understood. Null when there is none.
 */
export function parseEstimate(value: unknown): number | null {
	if (typeof value === "number") {
		return Number.isFinite(value) && value > 0 ? Math.round(value * 60) : null;
	}
	if (typeof value !== "string") return null;
	const raw = value.trim().toLowerCase();
	if (!raw) return null;

	const clock = /^(\d+):(\d{1,2})$/.exec(raw);
	if (clock) return Number(clock[1]) * 60 + Number(clock[2]) || null;

	const plain = /^(\d+(?:\.\d+)?)$/.exec(raw);
	if (plain) return Math.round(Number(plain[1]) * 60) || null;

	const parts =
		/^(?:(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*m(?:in(?:ute)?s?)?)?$/.exec(raw);
	if (!parts || (parts[1] === undefined && parts[2] === undefined)) return null;
	return Math.round(Number(parts[1] ?? 0) * 60 + Number(parts[2] ?? 0)) || null;
}

/**
 * What is left of an estimate: `9h left of 40h`, or `3h over the 40h
 * estimate`. Empty without an estimate.
 */
export function leftOf(estimate: number | null, spent: number): string {
	if (estimate === null) return "";
	const left = estimate - Math.round(spent);
	return left >= 0
		? `${formatMinutes(left)} left of ${formatMinutes(estimate)}`
		: `${formatMinutes(-left)} over the ${formatMinutes(estimate)} estimate`;
}

/** The short form for a ticket card: `9h left`, `3h over`. */
export function leftShort(estimate: number | null, spent: number): string {
	if (estimate === null) return "";
	const left = estimate - Math.round(spent);
	return left >= 0 ? `${formatMinutes(left)} left` : `${formatMinutes(-left)} over`;
}

/** What a ticket card says about its time. Empty with nothing to say. */
export function cardTime(
	ticket: Ticket,
	showLeft: boolean,
): string {
	const time = ticket.time;
	if (!time) return "";
	const parts: string[] = [];
	if (ticket.timeTags.length > 0) parts.push(`#${ticket.timeTags[0]}`);
	if (time.week > 0) parts.push(`${formatMinutes(time.week)} this week`);
	if (time.total > time.week || (time.total > 0 && time.week === 0)) {
		parts.push(`${formatMinutes(time.total)} total`);
	}
	const left = showLeft ? leftShort(ticket.estimate, time.total) : "";
	if (left) parts.push(left);
	return parts.join(" · ");
}

/**
 * One line on the week so far, for the home page. It names time with no tag
 * and tags it does not know, which are the parts worth fixing before the
 * week ends. Empty when nothing is logged.
 */
export function weekLine(report: TimeReport): string {
	if (report.all.week === 0) return "";
	let line = `Zoho this week: ${formatMinutes(report.all.week)} logged`;
	if (report.untagged.week > 0) {
		line += `, ${formatMinutes(report.untagged.week)} of it with no tag`;
	}
	const stray = report.unknown.filter((item) => item.time.week > 0);
	if (stray.length > 0) {
		line += `. Not a known tag: ${stray.map((item) => `#${item.tag}`).join(", ")}`;
	}
	return `${line}.`;
}

/** What the usual general tags are called by someone who never saw a tag. */
const GENERAL_LABELS = new Map([
	["meeting", "Meetings"],
	["meetings", "Meetings"],
	["server", "Server upkeep"],
	["admin", "Admin"],
	["wordpress", "WordPress"],
]);

/**
 * A general tag in words, for the part of the weekly update that is sent:
 * `server` is "Server upkeep", and a tag with no name of its own is tidied
 * up, `on-call` to "On call".
 */
export function generalLabel(tag: string): string {
	const words = tag.replace(/-+/g, " ").trim();
	return (
		GENERAL_LABELS.get(tag) ?? words.charAt(0).toUpperCase() + words.slice(1)
	);
}

/**
 * The general tags as the settings keep them: compared like any other tag,
 * each once. Takes the text of the settings box or a stored list.
 */
export function generalTags(value: unknown): string[] {
	const items =
		typeof value === "string"
			? value.split(/[\s,]+/)
			: Array.isArray(value)
				? value.filter((item): item is string => typeof item === "string")
				: [];
	return [...new Set(items.map(timeTag).filter(Boolean))];
}

// ------------------------------------------------------------- the service

/** The settings the service reads. */
export interface ZohoSettings {
	zohoEnabled: boolean;
	zohoEnvPath: string;
	zohoDataCenter: string;
	zohoProject: string;
}

export type ZohoState =
	/** Switched off in the settings. */
	| { kind: "off" }
	/** On, but there is no credentials file: not set up, so say nothing. */
	| { kind: "unset"; path: string }
	/** On, and nothing has been read yet. */
	| { kind: "idle" }
	| { kind: "ok"; at: number; count: number; truncated: boolean }
	| { kind: "error"; at: number; message: string };

/** How long a reading is good for, and how soon a failed one is retried. */
export const FRESH_MS = 30 * 60 * 1000;
export const RETRY_MS = 5 * 60 * 1000;

const message = (err: unknown): string =>
	err instanceof Error ? err.message : String(err);

const clockTime = (at: number): string =>
	new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** The state in a sentence, for the settings page and the command. */
export function describeState(state: ZohoState, clock = clockTime): string {
	switch (state.kind) {
		case "off":
			return "Switched off.";
		case "unset":
			return `No credentials file at ${state.path}, so no time is read.`;
		case "idle":
			return "Not read yet.";
		case "ok":
			return `${state.count} time ${state.count === 1 ? "entry" : "entries"} read at ${clock(state.at)}.${state.truncated ? " There are more than that; the rest were left out." : ""}`;
		case "error":
			return `Could not be read at ${clock(state.at)}. ${state.message}`;
	}
}

/**
 * Reads a text file anywhere on this computer, through Node as Obsidian
 * desktop exposes it. Rejects on mobile, and when there is no such file.
 */
export function nodeFileReader(): (path: string) => Promise<string> {
	return async (path) => {
		const required = (
			globalThis as unknown as {
				require?: (id: string) => {
					promises: { readFile: (path: string, encoding: string) => Promise<string> };
				};
			}
		).require;
		if (typeof required !== "function") {
			throw new Error("Files outside the vault cannot be read here.");
		}
		return required("fs").promises.readFile(path, "utf8");
	};
}

/**
 * Keeps the time entries in memory and reads them again when they go stale.
 * Never throws: what went wrong is kept in {@link state}.
 */
export class ZohoTime {
	private cache: TimeEntry[] | null = null;
	private token: { token: AccessToken; until: number } | null = null;
	private running: Promise<boolean> | null = null;
	private lastState: ZohoState = { kind: "idle" };

	constructor(
		private deps: {
			settings: () => ZohoSettings;
			http: Http;
			/** Reads a file outside the vault. Rejects when there is none. */
			readFile: (path: string) => Promise<string>;
			now?: () => number;
		},
	) {}

	private now(): number {
		return (this.deps.now ?? Date.now)();
	}

	get enabled(): boolean {
		return this.deps.settings().zohoEnabled;
	}

	get state(): ZohoState {
		return this.enabled ? this.lastState : { kind: "off" };
	}

	/** Forget everything, after a setting that decides what is read changes. */
	reset(): void {
		this.cache = null;
		this.token = null;
		this.lastState = { kind: "idle" };
	}

	/** The entries last read, for the configured project. Null before any. */
	entries(): TimeEntry[] | null {
		if (!this.enabled || this.cache === null) return null;
		return ofProject(this.cache, this.deps.settings().zohoProject);
	}

	/**
	 * Read the entries again if they are stale, or whatever their age with
	 * `force`. Resolves true when new entries came in.
	 */
	refresh(force = false): Promise<boolean> {
		if (!this.enabled) return Promise.resolve(false);
		if (this.running) return this.running;

		const state = this.lastState;
		if (!force && state.kind !== "idle") {
			const age = this.now() - ("at" in state ? state.at : 0);
			const wait = state.kind === "ok" ? FRESH_MS : RETRY_MS;
			// Not set up: looked at again only when asked to.
			if (state.kind === "unset" || age < wait) return Promise.resolve(false);
		}

		this.running = this.read().finally(() => {
			this.running = null;
		});
		return this.running;
	}

	private async read(): Promise<boolean> {
		const settings = this.deps.settings();
		let file: string;
		try {
			file = await this.deps.readFile(settings.zohoEnvPath);
		} catch {
			this.lastState = { kind: "unset", path: settings.zohoEnvPath };
			return false;
		}

		try {
			const creds = credentialsFrom(parseEnvFile(file));
			if (!this.token || this.token.until <= this.now()) {
				const token = await fetchAccessToken(
					this.deps.http,
					creds,
					settings.zohoDataCenter,
				);
				// Zoho hands out ten tokens in ten minutes, so keep this one.
				this.token = {
					token,
					until: this.now() + Math.max(0, token.expiresIn - 120) * 1000,
				};
			}
			let result;
			try {
				result = await fetchTimeEntries(this.deps.http, this.token.token, creds.orgId);
			} catch (err) {
				// The token may have been withdrawn; the next try asks for another.
				this.token = null;
				throw err;
			}
			this.cache = result.entries;
			this.lastState = {
				kind: "ok",
				at: this.now(),
				count: result.entries.length,
				truncated: result.truncated,
			};
			return true;
		} catch (err) {
			this.lastState = { kind: "error", at: this.now(), message: message(err) };
			return false;
		}
	}
}
