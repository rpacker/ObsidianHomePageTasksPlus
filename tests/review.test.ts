import { parseTaskLine } from "../src/taskFormat";
import { collectBranchStates, collectRepoActivity } from "../src/git";
import { mergeSettings, parsePathList } from "../src/settings";
import { attachTrackers, isTicketDone, newlyDoneWithOpenSteps, openSteps, pointedNote, ticketForLink } from "../src/ticketLinks";
import { isBacklog, waitingReason } from "../src/ticketStore";
import {
  GIT_LOG_FORMAT,
  buildReviewData,
  buildReviewNote,
  buildReviewPrompt,
  completedBetween,
  completionDate,
  dayLabel,
  parseGitLog,
  rangeLabel,
  reviewHeadline,
  reviewText,
  reviewTickets,
  reviewWindow,
  type RepoActivity,
} from "../src/weeklyReview";
import type { Task, Ticket } from "../src/types";

let pass = 0;
const failures: string[] = [];
function check(name: string, actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; return; }
  failures.push(`${name}\n    expected: ${e}\n    actual:   ${a}`);
}

const TODAY = "2026-12-17";
let lineNo = 0;
const task = (line: string, path = "Tasks/Tasks.md"): Task =>
  parseTaskLine(line, path, lineNo++)!;

// `waiting` is worked out from the status, as the ticket store does it.
const ticket = (key: string, notePath: string, folderPath: string | null = null, status: string | null = null, backlog = false, waiting: string | null = waitingReason({}, status)): Ticket => ({
  key, title: key, titled: false, notePath, folderPath, notes: [notePath], status, backlog, waiting, priority: null, branch: null, timeTags: [], estimate: null, time: null, date: null, tags: [], tasks: [], tracker: null, mtime: 0,
});

// ---------------------------------------------------------------- window
check("window is N days, today included", reviewWindow(TODAY, 7), { from: "2026-12-11", to: "2026-12-17" });
check("seven days on a Friday is Saturday to Friday", [dayLabel(reviewWindow("2026-12-18", 7).from), dayLabel("2026-12-18")], ["Sat Dec 12", "Fri Dec 18"]);
check("two Fridays in a row share no day", reviewWindow("2026-12-25", 7).from > reviewWindow("2026-12-18", 7).to, true);
check("one day is today alone", reviewWindow(TODAY, 1), { from: TODAY, to: TODAY });
check("window crosses a month", reviewWindow("2026-12-03", 7).from, "2026-11-27");
check("a bad day count falls back to a week", reviewWindow(TODAY, Number.NaN).from, "2026-12-11");
check("day label", dayLabel("2026-12-14"), "Mon Dec 14");
check("range label", [rangeLabel("2026-12-10", "2026-12-17"), rangeLabel("2026-11-26", "2026-12-03"), rangeLabel("2026-12-28", "2027-01-04")], ["Dec 10 – 17, 2026", "Nov 26 – Dec 3, 2026", "Dec 28, 2026 – Jan 4, 2027"]);

// --------------------------------------------------------------- git log
const F = "\x1f";
const log = [
  ["1464d77", "2026-12-14", "Robert", "da3a926", "refs/heads/feature/pto-in-rms", "refactor: harden PTO logic"].join(F),
  ["da3a926", "2026-12-11", "Robert", "abe2015 29a7165", "refs/heads/feature/pto-in-rms", "Merge branch 'develop' into feature/pto-in-rms"].join(F),
  "",
  ["29a7165", "2026-12-09", "Robert", "b8a11cb", "refs/remotes/origin/main", "odd \x1f subject"].join(F),
].join("\n");
const commits = parseGitLog(log);
check("three commits parsed, blank line skipped", commits.length, 3);
check("hash, date and subject", [commits[0].hash, commits[0].date, commits[0].subject], ["1464d77", "2026-12-14", "refactor: harden PTO logic"]);
check("refs/heads/ is dropped", commits[0].branch, "feature/pto-in-rms");
check("refs/remotes/ is dropped", commits[2].branch, "origin/main");
check("one parent is not a merge", commits[0].merge, false);
check("two parents is a merge", commits[1].merge, true);
check("a separator inside the subject survives", commits[2].subject, "odd \x1f subject");
check("empty output gives no commits", parseGitLog(""), []);

// ------------------------------------------------------- completion dates
const emoji = task("- [x] Emoji stamp ⏫ ➕ 2026-12-09 ✅ 2026-12-17");
const dataview = task("- [x] Dataview stamp  [completion:: 2026-12-11]", "Tickets/PTO/PTO.md");
const undated = task("- [x] Ticked with no date");
const openTask = task("- [ ] Still open [completion:: 2026-12-11]");
const old = task("- [x] Long ago ✅ 2026-11-30");
const edge = task("- [x] First day of the window ✅ 2026-12-10");
const tomorrow = task("- [x] Clock skew ✅ 2026-12-18");

check("emoji completion date", completionDate(emoji), "2026-12-17");
check("dataview completion date", completionDate(dataview), "2026-12-11");
check("ticked but undated has no date", completionDate(undated), null);
check("an open task is never completed", completionDate(openTask), null);

