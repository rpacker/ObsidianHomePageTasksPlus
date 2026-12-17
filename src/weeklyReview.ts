/**
 * The weekly review: a status update written to be sent to management. What
 * was finished, what is in progress, what is left, what is blocked, and what
 * is on hold, from the vault's tickets and tasks, plus commits from your code
 * repositories.
 *
 * Everything here is pure. Git output, tasks and tickets are handed in, so the
 * note can be built and tested without Obsidian or a repository.
 */

import { addDays, fromISO } from "./dates";
import { isClosed } from "./homeData";
import {
	PRIORITY_LABEL,
	displayText,
	extractLinks,
	noteLabel,
	splitTrailingLinks,
} from "./taskFormat";
import { isWithin } from "./taskStore";
import { BACKLOG_WORDS } from "./ticketStore";
import { PRIORITY_ORDER, type Priority, type Task, type Ticket } from "./types";

// ------------------------------------------------------------------- commits

/** Separator between fields in the `git log` format (ASCII unit separator). */
const FIELD = "\x1f";

/**
 * `git log --pretty` format matching {@link parseGitLog}: short hash, commit
 * date, author, parents, the ref the commit was reached from, subject.
 */
export const GIT_LOG_FORMAT = "%h%x1f%cd%x1f%an%x1f%p%x1f%S%x1f%s";

export interface Commit {
	hash: string;
	/** ISO day of the commit. */
	date: string;
	author: string;
	subject: string;
	/** A branch holding the commit, without `refs/heads/`. May be empty. */
	branch: string;
	merge: boolean;
}

/** What one repository did inside the review window. */
export interface RepoActivity {
	path: string;
	/** Folder name, used as the heading. */
	name: string;
	/** Branch checked out now, or null when it could not be read. */
	branch: string | null;
	/** Files with uncommitted changes. */
	uncommitted: number;
	/** Newest first. */
	commits: Commit[];
	/** Why the repository could not be read, or null. */
	error: string | null;
}

/** Parse `git log` output produced with {@link GIT_LOG_FORMAT}. */
export function parseGitLog(stdout: string): Commit[] {
	const commits: Commit[] = [];
	for (const line of stdout.split("\n")) {
		if (!line.trim()) continue;
		const [hash, date, author, parents, ref, ...subject] = line.split(FIELD);
		if (!hash || !date) continue;
		commits.push({
			hash: hash.trim(),
			date: date.trim(),
			author: (author ?? "").trim(),
			// A subject cannot hold the separator, but rejoin to be safe.
			subject: subject.join(FIELD).trim(),
			branch: (ref ?? "").trim().replace(/^refs\/(heads|remotes)\//, ""),
			merge: (parents ?? "").trim().split(/\s+/).filter(Boolean).length > 1,
		});
	}
	return commits;
}

// ----------------------------------------------------------- completed tasks

/** Dataview-style completion stamp, as the Tasks plugin can write it. */
const DATAVIEW_DONE = /[[(]completion::\s*(\d{4}-\d{2}-\d{2})\s*[\])]/i;

/** Any Dataview inline field: `[key:: value]` or `(key:: value)`. */
const DATAVIEW_FIELD = /\s*[[(][A-Za-z][\w-]*::[^\])]*[\])]/g;

/**
 * The day a task was finished: the `✅` stamp, or a Dataview
 * `[completion:: …]` field. Null for open tasks and undated completions.
 */
export function completionDate(task: Task): string | null {
	if (task.status !== "done") return null;
	if (task.done) return task.done;
	return DATAVIEW_DONE.exec(task.raw)?.[1] ?? null;
}

/**
 * Task text for the review: no tags, link syntax or inline fields.
 *
 * Links at the end of a task are navigation, as the add-task dialog writes
 * them (`Fix the thing [[Fix the thing]]`). A web link there is dropped, and
 * a note link is kept only when it names something the text does not.
 */
