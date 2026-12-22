import { DEFAULT_SETTINGS, adoptClient, keepOtherVaults, mergeSettings } from "../src/settings";
import { isOpenTicket } from "../src/ticketLinks";
import { estimateFrom, timeTagsFrom } from "../src/ticketStore";
import { buildReviewData, buildReviewNote, buildReviewPrompt, dayNotes, reviewTickets, timeNotes, timeSection } from "../src/weeklyReview";
import {
  allotTime,
  attachTime,
  cardTime,
  formatDollars,
  formatMinutes,
  generalLabel,
  generalTags,
  leftOf,
  leftShort,
  noteTags,
  parseEstimate,
  ticketTags,
  timeTag,
  weekLine,
  type TimeEntry,
} from "../src/timeLog";
import type { Task, Ticket } from "../src/types";

let pass = 0;
const failures: string[] = [];
function check(name: string, actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; return; }
  failures.push(`${name}\n    expected: ${e}\n    actual:   ${a}`);
}

const ticket = (key: string, timeTags: string[] = [], estimate: number | null = null): Ticket => ({
  key, title: key, titled: false, notePath: `Tickets/${key}.md`, folderPath: null, notes: [`Tickets/${key}.md`], status: null, backlog: false, waiting: null, priority: null, branch: null, timeTags, estimate, time: null, date: null, tags: [], tasks: [], tracker: null, mtime: 0,
});
const entry = (date: string, minutes: number, notes: string, project = "Curare dev/programming", ticket: TimeEntry["ticket"] = null): TimeEntry => ({ date, minutes, project, notes, ticket });

// -------------------------------------------------------------------- tags
check("a tag and a name compare the same way", ["PTO time off", "#pto-time-off", " #PTO ", "RMS entry without login - security fix", "RP3_HR/API", "###"].map(timeTag), ["pto-time-off", "pto-time-off", "pto", "rms-entry-without-login-security-fix", "rp3-hr-api", ""]);
check("tags in notes", noteTags("#pto final changes, then #RSA_upload. PR #123, a word#not, a&#x27;b, ##heading and #pto again"), ["pto", "rsa-upload"]);
check("notes with no tag", noteTags("- weekly updates (will be less time going forward)"), []);
check("a ticket answers to its codes, then its name", [ticketTags(ticket("PTO time off", ["pto", "timeoff"])), ticketTags(ticket("RP1")), ticketTags(ticket("pto", ["pto"]))], [["pto", "timeoff", "pto-time-off"], ["rp1"], ["pto"]]);
check("codes on the time_tag line, or its old name: a word, a list, a comma list, a # in front", [timeTagsFrom({ time_tag: "new", zoho: "old" }), timeTagsFrom({ time_tag: null, zoho: "pto" }), timeTagsFrom({ zoho: ["PTO", "#time off"] }), timeTagsFrom({ zoho_tag: "pto, #rsa" }), timeTagsFrom({ zoho: 350 }), timeTagsFrom({ zoho: null }), timeTagsFrom({})], [["new"], ["pto"], ["pto", "time-off"], ["pto", "rsa"], ["350"], [], []]);
check("estimates are hours unless they say otherwise", [20, 2.5, "20", "20h", "1h 30m", "90m", "1:30", "2 hours", "45 min", "1.5h"].map(parseEstimate), [1200, 150, 1200, 1200, 90, 90, 90, 120, 45, 90]);
check("no estimate", [null, undefined, "", "soon", 0, -3, "0", true].map(parseEstimate), [null, null, null, null, null, null, null, null]);
check("the first estimate line that makes sense", [estimateFrom({ estimate: 20 }), estimateFrom({ estimate: "tbd", estimated_hours: "8" }), estimateFrom({})], [1200, 480, null]);