const done = completedBetween([emoji, dataview, undated, openTask, old, edge, tomorrow], "2026-12-10", TODAY);
check("only dated completions inside the window, newest first", done.map((d) => d.text), ["Emoji stamp", "Dataview stamp", "First day of the window"]);
check("inline fields are not shown", reviewText(task("- [x] Alarms OK ([[Guide#Alarms|how]])  [repeat:: every week]  [due:: 2026-12-02]  [completion:: 2026-12-09]")), "Alarms OK (how)");
check("markdown links keep their brackets out of the field strip", reviewText(task("- [x] See [list](https://x.test/a#B:) now")), "See list now");
check("a trailing link repeating the text is dropped", reviewText(task("- [x] Client batches stall [[Client batches stall]] 🔼 ✅ 2026-12-17")), "Client batches stall");
check("a trailing link that adds a name is kept", reviewText(task("- [x] The update is logged in [[AWS Maintenance]]  [completion:: 2026-12-11]")), "The update is logged in AWS Maintenance");
check("a trailing web link is dropped", reviewText(task("- [x] API work [open](obsidian://open?vault=V&file=T%2FRP3) ✅ 2026-12-17")), "API work");
check("long text is cut", reviewText(task(`- [x] ${"word ".repeat(60)}`), 40).length, 40);

// ---------------------------------------------------------------- tickets
const FROM = reviewWindow(TODAY, 7).from;
const tickets: Ticket[] = [
  ticket("PTO time off", "Tickets/PTO time off/PTO mechanism in RMS.md", "Tickets/PTO time off"),
  ticket("RP3-api", "Tickets/RP3-api/RP3.md", "Tickets/RP3-api", "waiting on hand-off"),
  ticket("Client batches", "Tickets/Client batches.md"),
  ticket("Staging Server", "Tickets/Staging Server/Staging server.md", "Tickets/Staging Server"),
  ticket("RSA upload", "Tickets/RSA upload.md"),
  ticket("All done", "Tickets/All done.md"),
  ticket("Brand new", "Tickets/Brand new.md"),
  ticket("Finished", "Tickets/Finished.md"),
  ticket("Ticked out", "Tickets/Ticked out.md"),
];
const ticketTasks: Task[] = [
  // Trackers in the inbox.
  task("- [ ] PTO mechanism in RMS [[PTO mechanism in RMS]] ⏫ 📅 2026-12-18"),
  task("- [ ] API work [open](obsidian://open?vault=Curare&file=Tickets%2FRP3-api%2FRP3) 🔼 📅 2026-12-24"),
  task("- [x] Client batches [[Client batches]] 🔼 ✅ 2026-12-17"),
  task("- [ ] RSA upload error [[Tickets/RSA upload.md]] 🔺"),
  task("- [x] All done [[All done]] ✅ 2026-12-01"),
  task("- [ ] Brand new [[Brand new]] 🔼 ➕ 2026-12-16"),
  task("- [x] Finished [[Finished]] ✅ 2026-12-16"),
  task("- [ ] Ticked out [[Ticked out]]"),
  task("- [ ] Unrelated chore [[Some other note]]"),
  // Steps inside the tickets.
  task("- [ ] box", "Tickets/PTO time off/PTO mechanism in RMS.md"),
  task("- [ ] box", "Tickets/PTO time off/Security clean-up.md"),
  task("- [x] box [completion:: 2026-12-11]", "Tickets/PTO time off/PTO mechanism in RMS.md"),
  task("- [ ] box", "Tickets/RP3-api/RP3.md"),
  task("- [ ] box", "Tickets/Client batches.md"),
  task("- [ ] box", "Tickets/Client batches.md"),
  task("- [ ] box", "Tickets/Staging Server/Staging server.md"),
  task("- [x] box", "Tickets/All done.md"),
  task("- [x] box ✅ 2026-12-15", "Tickets/Finished.md"),
  task("- [x] box ✅ 2026-11-30", "Tickets/Finished.md"),
  task("- [x] box ✅ 2026-12-17", "Tickets/Ticked out.md"),
];
const lists = reviewTickets(tickets, ticketTasks, FROM, TODAY);
const keys = (entries: { ticket: Ticket }[]): string[] => entries.map((e) => e.ticket.key);

check("finished: the tracker ticked this week, steps left or not", keys(lists.finished), ["Client batches", "Finished"]);
check("pending: done, with steps still open", keys(lists.pending), ["Client batches"]);
check("in progress: work left and a step ticked this week", keys(lists.active), ["PTO time off", "Ticked out"]);
check("still to do: by priority, then due date, then name", keys(lists.queued), ["RSA upload", "Brand new", "Staging Server"]);
check("a status that says waiting moves a ticket to waiting", keys(lists.waiting), ["RP3-api"]);
check("finished before the window is left out", Object.values(lists).flat().some((e) => e.ticket.key === "All done"), false);
const pto = lists.active[0];
check("steps are counted across the ticket folder", [pto.openBoxes, pto.doneBoxes, pto.doneNow.length], [2, 1, 1]);
check("a wiki link to the primary note finds the tracker", pto.tracker?.due, "2026-12-18");
check("an obsidian:// address finds the tracker", lists.waiting[0].tracker?.due, "2026-12-24");
check("a path link finds the tracker", lists.queued[0].tracker?.priority, "highest");
check("open steps and no tracker is still to do", lists.queued[2].tracker, null);
check("the first open steps are kept for the prompt", pto.nextSteps.length, 2);

// A tracker that names the key the way the home page's own matching does.
const keyed = reviewTickets([ticket("T3F-340", "Tickets/T3F-340.md")], [task("- [ ] Ship the fix T3F-340")], FROM, TODAY);
check("a bare ticket key finds the tracker", keyed.queued.length, 1);
// When a ticket has been closed and reopened, the open tracker wins.
const reopened = reviewTickets([ticket("Again", "Tickets/Again.md")], [task("- [x] Again [[Again]] ✅ 2026-12-01"), task("- [ ] Again, round two [[Again]]")], FROM, TODAY);
check("an open tracker beats a closed one", reopened.queued.length, 1);
// A second linked task finished this week is work on the ticket.
const linked = reviewTickets([ticket("Again", "Tickets/Again.md")], [task("- [x] Email the vendor [[Again]] ✅ 2026-12-15"), task("- [ ] Again [[Again]]")], FROM, TODAY);
check("a finished linked task counts as progress", [linked.active.length, linked.active[0]?.related.map((r) => r.text)], [1, ["Email the vendor Again"]]);

