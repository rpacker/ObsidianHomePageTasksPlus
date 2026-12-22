/**
 * Home Page Tasks Plus — a task-focused home page for Obsidian.
 *
 * Entry point: wires up the view, commands, ribbon icon, settings and the
 * vault watchers that keep the page current.
 */

import {
	Notice,
	Plugin,
	TFile,
	TFolder,
	WorkspaceLeaf,
	debounce,
	normalizePath,
	requestUrl,
	setIcon,
} from "obsidian";
import { ClaudeService } from "./claude";
import { DailyNotesService } from "./dailyNotes";
import { startOfWeek, todayISO } from "./dates";
import {
	collectBranchStates,
	collectRepoActivity,
	expandHome,
	obsidianGitRunner,
} from "./git";
import { renameGroupFolder } from "./groups";
import { buildHomeData, type HomeData } from "./homeData";
import { AddTaskModal } from "./modals/addTask";
import { TextPromptModal } from "./modals/textPrompt";
import { parseEntry } from "./quickParse";
import {
	DEFAULT_SETTINGS,
	HomePageSettingTab,
	adoptClient,
	keepOtherVaults,
	mergeSettings,
	type HomePageSettings,
} from "./settings";
import { buildFallbackSummary, buildPrompt } from "./summary";
import { displayText } from "./taskFormat";
import { TaskStore } from "./taskStore";
import { isOpenTicket, newlyDoneWithOpenSteps } from "./ticketLinks";
import { TicketStore } from "./ticketStore";
import {
	buildReviewData,
	buildReviewNote,
	buildReviewPrompt,
	plainName,
	reviewHeadline,
	reviewWindow,
	type ReviewTime,
} from "./weeklyReview";
import { HoboZoho, describeState, timerLabel } from "./hobozoho";
import {
	allotTime,
	attachTime,
	generalLabel,
	ticketTags,
	type TimeReport,
} from "./timeLog";
import { HOME_VIEW_TYPE, HomeView } from "./view";
import type { Priority, Ticket } from "./types";

export default class HomePagePlugin extends Plugin {
	settings: HomePageSettings = { ...DEFAULT_SETTINGS };

	tasks!: TaskStore;
	tickets!: TicketStore;
	dailyNotes!: DailyNotesService;
	claude!: ClaudeService;
	hobo!: HoboZoho;

	/** Shows the running timer, with a way to stop it. Hidden without one. */
	private timerStatus!: HTMLElement;

	/** True while a weekly review is being built, so a second click waits. */
	private reviewRunning = false;

	/**
	 * Keys of the tickets whose task was ticked as done at the last look, or
	 * null before the first. What is new since then is what was just ticked.
	 */
	private doneTickets: Set<string> | null = null;

	/** Debounced so a burst of vault events causes one rescan. */
	private scheduleRefresh = debounce(
		() => {
			this.tasks.invalidate();
			this.refreshViews();
			// With no home page open nothing rescans, so a tick made in a
			// note would go unseen.
			if (this.views().length === 0) void this.checkTickets();
		},
		600,
		false,
	);

	async onload(): Promise<void> {
		await this.loadSettings();

		const getSettings = () => this.settings;
		this.tasks = new TaskStore(this.app, getSettings);
		this.tickets = new TicketStore(this.app, getSettings);
		this.dailyNotes = new DailyNotesService(this.app, getSettings);
		this.claude = new ClaudeService(this.app, getSettings);

		this.hobo = new HoboZoho({
			settings: () => {
				const vault = this.app.vault.getName();
				return {
					address: this.settings.hobozohoAddress,
					client: this.settings.hobozohoClients[vault] ?? "",
					project: this.settings.hobozohoProjects[vault] ?? "",
					vault,
				};
			},
			// Any HTTP status resolves; only a dead connection rejects.
			http: async (req) => {
				const res = await requestUrl({ ...req, throw: false });
				let json: unknown = null;
				try {
					json = res.json;
				} catch {
					// Not JSON: the status says what happened.
				}
				return { status: res.status, json };
			},
		});
		this.timerStatus = this.addStatusBarItem();
		this.timerStatus.addClass("hptp-timer-status", "mod-clickable");
		this.registerDomEvent(this.timerStatus, "click", () => this.stopTimer());
		this.drawTimer();
		this.registerInterval(window.setInterval(() => this.drawTimer(), 15 * 1000));
		// Time may have been logged in HoboZoho while Obsidian was behind it.
		this.registerDomEvent(window, "focus", () => void this.readTime());

		this.registerView(
			HOME_VIEW_TYPE,
			(leaf: WorkspaceLeaf) => new HomeView(leaf, this),
		);

		this.addRibbonIcon("home", "Open task home page", () => {
			void this.openHomePage();
		});

		this.addSettingTab(new HomePageSettingTab(this.app, this));
		this.registerCommands();
		this.registerVaultWatchers();

		// The first look only takes stock of what is ticked already.
		this.app.workspace.onLayoutReady(() => void this.checkTickets());

		if (this.settings.openOnStartup) {
			this.app.workspace.onLayoutReady(() => {
				void this.openHomePage();
			});
		}
	}

