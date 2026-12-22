/** "Active tickets": one card per ticket, with its open task count. */

import { Notice, setIcon } from "obsidian";
import { renderCard, renderEmpty } from "../ui/card";
import { renderTaskItem } from "../ui/taskItem";
import { setDoneIcon } from "../ui/doneIcon";
import { fullLabel, relativeLabel } from "../dates";
import { PRIORITY_EMOJI, PRIORITY_LABEL } from "../taskFormat";
import { isClosed } from "../homeData";
import type { SectionContext } from "./context";
import { completionDate, isTicketDone } from "../ticketLinks";
import { BACKLOG_WORDS } from "../ticketStore";
import type { Ticket } from "../types";
import { cardTime, ticketTags, weekLine } from "../timeLog";
import { timerOn } from "../hobozoho";

export function renderTickets(parent: HTMLElement, ctx: SectionContext): void {
	const tickets = ctx.data.tickets;
	const hasOpen = (t: Ticket): boolean =>
		t.tasks.some((task) => !isClosed(task));

	// Three piles: being worked on, nothing left to do, and parked on purpose.
	const withOpen = tickets.filter((t) => !t.backlog && hasOpen(t));
	const quiet = tickets.filter((t) => !t.backlog && !hasOpen(t));
	const parked = tickets.filter((t) => t.backlog);

	const card = renderCard(parent, ctx, {
		title: "Active tickets",
		icon: "ticket",
		key: "section:tickets",
		badge: `${withOpen.length}/${tickets.length}`,
		actions: [
			{
				icon: "folder-plus",
				label: "New ticket",
				onClick: () => void ctx.plugin.promptNewTicket(),
			},
			{
				icon: "folder-open",
				label: "Open the ticket folder",
				onClick: () => void ctx.plugin.revealTicketFolder(),
			},
		],
	});

	if (card.collapsed) return;

	if (tickets.length === 0) {
		renderEmpty(
			card.body,
			`No tickets found in "${ctx.settings.ticketFolder}". Both "${ctx.settings.ticketFolder}/KEY.md" and "${ctx.settings.ticketFolder}/KEY/KEY.md" are detected.`,
		);
		return;
	}

	const list = card.body.createDiv({ cls: "hptp-ticket-grid" });
	for (const ticket of withOpen) renderTicketCard(list, ctx, ticket);

	// The other two piles are each available behind a toggle.
	renderHiddenGroup(card.body, list, ctx, {
		key: "group:tickets:quiet",
		tickets: quiet,
		show: `Show ${quiet.length} ticket${quiet.length === 1 ? "" : "s"} with no open tasks`,
		hide: "Hide tickets with no open tasks",
	});
	renderHiddenGroup(card.body, list, ctx, {
		key: "group:tickets:backlog",
		tickets: parked,
		show: `Show ${parked.length} in the backlog`,
		hide: "Hide the backlog",
	});

	// The week's time, how much of it has no ticket yet, and what to bill.
	const hobo = ctx.data.hobo;
	const week = ctx.data.time ? weekLine(ctx.data.time, hobo?.unbilled) : "";
	if (week) card.body.createDiv({ cls: "hptp-time-note", text: week });
	if (hobo?.problem) {
		card.body.createDiv({ cls: "hptp-time-note", text: hobo.problem });
	}
}

/**
 * The time logged against a ticket in HoboZoho, with the tag that counts toward
 * it. Clicking copies the tag, ready to paste into a time entry's notes.
 */
function renderTimeChip(
	meta: HTMLElement,
	ctx: SectionContext,
	ticket: Ticket,
): void {
	const label = cardTime(ticket, ctx.settings.showTimeLeft);
	if (!label) return;

	const tag = `#${ticketTags(ticket)[0]}`;
	const chip = meta.createSpan({ cls: "hptp-chip hptp-chip-time" });
	setIcon(chip.createSpan({ cls: "hptp-chip-icon" }), "clock");
	chip.createSpan({ text: label });
	chip.setAttribute(
		"title",
		`Time logged in HoboZoho. Pick the ticket there, or put ${tag} in the notes, to count it here. Click to copy the tag.`,
	);
	chip.addEventListener("click", (ev) => {
		ev.stopPropagation();
		void navigator.clipboard
			.writeText(tag)
			.then(() => new Notice(`Copied ${tag}`));
	});
}

/** A pile of tickets that stays out of the way until its toggle is pressed. */
function renderHiddenGroup(
	body: HTMLElement,
	list: HTMLElement,
	ctx: SectionContext,
	group: { key: string; tickets: Ticket[]; show: string; hide: string },
): void {
	if (group.tickets.length === 0) return;

	const expanded = ctx.isExpanded(group.key);
	if (expanded) {
		for (const ticket of group.tickets) renderTicketCard(list, ctx, ticket);
	}

	const more = body.createEl("button", {
		cls: "hptp-show-more",
		text: expanded ? group.hide : group.show,
	});
	more.addEventListener("click", () => {
		ctx.setExpanded(group.key, !expanded);
		ctx.redraw();
	});
}