// ---------------------------------------------------------------- sharing
const pto = ticket("PTO time off", ["pto"], 40 * 60);
const rsa = ticket("Add the RSA to Affiliation Records", ["rsa"]);
const rp1 = ticket("RP1");
const idle = ticket("Staging server");
const tickets = [pto, rsa, rp1, idle];
const entries = [
  entry("2026-11-30", 600, "- first cut #pto"),
  entry("2026-12-14", 120, "- preparing PTO code #PTO"),
  entry("2026-12-17", 60, "- fixed affiliates RSA upload issue #rsa"),
  entry("2026-12-18", 240, "- final changes #pto, then wired it into #rsa"),
  entry("2026-12-18", 210, "- email lead ingestion research"),
  entry("2026-12-18", 90, "- log rotation #logrotate"),
  entry("2026-12-18", 45, "", "RP1"),
  entry("2026-12-18", 30, "- named after the ticket", "PTO time off"),
  entry("2026-12-13", 60, "- the day before the week #rp1"),
  entry("2026-12-19", 60, "- the day after the week #rp1"),
];
const report = allotTime(entries, tickets, "2026-12-14", "2026-12-18");
check("time goes to the ticket whose tag is in the notes, a shared entry split evenly", report.rows.map((row) => [row.ticket.key, row.time.week, row.time.total]), [["PTO time off", 270, 870], ["Add the RSA to Affiliation Records", 180, 180], ["RP1", 45, 165]]);
check("the window is inclusive at both ends", [allotTime([entry("2026-12-14", 10, "#rp1"), entry("2026-12-18", 10, "#rp1")], tickets, "2026-12-14", "2026-12-18").rows[0].time.week], [20]);
check("an untagged entry goes by its project's name", [report.rows[2].time.week, allotTime([entry("2026-12-18", 30, "", "pto")], tickets, "2026-12-14", "2026-12-18").rows[0].ticket.key], [45, "PTO time off"]);
check("a tag in the notes outranks the project's name", allotTime([entry("2026-12-18", 30, "#rsa", "RP1")], tickets, "2026-12-14", "2026-12-18").rows.map((row) => row.ticket.key), ["Add the RSA to Affiliation Records"]);
check("untagged time is kept apart", report.untagged, { week: 210, total: 210 });
check("a tag no ticket has is named, not lost", report.unknown, [{ tag: "logrotate", time: { week: 90, total: 90 } }]);
check("everything logged", report.all, { week: 795, total: 1515 });
check("entries that name two tickets are counted", report.shared, 1);
check("a ticket with no time is not in the rows", report.rows.some((row) => row.ticket === idle), false);
check("two tickets with the same code share its time", allotTime([entry("2026-12-18", 60, "#dup")], [ticket("A", ["dup"]), ticket("B", ["dup"])], "2026-12-14", "2026-12-18").rows.map((row) => [row.ticket.key, row.time.week]), [["A", 30], ["B", 30]]);
check("no entries, no time", allotTime([], tickets, "2026-12-14", "2026-12-18").all, { week: 0, total: 0 });