// ------------------------------------------------------- home page trackers
attachTrackers(tickets, ticketTasks);
const byKey = (key: string): Ticket => tickets.find((t) => t.key === key)!;
check("a ticked tracking task marks its ticket done", ["Client batches", "Finished", "All done"].map((k) => isTicketDone(byKey(k))), [true, true, true]);
check("an open tracking task does not", ["PTO time off", "RP3-api", "RSA upload", "Ticked out"].map((k) => isTicketDone(byKey(k))), [false, false, false, false]);
check("no tracking task is not done, even with every step ticked", [byKey("Staging Server").tracker, isTicketDone(byKey("Staging Server"))], [null, false]);
const again = [ticket("Again", "Tickets/Again.md")];
attachTrackers(again, [task("- [x] Again [[Again]] ✅ 2026-12-01"), task("- [ ] Again, round two [[Again]]")]);
check("a reopened ticket is not done", isTicketDone(again[0]), false);
attachTrackers(again, [task("- [-] Again [[Again]] ❌ 2026-12-01")]);
check("a cancelled tracking task is not a green check", isTicketDone(again[0]), false);
attachTrackers(again, [task("- [x] Step inside [[Again]] ✅ 2026-12-01", "Tickets/Again.md")]);
check("a step inside the ticket is never its tracking task", again[0].tracker, null);
check("a link on a task finds its ticket", [
  ticketForLink(tickets, { kind: "note", target: "PTO mechanism in RMS" })?.key,
  ticketForLink(tickets, { kind: "note", target: "Tickets/RSA upload.md#Plan" })?.key,
  ticketForLink(tickets, { kind: "url", target: "obsidian://open?vault=Curare&file=Tickets%2FRP3-api%2FRP3" })?.key,
], ["PTO time off", "RSA upload", "RP3-api"]);
check("other links find none", [ticketForLink(tickets, { kind: "note", target: "Some other note" }), ticketForLink(tickets, { kind: "url", target: "https://example.test/RP3" })], [null, null]);

// A ticket folder with a side note: the note the task list links to is the ticket.
const ptoNotes = ["Tickets/PTO time off/Security clean-up.md", "Tickets/PTO time off/PTO mechanism in RMS.md"];
const ptoTasks = [
  task("- [x] PTO mechanism in RMS [[PTO mechanism in RMS]] ✅ 2026-12-18"),
  task("- [ ] Send the questions (draft in [[Security clean-up]])", "Tickets/PTO time off/PTO mechanism in RMS.md"),
];
check("the note the task list links to stands for the folder", pointedNote(ptoNotes, "Tickets/PTO time off", ptoTasks), "Tickets/PTO time off/PTO mechanism in RMS.md");
check("links between the folder's own notes do not vote", pointedNote(ptoNotes, "Tickets/PTO time off", [ptoTasks[1]]), null);
check("a full path votes too", pointedNote(ptoNotes, "Tickets/PTO time off", [task("- [ ] x [o](obsidian://open?vault=V&file=Tickets%2FPTO%20time%20off%2FSecurity%20clean-up)")]), ptoNotes[0]);
const side: Ticket = { ...ticket("PTO time off", ptoNotes[0], "Tickets/PTO time off"), notes: ptoNotes };
attachTrackers([side], ptoTasks);
check("a link to any note of the folder finds the ticket", [side.tracker?.done, isTicketDone(side)], ["2026-12-18", true]);

// ---------------------------------------------------------------- waiting
check("blocked: gives its own reason", waitingReason({ blocked: "no VPN access" }, null), "no VPN access");
check("waiting_on: names who", waitingReason({ waiting_on: "Jerry" }, "open"), "Waiting on Jerry");
check("waiting: is not doubled", [waitingReason({ waiting: "for Jerry's answer" }, null), waitingReason({ waiting: "waiting on Ian" }, null)], ["Waiting on Jerry's answer", "waiting on Ian"]);
check("blocked_by: names who", waitingReason({ blocked_by: "Jerry" }, null), "Blocked by Jerry");
check("blocked: true falls back on the status", [waitingReason({ blocked: true }, "needs VPN"), waitingReason({ blocked: true }, null)], ["needs VPN", ""]);
check("a waiting-style status counts", ["built 11/26, waiting on hand-off", "Blocked", "awaiting sign-off", "planning", "open", null].map((s) => waitingReason({}, s)), ["built 11/26, waiting on hand-off", "Blocked", "awaiting sign-off", null, null, null]);
check("blocked: false beats the status", waitingReason({ blocked: false }, "waiting on X"), null);

const stuckLists = buildReviewData({
  today: TODAY, days: 7, repos: [],
  tickets: [ticket("Stuck", "Tickets/Stuck.md"), ticket("Told", "Tickets/Told.md", null, "open", false, "Waiting on Jerry")],
  tasks: [
    task("- [ ] Stuck [[Stuck]] 📅 2026-12-01"),
    task("- [ ] Get the VPN login from Ian #blocked", "Tickets/Stuck.md"),
    task("- [x] box ✅ 2026-12-16", "Tickets/Stuck.md"),
    task("- [ ] Told [[Told]]"),
    task("- [ ] Renew the certificate #waiting"),
    task("- [x] Old question #waiting ✅ 2026-12-16"),
  ],
});
check("an open step tagged #blocked moves the ticket to waiting", [keys(stuckLists.tickets.waiting), keys(stuckLists.tickets.active)], [["Stuck", "Told"], []]);
check("a loose task tagged #waiting is listed", stuckLists.blockedTasks.map((b) => b.text), ["Renew the certificate"]);
const stuckNote = buildReviewNote(stuckLists, null);
check("waiting lines: reason first, overdue flagged", stuckNote.includes("### Blocked or waiting\n\n- **Stuck**: Get the VPN login from Ian. Due Tue Dec 1 (overdue). About half done.\n- **Told**: Waiting on Jerry.\n- Renew the certificate\n"), true);
check("waiting in the headline", reviewHeadline(stuckLists), "1 finished · 0 in progress · 3 blocked or waiting");