function renderTicketCard(
	parent: HTMLElement,
	ctx: SectionContext,
	ticket: Ticket,
): void {
	const open = ticket.tasks.filter((t) => !isClosed(t));
	const done = ticket.tasks.length - open.length;

	const el = parent.createDiv({ cls: "hptp-ticket" });
	if (open.length === 0) el.addClass("hptp-ticket-quiet");
	if (ticket.backlog) el.addClass("hptp-ticket-parked");
	if (ticket.priority) el.addClass(`hptp-priority-${ticket.priority}`);

	const header = el.createDiv({ cls: "hptp-ticket-header" });

	const keyEl = header.createDiv({ cls: "hptp-ticket-key" });
	const iconEl = keyEl.createSpan({ cls: "hptp-ticket-icon" });
	keyEl.createSpan({ text: ticket.key });

	// Ticking the ticket's task, here or in the note, turns its icon into a
	// green check. Steps still open in the ticket are said in the tooltip.
	if (isTicketDone(ticket)) {
		el.addClass("hptp-ticket-done");
		setDoneIcon(iconEl);
		const day = ticket.tracker ? completionDate(ticket.tracker) : null;
		const when = day ? `Task completed ${fullLabel(day)}` : "Task completed";
		const left =
			open.length > 0
				? `, ${open.length} step${open.length === 1 ? "" : "s"} still open`
				: "";
		keyEl.setAttribute("title", `${when}${left} · open ${ticket.notePath}`);
	} else {
		setIcon(iconEl, ticket.folderPath ? "folder" : "file-text");
		keyEl.setAttribute("title", `Open ${ticket.notePath}`);
	}
	keyEl.addEventListener("click", () => void ctx.openPath(ticket.notePath));

	const actions = header.createDiv({ cls: "hptp-ticket-actions" });

	const parkLabel = ticket.backlog
		? `Take ${ticket.key} out of the backlog`
		: `Move ${ticket.key} to the backlog`;
	const parkButton = actions.createEl("button", {
		cls: "hptp-icon-button",
		attr: { "aria-label": parkLabel, title: parkLabel },
	});
	setIcon(parkButton, ticket.backlog ? "archive-restore" : "archive");
	parkButton.addEventListener("click", (ev) => {
		ev.stopPropagation();
		void ctx.plugin.setTicketBacklog(ticket, !ticket.backlog);
	});

	const addButton = actions.createEl("button", {
		cls: "hptp-icon-button",
		attr: {
			"aria-label": `Add a task to ${ticket.key}`,
			title: `Add a task to ${ticket.key}`,
		},
	});
	setIcon(addButton, "plus");
	addButton.addEventListener("click", (ev) => {
		ev.stopPropagation();
		void ctx.addTask({ ticket });
	});

	// Last, so it stays in the corner: the others only show on hover.
	if (ctx.data.hobo) {
		const running = timerOn(ctx.data.hobo.timer, ticket);
		const label = running ? "Stop the timer" : `Start a timer on ${ticket.key}`;
		const button = actions.createEl("button", {
			cls: `hptp-icon-button hptp-timer-button${running ? " hptp-timer-on" : ""}`,
			attr: { "aria-label": label, title: label },
		});
		setIcon(button, running ? "square" : "play");
		button.addEventListener("click", (ev) => {
			ev.stopPropagation();
			if (running) ctx.plugin.stopTimer();
			else void ctx.plugin.startTimer(ticket);
		});
	}

	if (ticket.title && ticket.title !== ticket.key) {
		el.createDiv({ cls: "hptp-ticket-title", text: ticket.title });
	}

	const meta = el.createDiv({ cls: "hptp-ticket-meta" });

	if (ticket.backlog) {
		meta.createSpan({
			cls: "hptp-chip hptp-chip-status hptp-status-backlog",
			text: "Backlog",
		});
	}
	// A status that only says "backlog" would repeat the chip above.
	if (ticket.status && !(ticket.backlog && BACKLOG_WORDS.test(ticket.status))) {
		meta.createSpan({
			cls: `hptp-chip hptp-chip-status hptp-status-${slug(ticket.status)}`,
			text: ticket.status,
		});
	}
	if (ticket.priority) {
		meta.createSpan({
			cls: `hptp-chip hptp-chip-priority hptp-chip-${ticket.priority}`,
			text: `${PRIORITY_EMOJI[ticket.priority]} ${PRIORITY_LABEL[ticket.priority]}`.trim(),
		});
	}
	if (ticket.date) {
		meta.createSpan({
			cls: "hptp-chip hptp-chip-date",
			text: relativeLabel(ticket.date, ctx.data.today),
		});
	}

	const counts = meta.createSpan({ cls: "hptp-chip hptp-chip-count" });
	counts.setText(
		open.length > 0
			? `${open.length} open${done > 0 ? ` · ${done} done` : ""}`
			: ticket.tasks.length > 0
				? `all ${ticket.tasks.length} done`
				: "no tasks",
	);
	renderTimeChip(meta, ctx, ticket);

	if (open.length === 0) return;

	const key = `group:ticket:${ticket.key}`;
	const expanded = ctx.isExpanded(key);
	const limit = 4;
	const shown = expanded ? open : open.slice(0, limit);

	const list = el.createDiv({ cls: "hptp-task-list hptp-ticket-tasks" });
	for (const task of shown) {
		renderTaskItem(list, task, ctx, {
			draggable: true,
			showSource: false,
		});
	}

	if (open.length > limit) {
		const more = el.createEl("button", {
			cls: "hptp-show-more",
			text: expanded ? "Show fewer" : `Show all ${open.length}`,
		});
		more.addEventListener("click", () => {
			ctx.setExpanded(key, !expanded);
			ctx.redraw();
		});
	}
}

/** CSS-safe slug for a status value. */
function slug(value: string): string {
	return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}