// ------------------------------------------------------------ general tags
// Work that belongs to no ticket: adding log rotation to the server, a meeting.
const GENERAL = ["server", "meeting"];
const mixed = [
  entry("2026-12-01", 120, "- patched the box #server"),
  entry("2026-12-18", 60, "- added logrotate for the WordPress log #server"),
  entry("2026-12-18", 60, "- 2026 wrapup", "Meeting"),
  entry("2026-12-18", 120, "- deploy day #pto #Server"),
  entry("2026-12-18", 30, "- a typo #sever"),
  entry("2026-12-18", 45, "- nothing said"),
];
const loose = allotTime(mixed, tickets, "2026-12-14", "2026-12-18", GENERAL);
check("a general tag takes the time of work that has no ticket", loose.general, [{ tag: "server", time: { week: 120, total: 240 } }, { tag: "meeting", time: { week: 60, total: 60 } }]);
check("an entry with a ticket's tag and a general one is split between them", [loose.rows.map((row) => [row.ticket.key, row.time.week]), loose.shared], [[["PTO time off", 60]], 1]);
check("a general tag is not an unknown one, and a typo still is", [loose.unknown.map((item) => item.tag), loose.untagged.week], [["sever"], 45]);
check("a project named after a general tag counts, with no tag in the notes", loose.general[1], { tag: "meeting", time: { week: 60, total: 60 } });
check("a general tag that is a word of the project's name counts too", (() => { const r = allotTime([entry("2026-12-18", 60, "- 2026 wrapup", "Curare Meeting"), entry("2026-12-18", 90, "- coding", "Curare dev/programming"), entry("2026-12-18", 30, "- not a word of it", "Meetings-ish serverless")], tickets, "2026-12-14", "2026-12-18", GENERAL); return [r.general, r.untagged.week]; })(), [[{ tag: "meeting", time: { week: 60, total: 60 } }], 120]);
check("a tag in the notes outranks a word of the project's name", allotTime([entry("2026-12-18", 60, "#pto", "Curare Meeting")], tickets, "2026-12-14", "2026-12-18", GENERAL).general, []);
check("without the list, the same tag is unknown", allotTime(mixed, tickets, "2026-12-14", "2026-12-18").unknown.map((item) => item.tag), ["server", "sever"]);
check("a ticket's own tag wins over a general tag of the same name", (() => { const r = allotTime([entry("2026-12-18", 60, "#pto")], tickets, "2026-12-14", "2026-12-18", ["pto"]); return [r.rows.map((row) => row.ticket.key), r.general]; })(), [["PTO time off"], []]);
check("general tags from the settings box or a stored list", [generalTags("server, #Meeting  admin,, server"), generalTags(["Server", 3, "#ops stuff", ""]), generalTags(null), generalTags("")], [["server", "meeting", "admin"], ["server", "ops-stuff"], [], []]);
check("the week in a line: general time is not flagged", weekLine(loose), "This week: 5h 15m, 45m of it with no ticket. Not a known tag: #sever.");
check("general tags in the notes to self, after the tickets", timeNotes(buildReviewData({ today: "2026-12-18", days: 5, tasks: [], tickets: [], repos: [], time: { report: loose, error: null, showLeft: false } })), [
  "PTO time off: 1h this week, 1h in total.",
  "#server: 2h this week, 4h in total.",
  "#meeting: 1h this week, 1h in total.",
  "#sever: 30m this week. Not a known tag: no ticket has it, and it is not one of the general tags.",
  "No ticket: 45m.",
  "All time logged this week: 5h 15m.",
  "1 entry carries more than one tag, so the time is split evenly between them.",
]);

attachTime(tickets, report);
check("time is put on each ticket, zeros where there is none", tickets.map((t) => t.time), [{ week: 270, total: 870 }, { week: 180, total: 180 }, { week: 45, total: 165 }, { week: 0, total: 0 }]);

// ---------------------------------------------------------------- wording
check("minutes in words", [0, 15, 60, 90, 795, 59.6, 1200, -5].map(formatMinutes), ["0h", "15m", "1h", "1h 30m", "13h 15m", "1h", "20h", "0h"]);
check("what is left of an estimate", [leftOf(2400, 870), leftOf(600, 870), leftOf(null, 870), leftOf(870, 870)], ["25h 30m left of 40h", "4h 30m over the 10h estimate", "", "0h left of 14h 30m"]);
check("the short form", [leftShort(2400, 870), leftShort(600, 870), leftShort(null, 1)], ["25h 30m left", "4h 30m over", ""]);
check("a ticket card: tag, this week, total, and what is left when asked", [cardTime(pto, false), cardTime(pto, true), cardTime(rp1, true), cardTime(idle, true)], ["#pto · 4h 30m this week · 14h 30m total", "#pto · 4h 30m this week · 14h 30m total · 25h 30m left", "45m this week · 2h 45m total", ""]);
check("a card with a code and no time shows the code", cardTime({ ...ticket("New", ["new"]), time: { week: 0, total: 0 } }, false), "#new");
check("the total is not repeated when it is all this week's", cardTime(rsa, false), "#rsa · 3h this week");
check("time before this week only", cardTime({ ...ticket("Old"), time: { week: 0, total: 600 } }, false), "10h total");
check("an estimate with nothing logged", cardTime({ ...ticket("Est", [], 300), time: { week: 0, total: 0 } }, true), "5h left");
check("no card time before HoboZoho has been read", cardTime(ticket("Unread", ["x"], 300), true), "");
check("the week in a line", weekLine(report), "This week: 13h 15m, 3h 30m of it with no ticket. Not a known tag: #logrotate.");
check("a clean week", weekLine(allotTime([entry("2026-12-18", 60, "#pto")], tickets, "2026-12-14", "2026-12-18")), "This week: 1h.");
check("an empty week says nothing", weekLine(allotTime([entry("2026-11-30", 60, "#pto")], tickets, "2026-12-14", "2026-12-18")), "");

