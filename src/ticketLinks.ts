/**
 * How tasks and tickets point at each other.
 *
 * A ticket owns the steps (checkboxes) inside its own note or folder. A task
 * anywhere else that links to the ticket is its *tracking task*: usually the
 * inbox line that stands for the whole ticket. Ticking that line is how a
 * ticket is closed.
 *
 * Everything here is pure, so the home page and the weekly review agree.
 */

import { isClosed } from "./homeData";
import { extractLinks, noteLabel, type TaskLink } from "./taskFormat";
import { isWithin } from "./taskStore";
import type { Task, Ticket } from "./types";

/** Dataview-style completion stamp, as the Tasks plugin can write it. */
const DATAVIEW_DONE = /[[(]completion::\s*(\d{4}-\d{2}-\d{2})\s*[\])]/i;

/**
 * The day a task was finished: the `✅` stamp, or a Dataview
 * `[completion:: …]` field. Null for open tasks and undated completions.
 */
export function completionDate(task: Task): string | null {
	if (task.status !== "done") return null;
	if (task.done) return task.done;
	return DATAVIEW_DONE.exec(task.raw)?.[1] ?? null;
}

const stripMd = (path: string): string => path.replace(/\.md$/i, "");

/** The vault path named by an `obsidian://open?…&file=` address. */
function obsidianFile(url: string): string | null {
	const query = /^obsidian:\/\/open\/?\?(.*)$/i.exec(url)?.[1];
	if (!query) return null;
	for (const part of query.split("&")) {
		const eq = part.indexOf("=");
		if (eq === -1 || part.slice(0, eq) !== "file") continue;
		try {
			return decodeURIComponent(part.slice(eq + 1));
		} catch {
			return null;
		}
	}
	return null;
}

/**
 * The note a link points at: lower-cased, without `.md` or `#heading`. Null
 * for a web address.
 */
export function linkPath(link: Pick<TaskLink, "kind" | "target">): string | null {
	const target =
		link.kind === "note" ? link.target : obsidianFile(link.target);
	if (!target) return null;
	return stripMd(target.split("#")[0].trim()).toLowerCase() || null;
}

/** Every note a task links to, as {@link linkPath} gives them. */
export function linkedNotes(task: Task): string[] {
	const out: string[] = [];
	for (const link of extractLinks(task.description)) {
		const path = linkPath(link);
		if (path) out.push(path);
	}
	return out;
}

export interface TicketScope {
	/** True for a step inside the ticket's own note or folder. */
	inside(task: Task): boolean;
	/** True when a {@link linkPath} names the ticket. */
	names(path: string): boolean;
	/**
	 * True for a task outside the ticket that links to it or carries its
	 * key. `paths` are the task's {@link linkedNotes}, when already known.
	 */
	tracks(task: Task, paths?: string[]): boolean;
}

/** What belongs to one ticket, and what points at it. */
export function ticketScope(ticket: Ticket): TicketScope {
	const note = stripMd(ticket.notePath).toLowerCase();
	const key = ticket.key.toLowerCase();
	// `[[Name]]` with no folder: any note of the ticket, or the ticket key.
	const bare = new Set([key, noteLabel(ticket.notePath).toLowerCase()]);
	for (const path of ticket.notes) bare.add(noteLabel(path).toLowerCase());
	const folder = ticket.folderPath?.toLowerCase() ?? null;

	const inside = (task: Task): boolean =>
		task.path === ticket.notePath ||
		(ticket.folderPath !== null && isWithin(task.path, ticket.folderPath));

	const names = (path: string): boolean =>
		path === note ||
		(folder !== null && isWithin(path, folder)) ||
		(!path.includes("/") && bare.has(path));

	const tracks = (task: Task, paths = linkedNotes(task)): boolean =>
		!inside(task) &&
		(task.ticket?.toLowerCase() === key || paths.some(names));

	return { inside, names, tracks };
}

/**
 * Among the notes of a ticket folder, the one that tasks outside the folder
 * link to most: the note the task list calls "the ticket". Null when no task
 * links to any of them. On a tie the earlier note in `notes` wins.
 */
