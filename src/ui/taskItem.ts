/**
 * Renders one task row.
 *
 * Shared by the date section and the priority board so a task looks and
 * behaves the same wherever it appears. Rows are draggable; the board is
 * what listens for the drop.
 */

import { Menu, Notice, setIcon } from "obsidian";
import { addDays, fullLabel, relativeLabel, todayISO } from "../dates";
import {
	displayText,
	extractLinks,
	noteLabel,
	PRIORITY_EMOJI,
	PRIORITY_LABEL,
	stripTrailingLinks,
} from "../taskFormat";
import { groupIdForPath } from "../groups";
import { effectiveDate } from "../homeData";
import { ticketForLink } from "../ticketLinks";
import {
	BACKLOG_TAG,
	BLOCKED_TAG,
	STAGE_ICON,
	STAGE_LABEL,
	STAGE_ORDER,
	stageOf,
} from "../stage";
import { setDoneIcon } from "./doneIcon";
import { PRIORITY_ORDER, type Priority, type Task } from "../types";
import type { SectionContext } from "../sections/context";
import { groupDragType } from "./taskGroup";

export interface TaskItemOptions {
	/** Show which file the task came from. */
	showSource?: boolean;
	/** Show the priority badge (hidden on the board, where the lane says it). */
	showPriority?: boolean;
	/** Make the row draggable. */
	draggable?: boolean;
}