export function reviewText(task: Task, max = 160): string {
	const { text: body, links } = splitTrailingLinks(
		task.description.replace(DATAVIEW_FIELD, ""),
	);
	const shown = displayText(body);
	const extra = extractLinks(links)
		.filter(
			(link) =>
				link.kind === "note" &&
				!shown.toLowerCase().includes(link.label.toLowerCase()),
		)
		.map((link) => link.label);

	const text = [shown, ...extra].join(" ");
	if (text.length <= max) return text;
	return `${text.slice(0, max - 1).trimEnd()}…`;
}

export interface CompletedTask {
	task: Task;
	date: string;
	text: string;
}

/** Tasks finished from `from` to `to` inclusive, newest first. */
export function completedBetween(
	tasks: Task[],
	from: string,
	to: string,
): CompletedTask[] {
	const out: CompletedTask[] = [];
	for (const task of tasks) {
		const date = completionDate(task);
		if (!date || date < from || date > to) continue;
		out.push({ task, date, text: reviewText(task) });
	}
	return out.sort(
		(a, b) =>
			b.date.localeCompare(a.date) ||
			a.task.path.localeCompare(b.task.path) ||
			a.task.line - b.task.line,
	);
}

// ------------------------------------------------------------------- tickets

/** Most unticked steps kept per ticket, for the summary prompt. */
const MAX_NEXT = 3;

/** How one ticket stands at the end of the window. */
export interface TicketReview {
	ticket: Ticket;
	/** Unticked steps inside the ticket's own note or folder. */
	openBoxes: number;
	/** Ticked steps inside it, whenever they were ticked. */
	doneBoxes: number;
	/** Steps ticked inside the window, newest first. */
	doneNow: CompletedTask[];
	/**
	 * Tasks elsewhere that link to the ticket and were finished inside the
	 * window, other than the tracking task. Work on the ticket, not steps.
	 */
	related: CompletedTask[];
	/** The first few unticked steps, in note order. */
	nextSteps: Task[];
	/**
	 * A task elsewhere, usually in the inbox, that links to the ticket. The
	 * open one when there is one, otherwise the most recently closed.
	 */
	tracker: Task | null;
	/** Why the ticket is blocked or waiting, or null. May be empty. */
	waiting: string | null;
}

