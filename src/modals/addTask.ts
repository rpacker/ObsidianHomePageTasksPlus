/** The add-task and edit-task dialogs, which share one form. */

import {
	AbstractInputSuggest,
	App,
	Modal,
	Notice,
	Setting,
	TFile,
} from "obsidian";
import { addDays, todayISO } from "../dates";
import {
	extractLinks,
	PRIORITY_LABEL,
	splitTrailingLinks,
	urlLinkMarkup,
} from "../taskFormat";
import { parseEntry } from "../quickParse";
import { STAGE_LABEL, STAGE_ORDER, stageOf, type TaskStage } from "../stage";
import type { TaskEdit } from "../taskStore";
import {
	PRIORITY_ORDER,
	type Priority,
	type Task,
	type Ticket,
} from "../types";

export interface AddTaskResult {
	/** Task text, with any link already appended. */
	description: string;
	priority: Priority;
	due: string | null;
	scheduled: string | null;
	targetPath: string;
}

export interface AddTaskOptions {
	/** Path of the inbox file, offered as the default target. */
	inboxPath: string;
	/** Path of today's daily note (may not exist yet). */
	dailyNotePath: string;
	/** Tickets offered as targets. */
	tickets: Ticket[];
	/** Pre-selected target path, e.g. when adding from a ticket card. */
	initialTarget?: string;
	/** Pre-filled description. */
	initialDescription?: string;
	/** Pre-selected due date. */
	initialDue?: string | null;
	/** Pre-selected priority. */
	initialPriority?: Priority;
}


/** Looks like a web address rather than a note name. */
function isUrl(text: string): boolean {
	return /^[a-z][a-z0-9+.-]*:\/\//i.test(text) || /^www\./i.test(text);
}

/**
 * The friendliest way to show existing link markup in the link box: a bare
 * note name or URL when it is a single plain link, otherwise the markup.
 */
function editableLink(markup: string): string {
	const links = extractLinks(markup);
	if (links.length !== 1 || markup.includes("|")) return markup;
	return links[0].target;
}

/** Suggests vault notes as you type in the link box. */
class NoteSuggest extends AbstractInputSuggest<TFile> {
	limit = 20;
	/** Whether the list is showing, so Enter can pick rather than submit. */
	isOpen = false;

	constructor(app: App, private inputEl: HTMLInputElement) {
		super(app, inputEl);
	}

	open(): void {
		super.open();
		this.isOpen = true;
	}

	close(): void {
		super.close();
		this.isOpen = false;
	}

	protected getSuggestions(query: string): TFile[] {
		const q = query.trim().toLowerCase();
		if (!q || isUrl(q)) return [];
		return this.app.vault
			.getMarkdownFiles()
			.filter((f) => f.path.toLowerCase().includes(q))
			.sort((a, b) => {
				// Name matches first, then shorter paths.
				const an = a.basename.toLowerCase().includes(q) ? 0 : 1;
				const bn = b.basename.toLowerCase().includes(q) ? 0 : 1;
				return an - bn || a.path.length - b.path.length;
			})
			.slice(0, this.limit);
	}

	renderSuggestion(file: TFile, el: HTMLElement): void {
		el.createDiv({ text: file.basename });
		el.createDiv({ text: file.path, cls: "hptp-suggest-path" });
	}

	selectSuggestion(file: TFile): void {
		this.setValue(file.path.replace(/\.md$/, ""));
		this.inputEl.dispatchEvent(new Event("input"));
		this.close();
	}
}

/** Fields common to adding and editing. */
interface FormFields {
	description: string;
	priority: Priority;
	due: string | null;
	scheduled: string | null;
}

/** The shared form. Subclasses add their own fields and handle the save. */
abstract class TaskFormModal extends Modal {
	protected description = "";
	protected priority: Priority = "normal";
	protected due: string | null = null;
	protected scheduled: string | null = null;
	protected linkText = "";
	/** Link box value the form opened with, and the markup behind it. */
	protected initialLinkText = "";
	protected initialLinkMarkup = "";
	private textInput!: HTMLInputElement;
	private submitted = false;

