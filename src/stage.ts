/**
 * A task's stage: where it stands on the way from backlog to complete.
 *
 * The stage lives in the task's own line, in forms the Tasks plugin and plain
 * markdown already understand, so it reads the same in any editor:
 *
 *   - [ ] Write the report              to do
 *   - [/] Write the report              in progress
 *   - [ ] Write the report #blocked     blocked
 *   - [ ] Write the report #backlog     backlog
 *   - [x] Write the report ✅ 2026-12-18 complete
 *   - [-] Write the report ❌ 2026-12-18 cancelled
 *
 * Everything here is pure, so it can be tested without Obsidian.
 */

import { extractTags, splitTrailingLinks } from "./taskFormat";
import type { Task, TaskStatus } from "./types";

export type TaskStage =
	| "backlog"
	| "todo"
	| "inProgress"
	| "blocked"
	| "done"
	| "cancelled";

/** The order the stages are offered in: the way work flows. */
export const STAGE_ORDER: TaskStage[] = [
	"backlog",
	"todo",
	"inProgress",
	"blocked",
	"done",
	"cancelled",
];

export const STAGE_LABEL: Record<TaskStage, string> = {
	backlog: "Backlog",
	todo: "To do",
	inProgress: "In progress",
	blocked: "Blocked",
	done: "Complete",
	cancelled: "Cancelled",
};

export const STAGE_ICON: Record<TaskStage, string> = {
	backlog: "archive",
	todo: "circle",
	inProgress: "loader",
	blocked: "hand",
	done: "check",
	cancelled: "ban",
};

/** Tags that say an open task is blocked or waiting on someone. */
export const BLOCKED_TAG = /^(blocked|blocker|waiting)([-_/].+)?$/i;

/** Tags that say an open task is parked on purpose. */
export const BACKLOG_TAG = /^(backlog|parked|someday)([-_/].+)?$/i;

const isStageTag = (tag: string): boolean =>
	BLOCKED_TAG.test(tag) || BACKLOG_TAG.test(tag);

/**
 * The stage a task is in. The checkbox wins: a done or cancelled task is
 * that, whatever tags it still carries. Blocked wins over backlog.
 */
export function stageOf(task: Pick<Task, "status" | "tags">): TaskStage {
	if (task.status === "done") return "done";
	if (task.status === "cancelled") return "cancelled";
	if (task.tags.some((tag) => BLOCKED_TAG.test(tag))) return "blocked";
	if (task.tags.some((tag) => BACKLOG_TAG.test(tag))) return "backlog";
	return task.status === "inProgress" ? "inProgress" : "todo";
}

/** The checkbox each stage is written with. */
function statusFor(stage: TaskStage): TaskStatus {
	if (stage === "done" || stage === "cancelled" || stage === "inProgress") {
		return stage;
	}
	return "todo";
}

/** A description without its stage tags, the rest left as written. */
function withoutStageTags(description: string): string {
	return description
		.replace(/(^|\s+)#([A-Za-z0-9_\-/]+)/g, (whole, _lead, tag: string) =>
			isStageTag(tag) ? "" : whole,
		)
		.replace(/^\s+/, "");
}

/**
 * Move a task to a stage: set its checkbox, add or remove the stage tag, and
 * stamp or clear the done and cancelled dates. Nothing else on the line
 * changes. A task already in that stage comes back untouched, so a hand-typed
 * `#waiting` is not rewritten as `#blocked`.
 *
 * The tag goes after the text and before any links that end the line, since
 * those links are shown as chips only while they stay last.
 */
export function withStage(task: Task, stage: TaskStage, today: string): Task {
	if (stageOf(task) === stage) return task;

	let description = withoutStageTags(task.description);
	if (stage === "blocked" || stage === "backlog") {
		const { text, links } = splitTrailingLinks(description);
		description = [text.trim(), `#${stage}`, links]
			.filter((part) => part.length > 0)
			.join(" ");
	}

	const status = statusFor(stage);
	return {
		...task,
		status,
		description,
		tags: extractTags(description),
		done: status === "done" ? (task.done ?? today) : null,
		cancelled: status === "cancelled" ? (task.cancelled ?? today) : null,
	};
}