export interface TicketLists {
	/** Nothing left, and it was closed or had steps ticked in the window. */
	finished: TicketReview[];
	/** Work left, and something was ticked in the window. */
	active: TicketReview[];
	/** Work left, nothing ticked in the window. */
	queued: TicketReview[];
	/** Work left, but blocked or waiting on someone. */
	waiting: TicketReview[];
	/** Parked on purpose. Never listed as open, late or waiting. */
	backlog: TicketReview[];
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

/** Lower-cased note paths a task links to, without `.md` or `#heading`. */
function linkedNotes(task: Task): string[] {
	const out: string[] = [];
	for (const link of extractLinks(task.description)) {
		const target =
			link.kind === "note" ? link.target : obsidianFile(link.target);
		if (!target) continue;
		const path = stripMd(target.split("#")[0].trim()).toLowerCase();
		if (path) out.push(path);
	}
	return out;
}

/** Tags that mark an open task as blocked or waiting: `#blocked`, `#waiting`. */
const WAITING_TAG = /^(blocked|blocker|waiting)([-_/].+)?$/i;

const isWaitingTask = (task: Task): boolean =>
	!isClosed(task) && task.tags.some((tag) => WAITING_TAG.test(tag));

const inWindow = (date: string | null, from: string, to: string): boolean =>
	date !== null && date >= from && date <= to;

const priorityOf = (entry: TicketReview): Priority =>
	entry.tracker?.priority ?? entry.ticket.priority ?? "normal";

const trackerOpen = (entry: TicketReview): boolean =>
	entry.tracker !== null && !isClosed(entry.tracker);

/** The day a finished ticket was last touched inside the window. */
function finishedOn(entry: TicketReview, from: string, to: string): string | null {
	const days = [...entry.doneNow, ...entry.related].map((item) => item.date);
	const closed = entry.tracker ? completionDate(entry.tracker) : null;
	if (inWindow(closed, from, to)) days.push(closed as string);
	return days.sort().pop() ?? null;
}

/** Tickets sorted into lists, and every task that belongs to one of them. */
function sortTickets(
	tickets: Ticket[],
	tasks: Task[],
	from: string,
	to: string,
): { lists: TicketLists; claimed: Set<Task> } {
	const links = new Map<Task, string[]>();
	for (const task of tasks) links.set(task, linkedNotes(task));

	const lists: TicketLists = {
		finished: [],
		active: [],
		queued: [],
		waiting: [],
		backlog: [],
	};
	const claimed = new Set<Task>();

	const completed = (task: Task): CompletedTask | null => {
		const date = completionDate(task);
		return inWindow(date, from, to)
			? { task, date: date as string, text: reviewText(task) }
			: null;
	};
	const newestFirst = (a: CompletedTask, b: CompletedTask): number =>
		b.date.localeCompare(a.date) ||
		a.task.path.localeCompare(b.task.path) ||
		a.task.line - b.task.line;

	for (const ticket of tickets) {
		const note = stripMd(ticket.notePath).toLowerCase();
		const base = noteLabel(ticket.notePath).toLowerCase();
		const key = ticket.key.toLowerCase();
		const folder = ticket.folderPath?.toLowerCase() ?? null;

		const inside = (task: Task): boolean =>
			task.path === ticket.notePath ||
			(ticket.folderPath !== null &&
				isWithin(task.path, ticket.folderPath));

		const linksHere = (task: Task): boolean =>
			task.ticket?.toLowerCase() === key ||
			(links.get(task) ?? []).some(
				(path) =>
					path === note ||
					(folder !== null && isWithin(path, folder)) ||
					(!path.includes("/") && (path === base || path === key)),
			);

		let openBoxes = 0;
		let doneBoxes = 0;
		let stuck: Task | null = null;
		const doneNow: CompletedTask[] = [];
		const nextSteps: Task[] = [];
		const trackers: Task[] = [];
		for (const task of tasks) {
			if (inside(task)) {
				claimed.add(task);
				if (!isClosed(task)) {
					openBoxes++;
					if (nextSteps.length < MAX_NEXT) nextSteps.push(task);
					if (!stuck && isWaitingTask(task)) stuck = task;
				} else if (task.status === "done") {
					doneBoxes++;
					const item = completed(task);
					if (item) doneNow.push(item);
				}
			} else if (linksHere(task)) {
				claimed.add(task);
				trackers.push(task);
			}
		}

		const tracker =
			trackers.find((t) => !isClosed(t)) ??
			[...trackers].sort((a, b) =>
				(completionDate(b) ?? "").localeCompare(completionDate(a) ?? ""),
			)[0] ??
			null;

		const related: CompletedTask[] = [];
		for (const task of trackers) {
			const item = task === tracker ? null : completed(task);
			if (item) related.push(item);
		}

		let waiting = ticket.waiting ?? null;
		if (waiting === null && stuck) waiting = reviewText(stuck);
		if (waiting === null && tracker && isWaitingTask(tracker)) {
			waiting = ticket.status ?? "";
		}

		const entry: TicketReview = {
			ticket,
			openBoxes,
			doneBoxes,
			doneNow: doneNow.sort(newestFirst),
			related: related.sort(newestFirst),
			nextSteps,
			tracker,
			waiting,
		};

		const workLeft = trackerOpen(entry) || openBoxes > 0;
		const moved = doneNow.length + related.length > 0;
		if (ticket.backlog) lists.backlog.push(entry);
		else if (workLeft) {
			(waiting !== null
				? lists.waiting
				: moved
					? lists.active
					: lists.queued
			).push(entry);
		} else if (finishedOn(entry, from, to) !== null) {
			lists.finished.push(entry);
		}
	}

	// Most urgent first: priority, then due date (undated last), then name.
	const byUrgency = (a: TicketReview, b: TicketReview): number =>
		PRIORITY_ORDER.indexOf(priorityOf(a)) -
			PRIORITY_ORDER.indexOf(priorityOf(b)) ||
		(a.tracker?.due ?? "9999").localeCompare(b.tracker?.due ?? "9999") ||
		a.ticket.key.localeCompare(b.ticket.key);
	lists.active.sort(byUrgency);
	lists.queued.sort(byUrgency);
	lists.waiting.sort(byUrgency);
	lists.finished.sort(
		(a, b) =>
			(finishedOn(b, from, to) ?? "").localeCompare(
				finishedOn(a, from, to) ?? "",
			) || a.ticket.key.localeCompare(b.ticket.key),
	);
	lists.backlog.sort((a, b) => a.ticket.key.localeCompare(b.ticket.key));

	return { lists, claimed };
}

/**
 * Sort tickets by how they stand at the end of the window.
 *
 * A ticket's state comes from two places: the steps (checkboxes) in its own
 * note or folder, and a tracking task elsewhere that links to it
 * (`[[Ticket]]`, a path, an `obsidian://` address, or the ticket key).
 *
 * - **Backlog**: parked on purpose, whatever else is true.
 * - **Waiting**: work left, and a `blocked:` or `waiting:` line, a status
 *   that says so, or an open step tagged `#blocked` or `#waiting`.
 * - **Active**: work left, and a step was ticked inside the window.
 * - **Queued**: work left, nothing ticked inside the window.
 * - **Finished**: nothing left, and it was closed or ticked in the window.
 *
 * "Work left" is an open tracking task or an unticked step. A ticket with
 * nothing left and nothing done in the window is old news and left out.
 */
export function reviewTickets(
	tickets: Ticket[],
	tasks: Task[],
	from: string,
	to: string,
): TicketLists {
	return sortTickets(tickets, tasks, from, to).lists;
}

// ---------------------------------------------------------------- other work

/** Finished tasks from one note that belongs to no ticket. */
export interface CompletedGroup {
	path: string;
	label: string;
	/** Finished inside the window, newest first. */
	tasks: CompletedTask[];
	/** Tasks in the same note that are still open. */
	open: number;
	/** Name each task, instead of one line for the whole note. */
	itemised: boolean;
}

/** A note with this many finished tasks or fewer has each one named. */
const ITEMISE_UP_TO = 3;

/**
 * Group finished tasks that belong to no ticket by their note. Notes for
 * loose tasks (the inbox, daily notes) have every task named; a checklist
 * note, such as a maintenance run, becomes one line.
 */
function groupOther(
	completed: CompletedTask[],
	tasks: Task[],
	claimed: Set<Task>,
	loose: (path: string) => boolean,
): CompletedGroup[] {
	const byPath = new Map<string, CompletedGroup>();
	for (const item of completed) {
		if (claimed.has(item.task)) continue;
		let group = byPath.get(item.task.path);
		if (!group) {
			group = {
				path: item.task.path,
				label: noteLabel(item.task.path),
				tasks: [],
				open: 0,
				itemised: false,
			};
			byPath.set(item.task.path, group);
		}
		group.tasks.push(item);
	}
	for (const task of tasks) {
		const group = byPath.get(task.path);
		if (group && !isClosed(task)) group.open++;
	}
	for (const group of byPath.values()) {
		group.itemised =
			loose(group.path) || group.tasks.length <= ITEMISE_UP_TO;
	}
	// `completed` arrives newest first, so Map order is already "most
	// recently active note first".
	return [...byPath.values()];
}

// ------------------------------------------------------------------ the note

export interface ReviewData {
	/** First and last day covered, both inclusive. */
	from: string;
	to: string;
	repos: RepoActivity[];
	tickets: TicketLists;
	/** Finished work that belongs to no ticket, grouped by note. */
	other: CompletedGroup[];
	/** Open tasks tagged `#blocked` or `#waiting` that belong to no ticket. */
	blockedTasks: { task: Task; text: string }[];
	/** Every task ticked inside the window, ticket steps included. */
	completedCount: number;
}

/** The window ending today: `days` days back, through today. */
export function reviewWindow(
	today: string,
	days: number,
): { from: string; to: string } {
	const span = Number.isFinite(days) ? Math.max(1, Math.round(days)) : 7;
	return { from: addDays(today, -span), to: today };
}

/** Gather everything the update shows. */
export function buildReviewData(input: {
	today: string;
	days: number;
	tasks: Task[];
	tickets: Ticket[];
	repos: RepoActivity[];
	/** The task inbox. Tasks finished there are named one by one. */
	inboxPath?: string | null;
	/** The daily notes folder, treated the same way. */
	dailyFolder?: string | null;
}): ReviewData {
	const { from, to } = reviewWindow(input.today, input.days);
	const completed = completedBetween(input.tasks, from, to);
	const { lists, claimed } = sortTickets(input.tickets, input.tasks, from, to);

	const inbox = input.inboxPath ?? null;
	const daily = input.dailyFolder?.replace(/^\/+|\/+$/g, "") || null;
	const loose = (path: string): boolean =>
		path === inbox || (daily !== null && isWithin(path, daily));

	return {
		from,
		to,
		repos: input.repos,
		tickets: lists,
		other: groupOther(completed, input.tasks, claimed, loose),
		blockedTasks: input.tasks
			.filter((task) => !claimed.has(task) && isWaitingTask(task))
			.map((task) => ({ task, text: reviewText(task) })),
		completedCount: completed.length,
	};
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = [
	"Jan", "Feb", "Mar", "Apr", "May", "Jun",
	"Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/** `Mon Dec 14`: reads the same in every locale, with no day/month doubt. */
export function dayLabel(iso: string): string {
	const date = fromISO(iso);
	if (!date) return iso;
	return `${WEEKDAYS[date.getDay()]} ${MONTHS[date.getMonth()]} ${date.getDate()}`;
}

/** `Dec 10 – 17, 2026`, spelling out only what differs between the ends. */
export function rangeLabel(from: string, to: string): string {
	const a = fromISO(from);
	const b = fromISO(to);
	if (!a || !b) return `${from} to ${to}`;
	const day = (d: Date): string => `${MONTHS[d.getMonth()]} ${d.getDate()}`;
	if (a.getFullYear() !== b.getFullYear()) {
		return `${day(a)}, ${a.getFullYear()} – ${day(b)}, ${b.getFullYear()}`;
	}
	const end = a.getMonth() === b.getMonth() ? String(b.getDate()) : day(b);
	return `${day(a)} – ${end}, ${b.getFullYear()}`;
}

const plural = (n: number, one: string, many = `${one}s`): string =>
	`${n} ${n === 1 ? one : many}`;

/** Keep text from another source from being read as HTML, a link or a comment. */
const escapeText = (text: string): string =>
	text
		.replace(/</g, "\\<")
		.replace(/\[\[/g, "\\[\\[")
		.replace(/%%/g, "% %");

/** A fragment as a sentence: capital first letter, one full stop. */
function sentence(text: string): string {
	const trimmed = text.replace(/\s+/g, " ").trim().replace(/[.\s]+$/, "");
	if (!trimmed) return "";
	return `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}.`;
}

/** Lines in the "Done this week" section. */
function doneCount(data: ReviewData): number {
	return (
		data.tickets.finished.length +
		data.other.reduce((n, g) => n + (g.itemised ? g.tasks.length : 1), 0)
	);
}

/** One line of counts, used under the title and in the notice. */
export function reviewHeadline(data: ReviewData): string {
	const t = data.tickets;
	const bits = [`${doneCount(data)} finished`, `${t.active.length} in progress`];
	if (t.queued.length > 0) bits.push(`${t.queued.length} still to do`);
	const blocked = t.waiting.length + data.blockedTasks.length;
	bits.push(blocked > 0 ? `${blocked} blocked or waiting` : "nothing blocked");
	if (t.backlog.length > 0) bits.push(`${t.backlog.length} on hold`);
	return bits.join(" · ");
}

/** Most tasks named from one note, and commits from one repository. */
const MAX_PER_NOTE = 12;
const MAX_COMMITS = 12;

/**
 * The ticket's name in plain words: a title written in its frontmatter, else
 * the name of its note or folder. A title found in a heading is not used,
 * since the first heading of a long note is often about something narrower.
 */
const plainName = (ticket: Ticket): string =>
	(ticket.titled ? ticket.title.trim() : "") || ticket.key;

const ticketName = (ticket: Ticket): string =>
	`**${escapeText(plainName(ticket).replace(/\*/g, ""))}**`;

/** "12 of 31 steps done, 4 this week". Empty for a ticket with no steps. */
function progress(entry: TicketReview): string {
	const total = entry.openBoxes + entry.doneBoxes;
	const week = entry.doneNow.length;
	if (total === 0) return "";
	if (entry.openBoxes === 0) {
		const all = total === 1 ? "the one step" : `all ${total} steps`;
		if (week === total) return `${all} done this week`;
		return week > 0 ? `${all} done, ${week} this week` : `${all} done`;
	}
	if (entry.doneBoxes === 0) return `${plural(total, "step")}, none done yet`;
	const done = `${entry.doneBoxes} of ${total} steps done`;
	return week > 0 ? `${done}, ${week} this week` : done;
}

/** A status worth a manager's time: not empty, not just "open". */
const PLAIN_STATUS = /^(open|new|to[- ]?do|active|in[- ]progress)$/i;

type TicketKind = "finished" | "active" | "queued" | "waiting" | "backlog";

/** One ticket as a bullet: its name, then short sentences. */
function ticketLine(entry: TicketReview, kind: TicketKind, data: ReviewData): string {
	const { ticket, tracker } = entry;
	const status = ticket.status?.trim() ?? "";
	const parts: string[] = [];

	if (kind === "finished") {
		const day = finishedOn(entry, data.from, data.to);
		parts.push(day ? `finished ${dayLabel(day)}` : "finished", progress(entry));
	} else if (kind === "backlog") {
		// A status that only says "backlog" adds nothing here.
		if (status && !BACKLOG_WORDS.test(status)) parts.push(status);
	} else {
		const reason = kind === "waiting" ? (entry.waiting ?? "").trim() : "";
		if (reason) parts.push(reason);

		const head: string[] = [];
		const priority = priorityOf(entry);
		if (priority !== "normal") head.push(`${PRIORITY_LABEL[priority]} priority`);
		if (tracker?.due) {
			const late = tracker.due < data.to ? " (overdue)" : "";
			head.push(`due ${dayLabel(tracker.due)}${late}`);
		}
		parts.push(head.join(", "));

		const steps = progress(entry);
		parts.push(steps && entry.openBoxes === 0 ? `${steps}, not closed yet` : steps);

		const added = tracker?.created ?? ticket.date;
		if (inWindow(added, data.from, data.to)) parts.push("new this week");
		if (status && status !== reason && !PLAIN_STATUS.test(status)) {
			parts.push(`status: ${status}`);
		}
	}

	const text = parts.map(sentence).filter(Boolean).join(" ");
	return text
		? `- ${ticketName(ticket)}: ${escapeText(text)}`
		: `- ${ticketName(ticket)}`;
}

function doneSection(data: ReviewData): string[] {
	const lines: string[] = ["## Done this week", ""];
	if (doneCount(data) === 0) {
		lines.push("Nothing was finished this week.", "");
		return lines;
	}

	for (const entry of data.tickets.finished) {
		lines.push(ticketLine(entry, "finished", data));
	}
	// Checklist notes read like tickets, so they follow them. Loose tasks last.
	for (const group of data.other) {
		if (group.itemised) continue;
		const left = group.open === 0 ? "none left" : `${group.open} left`;
		lines.push(
			`- **${escapeText(group.label)}**: ${plural(group.tasks.length, "step")} done, ${left}.`,
		);
	}
	for (const group of data.other) {
		if (!group.itemised) continue;
		for (const item of group.tasks.slice(0, MAX_PER_NOTE)) {
			lines.push(`- ${escapeText(item.text)}`);
		}
		if (group.tasks.length > MAX_PER_NOTE) {
			lines.push(`- …and ${group.tasks.length - MAX_PER_NOTE} more`);
		}
	}
	lines.push("");
	return lines;
}

function ticketSection(
	heading: string,
	entries: TicketReview[],
	kind: TicketKind,
	data: ReviewData,
	whenEmpty: string | null,
	extra: string[] = [],
): string[] {
	if (entries.length + extra.length === 0) {
		return whenEmpty === null ? [] : [`## ${heading}`, "", whenEmpty, ""];
	}
	return [
		`## ${heading}`,
		"",
		...entries.map((entry) => ticketLine(entry, kind, data)),
		...extra,
		"",
	];
}

/** Commits per repository, without hashes, branches or merges. */
function codeSection(repos: RepoActivity[]): string[] {
	const readable = repos.filter((repo) => !repo.error);
	if (readable.length === 0) return [];

	const lines: string[] = ["## Code", ""];
	for (const repo of readable) {
		const name = `**${escapeText(repo.name)}**`;
		const work = repo.commits.filter((commit) => !commit.merge);
		const merges = repo.commits.length - work.length;
		if (repo.commits.length === 0) {
			lines.push(`- ${name}: no commits this week.`);
			continue;
		}
		const counts = [plural(work.length, "commit")];
		if (merges > 0) counts.push(plural(merges, "merge"));
		lines.push(`- ${name}: ${counts.join(", ")}.`);
		for (const commit of work.slice(0, MAX_COMMITS)) {
			lines.push(`\t- ${dayLabel(commit.date)} · ${escapeText(commit.subject)}`);
		}
		if (work.length > MAX_COMMITS) {
			lines.push(`\t- …and ${work.length - MAX_COMMITS} more`);
		}
	}
	lines.push("");
	return lines;
}

/** Every section a manager reads, without the title or summary. */
export function buildReviewBody(data: ReviewData): string {
	const t = data.tickets;
	return [
		...doneSection(data),
		...ticketSection("In progress", t.active, "active", data, "Nothing else was worked on this week."),
		...ticketSection("Still to do", t.queued, "queued", data, null),
		...ticketSection(
			"Blocked or waiting",
			t.waiting,
			"waiting",
			data,
			"Nothing is blocked.",
			data.blockedTasks.map((item) => `- ${escapeText(item.text)}`),
		),
		...ticketSection("On hold", t.backlog, "backlog", data, null),
		...codeSection(data.repos),
	]
		.join("\n")
		.trim();
}

/**
 * Housekeeping for the note's owner: places where the vault disagrees with
 * itself, and the state of each repository. Not for the people it is sent to.
 */
export function reviewNotes(data: ReviewData): string[] {
	const notes: string[] = [];
	const t = data.tickets;
	for (const entry of [...t.active, ...t.queued, ...t.waiting]) {
		const name = entry.ticket.key;
		if (!entry.tracker) {
			notes.push(`${name}: no line in the task list.`);
		} else if (!trackerOpen(entry)) {
			notes.push(
				`${name}: closed in the task list, but ${plural(entry.openBoxes, "step")} still open.`,
			);
		} else if (entry.openBoxes === 0 && entry.doneBoxes > 0) {
			notes.push(`${name}: every step is ticked, but it is still open in the task list.`);
		}
	}

	if (data.repos.length === 0) {
		notes.push(
			"No code repositories set. Add one under Settings → Home Page Tasks Plus → Weekly review.",
		);
	}
	for (const repo of data.repos) {
		if (repo.error) {
			notes.push(`Could not read ${repo.path}: ${repo.error}`);
			continue;
		}
		const dirty =
			repo.uncommitted > 0
				? `${plural(repo.uncommitted, "file")} with uncommitted changes`
				: "nothing uncommitted";
		notes.push(
			repo.branch
				? `${repo.name}: on ${repo.branch}, ${dirty}.`
				: `${repo.name}: ${dirty}.`,
		);
	}
	return notes.map(escapeText);
}

/**
 * The whole note. `summary` is Claude's text, or null without one.
 *
 * Everything above the `%%` block is written to be sent as it stands. The
 * block is an Obsidian comment: shown while editing, left out of Reading
 * view and PDF export.
 */
export function buildReviewNote(
	data: ReviewData,
	summary: string | null,
): string {
	const lines: string[] = [
		`# Weekly update: ${rangeLabel(data.from, data.to)}`,
		"",
		`**${reviewHeadline(data)}**`,
		"",
	];
	if (summary?.trim()) {
		lines.push("## Summary", "", summary.trim(), "");
	}
	lines.push(buildReviewBody(data), "");
	lines.push(
		"%%",
		"Notes to self. Obsidian leaves this block out of Reading view and PDF export, so send the update from one of those.",
		"",
		`- Written by Home Page Tasks Plus on ${data.to}. Running it again the same day rewrites this note.`,
		...reviewNotes(data).map((note) => `- ${note}`),
		"%%",
		"",
	);
	return lines.join("\n");
}

/** Steps behind the counts, so the summary can say what the work was. */
function promptDetail(data: ReviewData): string[] {
	const t = data.tickets;
	const lines: string[] = [];
	const list = (title: string, items: string[]): void => {
		if (items.length === 0) return;
		lines.push(`  ${title}:`, ...items.slice(0, 8).map((item) => `  - ${item}`));
		if (items.length > 8) lines.push(`  - …and ${items.length - 8} more`);
	};
	for (const entry of [...t.finished, ...t.active, ...t.queued, ...t.waiting]) {
		const done = [...entry.doneNow, ...entry.related].map((item) => item.text);
		const next = entry.nextSteps.map((task) => reviewText(task));
		if (done.length + next.length === 0) continue;
		lines.push(plainName(entry.ticket));
		list("Done this week", done);
		list("Next steps", next);
		lines.push("");
	}
	for (const group of data.other) {
		if (group.itemised) continue;
		lines.push(group.label);
		list("Done this week", group.tasks.map((item) => item.text));
		lines.push("");
	}
	return lines;
}

/** The prompt asking Claude for the summary at the top of the update. */
export function buildReviewPrompt(data: ReviewData): string {
	return [
		"You are writing the summary at the top of a weekly status update. A contract software developer sends it to the managers of the business they work for. The managers are not programmers. They want to know what moved, what comes next, and whether anything needs them.",
		"",
		`Below is the rest of the update, covering ${rangeLabel(data.from, data.to)}, and after it the individual steps behind the counts. Requirements:`,
		"",
		"- Write three short parts, each starting with its label in bold: **This week:**, **Next:** and **Needs attention:**.",
		"- This week: two or three sentences on what was finished or moved forward, ticket by ticket. Say what the work does for the people who use the system.",
		"- Next: what is being worked on next, highest priority and nearest due date first.",
		"- Needs attention: anything blocked or waiting on someone, any overdue item, and any due date in the coming week that still has steps left. If there is none, write \"Nothing is blocked.\"",
		"- Only work under \"Done this week\" is finished. For everything else, steps done are progress: do not call it finished, released, deployed or live.",
		"- Items under \"On hold\" are parked on purpose. Name them in one clause at most, and never call them late or unfinished.",
		"- Plain language. Describe outcomes, not process: leave out file names, commands, server names, branch names, and who carried out each step.",
		"- Use only what is below. Do not invent work, dates, people, causes or ticket names, and do not add praise or padding.",
		"- No heading, no preamble, no sign-off: the update already has a heading.",
		"- 110 words or fewer.",
		"- Do not use any tools and do not read any files. Everything you need is in this prompt.",
		"",
		"--- The update ---",
		"",
		reviewHeadline(data),
		"",
		buildReviewBody(data),
		"",
		"--- The steps behind it. For your understanding only: do not copy them out. ---",
		"",
		...promptDetail(data),
	].join("\n");
}