// ---------------------------------------------------------------- backlog
check("backlog: true parks a ticket", isBacklog(true, null), true);
check("a parked-style status parks a ticket", ["backlog", "Parked by Robert", "on hold", "On the back burner", "deferred"].map((s) => isBacklog(undefined, s)), [true, true, true, true, true]);
check("ordinary statuses do not", ["open", "planning", "built and tested locally, waiting on hand-off", null].map((s) => isBacklog(undefined, s)), [false, false, false, false]);
check("backlog: false beats the status", isBacklog(false, "parked"), false);
check("yes and no typed as text", [isBacklog("yes", null), isBacklog("no", "parked")], [true, false]);

const parked = buildReviewData({
  today: TODAY, days: 7, repos: [],
  tickets: [
    ticket("Parked half done", "Tickets/Parked half done.md", null, null, true),
    ticket("Parked but tracked", "Tickets/Parked but tracked.md", null, "backlog", true),
    ticket("Parked and waiting", "Tickets/Parked and waiting.md", null, "parked, waiting on budget", true),
  ],
  tasks: [
    task("- [x] Parked half done [[Parked half done]] ✅ 2026-12-17"),
    task("- [ ] box", "Tickets/Parked half done.md"),
    task("- [x] box ✅ 2026-12-16", "Tickets/Parked half done.md"),
    task("- [ ] Parked but tracked [[Parked but tracked]] 🔺 📅 2026-12-01"),
  ],
});
check("a parked ticket is in no other list", [parked.tickets.finished, parked.tickets.active, parked.tickets.queued, parked.tickets.waiting].map((l) => l.length), [0, 0, 0, 0]);
check("on hold lists them by name", keys(parked.tickets.backlog), ["Parked and waiting", "Parked but tracked", "Parked half done"]);
const parkedByTask = buildReviewData({ today: TODAY, days: 7, repos: [], tickets: [ticket("Later", "Tickets/Later.md")], tasks: [task("- [ ] Later #backlog [[Later]] 📅 2026-12-01"), task("- [ ] box", "Tickets/Later.md")] });
check("moving a ticket's line in the task list to the backlog parks the ticket", [keys(parkedByTask.tickets.backlog), keys(parkedByTask.tickets.queued)], [["Later"], []]);
const parkedNote = buildReviewNote(parked, null);
check("on hold section: no dates, no priority, no overdue", parkedNote.includes("### On hold\n\n- **Parked and waiting**\n- **Parked but tracked**\n- **Parked half done**\n"), true);
check("closing a parked ticket's tracker is not reported as done", parkedNote.includes("Nothing was finished this week."), true);
check("on hold in the headline", parkedNote.includes("**0 finished · 0 in progress · nothing blocked · 3 on hold**"), true);

// ------------------------------------------------------------------- note
const repo: RepoActivity = { path: "/code/CurareRMS", name: "CurareRMS", branch: "feature/pto-in-rms", uncommitted: 0, commits: commits.slice(0, 2), error: null };
const runNote = "Devops/WordPress update run.md";
const looseTasks: Task[] = [
  emoji, dataview, old,
  task("- [x] Home page loads ✅ 2026-12-11", runNote), task("- [x] A job page loads ✅ 2026-12-11", runNote),
  task("- [x] Snapshot completed ✅ 2026-12-11", runNote), task("- [x] Logged the update ✅ 2026-12-11", runNote),
  task("- [x] Called Sami about the leads ✅ 2026-12-15", "Daily Notes/12-15-2026.md"),
];
const data = buildReviewData({ today: TODAY, days: 7, tasks: [...ticketTasks, ...looseTasks], tickets, repos: [repo], inboxPath: "Tasks/Tasks.md", dailyFolder: "Daily Notes" });