/** Append a task row to `parent`. */
export function renderTaskItem(
	parent: HTMLElement,
	task: Task,
	ctx: SectionContext,
	options: TaskItemOptions = {},
): HTMLElement {
	const {
		showSource = true,
		showPriority = true,
		draggable = false,
	} = options;

	const row = parent.createDiv({ cls: "hptp-task" });
	row.addClass(`hptp-priority-${task.priority}`);
	row.dataset.taskId = task.id;

	const stage = stageOf(task);
	if (stage === "done") row.addClass("hptp-task-done");
	if (stage === "cancelled") row.addClass("hptp-task-cancelled");
	if (stage === "inProgress") row.addClass("hptp-task-progress");
	if (stage === "blocked") row.addClass("hptp-task-blocked");
	if (stage === "backlog") row.addClass("hptp-task-backlog");

	const date = effectiveDate(task);
	const today = ctx.data.today;
	// A parked task is not late, whatever date it still carries.
	const late =
		date !== null && date < today && stage !== "done" && stage !== "backlog";
	if (late) row.addClass("hptp-task-overdue");

	if (draggable) {
		row.draggable = true;
		row.addEventListener("dragstart", (ev) => {
			row.addClass("hptp-dragging");
			ev.dataTransfer?.setData("text/hptp-task", task.id);
			// Drop targets can read a drag's types but not its data until
			// the drop, so the task's group travels as a type of its own.
			ev.dataTransfer?.setData(
				groupDragType(
					groupIdForPath(ctx.settings.taskGroups, task.path),
				),
				"1",
			);
			ev.dataTransfer?.setData("text/plain", task.description);
			if (ev.dataTransfer) ev.dataTransfer.effectAllowed = "move";
		});
		row.addEventListener("dragend", () => row.removeClass("hptp-dragging"));
	}

	// Checkbox.
	const checkbox = row.createEl("input", {
		type: "checkbox",
		cls: "hptp-task-checkbox",
	});
	checkbox.checked = task.status === "done";
	checkbox.setAttribute(
		"aria-label",
		task.status === "done" ? "Mark as not done" : "Mark as done",
	);
	checkbox.addEventListener("click", async (ev) => {
		ev.stopPropagation();
		checkbox.disabled = true;
		await ctx.toggleTask(task);
	});

	// Body: text plus the metadata chips underneath.
	const body = row.createDiv({ cls: "hptp-task-body" });

	const textEl = body.createDiv({ cls: "hptp-task-text" });
	// Trailing links get chips of their own below, so they are not repeated.
	const text = displayText(stripTrailingLinks(task.description));
	textEl.setText(text || "(empty task)");
	textEl.setAttribute("title", "Click to open · double-click to edit");

	textEl.addEventListener("click", (ev) => {
		ev.stopPropagation();
		void ctx.openPath(task.path, task.line);
	});
	textEl.addEventListener("dblclick", (ev) => {
		ev.preventDefault();
		ev.stopPropagation();
		void ctx.editTask(task);
	});

	const meta = body.createDiv({ cls: "hptp-task-meta" });

	// Status first: the one chip every row has, and the place to change it.
	const stageChip = meta.createSpan({
		cls: `hptp-chip hptp-chip-stage hptp-stage-${stage}`,
	});
	setIcon(stageChip.createSpan({ cls: "hptp-chip-icon" }), STAGE_ICON[stage]);
	stageChip.createSpan({ text: STAGE_LABEL[stage] });
	stageChip.setAttribute("title", "Click to change status");
	stageChip.setAttribute(
		"aria-label",
		`Status: ${STAGE_LABEL[stage]}. Click to change.`,
	);
	stageChip.addEventListener("click", (ev) => {
		ev.stopPropagation();
		showStageMenu(ev, task, ctx);
	});

	if (showPriority && task.priority !== "normal") {
		const badge = meta.createSpan({
			cls: `hptp-chip hptp-chip-priority hptp-chip-${task.priority}`,
		});
		badge.setText(
			`${PRIORITY_EMOJI[task.priority]} ${PRIORITY_LABEL[task.priority]}`,
		);
		badge.setAttribute("title", "Click to change priority");
		badge.addEventListener("click", (ev) => {
			ev.stopPropagation();
			showPriorityMenu(ev, task, ctx);
		});
	}

	if (date) {
		const chip = meta.createSpan({ cls: "hptp-chip hptp-chip-date" });
		if (late) {
			chip.addClass("hptp-chip-overdue");
		} else if (date === today) {
			chip.addClass("hptp-chip-today");
		}
		setIcon(chip.createSpan({ cls: "hptp-chip-icon" }), "calendar");
		chip.createSpan({ text: relativeLabel(date, today) });
		chip.setAttribute(
			"title",
			`${task.due ? "Due" : task.scheduled ? "Scheduled" : "Starts"} ${fullLabel(date)} · click to change`,
		);
		chip.addEventListener("click", (ev) => {
			ev.stopPropagation();
			showDateMenu(ev, task, ctx);
		});
	} else {
		const chip = meta.createSpan({
			cls: "hptp-chip hptp-chip-date hptp-chip-nodate",
		});
		setIcon(chip.createSpan({ cls: "hptp-chip-icon" }), "calendar-plus");
		chip.createSpan({ text: "No date" });
		chip.setAttribute("title", "Click to set a due date");
		chip.addEventListener("click", (ev) => {
			ev.stopPropagation();
			showDateMenu(ev, task, ctx);
		});
	}

	if (task.ticket) {
		const chip = meta.createSpan({
			cls: "hptp-chip hptp-chip-ticket",
			text: task.ticket,
		});
		chip.setAttribute("title", `Open ticket ${task.ticket}`);
		chip.addEventListener("click", (ev) => {
			ev.stopPropagation();
			const ticket = ctx.data.tickets.find(
				(t) => t.key.toLowerCase() === task.ticket?.toLowerCase(),
			);
			if (ticket) void ctx.openPath(ticket.notePath);
			else new Notice(`No note found for ${task.ticket}.`);
		});
	}

	for (const link of extractLinks(task.description)) {
		// The ticket chip already covers a link to the ticket's own note.
		if (
			link.kind === "note" &&
			task.ticket &&
			noteLabel(link.target).toLowerCase() === task.ticket.toLowerCase()
		) {
			continue;
		}
		const chip = meta.createSpan({ cls: "hptp-chip hptp-chip-link" });
		const chipIcon = chip.createSpan({ cls: "hptp-chip-icon" });
		// A finished task's link to its ticket shows a green check.
		const closes =
			task.status === "done"
				? ticketForLink(ctx.data.tickets, link)
				: null;
		if (closes) {
			chip.addClass("hptp-chip-ticket-done");
			setDoneIcon(chipIcon);
		} else {
			setIcon(chipIcon, link.kind === "url" ? "external-link" : "link");
		}
		chip.createSpan({ text: link.label });
		chip.setAttribute(
			"title",
			closes
				? `Completed · open ${closes.key}`
				: link.kind === "url"
					? link.target
					: `Open ${link.target}`,
		);
		chip.addEventListener("click", (ev) => {
			ev.stopPropagation();
			if (link.kind === "url") {
				window.open(link.target, "_blank");
			} else {
				void ctx.app.workspace.openLinkText(
					link.target,
					task.path,
					ev.ctrlKey || ev.metaKey,
				);
			}
		});
	}

	for (const tag of task.tags) {
		if (tag.toLowerCase().startsWith("ticket/")) continue;
		// The status chip already says blocked or backlog.
		if (BLOCKED_TAG.test(tag) || BACKLOG_TAG.test(tag)) continue;
		meta.createSpan({ cls: "hptp-chip hptp-chip-tag", text: `#${tag}` });
	}

	if (showSource) {
		const source = meta.createSpan({
			cls: "hptp-chip hptp-chip-source",
			text: sourceLabel(task.path),
		});
		source.setAttribute("title", task.path);
		source.addEventListener("click", (ev) => {
			ev.stopPropagation();
			void ctx.openPath(task.path, task.line);
		});
	}

	// Overflow menu.
	const more = row.createDiv({ cls: "hptp-task-more" });
	setIcon(more, "more-vertical");
	more.setAttribute("aria-label", "Task options");
	more.addEventListener("click", (ev) => {
		ev.stopPropagation();
		showTaskMenu(ev, task, ctx);
	});

	row.addEventListener("contextmenu", (ev) => {
		ev.preventDefault();
		showTaskMenu(ev, task, ctx);
	});

	return row;
}