// ------------------------------------------------------- the weekly review
const reviewOf = (time: Parameters<typeof buildReviewData>[0]["time"]) => buildReviewData({ today: "2026-12-18", days: 5, tasks: [], tickets: [], repos: [], time });
const withTime = reviewOf({ report, error: null, showLeft: false });
check("hours per ticket, then what belongs to none", timeNotes(withTime), [
  "PTO time off: 4h 30m this week, 14h 30m in total.",
  "Add the RSA to Affiliation Records: 3h this week, 3h in total.",
  "RP1: 45m this week, 2h 45m in total.",
  "#logrotate: 1h 30m this week. Not a known tag: no ticket has it, and it is not one of the general tags.",
  "No ticket: 3h 30m.",
  "All time logged this week: 13h 15m.",
  "1 entry carries more than one tag, so the time is split evenly between them.",
]);
check("what is left is said only when asked for", timeNotes(reviewOf({ report, error: null, showLeft: true }))[0], "PTO time off: 4h 30m this week, 14h 30m in total, 25h 30m left of 40h.");
const note = buildReviewNote(withTime, null);
const sent = note.slice(0, note.indexOf("\n%%\n"));
check("the notes to self keep their own list", note.includes("\nTime:\n\n- PTO time off: 4h 30m this week, 14h 30m in total.\n"), true);