check("headline", reviewHeadline(data), "6 finished · 2 in progress · 3 still to do · 1 blocked or waiting");
const note = buildReviewNote(data, "Claude's paragraph.");
const sent = note.slice(0, note.indexOf("\n%%\n"));
check("title carries the window in words", note.split("\n")[0], "# Weekly update: Dec 11 – 17, 2026");
check("summary section present with AI text", note.includes("## Summary\n\nClaude's paragraph.\n"), true);
check("no summary section without AI text", buildReviewNote(data, null).includes("## Summary"), false);
check("the detail keeps its heading with or without a summary", [note, buildReviewNote(data, null)].map((n) => n.includes("\n## Details\n\n*The same week, item by item.*\n")), [true, true]);
check("no step is mentioned above the notes to self", /\bsteps?\b/i.test(sent), false);
check("sections come in a manager's order", ["## Summary", "## Details", "### Done this week", "### In progress", "### Still to do", "### Blocked or waiting"].map((h) => sent.indexOf(h)).every((at, i, all) => at > (all[i - 1] ?? -1)), true);
check("done: tickets, then one line per checklist note, then loose tasks by name", sent.includes("### Done this week\n\n- **Client batches**: Finished Thu Dec 17. Wrap-up tasks to follow.\n- **Finished**: Finished Wed Dec 16.\n- **WordPress update run**: Finished.\n- Emoji stamp\n- Called Sami about the leads\n- Dataview stamp\n"), true);
check("pending is for the owner: finished work is never pending in what is sent", [/pending/i.test(sent), note.includes("\nPending (finished, with steps still open):\n\n- Client batches: finished Thu Dec 17 (ticked in the task list), 2 steps still open.\n\nStep counts:\n")], [false, true]);
check("in progress lines", sent.includes("### In progress\n\n- **PTO time off**: High priority, due Fri Dec 18. About a third done.\n- **Ticked out**: All planned work done, not closed out yet.\n"), true);
check("still to do lines", sent.includes("### Still to do\n\n- **RSA upload**: Highest priority.\n- **Brand new**: Medium priority. New this week.\n- **Staging Server**: Not started yet.\n"), true);
check("waiting line: the status is the reason, said once", sent.includes("### Blocked or waiting\n\n- **RP3-api**: Waiting on hand-off. Medium priority, due Thu Dec 24. Not started yet.\n"), true);
check("no commit is mentioned above the notes to self", ["Code", "commit", "refactor", "CurareRMS"].filter((s) => sent.includes(s)), []);
check("code is a note to self: merges counted but not listed, no hash", note.endsWith("- WordPress update run: 4 steps done, none left.\n\nCode:\n\n- CurareRMS: 1 commit, 1 merge.\n\t- Mon Dec 14 · refactor: harden PTO logic\n%%\n"), true);
check("nothing internal above the notes to self", ["[[", "1464d77", "feature/pto-in-rms", "Home Page Tasks Plus", "task list", "Merge branch"].filter((s) => sent.includes(s)), []);
check("notes to self sit in an Obsidian comment, then the step counts", note.slice(note.indexOf("\n%%\n")).includes("- CurareRMS: on feature/pto-in-rms, nothing uncommitted.\n\nPending (finished, with steps still open):\n\n- Client batches: finished Thu Dec 17 (ticked in the task list), 2 steps still open.\n\nStep counts:\n\n- Client batches: 2 steps, none done yet.\n- Finished: all 2 steps done, 1 this week.\n- PTO time off: 1 of 3 steps done, 1 this week.\n- Ticked out: the one step done this week.\n- Staging Server: 1 step, none done yet.\n- RP3-api: 1 step, none done yet.\n- WordPress update run: 4 steps done, none left.\n\nCode:\n"), true);
check("notes to self: where the vault disagrees with itself", ["- Ticked out: every step is ticked, but it is still open in the task list.", "- Client batches: finished Thu Dec 17 (ticked in the task list), 2 steps still open.", "- Staging Server: no line in the task list."].map((l) => note.includes(l)), [true, true, true]);
// The review folder is scanned like any other, so the note must not add tasks.
check("the note holds no checkboxes", /^\s*[-*+] \[.\]/m.test(note), false);
const titled = buildReviewNote(buildReviewData({ today: TODAY, days: 7, repos: [], tasks: [task("- [ ] box", "Tickets/RP9-x/RP9.md"), task("- [ ] box", "Tickets/Plain.md")], tickets: [{ ...ticket("RP9-x", "Tickets/RP9-x/RP9.md", "Tickets/RP9-x"), title: "Vendor API – leads into the hopper", titled: true }, { ...ticket("Plain", "Tickets/Plain.md"), title: "A heading deep in the note" }] }), null);
check("a frontmatter title names the ticket, a heading does not", [titled.includes("- **Vendor API – leads into the hopper**: Not started yet."), titled.includes("- **Plain**: Not started yet.")], [true, true]);

// ------------------------------------------------- ticked with steps open
// A ticket's task ticked as done while checkboxes inside it are still open.
const watch = (lines: string[]): Ticket[] => {
  const watched = [ticket("Half", "Tickets/Half.md"), ticket("Whole", "Tickets/Whole.md"), ticket("Old", "Tickets/Old.md"), ticket("Bare", "Tickets/Bare.md")];
  const steps = [
    task("- [ ] Deploy `deploy-rms.sh`", "Tickets/Half.md"), task("- [ ] Tell Sami", "Tickets/Half.md"), task("- [x] Build ✅ 2026-12-10", "Tickets/Half.md"),
    task("- [x] Build ✅ 2026-12-10", "Tickets/Whole.md"),
    task("- [ ] Deploy", "Tickets/Old.md"), task("- [ ] Deploy", "Tickets/Bare.md"),
  ];
  const all = [...lines.map((line) => task(line)), ...steps];
  for (const t of watched) t.tasks = all.filter((x) => x.path === t.notePath);
  attachTrackers(watched, all);
  return watched;
};
const openLines = ["- [ ] Half [[Half]]", "- [ ] Whole [[Whole]]", "- [x] Old [[Old]] ✅ 2026-12-01", "- [ ] Bare [[Bare]]"];
const firstLook = newlyDoneWithOpenSteps(watch(openLines), null, TODAY);
check("the first look only takes stock", [[...firstLook.done], firstLook.warn.length], [["Old"], 0]);
const ticked = newlyDoneWithOpenSteps(watch(["- [x] Half [[Half]] ✅ 2026-12-17", "- [x] Whole [[Whole]] ✅ 2026-12-17", "- [x] Old [[Old]] ✅ 2026-12-01", "- [x] Bare [[Bare]]"]), firstLook.done, TODAY);
check("ticked with steps open: named, with the steps", ticked.warn.map((w) => [w.ticket.key, w.open.map((s) => s.description)]), [["Half", ["Deploy `deploy-rms.sh`", "Tell Sami"]], ["Bare", ["Deploy"]]]);
check("ticked with nothing open is fine", ticked.warn.some((w) => w.ticket.key === "Whole"), false);
check("it is said once: the next look is quiet", newlyDoneWithOpenSteps(watch(["- [x] Half [[Half]] ✅ 2026-12-17", "- [x] Whole [[Whole]] ✅ 2026-12-17", "- [x] Old [[Old]] ✅ 2026-12-01", "- [x] Bare [[Bare]]"]), ticked.done, TODAY).warn.length, 0);
check("unticked and ticked again is said again", newlyDoneWithOpenSteps(watch(["- [x] Half [[Half]] ✅ 2026-12-17", ...openLines.slice(1)]), newlyDoneWithOpenSteps(watch(openLines), ticked.done, TODAY).done, TODAY).warn.map((w) => w.ticket.key), ["Half"]);
check("a tick stamped with an earlier day is not news", newlyDoneWithOpenSteps(watch(["- [x] Half [[Half]] ✅ 2026-12-10", ...openLines.slice(1)]), firstLook.done, TODAY).warn.length, 0);
check("open steps are the ticket's own checkboxes, not its line in the task list", openSteps(watch(openLines)[0]).map((s) => s.path), ["Tickets/Half.md", "Tickets/Half.md"]);