	protected abstract heading: string;
	protected abstract submitText: string;
	/** Whether `!1` / `@fri` shorthand in the text is applied. */
	protected abstract shorthand: boolean;

	/** The file links are resolved from: where the task lives or will live. */
	protected abstract sourcePath(): string;
	protected abstract save(fields: FormFields): void | Promise<void>;

	/** Extra fields shown after the link box. */
	protected renderLeadFields(_el: HTMLElement): void {}
	/** Extra fields shown after the dates. */
	protected renderTailFields(_el: HTMLElement): void {}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("hptp-add-task-modal");
		contentEl.createEl("h2", { text: this.heading });
		this.renderIntro(contentEl);

		this.renderTextField(contentEl);
		this.renderLinkField(contentEl);
		this.renderLeadFields(contentEl);

		new Setting(contentEl).setName("Priority").addDropdown((d) => {
			for (const p of PRIORITY_ORDER) d.addOption(p, PRIORITY_LABEL[p]);
			d.setValue(this.priority).onChange((v) => {
				this.priority = v as Priority;
			});
		});

		const dueInput = this.dateField(contentEl, "Due date", null, this.due, (v) => {
			this.due = v;
		});
		this.renderQuickDates(contentEl, dueInput);

		this.dateField(
			contentEl,
			"Scheduled",
			"Optional — when you plan to work on it.",
			this.scheduled,
			(v) => {
				this.scheduled = v;
			},
		);

		this.renderTailFields(contentEl);

		new Setting(contentEl)
			.addButton((b) =>
				b
					.setButtonText(this.submitText)
					.setCta()
					.onClick(() => void this.submit()),
			)
			.addButton((b) =>
				b.setButtonText("Cancel").onClick(() => this.close()),
			);