/** Short, readable label for a task's source file. */
export function sourceLabel(path: string): string {
	const parts = path.split("/");
	const file = parts[parts.length - 1].replace(/\.md$/, "");
	if (parts.length === 1) return file;
	return `${parts[parts.length - 2]}/${file}`;
}

/** The stages as menu items, the current one ticked. */
function addStageItems(menu: Menu, task: Task, ctx: SectionContext): void {
	const current = stageOf(task);
	for (const stage of STAGE_ORDER) {
		menu.addItem((item) =>
			item
				.setTitle(STAGE_LABEL[stage])
				.setIcon(STAGE_ICON[stage])
				.setChecked(stage === current)
				.onClick(() => {
					if (stage !== current) void ctx.setStage(task, stage);
				}),
		);
	}
}

function showStageMenu(ev: MouseEvent, task: Task, ctx: SectionContext): void {
	const menu = new Menu();
	addStageItems(menu, task, ctx);
	menu.showAtMouseEvent(ev);
}

function showPriorityMenu(
	ev: MouseEvent,
	task: Task,
	ctx: SectionContext,
): void {
	const menu = new Menu();
	for (const priority of PRIORITY_ORDER) {
		menu.addItem((item) => {
			item
				.setTitle(
					`${PRIORITY_EMOJI[priority] || "➖"} ${PRIORITY_LABEL[priority]}`,
				)
				.setChecked(task.priority === priority)
				.onClick(() => void ctx.setPriority(task, priority));
		});
	}
	menu.showAtMouseEvent(ev);
}

function showDateMenu(ev: MouseEvent, task: Task, ctx: SectionContext): void {
	const today = todayISO();
	const menu = new Menu();

	const options: { label: string; value: string | null }[] = [
		{ label: "Today", value: today },
		{ label: "Tomorrow", value: addDays(today, 1) },
		{ label: "In 3 days", value: addDays(today, 3) },
		{ label: "Next week", value: addDays(today, 7) },
		{ label: "In two weeks", value: addDays(today, 14) },
	];

	for (const option of options) {
		menu.addItem((item) =>
			item
				.setTitle(option.label)
				.setChecked(task.due === option.value)
				.onClick(() => void ctx.setDue(task, option.value)),
		);
	}

	menu.addSeparator();
	menu.addItem((item) =>
		item
			.setTitle("Clear due date")
			.setIcon("x")
			.setDisabled(!task.due)
			.onClick(() => void ctx.setDue(task, null)),
	);

	menu.showAtMouseEvent(ev);
}

function showTaskMenu(ev: MouseEvent, task: Task, ctx: SectionContext): void {
	const menu = new Menu();

	addStageItems(menu, task, ctx);

	menu.addSeparator();

	menu.addItem((item) =>
		item
			.setTitle("Edit task…")
			.setIcon("pencil")
			.onClick(() => void ctx.editTask(task)),
	);

	menu.addItem((item) => {
		item.setTitle("Priority").setIcon("flag");
		const sub = (
			item as unknown as { setSubmenu: () => Menu }
		).setSubmenu?.();
		if (sub) {
			for (const priority of PRIORITY_ORDER) {
				sub.addItem((subItem) =>
					subItem
						.setTitle(
							`${PRIORITY_EMOJI[priority] || "➖"} ${PRIORITY_LABEL[priority]}`,
						)
						.setChecked(task.priority === priority)
						.onClick(() => void ctx.setPriority(task, priority)),
				);
			}
		} else {
			// Older Obsidian builds have no submenus: fall back to a cycle.
			item.onClick(() => {
				const next =
					PRIORITY_ORDER[
						(PRIORITY_ORDER.indexOf(task.priority) + 1) %
							PRIORITY_ORDER.length
					];
				void ctx.setPriority(task, next);
			});
		}
	});

	menu.addSeparator();

	menu.addItem((item) =>
		item
			.setTitle("Open in current tab")
			.setIcon("file-text")
			.onClick(() => void ctx.openPath(task.path, task.line)),
	);

	menu.addItem((item) =>
		item
			.setTitle("Open in new tab")
			.setIcon("external-link")
			.onClick(() => void ctx.openPath(task.path, task.line, true)),
	);

	menu.addSeparator();

	menu.addItem((item) =>
		item
			.setTitle("Delete task")
			.setIcon("trash-2")
			.onClick(() => void ctx.removeTask(task)),
	);

	menu.showAtMouseEvent(ev);
}