// Done is the owner's call: the tracker is ticked when the branch is merged.
// Steps left over are follow-up, and never bring the ticket back to "open".
const doneLists = buildReviewData({
  today: TODAY, days: 7, repos: [],
  tickets: [
    ticket("Old done", "Tickets/Old done.md"), ticket("Wrapped", "Tickets/Wrapped.md"),
    ticket("Dropped", "Tickets/Dropped.md"), ticket("Handed over", "Tickets/Handed over.md", null, "waiting on Jerry"),
  ],
  tasks: [
    task("- [x] Old done [[Old done]] 📅 2026-12-01 ✅ 2026-12-01"),
    task("- [ ] box", "Tickets/Old done.md"), task("- [x] box ✅ 2026-12-16", "Tickets/Old done.md"),
    task("- [x] Wrapped [[Wrapped]] ✅ 2026-12-01"),
    task("- [x] box ✅ 2026-12-16", "Tickets/Wrapped.md"),
    task("- [-] Dropped [[Dropped]] 📅 2026-12-01"),
    task("- [ ] box", "Tickets/Dropped.md"),
    task("- [x] Handed over [[Handed over]] 📅 2026-12-15 ✅ 2026-12-15"),
    task("- [ ] box", "Tickets/Handed over.md"),
  ],
});
const doneNote = buildReviewNote(doneLists, null);
check("done in an earlier week is not finished again", [keys(doneLists.tickets.finished), keys(doneLists.tickets.pending)], [["Wrapped", "Handed over"], ["Old done"]]);
check("finished in an earlier week: not brought up again in what is sent, listed for the owner", [doneNote.slice(0, doneNote.indexOf("\n%%\n")).includes("Old done"), doneNote.includes("\nPending (finished, with steps still open):\n\n- Old done: finished Tue Dec 1 (ticked in the task list), 1 step still open.\n- Handed over: finished Tue Dec 15 (ticked in the task list), 1 step still open.\n")], [false, true]);
check("the last follow-up step ends the follow-up, not the ticket a second time", doneNote.includes("- **Wrapped**: Remaining work finished Wed Dec 16.\n"), true);
check("follow-up that waits on someone is listed as waiting", doneNote.includes("### Blocked or waiting\n\n- **Handed over**: Waiting on Jerry. Follow-up on finished work.\n"), true);
check("a closed tracker's due date is never shown as outstanding", [doneNote.includes("- **Dropped**: Not started yet.\n"), /\bdue\b|overdue/.test(doneNote.slice(0, doneNote.indexOf("\n%%\n")))], [true, false]);
check("pending is not in the headline", reviewHeadline(doneLists), "2 finished · 0 in progress · 1 still to do · 1 blocked or waiting");