export function pointedNote(
	notes: string[],
	folderPath: string,
	tasks: Task[],
): string | null {
	const votes = new Map<string, number>();
	for (const task of tasks) {
		if (isWithin(task.path, folderPath)) continue;
		for (const path of linkedNotes(task)) {
			votes.set(path, (votes.get(path) ?? 0) + 1);
		}
	}
	let best: string | null = null;
	let most = 0;
	for (const note of notes) {
		const count =
			(votes.get(stripMd(note).toLowerCase()) ?? 0) +
			(votes.get(noteLabel(note).toLowerCase()) ?? 0);
		if (count > most) {
			best = note;
			most = count;
		}
	}
	return best;
}

/**
 * The task that stands for the ticket: the open one when there is one,
 * otherwise the most recently closed.
 */
export function pickTracker(trackers: Task[]): Task | null {
	return (
		trackers.find((task) => !isClosed(task)) ??
		[...trackers].sort((a, b) =>
			(completionDate(b) ?? "").localeCompare(completionDate(a) ?? ""),
		)[0] ??
		null
	);
}

/** Fill in `tracker` on every ticket. */
export function attachTrackers(tickets: Ticket[], tasks: Task[]): void {
	const paths = new Map<Task, string[]>();
	for (const task of tasks) paths.set(task, linkedNotes(task));

	for (const ticket of tickets) {
		const scope = ticketScope(ticket);
		ticket.tracker = pickTracker(
			tasks.filter((task) => scope.tracks(task, paths.get(task))),
		);
	}
}

/**
 * True once a ticket's tracking task is ticked off, and no other task that
 * links to the ticket is still open.
 */
export function isTicketDone(ticket: Ticket): boolean {
	return ticket.tracker?.status === "done";
}

/**
 * Whether a ticket can still have time logged on it: it has open steps, as an
 * active ticket on the home page does, or is not ticked off yet. A ticket
 * ticked as done with steps left is still open: that is where the hours go.
 */
export function isOpenTicket(ticket: Ticket): boolean {
	if (ticket.backlog) return false;
	if (ticket.tasks.some((task) => !isClosed(task))) return true;
	return ticket.tracker ? !isClosed(ticket.tracker) : ticket.tasks.length === 0;
}

/** Steps still open in a ticket: unticked checkboxes in its own note or folder. */
export function openSteps(ticket: Ticket): Task[] {
	const scope = ticketScope(ticket);
	return ticket.tasks.filter((task) => scope.inside(task) && !isClosed(task));
}

/** A ticket ticked as done while steps inside it are still open. */
export interface OpenStepsWarning {
	ticket: Ticket;
	open: Task[];
}

/**
 * Which tickets have just been ticked as done with steps still open.
 *
 * `before` holds the keys of the tickets that were done at the last look, and
 * `done` is the same for this look: hand it back next time. The first look
 * (`before` null) only takes stock, so tickets ticked long ago are not
 * brought up when the plugin starts. For the same reason a tick stamped with
 * an earlier day is not news: only one dated `today`, or not dated at all.
 */
export function newlyDoneWithOpenSteps(
	tickets: Ticket[],
	before: Set<string> | null,
	today: string,
): { done: Set<string>; warn: OpenStepsWarning[] } {
	const done = new Set<string>();
	const warn: OpenStepsWarning[] = [];
	for (const ticket of tickets) {
		if (!isTicketDone(ticket)) continue;
		done.add(ticket.key);
		if (before === null || before.has(ticket.key)) continue;
		const day = ticket.tracker ? completionDate(ticket.tracker) : null;
		if (day !== null && day !== today) continue;
		const open = openSteps(ticket);
		if (open.length > 0) warn.push({ ticket, open });
	}
	return { done, warn };
}

/** The ticket a link on a task points at, or null. */
export function ticketForLink(
	tickets: Ticket[],
	link: Pick<TaskLink, "kind" | "target">,
): Ticket | null {
	const path = linkPath(link);
	if (!path) return null;
	return tickets.find((ticket) => ticketScope(ticket).names(path)) ?? null;
}