	onunload(): void {
		// Leaves are left in place deliberately: Obsidian restores them, and
		// detaching here would discard the user's layout on every reload.
	}

	// ---------------------------------------------------------------- settings

	async loadSettings(): Promise<void> {
		this.settings = mergeSettings(await this.loadData());
		if (adoptClient(this.settings, this.app.vault.getName())) await this.saveSettings();
	}

	async saveSettings(): Promise<void> {
		// Another vault may share this file and have picked its client since.
		const stored = mergeSettings(await this.loadData());
		keepOtherVaults(this.settings, stored, this.app.vault.getName());
		await this.saveData(this.settings);
	}

	// ------------------------------------------------------------------- views

	/** Open, or reveal, the home page in the main area. */
	async openHomePage(): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(HOME_VIEW_TYPE);
		if (existing.length > 0) {
			await this.app.workspace.revealLeaf(existing[0]);
			return;
		}

		const leaf = this.app.workspace.getLeaf("tab");
		await leaf.setViewState({ type: HOME_VIEW_TYPE, active: true });
		await this.app.workspace.revealLeaf(leaf);
	}

	/** Every open home page view. */
	private views(): HomeView[] {
		return this.app.workspace
			.getLeavesOfType(HOME_VIEW_TYPE)
			.map((leaf) => leaf.view)
			.filter((view): view is HomeView => view instanceof HomeView);
	}

	/** Rescan and redraw every open home page. */
	refreshViews(): void {
		for (const view of this.views()) void view.refresh();
	}

	/** Redraw every open home page from the data it already holds. */
	redrawViews(): void {
		for (const view of this.views()) view.redraw();
	}

	/** Gather the snapshot both the view and the summary are built from. */
	async loadHomeData(): Promise<HomeData> {
		const tasks = await this.tasks.all();
		const tickets = this.tickets.all(tasks);
		this.warnOpenSteps(tickets);
		const today = todayISO();
		const time = this.loggedTime(tickets, today);
		const notes = await this.dailyNotes.recent(
			this.settings.dailyNoteCount,
		);
		return buildHomeData(tasks, tickets, notes, this.settings, today, time, this.hobo.enabled ? {
			timer: this.hobo.log?.timer ?? null,
			unbilled: this.hobo.log?.unbilled ?? null,
			problem: this.hobo.problem,
		} : null);
	}

	/**
	 * Put the time logged in HoboZoho on the tickets, Monday to today counting
	 * as this week. Uses what was last read, and reads again in the background
	 * when that has gone stale; the page is redrawn if anything came of it.
	 */
	private loggedTime(tickets: Ticket[], today: string): TimeReport | null {
		this.offerTickets(tickets);
		void this.readTime(false);
		const report = this.timeReport(tickets, startOfWeek(today), today);
		if (report) attachTime(tickets, report);
		return report;
	}

	/** The last reading, shared out between tickets. */
	private timeReport(tickets: Ticket[], from: string, to: string): TimeReport | null {
		const log = this.hobo.log;
		if (!log) return null;
		return allotTime(log.entries, tickets, from, to, this.settings.timeGeneralTags);
	}

	/** Hand HoboZoho the tickets, so time can be logged against them there. */
	private offerTickets(tickets: Ticket[]): void {
		this.hobo.setTickets({
			tickets: tickets.map((ticket) => ({
				path: ticket.notePath,
				name: plainName(ticket),
				tags: ticketTags(ticket),
				open: isOpenTicket(ticket),
			})),
			general: this.settings.timeGeneralTags.map((tag) => ({ tag, name: generalLabel(tag) })),
		});
	}

	/** Read HoboZoho again, and redraw if something changed. Never throws. */
	async readTime(force = true): Promise<void> {
		const changed = await this.hobo.refresh(force);
		this.drawTimer();
		if (changed) this.refreshViews();
	}

	// ------------------------------------------------------------------ timer

	/** The running timer in the status bar. Hidden without one. */
	private drawTimer(): void {
		const el = this.timerStatus;
		const timer = this.hobo.log?.timer ?? null;
		el.empty();
		el.toggle(timer !== null);
		if (!timer) return;
		setIcon(el.createSpan({ cls: "hptp-chip-icon" }), "square");
		el.createSpan({ text: timerLabel(timer) });
		el.setAttribute("aria-label", `Timer running: ${timer.client}, ${timer.project}. Click to stop.`);
		el.setAttribute("data-tooltip-position", "top");
	}

	/** Start a HoboZoho timer on a ticket. One that is running is stopped and kept. */
	async startTimer(ticket: Ticket): Promise<void> {
		try {
			await this.hobo.start(ticket);
			new Notice(`Timer started on ${ticket.key}.`);
		} catch (err) {
			new Notice(`Could not start the timer: ${describe(err)}`, 10000);
		}
		this.drawTimer();
		this.refreshViews();
	}

	/** Ask what was done, then stop the running timer. */
	stopTimer(): void {
		const timer = this.hobo.log?.timer;
		if (!timer) {
			new Notice("No timer is running.");
			return;
		}
		new TextPromptModal(
			this.app,
			{
				title: "What did you do?",
				description: `${timerLabel(timer)}. This goes on the invoice and in your weekly review.`,
				placeholder: "Fixed the upload, sent it to Ian",
				initialValue: timer.notes,
				submitText: "Stop the timer",
				optional: true,
			},
			async (notes) => {
				try {
					await this.hobo.stop(notes);
					new Notice("Timer stopped and saved in HoboZoho.");
				} catch (err) {
					new Notice(`Could not stop the timer: ${describe(err)}`, 10000);
				}
				this.drawTimer();
				this.refreshViews();
			},
		).open();
	}

	// ------------------------------------------------- open-checkbox warning

	/** Rescan and look for tickets just ticked as done. Never throws. */
	private async checkTickets(): Promise<void> {
		try {
			const tasks = await this.tasks.all();
			this.warnOpenSteps(this.tickets.all(tasks));
		} catch {
			// A failed scan shows on the home page; nothing to add here.
		}
	}

	/**
	 * Say so when a ticket's task has just been ticked as done while
	 * checkboxes inside the ticket are still open. Runs on every scan, and
	 * has no awaits, so two scans in a row cannot both report the same tick.
	 */
	private warnOpenSteps(tickets: Ticket[]): void {
		const { done, warn } = newlyDoneWithOpenSteps(
			tickets,
			this.doneTickets,
			todayISO(),
		);
		this.doneTickets = done;
		if (!this.settings.warnOpenSteps) return;

		for (const { ticket, open } of warn) {
			const message = createFragment((el) => {
				el.createEl("strong", { text: `${ticket.key} is ticked as done` });
				el.createDiv({
					text: `${open.length} ${open.length === 1 ? "checkbox is" : "checkboxes are"} still open in the ticket:`,
				});
				const list = el.createEl("ul");
				for (const step of open.slice(0, 3)) {
					list.createEl("li", {
						text: displayText(step.description) || "(empty task)",
					});
				}
				if (open.length > 3) {
					list.createEl("li", { text: `…and ${open.length - 3} more` });
				}
				const link = el.createEl("a", { text: "Open the ticket" });
				link.addEventListener("click", () => {
					void this.app.workspace.openLinkText(ticket.notePath, "", true);
				});
			});
			// Stays until clicked: it is easy to miss while ticking things off.
			new Notice(message, 0);
		}
	}

	// ---------------------------------------------------------------- commands

	private registerCommands(): void {
		this.addCommand({
			id: "open-home-page",
			name: "Open home page",
			callback: () => void this.openHomePage(),
		});

		this.addCommand({
			id: "read-hobozoho-time",
			name: "Read time from HoboZoho now",
			callback: async () => {
				await this.readTime();
				new Notice(`HoboZoho: ${describeState(this.hobo.state)}`, 8000);
			},
		});

		this.addCommand({
			id: "stop-timer",
			name: "Stop the timer",
			callback: () => this.stopTimer(),
		});

		this.addCommand({
			id: "add-task",
			name: "Add task",
			callback: () => void this.openAddTaskModal(),
		});

		this.addCommand({
			id: "focus-quick-add",
			name: "Focus quick add",
			callback: () => {
				void (async () => {
					await this.openHomePage();
					const view = this.views()[0];
					view?.focusQuickAdd();
				})();
			},
		});

		this.addCommand({
			id: "open-today-note",
			name: "Open today's daily note",
			callback: () => void this.openTodayNote(),
		});

		this.addCommand({
			id: "summarise-today",
			name: "Summarise today into the daily note",
			callback: () => void this.summariseToday(),
		});

		this.addCommand({
			id: "weekly-review",
			name: "Write the weekly review",
			callback: () => void this.writeWeeklyReview(),
		});

		this.addCommand({
			id: "new-ticket",
			name: "New ticket",
			callback: () => void this.promptNewTicket(),
		});

		this.addCommand({
			id: "refresh-home-page",
			name: "Refresh home page",
			callback: () => {
				this.tasks.invalidate();
				this.refreshViews();
			},
		});
	}

	// ------------------------------------------------------------------ actions

	/** Open the add-task dialog. */
	async openAddTaskModal(options?: {
		ticket?: Ticket;
		due?: string | null;
		description?: string;
	}): Promise<void> {
		const tasks = await this.tasks.all();
		const tickets = this.tickets.all(tasks);

		new AddTaskModal(
			this.app,
			{
				inboxPath: this.tasks.inboxPath(),
				dailyNotePath: this.dailyNotes.pathFor(todayISO()),
				tickets,
				initialTarget: options?.ticket?.notePath,
				initialDescription: options?.description,
				initialDue: options?.due ?? null,
			},
			async (result) => {
				try {
					const path = await this.tasks.addTask(result);
					new Notice(`Task added to ${path}.`);
				} catch (err) {
					new Notice(
						`Could not add the task: ${describe(err)}`,
						10000,
					);
				}
				this.refreshViews();
			},
		).open();
	}

	/** Add a task from a single shorthand line. */
	async quickAddTask(raw: string): Promise<void> {
		const parsed = parseEntry(raw);
		if (!parsed.description) return;

		try {
			await this.tasks.addTask({
				description: parsed.description,
				priority: parsed.priority ?? "normal",
				due: parsed.due,
			});
		} catch (err) {
			new Notice(`Could not add the task: ${describe(err)}`, 10000);
		}
	}

	/** Open today's daily note, creating it when it does not exist. */
	async openTodayNote(): Promise<void> {
		try {
			const { created } = await this.dailyNotes.openOrCreate();
			if (created) new Notice("Created today's daily note.");
		} catch (err) {
			new Notice(
				`Could not open today's daily note: ${describe(err)}`,
				10000,
			);
		}
		this.refreshViews();
	}

	/**
	 * Write a summary of the home page into today's daily note.
	 * Falls back to a generated summary when AI is off or the CLI fails.
	 */
	async summariseToday(): Promise<void> {
		const data = await this.loadHomeData();
		const iso = data.today;

		if (!this.settings.aiEnabled) {
			await this.writeSummary(iso, buildFallbackSummary(data), false);
			return;
		}

		const notice = new Notice("Asking Claude to summarise today…", 0);
		try {
			const prompt = buildPrompt(data, this.settings);
			const summary = await this.claude.summarise(prompt);
			notice.hide();
			await this.writeSummary(iso, summary, true);
		} catch (err) {
			notice.hide();
			new Notice(
				`Claude could not produce the summary, so a generated one was written instead. ${describe(err)}`,
				15000,
			);
			await this.writeSummary(iso, buildFallbackSummary(data), false);
		}
	}

	/** Write the summary and open the note. */
	private async writeSummary(
		iso: string,
		summary: string,
		fromAI: boolean,
	): Promise<void> {
		try {
			const file = await this.dailyNotes.writeSummary(iso, summary);
			const leaf = this.app.workspace.getLeaf(false);
			await leaf.openFile(file);
			new Notice(
				fromAI
					? "Summary written to today's daily note."
					: "Generated summary written to today's daily note.",
			);
		} catch (err) {
			new Notice(
				`Could not write the summary: ${describe(err)}`,
				10000,
			);
		}
		this.refreshViews();
	}

	/**
	 * Write the weekly review note and open it in a new tab: commits from the
	 * configured repositories, tasks completed, and tickets still open.
	 * Claude adds a summary paragraph when AI is on; the rest never needs it.
	 */
	async writeWeeklyReview(): Promise<void> {
		if (this.reviewRunning) return;
		this.reviewRunning = true;

		const notice = new Notice("Building the weekly review…", 0);
		try {
			this.tasks.invalidate();
			const tasks = await this.tasks.all();
			const tickets = this.tickets.all(tasks);
			const today = todayISO();
			const days = this.settings.reviewDays;

			const run = obsidianGitRunner();
			const { from } = reviewWindow(today, days);
			const repos = await Promise.all(
				this.settings.reviewRepoPaths.map((path) =>
					collectRepoActivity(run, expandHome(path), from),
				),
			);

			// Done means merged: ask git about each branch a ticket names.
			const branches = await collectBranchStates(
				run,
				this.settings.reviewRepoPaths.map(expandHome),
				[...new Set(tickets.flatMap((t) => (t.branch ? [t.branch] : [])))],
			);

			// The week's hours. Silent when HoboZoho is off in this vault; a
			// failure is said in the note.
			let time: ReviewTime | null = null;
			if (this.hobo.enabled) {
				this.offerTickets(tickets);
				await this.hobo.refresh(true);
				const problem = this.hobo.problem;
				time = {
					report: problem ? null : this.timeReport(tickets, from, today),
					error: problem || null,
					showLeft: this.settings.showTimeLeft,
					unbilled: this.hobo.log?.unbilled ?? null,
				};
			}

			const data = buildReviewData({
				today,
				days,
				tasks,
				tickets,
				repos,
				branches,
				time,
				inboxPath: this.tasks.inboxPath(),
				dailyFolder: this.settings.dailyNoteFolder,
			});

			let summary: string | null = null;
			if (this.settings.aiEnabled) {
				notice.setMessage("Asking Claude to summarise the week…");
				try {
					summary = await this.claude.summarise(buildReviewPrompt(data));
				} catch (err) {
					new Notice(
						`Claude could not summarise the week, so the review was written without that paragraph. ${describe(err)}`,
						15000,
					);
				}
			}

			const file = await this.saveReviewNote(
				today,
				buildReviewNote(data, summary),
			);
			await this.app.workspace.getLeaf("tab").openFile(file);
			new Notice(`Weekly update written: ${reviewHeadline(data)}.`);
		} catch (err) {
			new Notice(
				`Could not write the weekly review: ${describe(err)}`,
				10000,
			);
		} finally {
			notice.hide();
			this.reviewRunning = false;
		}
	}

	/** Create or overwrite today's review note. */
	private async saveReviewNote(today: string, content: string): Promise<TFile> {
		const folder = normalizePath(
			this.settings.reviewFolder.trim() || DEFAULT_SETTINGS.reviewFolder,
		);
		const path = normalizePath(`${folder}/Weekly review ${today}.md`);

		let soFar = "";
		for (const part of folder.split("/").filter(Boolean)) {
			soFar = soFar ? `${soFar}/${part}` : part;
			if (!(this.app.vault.getAbstractFileByPath(soFar) instanceof TFolder)) {
				try {
					await this.app.vault.createFolder(soFar);
				} catch {
					// Already there.
				}
			}
		}

		const existing = this.app.vault.getAbstractFileByPath(path);
		if (existing instanceof TFile) {
			await this.app.vault.modify(existing, content);
			return existing;
		}
		return this.app.vault.create(path, content);
	}

	/** Ask for a ticket key, then create the note. */
	async promptNewTicket(): Promise<void> {
		new TextPromptModal(
			this.app,
			{
				title: "New ticket",
				description: this.settings.newTicketAsFolder
					? `Creates ${this.settings.ticketFolder}/KEY/KEY.md`
					: `Creates ${this.settings.ticketFolder}/KEY.md`,
				placeholder: "T3F-350",
				submitText: "Create ticket",
				validate: (value) =>
					/[\\/:*?"<>|]/.test(value)
						? "A ticket name cannot contain \\ / : * ? \" < > |"
						: null,
			},
			async (key) => {
				try {
					const path = await this.tickets.createTicket(key);
					const file = this.app.vault.getAbstractFileByPath(path);
					if (file instanceof TFile) {
						await this.app.workspace.getLeaf(false).openFile(file);
					}
					new Notice(`Created ${path}.`);
				} catch (err) {
					new Notice(
						`Could not create the ticket: ${describe(err)}`,
						10000,
					);
				}
				this.tasks.invalidate();
				this.refreshViews();
			},
		).open();
	}

	/**
	 * Move a ticket into or out of the backlog by writing `backlog: true` or
	 * `backlog: false` to its note's frontmatter. Nothing else is touched.
	 */
	async setTicketBacklog(ticket: Ticket, parked: boolean): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(ticket.notePath);
		if (!(file instanceof TFile)) {
			new Notice(`Could not find ${ticket.notePath}.`);
			return;
		}

		try {
			await this.app.fileManager.processFrontMatter(
				file,
				(fm: Record<string, unknown>) => {
					fm.backlog = parked;
				},
			);
			new Notice(
				parked
					? `${ticket.key} moved to the backlog.`
					: `${ticket.key} is out of the backlog.`,
			);
		} catch (err) {
			new Notice(`Could not update ${ticket.key}: ${describe(err)}`, 10000);
		}
		// The frontmatter is re-read a moment after the write; the metadata
		// watcher below redraws the page once it has been.
	}

	/** Reveal the ticket folder in the file explorer. */
	async revealTicketFolder(): Promise<void> {
		const path = normalizePath(this.settings.ticketFolder.trim());
		const folder = this.app.vault.getAbstractFileByPath(path);

		if (!(folder instanceof TFolder)) {
			new Notice(`No folder at "${path}".`);
			return;
		}

		// The file explorer's reveal command works on the active file, so the
		// most reliable thing we can do is open the folder's first note.
		const firstNote = folder.children.find(
			(child): child is TFile =>
				child instanceof TFile && child.extension === "md",
		);

		if (firstNote) {
			await this.app.workspace.getLeaf(false).openFile(firstNote);
		} else {
			new Notice(`"${path}" has no notes in it yet.`);
		}
	}

	// ------------------------------------------------------------------ watchers

	/**
	 * Keep the page current when files change.
	 *
	 * Only events touching the scan scope, the ticket folder or the daily note
	 * folder trigger a refresh, so editing an unrelated note costs nothing.
	 */
	private registerVaultWatchers(): void {
		const relevant = (path: string): boolean => {
			if (!path.endsWith(".md")) return false;
			if (this.tasks.isInScope(path)) return true;
			if (this.tickets.isTicketPath(path)) return true;

			const dailyFolder = this.settings.dailyNoteFolder.trim();
			if (dailyFolder && path.startsWith(`${dailyFolder}/`)) return true;
			return false;
		};

		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (file instanceof TFile && relevant(file.path)) {
					this.scheduleRefresh();
				}
			}),
		);

		// Ticket status and backlog come from frontmatter, which Obsidian
		// parses slightly after the file itself changes.
		this.registerEvent(
			this.app.metadataCache.on("changed", (file) => {
				if (this.tickets.isTicketPath(file.path)) this.scheduleRefresh();
			}),
		);

		this.registerEvent(
			this.app.vault.on("create", (file) => {
				if (file instanceof TFile && relevant(file.path)) {
					this.scheduleRefresh();
				}
			}),
		);

		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				if (file instanceof TFile && relevant(file.path)) {
					this.scheduleRefresh();
				}
			}),
		);

		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				if (
					file instanceof TFile &&
					(relevant(file.path) || relevant(oldPath))
				) {
					this.scheduleRefresh();
				}

				// A renamed top-level folder keeps its place in its task group.
				if (
					file instanceof TFolder &&
					!oldPath.includes("/") &&
					!file.path.includes("/") &&
					renameGroupFolder(
						this.settings.taskGroups,
						oldPath,
						file.path,
					)
				) {
					void this.saveSettings();
					this.scheduleRefresh();
				}
			}),
		);
	}
}

/** Readable text for an unknown thrown value. */
function describe(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** Re-exported for the settings tab's typing. */
export type { Priority };