// A ticket that names its branch is done when git has it merged, and not
// before: the merge outranks the tick, in both directions.
const onBranch = (key: string, branch: string): Ticket => ({ ...ticket(key, `Tickets/${key}.md`), branch });
const gitLists = buildReviewData({
  today: TODAY, days: 7, repos: [],
  branches: [
    { branch: "feature/shipped", merged: "2026-12-16", error: null },
    { branch: "feature/early", merged: null, error: null },
    { branch: "feature/all", merged: null, error: null },
    { branch: "feature/old", merged: "2026-11-30", error: null },
    { branch: "feature/clean", merged: "2026-12-17", error: null },
    { branch: "feature/gone", merged: null, error: "no such branch in the review's repositories" },
  ],
  tickets: [
    onBranch("Shipped", "feature/shipped"), onBranch("Ticked early", "feature/early"), onBranch("All ticked", "feature/all"),
    onBranch("Old merge", "feature/old"), onBranch("Clean", "feature/clean"), onBranch("Gone", "feature/gone"),
  ],
  tasks: [
    task("- [ ] Shipped [[Shipped]] 📅 2026-12-20"),
    task("- [ ] box", "Tickets/Shipped.md"), task("- [x] box ✅ 2026-12-14", "Tickets/Shipped.md"),
    task("- [x] Ticked early [[Ticked early]] 📅 2026-12-10 ✅ 2026-12-16"),
    task("- [ ] box", "Tickets/Ticked early.md"), task("- [x] box ✅ 2026-11-20", "Tickets/Ticked early.md"),
    task("- [x] All ticked [[All ticked]] ✅ 2026-12-16"),
    task("- [x] box ✅ 2026-12-16", "Tickets/All ticked.md"),
    task("- [x] Old merge [[Old merge]] ✅ 2026-11-30"),
    task("- [x] Clean [[Clean]] ✅ 2026-12-17"),
    task("- [x] Gone [[Gone]] ✅ 2026-12-15"),
  ],
});
const gitNote = buildReviewNote(gitLists, null);
const gitSent = gitNote.slice(0, gitNote.indexOf("\n%%\n"));
check("merged is done, ticked or not; ticked is not done while unmerged", [keys(gitLists.tickets.finished), keys(gitLists.tickets.pending), keys(gitLists.tickets.active), keys(gitLists.tickets.queued)], [["Clean", "Shipped", "Gone"], ["Shipped"], ["All ticked"], ["Ticked early"]]);
check("done lines carry the day of the merge", gitSent.includes("### Done this week\n\n- **Clean**: Finished Thu Dec 17.\n- **Shipped**: Finished Wed Dec 16. Wrap-up tasks to follow.\n- **Gone**: Finished Tue Dec 15.\n\n### In progress\n"), true);
check("an unmerged branch is work left, whatever is ticked", gitSent.includes("### In progress\n\n- **All ticked**: All planned work done, not closed out yet.\n\n### Still to do\n\n- **Ticked early**: About half done.\n"), true);
check("merged before the window is old news", gitNote.includes("Old merge"), false);
check("git headline", reviewHeadline(gitLists), "3 finished · 1 in progress · 1 still to do · nothing blocked");
check("notes to self: where git and the task list disagree", [
  "- Shipped: finished Wed Dec 16 (feature/shipped merged), 1 step still open.",
  "- Shipped: feature/shipped is merged, so it is listed as finished. Its line in the task list is still open.",
  "- Ticked early: ticked in the task list, but feature/early is not merged, so it is not listed as finished.",
  "- All ticked: ticked in the task list, but feature/all is not merged, so it is not listed as finished.",
  "- Could not check the branch feature/gone (no such branch in the review's repositories), so the task list decides whether its ticket is done.",
].map((l) => gitNote.includes(`${l}\n`)), [true, true, true, true, true]);
check("no branch name above the notes to self", /feature\//.test(gitSent), false);

// How far along a ticket is, in words: n of 10 steps done, one ticked this week.
const farTasks: Task[] = [], farTickets: Ticket[] = [];
for (const n of [1, 2, 4, 6, 7, 9]) {
  const path = `Tickets/Far ${n}.md`;
  farTickets.push(ticket(`Far ${n}`, path));
  for (let i = 0; i < 10; i++) farTasks.push(task(i < n ? `- [x] box ✅ ${i === 0 ? "2026-12-16" : "2026-11-01"}` : "- [ ] box", path));
}
const far = buildReviewNote(buildReviewData({ today: TODAY, days: 7, repos: [], tasks: farTasks, tickets: farTickets }), null);
check("how far along, in words", ["- **Far 1**: Just started.", "- **Far 2**: About a third done.", "- **Far 4**: About half done.", "- **Far 6**: About half done.", "- **Far 7**: Mostly done.", "- **Far 9**: Nearly finished."].map((l) => far.includes(`${l}\n`)), [true, true, true, true, true, true]);
check("the counts behind the words are kept for the owner", far.slice(far.indexOf("\n%%\n")).includes("- Far 4: 4 of 10 steps done, 1 this week.\n"), true);

const prompt = buildReviewPrompt(data);
check("the prompt is for managers, forbids tools, and carries the body", ["The managers are not technical", "Do not use any tools", "### Done this week", "**Needs attention:**"].map((s) => prompt.includes(s)), [true, true, true, true]);
check("the prompt keeps the bookkeeping out of the summary", ["Never mention steps, checklists or boxes", "never say ticked or unticked", "No technical or bookkeeping terms"].map((s) => prompt.includes(s)), [true, true, true]);
check("the prompt carries the steps behind the counts", prompt.includes("WordPress update run\n  Done this week:\n  - Home page loads\n"), true);
check("the prompt leaves the notes to self out", prompt.includes("Notes to self"), false);

const emptyData = buildReviewData({ today: TODAY, days: 7, tasks: [], tickets: [], repos: [] });
const empty = buildReviewNote(emptyData, null);
check("an empty week says so, section by section", ["Nothing was finished this week.", "Nothing else was worked on this week.", "Nothing is blocked."].map((s) => empty.includes(s)), [true, true, true]);
check("empty optional sections are left out", ["### Still to do", "### On hold", "Code:"].filter((s) => empty.includes(s)), []);
check("no repositories is a note to self, not a line for managers", empty.includes("- No code repositories set."), true);
check("a week with no steps has no step counts", empty.includes("Step counts:"), false);
check("empty headline", reviewHeadline(emptyData), "0 finished · 0 in progress · nothing blocked");

const dirty: RepoActivity = { ...repo, uncommitted: 3, commits: [] };
const dirtyNote = buildReviewNote({ ...data, repos: [dirty] }, null);
check("a quiet repository", dirtyNote.endsWith("\nCode:\n\n- CurareRMS: no commits this week.\n%%\n"), true);
check("uncommitted files are a note to self", dirtyNote.slice(dirtyNote.indexOf("\n%%\n")).includes("- CurareRMS: on feature/pto-in-rms, 3 files with uncommitted changes.\n"), true);
const unreadable = buildReviewNote({ ...data, repos: [{ ...repo, commits: [], error: "not a git repository" }] }, null);
check("an unreadable repository is a note to self, not fatal", [unreadable.includes("Code:"), unreadable.slice(unreadable.indexOf("\n%%\n")).includes("- Could not read /code/CurareRMS: not a git repository\n")], [false, true]);
check("text that would close the comment early is defused", buildReviewNote({ ...data, repos: [{ ...repo, branch: "odd%%name" }] }, null).includes("on odd% %name,"), true);

// ------------------------------------------------------------- git reader
async function gitReader(): Promise<void> {
  const calls: string[][] = [];
  const ok = await collectRepoActivity(async (args) => {
    calls.push(args);
    if (args.includes("log")) return log;
    if (args.includes("rev-parse")) return "feature/pto-in-rms\n";
    return " M a.php\n?? b.php\n";
  }, "/code/CurareRMS/", "2026-12-10");
  check("name is the folder", ok.name, "CurareRMS");
  check("commits, branch and dirty count", [ok.commits.length, ok.branch, ok.uncommitted, ok.error], [3, "feature/pto-in-rms", 2, null]);
  check("since is pinned to midnight", calls[0].includes("--since=2026-12-10T00:00:00"), true);
  check("the format matches the parser", calls[0].includes(`--pretty=format:${GIT_LOG_FORMAT}`), true);
  check("stashes and tags are not walked", [calls[0].includes("--all"), calls[0].includes("--branches")], [false, true]);

  const bad = await collectRepoActivity(async () => { throw new Error("fatal: not a git repository"); }, "/nope", "2026-12-10");
  check("a failing git is caught", [bad.commits.length, bad.error], [0, "fatal: not a git repository"]);

  const detached = await collectRepoActivity(async (args) => (args.includes("rev-parse") ? "HEAD\n" : ""), "/code/x", "2026-12-10");
  check("a detached HEAD has no branch name", detached.branch, null);

  // A small made-up repository: what each git question answers.
  const tips: Record<string, string> = {
    "refs/heads/develop": "D", "refs/heads/main": "M",
    "refs/heads/feature/pto": "T1", "refs/heads/feature/fresh": "T2", "refs/heads/feature/wip": "T3", "refs/heads/feature/ff": "T4",
    "refs/remotes/origin/feature/remote": "T5",
    "M1^1": "P", "N1^1": "T4", "M2^1": "Q",
  };
  const reflogs: Record<string, string> = {
    "refs/heads/feature/pto": "merge develop: Merge made\ncommit: feat\nbranch: Created from refs/heads/develop\n",
    "refs/heads/feature/fresh": "branch: Created from feature/php-warning-noise\n",
    "refs/heads/feature/wip": "commit: wip\nbranch: Created from refs/heads/develop\n",
    "refs/heads/feature/ff": "commit: feat\nbranch: Created from refs/heads/develop\n",
  };
  const ancestors = new Set(["T1>D", "T1>M", "T2>D", "T2>M", "T4>D", "T4>M", "T5>M"]);
  const firsts: Record<string, string> = { "T1..D": "M1\nX\n", "T1..M": "", "T4..D": "N1\n", "T4..M": "M2\nY\n", "T5..M": "M2\n" };
  const days: Record<string, string> = { T1: "2026-12-18", M1: "2026-12-18", T4: "2026-12-08", M2: "2026-12-09" };
  const asked: string[][] = [];
  const fake = async (all: string[]): Promise<string> => {
    asked.push(all);
    const args = all.slice(2);
    const no = (): never => { throw new Error("exit 1"); };
    if (args[0] === "rev-parse") return tips[args[3].replace("^{commit}", "")] ?? no();
    if (args[0] === "reflog") return reflogs[args[3]] ?? "";
    if (args[0] === "merge-base") return ancestors.has(`${args[2]}>${args[3]}`) ? "" : no();
    if (args[0] === "rev-list") return firsts[args[4]] ?? "";
    if (args[0] === "log") return `${days[args[4]] ?? no()}\n`;
    return no();
  };
  const states = await collectBranchStates(fake, ["/code/x"], ["feature/pto", "feature/fresh", "feature/wip", "feature/ff", "feature/remote", "feature/none", "--upload-pack=x"]);
  check("a branch merged with a merge commit: the day of the merge", states[0], { branch: "feature/pto", merged: "2026-12-18", error: null });
  check("a branch only just created is not merged, though its commit is in main", states[1], { branch: "feature/fresh", merged: null, error: null });
  check("a branch with commits that are not in develop or main", states[2], { branch: "feature/wip", merged: null, error: null });
  check("a fast-forward: the day of its last commit, the earliest of the targets", states[3], { branch: "feature/ff", merged: "2026-12-08", error: null });
  check("a branch that is only on the remote", states[4], { branch: "feature/remote", merged: "2026-12-09", error: null });
  check("no such branch", states[5], { branch: "feature/none", merged: null, error: "no such branch in the review's repositories" });
  check("a name that is not a branch never reaches git", [states[6].error, asked.some((a) => a.some((x) => x.includes("upload-pack")))], ["not a branch name", false]);
  check("every git call names the repository first", asked.every((a) => a[0] === "-C" && a[1] === "/code/x"), true);
  check("no repository set", (await collectBranchStates(fake, [], ["feature/pto"]))[0].error, "no code repository is set");
}

// --------------------------------------------------------------- settings
check("repo paths keep their leading slash", parsePathList("/home/me/code/a\n\n  ~/b  \n"), ["/home/me/code/a", "~/b"]);
check("old settings gain the review defaults", (() => { const s = mergeSettings({}); return [s.reviewFolder, s.reviewDays, s.reviewRepoPaths]; })(), ["Weekly Reviews", 7, []]);
check("stored review settings are kept", (() => { const s = mergeSettings({ reviewDays: 14, reviewRepoPaths: ["/a", "", 3] }); return [s.reviewDays, s.reviewRepoPaths]; })(), [14, ["/a"]]);
check("a nonsense day count is reset", mergeSettings({ reviewDays: 0 }).reviewDays, 7);

void gitReader().then(() => {
  console.log(`  ${pass} passed, ${failures.length} failed`);
  if (failures.length > 0) {
    for (const f of failures) console.log(`  ✗ ${f}`);
    process.exit(1);
  }
});