// What is sent: a ticket's week and its total, general work's week alone.
const sentTime = buildReviewData({ today: "2026-12-18", days: 5, tasks: [], tickets: [], repos: [], time: { report: loose, error: null, showLeft: true } });
check("sent: tickets with this week and the total, general work with this week only, then the rest and the sum", timeSection(sentTime), [
  "## Time this week",
  "",
  "- **PTO time off**: 1h this week, 1h in total.",
  "- **Server upkeep**: 2h this week.",
  "- **Meetings**: 1h this week.",
  "- **Other work**: 1h 15m this week.",
  "- **Total**: 5h 15m this week.",
  "",
]);
check("sent: general work never carries a running total", timeSection(sentTime).filter((line) => /Server|Meetings/.test(line)).some((line) => /total/i.test(line)), false);
check("sent: a ticket's total counts the weeks before", timeSection(withTime).slice(2, 5), ["- **PTO time off**: 4h 30m this week, 14h 30m in total.", "- **Add the RSA to Affiliation Records**: 3h this week, 3h in total.", "- **RP1**: 45m this week, 2h 45m in total."]);
check("sent: a tag nothing answers to is other work, and is not named", [timeSection(withTime).slice(5), timeSection(withTime).join("\n").includes("logrotate")], [["- **Other work**: 5h this week.", "- **Total**: 13h 15m this week.", ""], false]);
check("sent: no tag jargon, no estimate, no HoboZoho", /#|left of|zoho/i.test(timeSection(sentTime).join("\n").replace("## Time", "")), false);
check("sent: a week with nothing tagged is the total alone", timeSection(reviewOf({ report: allotTime([entry("2026-12-18", 90, "- untagged"), entry("2026-12-17", 30, "#typo")], tickets, "2026-12-14", "2026-12-18", GENERAL), error: null, showLeft: false })), ["## Time this week", "", "- **Total**: 2h this week.", ""]);
check("sent: a ticket with time only in earlier weeks is left out", timeSection(reviewOf({ report: allotTime([entry("2026-11-30", 600, "#pto"), entry("2026-12-18", 60, "#rsa")], tickets, "2026-12-14", "2026-12-18"), error: null, showLeft: false })), ["## Time this week", "", "- **Add the RSA to Affiliation Records**: 1h this week, 1h in total.", "- **Total**: 1h this week.", ""]);
check("sent: the section sits after the details and before the notes to self", [sent.indexOf("## Details") < sent.indexOf("## Time this week"), sent.trimEnd().endsWith("- **Total**: 13h 15m this week."), note.indexOf("## Time this week") < note.indexOf("\n%%\n")], [true, true, true]);
check("sent: nothing when HoboZoho is off, failed, or the week is empty", [timeSection(reviewOf(null)), timeSection(reviewOf({ report: null, error: "offline", showLeft: false })), timeSection(reviewOf({ report: allotTime([entry("2026-11-30", 60, "#pto")], tickets, "2026-12-14", "2026-12-18"), error: null, showLeft: false }))], [[], [], []]);
check("sent: a ticket goes by its title when it has one", timeSection(reviewOf({ report: allotTime([entry("2026-12-18", 60, "#rp3")], [{ ...ticket("RP3", ["rp3"]), title: "HospitalRecruiting.com API", titled: true }], "2026-12-14", "2026-12-18"), error: null, showLeft: false }))[2], "- **HospitalRecruiting.com API**: 1h this week, 1h in total.");
check("general tags in words", ["server", "meeting", "admin", "wordpress", "on-call", "ops", "constructor"].map(generalLabel), ["Server upkeep", "Meetings", "Admin", "WordPress", "On call", "Ops", "Constructor"]);
check("HoboZoho off: nothing is said", [timeNotes(reviewOf(null)), buildReviewNote(reviewOf(undefined), null).includes("Zoho"), buildReviewNote(reviewOf(undefined), null).includes("## Time")], [[], false, false]);
check("a failed reading is said, with the reason", timeNotes(reviewOf({ report: null, error: "HoboZoho isn't running at http://localhost:4747.", showLeft: false })), ["Could not be read. HoboZoho isn't running at http://localhost:4747."]);
check("a week with nothing logged", timeNotes(reviewOf({ report: allotTime([], [], "2026-12-14", "2026-12-18"), error: null, showLeft: false })), ["Nothing is logged for these days."]);
check("text from an entry cannot close the comment block", timeNotes(reviewOf({ report: allotTime([entry("2026-12-18", 60, "#a")], [ticket("A %% [[b]]", ["a"])], "2026-12-14", "2026-12-18"), error: null, showLeft: false }))[0], "A % % \\[\\[b]]: 1h this week, 1h in total.");


// ------------------------------------------------------- the ticket picked
const choice = (path: string, tags: string[] = [], name = "x"): TimeEntry["ticket"] => ({ path, tags, name });
const pickedRows = (entries: TimeEntry[], list = tickets) => { const r = allotTime(entries, list, "2026-12-14", "2026-12-18", GENERAL); return [r.rows.map((row) => row.ticket.key), r.general.map((g) => g.tag), r.unknown.map((u) => u.tag), r.untagged.week]; };
check("the ticket picked in HoboZoho wins over the notes and the project", pickedRows([entry("2026-12-18", 60, "#rsa", "Curare Meeting", choice("Tickets/PTO time off.md"))]), [["PTO time off"], [], [], 0]);
check("any note in the ticket's folder will do", pickedRows([entry("2026-12-18", 60, "", "Dev", choice("Tickets/F/extra.md"))], [{ ...ticket("F"), notes: ["Tickets/F/F.md", "Tickets/F/extra.md"] }]), [["F"], [], [], 0]);
check("a ticket whose note moved is found by its tag", pickedRows([entry("2026-12-18", 60, "", "Dev", choice("Old/Place.md", ["pto"]))]), [["PTO time off"], [], [], 0]);
check("a general tag that was picked", pickedRows([entry("2026-12-18", 60, "", "Dev", choice("", ["server"]))]), [[], ["server"], [], 0]);
check("a picked ticket that is gone leaves the entry to its notes", [pickedRows([entry("2026-12-18", 60, "#rsa", "Dev", choice("Gone.md", ["gone"]))]), pickedRows([entry("2026-12-18", 60, "", "Dev", choice("Gone.md", ["gone"]))])], [[["Add the RSA to Affiliation Records"], [], [], 0], [[], [], [], 60]]);

// ----------------------------------------------------------------- to bill
check("dollars", [102000, 102050, 0, 5].map(formatDollars), ["$1,020", "$1,020.50", "$0", "$0.05"]);
const owed = { minutes: 765, cents: 102000 };
check("the week's line ends with what to bill", weekLine(allotTime([entry("2026-12-18", 60, "#pto")], tickets, "2026-12-14", "2026-12-18"), owed), "This week: 1h. Not billed yet: 12h 45m, $1,020.");
check("a new week still says what to bill, and says nothing once all is billed", [weekLine(allotTime([], tickets, "2026-12-14", "2026-12-18"), owed), weekLine(allotTime([], tickets, "2026-12-14", "2026-12-18"), { minutes: 0, cents: 0 })], ["Not billed yet: 12h 45m, $1,020.", ""]);

// ------------------------------------------------- the review, with the notes
const secret = [
  entry("2026-12-16", 120, "#pto\n- preparing PTO code\n- asked %% management", "Dev"),
  entry("2026-12-18", 60, "wrapup <b>", "Curare Meeting"),
  entry("2026-12-18", 30, "#pto #server", "Dev"),
  entry("2026-12-18", 15, "loose end", "Dev"),
];
const full = reviewOf({ report: allotTime(secret, tickets, "2026-12-14", "2026-12-18", GENERAL), error: null, showLeft: false, unbilled: owed });
check("day by day: every entry as it was written, safely", dayNotes(full), [
  "- Wed Dec 16: 2h",
  "\t- 2h · PTO time off: preparing PTO code; asked % % management",
  "- Fri Dec 18: 1h 45m",
  "\t- 1h · Meetings: wrapup \\<b>",
  "\t- 30m · PTO time off and Server upkeep",
  "\t- 15m · Dev: loose end",
]);
const fullNote = buildReviewNote(full, null);
const fullSent = fullNote.slice(0, fullNote.indexOf("\n%%\n"));
check("what is sent carries no money and no raw notes", /\$|billed|preparing|wrapup|loose end|Day by day/i.test(fullSent), false);
check("the notes to self carry both", [fullNote.includes("- Not billed yet: 12h 45m, $1,020."), fullNote.includes("\nDay by day:\n\n- Wed Dec 16: 2h\n")], [true, true]);
check("what to bill is said in an empty week too", timeNotes(reviewOf({ report: allotTime([], [], "2026-12-14", "2026-12-18"), error: null, showLeft: false, unbilled: owed })), ["Nothing is logged for these days.", "Not billed yet: 12h 45m, $1,020."]);
const prompt = buildReviewPrompt(full);
check("the summary is told what was done, and never what it earned", [prompt.includes("PTO time off\n  - preparing PTO code"), prompt.includes("Meetings\n  - wrapup"), prompt.includes("Other work\n  - loose end"), /\$|1,020|Not billed/.test(prompt)], [true, true, true, false]);
check("no time, no word of it in the prompt", buildReviewPrompt(reviewOf(null)).includes("What the developer wrote down while working on it"), false);

// Time spent on a ticket is work on it, box ticked or not.
const step = { id: "Tickets/RP1.md:3", path: "Tickets/RP1.md", line: 3, raw: "- [ ] step", indent: "", bullet: "-", bulletGap: " ", boxGap: " ", trailing: "", status: "todo", description: "step", priority: "normal", due: null, scheduled: null, start: null, created: null, done: null, cancelled: null, recurrence: null, tags: [], ticket: null, trailer: "" } as Task;
const lists = (worked: Set<Ticket>, t = rp1) => { const l = reviewTickets([t], [step], "2026-12-14", "2026-12-18", [], worked); return [l.active.length, l.queued.length, l.waiting.length]; };
check("a ticket with time this week is in progress, not still to do", [lists(new Set()), lists(new Set([rp1]))], [[0, 1, 0], [1, 0, 0]]);
const parked = { ...rp1, waiting: "Jerry" };
check("one that waits on someone still waits", lists(new Set([parked]), parked), [0, 0, 1]);
const began = buildReviewData({ today: "2026-12-18", days: 5, tasks: [step], tickets: [rp1], repos: [], time: { report: allotTime([entry("2026-12-18", 60, "#rp1")], [rp1], "2026-12-14", "2026-12-18"), error: null, showLeft: false } });
check("and is not called \"not started\"", [began.tickets.active.length, buildReviewNote(began, null).includes("not started")], [1, false]);
const before = buildReviewData({ today: "2026-12-18", days: 5, tasks: [step], tickets: [rp1], repos: [], time: { report: allotTime([entry("2026-11-18", 60, "#rp1")], [rp1], "2026-12-14", "2026-12-18"), error: null, showLeft: false } });
check("time from an earlier week does not count", [before.tickets.active.length, before.tickets.queued.length], [0, 1]);

const ticked = { ...step, status: "done" } as Task;
const isOpen = (over: Partial<Ticket>) => isOpenTicket({ ...ticket("T"), ...over });
check("open for time: steps left, even when ticked as done; not ticked yet; or nothing to tick", [isOpen({ tasks: [step], tracker: ticked }), isOpen({ tasks: [ticked], tracker: step }), isOpen({ tasks: [] })], [true, true, true]);
check("closed for time: parked, all ticked, or ticked off with nothing left", [isOpen({ tasks: [step], backlog: true }), isOpen({ tasks: [ticked] }), isOpen({ tasks: [], tracker: ticked })], [false, false, false]);

// ---------------------------------------------------------------- settings
check("saving in one vault keeps what another picked meanwhile", (() => { const mine = mergeSettings({ hobozohoClients: { PMW: "PMW", Curare: "stale" }, hobozohoProjects: { Curare: "gone" } }); keepOtherVaults(mine, mergeSettings({ hobozohoClients: { PMW: "old", Curare: "Curare" }, hobozohoProjects: { PMW: "cleared here" } }), "PMW"); return [mine.hobozohoClients, mine.hobozohoProjects]; })(), [{ PMW: "PMW", Curare: "Curare" }, {}]);
const old = { zohoEnabled: true, zohoEnvPath: "~/.config/zoho.env", zohoDataCenter: "com", zohoProject: "Curare Physician Recruiting", zohoGeneralTags: ["server", "wordpress"], showTimeLeft: true };
check("the Zoho settings go, and what still matters is kept", (() => { const s = mergeSettings(old) as unknown as Record<string, unknown>; return [Object.keys(s).filter((k) => /^zoho/.test(k)), s.timeGeneralTags, s.showTimeLeft, s.hobozohoAddress, s.hobozohoClients]; })(), [["zohoProject"], ["server", "wordpress"], true, "http://localhost:4747", {}]);
check("the vault the old client is named after takes it, and no other does", (() => { const s = mergeSettings(old); const pmw = adoptClient(s, "PMW"); const kept = s.zohoProject; const curare = adoptClient(s, "Curare"); return [pmw, kept, curare, s.hobozohoClients, "zohoProject" in s, adoptClient(s, "Curare")]; })(), [false, "Curare Physician Recruiting", true, { Curare: "Curare Physician Recruiting" }, false, false]);
check("a client that was picked, or switched off, is not replaced", (() => { const s = mergeSettings({ ...old, hobozohoClients: { Curare: "" } }); adoptClient(s, "Curare"); return s.hobozohoClients; })(), { Curare: "" });
check("new settings: off everywhere, and nothing old in them", [mergeSettings({}).hobozohoClients, "zohoProject" in mergeSettings({}), adoptClient(mergeSettings({}), "Curare")], [{}, false, false]);
check("nonsense is reset", (() => { const s = mergeSettings({ hobozohoAddress: "http://evil.example", hobozohoClients: { a: 1, b: "B" }, hobozohoProjects: [] }); return [s.hobozohoAddress, s.hobozohoClients, s.hobozohoProjects]; })(), ["http://localhost:4747", { b: "B" }, {}]);
check("two vaults never share the defaults' own object", (() => { mergeSettings({}).hobozohoClients.x = "y"; return DEFAULT_SETTINGS.hobozohoClients; })(), {});
check("general tags: the defaults, a stored list tidied, and an emptied list kept empty", [mergeSettings({}).timeGeneralTags, mergeSettings({ timeGeneralTags: ["#Ops", "ops", 4, "on call"] }).timeGeneralTags, mergeSettings({ timeGeneralTags: [] }).timeGeneralTags, mergeSettings({ timeGeneralTags: "server" }).timeGeneralTags], [["server", "meeting", "admin"], ["ops", "on-call"], [], ["server", "meeting", "admin"]]);

console.log(`  ${pass} passed, ${failures.length} failed`);
if (failures.length > 0) {
  for (const f of failures) console.log(`  ✗ ${f}`);
  process.exit(1);
}