		window.setTimeout(() => this.textInput.focus(), 0);
	}

	onClose(): void {
		this.contentEl.empty();
	}

	/** Optional line under the heading. */
	protected renderIntro(_el: HTMLElement): void {}

	/** A labelled date picker. Returns the input for quick-date buttons. */
	protected dateField(
		el: HTMLElement,
		name: string,
		desc: string | null,
		value: string | null,
		onChange: (value: string | null) => void,
	): HTMLInputElement {
		const setting = new Setting(el).setName(name);
		if (desc) setting.setDesc(desc);
		const input = setting.controlEl.createEl("input", {
			type: "date",
			cls: "hptp-date-input",
		});
		input.value = value ?? "";
		input.addEventListener("change", () => onChange(input.value || null));
		return input;
	}

	/** Enter in a text box saves the form. */
	protected submitOnEnter(input: HTMLInputElement, skip?: () => boolean): void {
		input.addEventListener("keydown", (ev) => {
			if (ev.key === "Enter" && !skip?.()) {
				ev.preventDefault();
				void this.submit();
			}
		});
	}

	private renderTextField(el: HTMLElement): void {
		const setting = new Setting(el).setName("Task");
		if (this.shorthand) {
			setting.setDesc(
				"Shorthand works here too: !1–!5 for priority, @today or @fri for a due date.",
			);
		}

		const input = setting.controlEl.createEl("input", {
			type: "text",
			cls: "hptp-add-task-input",
			attr: { placeholder: "What needs doing?" },
		});
		input.value = this.description;
		this.textInput = input;
		this.submitOnEnter(input);
		if (!this.shorthand) return;

		const hint = el.createDiv({ cls: "hptp-add-task-hint" });
		const refreshHint = () => {
			const parsed = parseEntry(input.value);
			const bits: string[] = [];
			if (parsed.priority) {
				bits.push(`priority ${PRIORITY_LABEL[parsed.priority]}`);
			}
			if (parsed.due) bits.push(`due ${parsed.due}`);
			hint.setText(bits.length ? `Shorthand: ${bits.join(" · ")}` : "");
		};
		input.addEventListener("input", refreshHint);
		refreshHint();
	}

	private renderLinkField(el: HTMLElement): void {
		const setting = new Setting(el)
			.setName("Link")
			.setDesc("Optional — a related note, or a URL for an outside ticket.");
		const input = setting.controlEl.createEl("input", {
			type: "text",
			cls: "hptp-add-task-input",
			attr: { placeholder: "Note name or https://…" },
		});
		input.value = this.linkText;
		input.addEventListener("input", () => {
			this.linkText = input.value;
		});
		const suggest = new NoteSuggest(this.app, input);
		// Enter picks a suggestion while the list is open; saves otherwise.
		this.submitOnEnter(input, () => suggest.isOpen);
	}

	private renderQuickDates(el: HTMLElement, dueInput: HTMLInputElement): void {
		const quick = el.createDiv({ cls: "hptp-quick-dates" });
		const today = todayISO();
		const options: { label: string; value: string | null }[] = [
			{ label: "Today", value: today },
			{ label: "Tomorrow", value: addDays(today, 1) },
			{ label: "In 3 days", value: addDays(today, 3) },
			{ label: "Next week", value: addDays(today, 7) },
			{ label: "None", value: null },
		];
		for (const option of options) {
			const button = quick.createEl("button", {
				text: option.label,
				cls: "hptp-chip-button",
			});
			button.addEventListener("click", (ev) => {
				ev.preventDefault();
				this.due = option.value;
				dueInput.value = option.value ?? "";
			});
		}
	}

	private async submit(): Promise<void> {
		if (this.submitted) return;

		let text = this.textInput.value;
		let priority = this.priority;
		let due = this.due;
		if (this.shorthand) {
			const parsed = parseEntry(text);
			text = parsed.description;
			priority = parsed.priority ?? priority;
			due = parsed.due ?? due;
		}
		text = text.trim();
		if (!text) {
			new Notice("Give the task some text first.");
			return;
		}

		const link = this.linkMarkup();
		this.submitted = true;
		this.close();
		await this.save({
			description: link ? `${text} ${link}` : text,
			priority,
			due,
			scheduled: this.scheduled,
		});
	}

	/** Turn the link box into markdown: a wiki link or a web link. */
	private linkMarkup(): string | null {
		let text = this.linkText.trim();
		if (!text) return null;

		// Untouched since the form opened: keep the original markup exactly.
		if (text === this.initialLinkText.trim() && this.initialLinkMarkup) {
			return this.initialLinkMarkup;
		}

		if (isUrl(text)) {
			return urlLinkMarkup(/^www\./i.test(text) ? `https://${text}` : text);
		}

		// Already markdown, like `[label](url)` or several links: keep it.
		if (/^\[[^[]/.test(text) || extractLinks(text).length > 1) return text;

		// Accept a pasted `[[Note]]` as well as a bare name.
		text = text.replace(/^\[\[/, "").replace(/\]\]$/, "").trim();
		if (!text) return null;

		const { vault, metadataCache } = this.app;
		const source = this.sourcePath();
		const byPath =
			vault.getAbstractFileByPath(text) ??
			vault.getAbstractFileByPath(`${text}.md`);
		const file =
			byPath instanceof TFile
				? byPath
				: metadataCache.getFirstLinkpathDest(text, source);

		// An unknown name still makes a link, as typing `[[x]]` would.
		const linktext = file
			? metadataCache.fileToLinktext(file, source, true)
			: text;
		return `[[${linktext}]]`;
	}
}

/** Add a new task. */
export class AddTaskModal extends TaskFormModal {
	protected heading = "Add task";
	protected submitText = "Add task";
	protected shorthand = true;
	private targetPath: string;

	constructor(
		app: App,
		private options: AddTaskOptions,
		private onSubmit: (result: AddTaskResult) => void | Promise<void>,
	) {
		super(app);
		this.description = options.initialDescription ?? "";
		this.priority = options.initialPriority ?? "normal";
		this.due = options.initialDue ?? null;
		this.targetPath = options.initialTarget ?? options.inboxPath;
	}

	protected sourcePath(): string {
		return this.targetPath;
	}

	protected renderTailFields(el: HTMLElement): void {
		new Setting(el)
			.setName("Add to")
			.setDesc("Which file the task line is appended to.")
			.addDropdown((d) => {
				d.addOption(this.options.inboxPath, `Inbox — ${this.options.inboxPath}`);
				d.addOption(
					this.options.dailyNotePath,
					`Today's daily note — ${this.options.dailyNotePath}`,
				);
				for (const ticket of this.options.tickets) {
					d.addOption(
						ticket.notePath,
						`${ticket.key}${
							ticket.title && ticket.title !== ticket.key
								? ` — ${ticket.title}`
								: ""
						}`,
					);
				}
				d.setValue(this.targetPath).onChange((v) => {
					this.targetPath = v;
				});
			});
	}

	protected async save(fields: FormFields): Promise<void> {
		await this.onSubmit({ ...fields, targetPath: this.targetPath });
	}
}

/** Edit every property of an existing task in one go. */
export class EditTaskModal extends TaskFormModal {
	protected heading = "Edit task";
	protected submitText = "Save";
	// Existing text is saved as written: a hand-typed "@mon" stays text.
	protected shorthand = false;
	/** The stage the task had when the dialog opened, and the one picked. */
	private initialStage: TaskStage;
	private stage: TaskStage;
	private start: string | null;
	private recurrence: string;

	constructor(
		app: App,
		private task: Task,
		private onSubmit: (edit: TaskEdit) => void | Promise<void>,
	) {
		super(app);
		// Links at the end of the text go in the link box.
		const { text, links } = splitTrailingLinks(task.description);
		this.description = text.trim();
		this.linkText = editableLink(links);
		this.initialLinkText = this.linkText;
		this.initialLinkMarkup = links;

		this.priority = task.priority;
		this.due = task.due;
		this.scheduled = task.scheduled;
		this.initialStage = stageOf(task);
		this.stage = this.initialStage;
		this.start = task.start;
		this.recurrence = task.recurrence ?? "";
	}

	protected sourcePath(): string {
		return this.task.path;
	}

	protected renderIntro(el: HTMLElement): void {
		el.createDiv({ cls: "hptp-add-task-hint", text: `In ${this.task.path}` });
	}

	protected renderLeadFields(el: HTMLElement): void {
		new Setting(el).setName("Status").addDropdown((d) => {
			for (const stage of STAGE_ORDER) d.addOption(stage, STAGE_LABEL[stage]);
			d.setValue(this.stage).onChange((v) => {
				this.stage = v as TaskStage;
			});
		});
	}

	protected renderTailFields(el: HTMLElement): void {
		this.dateField(
			el,
			"Start date",
			"Optional — the earliest you can start it.",
			this.start,
			(v) => {
				this.start = v;
			},
		);

		const repeat = new Setting(el)
			.setName("Repeat")
			.setDesc("Optional — a Tasks plugin rule, e.g. every week.");
		const input = repeat.controlEl.createEl("input", {
			type: "text",
			cls: "hptp-add-task-input",
			attr: { placeholder: "every week" },
		});
		input.value = this.recurrence;
		input.addEventListener("input", () => {
			this.recurrence = input.value;
		});
		this.submitOnEnter(input);
	}

	protected async save(fields: FormFields): Promise<void> {
		await this.onSubmit({
			...fields,
			status: this.task.status,
			// Only a changed status moves the task. Otherwise the text is
			// saved as typed, tags included.
			...(this.stage !== this.initialStage ? { stage: this.stage } : {}),
			start: this.start,
			recurrence: this.recurrence.trim() || null,
		});
	}
}
