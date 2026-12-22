/**
 * Time logged in HoboZoho, shared out between tickets, and how it is worded.
 *
 * An entry counts toward the ticket it was logged against. One with no ticket
 * goes by its notes: `#pto` counts toward a ticket whose frontmatter says
 * `time_tag: pto`. A ticket's name with dashes (`#pto-time-off`) works without
 * that line, and so does a project named after the ticket. Work that belongs
 * to no ticket, such as server upkeep, has general tags of its own
 * (`#server`), listed in the settings.
 *
 * HoboZoho reads `#tags` by the same rules (src/lib/tags.ts there), to name
 * the ticket on an invoice. Change `timeTag` and `noteTags` together.
 *
 * Nothing here touches Obsidian or the network, so all of it is tested.
 */

import type { Ticket } from "./types";

/** One time entry, as much of it as the plugin uses. */
export interface TimeEntry {
	/** ISO day the time was logged against. */
	date: string;
	minutes: number;
	project: string;
	notes: string;
	/** The ticket picked for it, if one was. `path` is empty for a general tag. */
	ticket: { path: string; tags: string[]; name: string } | null;
}

/** What is not on an invoice yet. */
export interface Unbilled {
	minutes: number;
	cents: number;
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

/** True when a note is the ticket's own, or in its folder. */
export const ownsNote = (ticket: Ticket, path: string): boolean =>
	path !== "" && (ticket.notePath === path || ticket.notes.includes(path));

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
	/** The window's entries, oldest first, with what each one counted toward. */
	log: { entry: TimeEntry; toward: (Ticket | string)[] }[];
}

const none = (): TimeSpent => ({ week: 0, total: 0 });

const byTime = (a: { time: TimeSpent }, b: { time: TimeSpent }): number =>
	b.time.week - a.time.week || b.time.total - a.time.total;

/**
 * Share the entries out between the tickets and the general tags.
 *
 * The ticket an entry was logged against decides. Without one, the tags in
 * the notes do. An entry with none that are known goes by its project's name,
 * so a project named after a ticket works too, and one with a general tag as
 * a word of its name ("Curare Meeting"). An entry with two known tags is
 * split evenly between them. `general` are the tags for work that belongs to
 * no ticket; a ticket's own tag wins over one of those. Any other tag is kept
 * apart, so a typo shows up instead of vanishing into "untagged".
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
	const log: TimeReport["log"] = [];
	let shared = 0;

	/** The ticket that was picked: by its note, or by tag if the note moved. */
	const picked = (choice: TimeEntry["ticket"]): (Ticket | string)[] => {
		if (!choice) return [];
		const byNote = tickets.find((ticket) => ownsNote(ticket, choice.path));
		return byNote ? [byNote] : known(choice.tags);
	};

	for (const entry of entries) {
		const inWeek = entry.date >= from && entry.date <= to;
		const add = (time: TimeSpent, minutes: number): void => {
			time.total += minutes;
			if (inWeek) time.week += minutes;
		};
		add(all, entry.minutes);

		const tags = noteTags(entry.notes);
		let named = picked(entry.ticket);
		if (named.length === 0) named = known(tags);
		if (named.length === 0) {
			const project = timeTag(entry.project);
			named = known([project]);
			// "Curare Meeting" is a meeting: a general tag that is a whole
			// word of the project's name stands for the project.
			if (named.length === 0) {
				named = [...loose].filter((tag) => `-${project}-`.includes(`-${tag}-`));
			}
		}
		if (inWeek) log.push({ entry, toward: named });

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
		log: log.sort((a, b) => a.entry.date.localeCompare(b.entry.date)),
	};
}

/** Put each ticket's time on the ticket. One with none logged gets zeros. */
export function attachTime(tickets: Ticket[], report: TimeReport): void {
	const spent = new Map(report.rows.map((row) => [row.ticket, row.time]));
	for (const ticket of tickets) ticket.time = spent.get(ticket) ?? none();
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

/** `$1,020`, `$1,020.50`. Cents only when there are any. */
export function formatDollars(cents: number): string {
	const amount = cents / 100;
	return `$${amount.toLocaleString("en-US", {
		minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
		maximumFractionDigits: 2,
	})}`;
}

/** `12h 45m, $1,020`. Empty when everything is on an invoice. */
export function unbilledText(unbilled: Unbilled | null): string {
	return unbilled && unbilled.minutes > 0
		? `${formatMinutes(unbilled.minutes)}, ${formatDollars(unbilled.cents)}`
		: "";
}

/**
 * One line on the week so far, for the home page. It names time with no tag
 * and tags it does not know, which are the parts worth fixing before the
 * week ends, and what is still to be billed. Empty with nothing to say.
 */
export function weekLine(report: TimeReport, unbilled: Unbilled | null = null): string {
	const parts: string[] = [];
	if (report.all.week > 0) {
		let line = `This week: ${formatMinutes(report.all.week)}`;
		if (report.untagged.week > 0) {
			line += `, ${formatMinutes(report.untagged.week)} of it with no ticket`;
		}
		parts.push(line);
	}
	const stray = report.unknown.filter((item) => item.time.week > 0);
	if (stray.length > 0) {
		parts.push(`Not a known tag: ${stray.map((item) => `#${item.tag}`).join(", ")}`);
	}
	const owed = unbilledText(unbilled);
	if (owed) parts.push(`Not billed yet: ${owed}`);
	return parts.map((part) => `${part}.`).join(" ");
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
