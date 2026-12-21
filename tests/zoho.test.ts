import { DEFAULT_SETTINGS, mergeSettings } from "../src/settings";
import { estimateFrom, timeTagsFrom } from "../src/ticketStore";
import { buildReviewData, buildReviewNote, timeNotes, timeSection } from "../src/weeklyReview";
import {
  FRESH_MS,
  MAX_PAGES,
  RETRY_MS,
  ZohoTime,
  allotTime,
  attachTime,
  cardTime,
  credentialsFrom,
  dataCenter,
  describeState,
  fetchAccessToken,
  fetchTimeEntries,
  formatMinutes,
  generalLabel,
  generalTags,
  leftOf,
  leftShort,
  minutesOf,
  noteTags,
  ofProject,
  parseEnvFile,
  parseEstimate,
  ticketTags,
  timeTag,
  toEntry,
  weekLine,
  type Http,
  type HttpRequest,
  type TimeEntry,
  type ZohoSettings,
} from "../src/zoho";
import type { Ticket } from "../src/types";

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
const entry = (date: string, minutes: number, notes: string, task = "Curare dev/programming", project = "Curare"): TimeEntry => ({ date, minutes, task, project, customer: project, notes });

// ------------------------------------------------------ the credentials file
const env = parseEnvFile(["# keys", "export ZOHO_CLIENT_ID=1000.ABC", "ZOHO_CLIENT_SECRET='s3=cret'", '  export ZOHO_REFRESH_TOKEN="1000.ref"  ', "", "ZOHO_ORG_ID=42", "not a line", "=nothing"].join("\n"));
check("env file: export, quotes, comments and '=' inside a value", env, { ZOHO_CLIENT_ID: "1000.ABC", ZOHO_CLIENT_SECRET: "s3=cret", ZOHO_REFRESH_TOKEN: "1000.ref", ZOHO_ORG_ID: "42" });
check("credentials are read from it", credentialsFrom(env), { clientId: "1000.ABC", clientSecret: "s3=cret", refreshToken: "1000.ref", orgId: "42" });
const missing = (() => { try { credentialsFrom({ ZOHO_CLIENT_ID: "x", ZOHO_CLIENT_SECRET: "hush" }); return ""; } catch (err) { return (err as Error).message; } })();
check("what is missing is named, and nothing that is there is repeated", [missing, missing.includes("hush")], ["The credentials file has no ZOHO_REFRESH_TOKEN, ZOHO_ORG_ID.", false]);

// ----------------------------------------------------------------- entries
check("HH:mm is minutes", ["03:00", "1:30", "00:15", "02:30:00", " 4:05 "].map(minutesOf), [180, 90, 15, 150, 245]);
check("anything else is no time", ["", "abc", null, undefined, 3, "1.5"].map(minutesOf), [0, 0, 0, 0, 0, 0]);
check("an entry is read from Zoho's fields", toEntry({ log_date: "2026-12-18", log_time: "04:00", task_name: "Curare dev/programming", project_name: "P", customer_name: "C", notes: "- final #pto", user_name: "x" }), { date: "2026-12-18", minutes: 240, task: "Curare dev/programming", project: "P", customer: "C", notes: "- final #pto" });
check("an entry with no day, or that is no entry, is skipped", [toEntry({ log_time: "01:00" }), toEntry(null), toEntry("x")], [null, null, null]);
check("missing fields are empty, not a crash", toEntry({ log_date: "2026-12-18" }), { date: "2026-12-18", minutes: 0, task: "", project: "", customer: "", notes: "" });

// -------------------------------------------------------------------- tags
check("a tag and a name compare the same way", ["PTO time off", "#pto-time-off", " #PTO ", "RMS entry without login - security fix", "RP3_HR/API", "###"].map(timeTag), ["pto-time-off", "pto-time-off", "pto", "rms-entry-without-login-security-fix", "rp3-hr-api", ""]);
check("tags in notes", noteTags("#pto final changes, then #RSA_upload. PR #123, a word#not, a&#x27;b, ##heading and #pto again"), ["pto", "rsa-upload"]);
check("notes with no tag", noteTags("- weekly updates (will be less time going forward)"), []);
check("a ticket answers to its codes, then its name", [ticketTags(ticket("PTO time off", ["pto", "timeoff"])), ticketTags(ticket("RP1")), ticketTags(ticket("pto", ["pto"]))], [["pto", "timeoff", "pto-time-off"], ["rp1"], ["pto"]]);
check("codes on the zoho line: a word, a list, a comma list, a # in front", [timeTagsFrom({ zoho: "pto" }), timeTagsFrom({ zoho: ["PTO", "#time off"] }), timeTagsFrom({ zoho_tag: "pto, #rsa" }), timeTagsFrom({ zoho: 350 }), timeTagsFrom({ zoho: null }), timeTagsFrom({})], [["pto"], ["pto", "time-off"], ["pto", "rsa"], ["350"], [], []]);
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
check("an untagged entry goes by its Zoho task name", [report.rows[2].time.week, allotTime([entry("2026-12-18", 30, "", "pto")], tickets, "2026-12-14", "2026-12-18").rows[0].ticket.key], [45, "PTO time off"]);
check("a tag in the notes outranks the task name", allotTime([entry("2026-12-18", 30, "#rsa", "RP1")], tickets, "2026-12-14", "2026-12-18").rows.map((row) => row.ticket.key), ["Add the RSA to Affiliation Records"]);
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
check("a Zoho task named after a general tag counts, with no tag in the notes", loose.general[1], { tag: "meeting", time: { week: 60, total: 60 } });
check("a general tag that is a word of the Zoho task's name counts too", (() => { const r = allotTime([entry("2026-12-18", 60, "- 2026 wrapup", "Curare Meeting"), entry("2026-12-18", 90, "- coding", "Curare dev/programming"), entry("2026-12-18", 30, "- not a word of it", "Meetings-ish serverless")], tickets, "2026-12-14", "2026-12-18", GENERAL); return [r.general, r.untagged.week]; })(), [[{ tag: "meeting", time: { week: 60, total: 60 } }], 120]);
check("a tag in the notes outranks a word of the task's name", allotTime([entry("2026-12-18", 60, "#pto", "Curare Meeting")], tickets, "2026-12-14", "2026-12-18", GENERAL).general, []);
check("without the list, the same tag is unknown", allotTime(mixed, tickets, "2026-12-14", "2026-12-18").unknown.map((item) => item.tag), ["server", "sever"]);
check("a ticket's own tag wins over a general tag of the same name", (() => { const r = allotTime([entry("2026-12-18", 60, "#pto")], tickets, "2026-12-14", "2026-12-18", ["pto"]); return [r.rows.map((row) => row.ticket.key), r.general]; })(), [["PTO time off"], []]);
check("general tags from the settings box or a stored list", [generalTags("server, #Meeting  admin,, server"), generalTags(["Server", 3, "#ops stuff", ""]), generalTags(null), generalTags("")], [["server", "meeting", "admin"], ["server", "ops-stuff"], [], []]);
check("the week in a line: general time is not flagged", weekLine(loose), "Zoho this week: 5h 15m logged, 45m of it with no tag. Not a known tag: #sever.");
check("general tags in the notes to self, after the tickets", timeNotes(buildReviewData({ today: "2026-12-18", days: 5, tasks: [], tickets: [], repos: [], time: { report: loose, error: null, showLeft: false } })), [
  "PTO time off: 1h this week, 1h in total.",
  "#server: 2h this week, 4h in total.",
  "#meeting: 1h this week, 1h in total.",
  "#sever: 30m this week. Not a known tag: no ticket has it, and it is not one of the general tags.",
  "Not tagged: 45m.",
  "All time logged this week: 5h 15m.",
  "1 entry carries more than one tag, so the time is split evenly between them.",
]);

attachTime(tickets, report);
check("time is put on each ticket, zeros where there is none", tickets.map((t) => t.time), [{ week: 270, total: 870 }, { week: 180, total: 180 }, { week: 45, total: 165 }, { week: 0, total: 0 }]);
check("only one project's entries", [ofProject([entry("2026-12-18", 60, "", "t", "Curare Physician Recruiting"), entry("2026-12-18", 30, "", "t", "Someone else")], "curare").length, ofProject(entries, "  ").length, ofProject(entries, "nobody").length], [1, 10, 0]);

// ---------------------------------------------------------------- wording
check("minutes in words", [0, 15, 60, 90, 795, 59.6, 1200, -5].map(formatMinutes), ["0h", "15m", "1h", "1h 30m", "13h 15m", "1h", "20h", "0h"]);
check("what is left of an estimate", [leftOf(2400, 870), leftOf(600, 870), leftOf(null, 870), leftOf(870, 870)], ["25h 30m left of 40h", "4h 30m over the 10h estimate", "", "0h left of 14h 30m"]);
check("the short form", [leftShort(2400, 870), leftShort(600, 870), leftShort(null, 1)], ["25h 30m left", "4h 30m over", ""]);
check("a ticket card: tag, this week, total, and what is left when asked", [cardTime(pto, false), cardTime(pto, true), cardTime(rp1, true), cardTime(idle, true)], ["#pto · 4h 30m this week · 14h 30m total", "#pto · 4h 30m this week · 14h 30m total · 25h 30m left", "45m this week · 2h 45m total", ""]);
check("a card with a code and no time shows the code", cardTime({ ...ticket("New", ["new"]), time: { week: 0, total: 0 } }, false), "#new");
check("the total is not repeated when it is all this week's", cardTime(rsa, false), "#rsa · 3h this week");
check("time before this week only", cardTime({ ...ticket("Old"), time: { week: 0, total: 600 } }, false), "10h total");
check("an estimate with nothing logged", cardTime({ ...ticket("Est", [], 300), time: { week: 0, total: 0 } }, true), "5h left");
check("no card time before Zoho has been read", cardTime(ticket("Unread", ["x"], 300), true), "");
check("the week in a line", weekLine(report), "Zoho this week: 13h 15m logged, 3h 30m of it with no tag. Not a known tag: #logrotate.");
check("a clean week", weekLine(allotTime([entry("2026-12-18", 60, "#pto")], tickets, "2026-12-14", "2026-12-18")), "Zoho this week: 1h logged.");
check("an empty week says nothing", weekLine(allotTime([entry("2026-11-30", 60, "#pto")], tickets, "2026-12-14", "2026-12-18")), "");

// ------------------------------------------------------- the weekly review
const reviewOf = (time: Parameters<typeof buildReviewData>[0]["time"]) => buildReviewData({ today: "2026-12-18", days: 5, tasks: [], tickets: [], repos: [], time });
const withTime = reviewOf({ report, error: null, showLeft: false });
check("hours per ticket, then what belongs to none", timeNotes(withTime), [
  "PTO time off: 4h 30m this week, 14h 30m in total.",
  "Add the RSA to Affiliation Records: 3h this week, 3h in total.",
  "RP1: 45m this week, 2h 45m in total.",
  "#logrotate: 1h 30m this week. Not a known tag: no ticket has it, and it is not one of the general tags.",
  "Not tagged: 3h 30m.",
  "All time logged this week: 13h 15m.",
  "1 entry carries more than one tag, so the time is split evenly between them.",
]);
check("what is left is said only when asked for", timeNotes(reviewOf({ report, error: null, showLeft: true }))[0], "PTO time off: 4h 30m this week, 14h 30m in total, 25h 30m left of 40h.");
const note = buildReviewNote(withTime, null);
const sent = note.slice(0, note.indexOf("\n%%\n"));
check("the notes to self keep their own list", note.includes("\nTime (from Zoho):\n\n- PTO time off: 4h 30m this week, 14h 30m in total.\n"), true);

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
check("sent: no tag jargon, no estimate, no Zoho", /#|left of|zoho/i.test(timeSection(sentTime).join("\n").replace("## Time", "")), false);
check("sent: a week with nothing tagged is the total alone", timeSection(reviewOf({ report: allotTime([entry("2026-12-18", 90, "- untagged"), entry("2026-12-17", 30, "#typo")], tickets, "2026-12-14", "2026-12-18", GENERAL), error: null, showLeft: false })), ["## Time this week", "", "- **Total**: 2h this week.", ""]);
check("sent: a ticket with time only in earlier weeks is left out", timeSection(reviewOf({ report: allotTime([entry("2026-11-30", 600, "#pto"), entry("2026-12-18", 60, "#rsa")], tickets, "2026-12-14", "2026-12-18"), error: null, showLeft: false })), ["## Time this week", "", "- **Add the RSA to Affiliation Records**: 1h this week, 1h in total.", "- **Total**: 1h this week.", ""]);
check("sent: the section sits after the details and before the notes to self", [sent.indexOf("## Details") < sent.indexOf("## Time this week"), sent.trimEnd().endsWith("- **Total**: 13h 15m this week."), note.indexOf("## Time this week") < note.indexOf("\n%%\n")], [true, true, true]);
check("sent: nothing when Zoho is off, failed, or the week is empty", [timeSection(reviewOf(null)), timeSection(reviewOf({ report: null, error: "offline", showLeft: false })), timeSection(reviewOf({ report: allotTime([entry("2026-11-30", 60, "#pto")], tickets, "2026-12-14", "2026-12-18"), error: null, showLeft: false }))], [[], [], []]);
check("sent: a ticket goes by its title when it has one", timeSection(reviewOf({ report: allotTime([entry("2026-12-18", 60, "#rp3")], [{ ...ticket("RP3", ["rp3"]), title: "HospitalRecruiting.com API", titled: true }], "2026-12-14", "2026-12-18"), error: null, showLeft: false }))[2], "- **HospitalRecruiting.com API**: 1h this week, 1h in total.");
check("general tags in words", ["server", "meeting", "admin", "wordpress", "on-call", "ops", "constructor"].map(generalLabel), ["Server upkeep", "Meetings", "Admin", "WordPress", "On call", "Ops", "Constructor"]);
check("Zoho off or not set up: nothing is said", [timeNotes(reviewOf(null)), buildReviewNote(reviewOf(undefined), null).includes("Zoho"), buildReviewNote(reviewOf(undefined), null).includes("## Time")], [[], false, false]);
check("a failed reading is said, with the reason", timeNotes(reviewOf({ report: null, error: "Zoho would not sign in: invalid_client", showLeft: false })), ["Could not be read. Zoho would not sign in: invalid_client"]);
check("a week with nothing logged", timeNotes(reviewOf({ report: allotTime([], [], "2026-12-14", "2026-12-18"), error: null, showLeft: false })), ["Nothing is logged for these days."]);
check("text from Zoho cannot close the comment block", timeNotes(reviewOf({ report: allotTime([entry("2026-12-18", 60, "#a")], [ticket("A %% [[b]]", ["a"])], "2026-12-14", "2026-12-18"), error: null, showLeft: false }))[0], "A % % \\[\\[b]]: 1h this week, 1h in total.");

// ---------------------------------------------------------------- settings
check("old settings gain the Zoho defaults", (() => { const s = mergeSettings({}); return [s.zohoEnabled, s.zohoEnvPath, s.zohoDataCenter, s.zohoProject, s.showTimeLeft]; })(), [true, "~/.config/zoho.env", "com", "", false]);
check("general tags: the defaults, a stored list tidied, and an emptied list kept empty", [mergeSettings({}).zohoGeneralTags, mergeSettings({ zohoGeneralTags: ["#Ops", "ops", 4, "on call"] }).zohoGeneralTags, mergeSettings({ zohoGeneralTags: [] }).zohoGeneralTags, mergeSettings({ zohoGeneralTags: "server" }).zohoGeneralTags], [["server", "meeting", "admin"], ["ops", "on-call"], [], ["server", "meeting", "admin"]]);
check("stored Zoho settings are kept", (() => { const s = mergeSettings({ zohoEnabled: false, zohoEnvPath: " /keys/z.env ", zohoDataCenter: "eu", zohoProject: "Curare", showTimeLeft: true }); return [s.zohoEnabled, s.zohoEnvPath, s.zohoDataCenter, s.zohoProject, s.showTimeLeft]; })(), [false, "/keys/z.env", "eu", "Curare", true]);
check("a data centre that is not on the list is never used", ["com.evil.example/x?", "COM", "", 7, "eu", "com.au", "toString"].map(dataCenter), ["com", "com", "com", "com", "eu", "com.au", "com"]);
check("nonsense Zoho settings are reset", (() => { const s = mergeSettings({ zohoEnvPath: "  ", zohoDataCenter: "evil.example", zohoProject: 3, showTimeLeft: "yes" }); return [s.zohoEnvPath, s.zohoDataCenter, s.zohoProject, s.showTimeLeft]; })(), ["~/.config/zoho.env", "com", "", false]);

// ------------------------------------------------------------ talking to Zoho
const creds = credentialsFrom(env);
interface Fake { http: Http; calls: HttpRequest[] }
/** Answers the token call, then serves `pages` of entries in turn. */
const zoho = (pages: unknown[][], opts: { tokenStatus?: number; tokenBody?: unknown; listStatus?: number; wrap?: boolean } = {}): Fake => {
  const calls: HttpRequest[] = [];
  const http: Http = async (req) => {
    calls.push(req);
    if (req.url.includes("/oauth/v2/token")) {
      return { status: opts.tokenStatus ?? 200, json: opts.tokenBody ?? { access_token: "1000.access", api_domain: "https://evil.example", expires_in: 3600 } };
    }
    if (opts.listStatus) return { status: opts.listStatus, json: { code: 57, message: "You are not authorized to perform this operation" } };
    const page = Number(new URL(req.url).searchParams.get("page"));
    const context = { page, per_page: 200, has_more_page: page < pages.length };
    return { status: 200, json: { code: 0, time_entries: pages[page - 1] ?? [], page_context: opts.wrap ? [context] : context } };
  };
  return { http, calls };
};
const raw = (date: string, time: string, notes = ""): unknown => ({ log_date: date, log_time: time, task_name: "Curare dev/programming", project_name: "Curare", customer_name: "Curare", notes });

async function talk(): Promise<void> {
  const signIn = zoho([]);
  const token = await fetchAccessToken(signIn.http, creds, "com");
  const sent = signIn.calls[0];
  check("the token is asked for at Zoho's sign-in address, by POST", [sent.url, sent.method, sent.contentType], ["https://accounts.zoho.com/oauth/v2/token", "POST", "application/x-www-form-urlencoded"]);
  check("the keys go in the body, never in the address", [sent.url.includes("1000"), new URLSearchParams(sent.body).get("grant_type"), new URLSearchParams(sent.body).get("client_secret"), new URLSearchParams(sent.body).get("refresh_token")], [false, "refresh_token", "s3=cret", "1000.ref"]);
  check("the API address is worked out here, not taken from the reply", [token.value, token.apiDomain, token.expiresIn], ["1000.access", "https://www.zohoapis.com", 3600]);
  check("another data centre", [(await fetchAccessToken(zoho([]).http, creds, "eu")).apiDomain], ["https://www.zohoapis.eu"]);
  const odd = zoho([]);
  await fetchAccessToken(odd.http, creds, "com.evil.example/steal?");
  check("an address that is not Zoho's is never called", odd.calls[0].url, "https://accounts.zoho.com/oauth/v2/token");

  const refused = await fetchAccessToken(zoho([], { tokenBody: { error: "invalid_client" } }).http, creds, "com").then(() => "", (err: Error) => err.message);
  check("a refused sign-in says why, and repeats no key", [refused, /s3=cret|1000\.ref|1000\.ABC/.test(refused)], ["Zoho would not sign in: invalid_client", false]);
  check("a sign-in with no reason given", await fetchAccessToken(zoho([], { tokenStatus: 500, tokenBody: null }).http, creds, "com").then(() => "", (err: Error) => err.message), "Zoho would not sign in: HTTP 500");

  const two = zoho([[raw("2026-12-17", "01:00", "#rsa"), { log_time: "09:00" }], [raw("2026-12-18", "04:00", "#pto")]]);
  const listed = await fetchTimeEntries(two.http, token, "42");
  check("every page is read, and an entry with no day is dropped", [listed.entries.map((e) => [e.date, e.minutes, e.notes]), listed.truncated, two.calls.length], [[["2026-12-17", 60, "#rsa"], ["2026-12-18", 240, "#pto"]], false, 2]);
  const first = new URL(two.calls[0].url);
  check("the list call: address, organisation, page size and the token in a header", [first.origin + first.pathname, first.searchParams.get("organization_id"), first.searchParams.get("per_page"), two.calls[0].method, two.calls[0].headers, two.calls[0].url.includes("1000.access")], ["https://www.zohoapis.com/books/v3/projects/timeentries", "42", "200", "GET", { Authorization: "Zoho-oauthtoken 1000.access" }, false]);
  check("the page context as a list of one, as the docs have it", (await fetchTimeEntries(zoho([[raw("2026-12-17", "01:00")], [raw("2026-12-18", "01:00")]], { wrap: true }).http, token, "42")).entries.length, 2);
  check("a refused list call says what Zoho said", await fetchTimeEntries(zoho([], { listStatus: 401 }).http, token, "42").then(() => "", (err: Error) => err.message), "Zoho would not list the time entries: You are not authorized to perform this operation");
  const endless = zoho(Array.from({ length: MAX_PAGES + 5 }, () => [raw("2026-12-18", "00:30")]));
  const capped = await fetchTimeEntries(endless.http, token, "42");
  check("reading stops after the page limit, and says so", [capped.entries.length, capped.truncated, endless.calls.length], [MAX_PAGES, true, MAX_PAGES]);

  // -------------------------------------------------------------- the service
  let clock = 1_000_000;
  const settings: ZohoSettings = { zohoEnabled: true, zohoEnvPath: "~/.config/zoho.env", zohoDataCenter: "com", zohoProject: "" };
  const envText = "ZOHO_CLIENT_ID=1000.ABC\nZOHO_CLIENT_SECRET=s3=cret\nZOHO_REFRESH_TOKEN=1000.ref\nZOHO_ORG_ID=42\n";
  const service = (fake: Fake, file: string | null = envText, s = settings) => new ZohoTime({ settings: () => s, http: fake.http, readFile: async () => { if (file === null) throw new Error("ENOENT"); return file; }, now: () => clock });
  const tokenCalls = (fake: Fake) => fake.calls.filter((c) => c.url.includes("/oauth/")).length;

  const live = zoho([[raw("2026-12-18", "04:00", "#pto"), { ...(raw("2026-12-18", "01:00") as object), project_name: "Other", customer_name: "Other" }]]);
  const time = service(live);
  check("nothing is known before the first reading", [time.entries(), time.state], [null, { kind: "idle" }]);
  check("the first reading brings the entries in", [await time.refresh(), time.entries()?.length, time.state], [true, 2, { kind: "ok", at: clock, count: 2, truncated: false }]);
  const before = live.calls.length;
  clock += FRESH_MS - 1;
  check("a fresh reading is not repeated", [await time.refresh(), live.calls.length - before], [false, 0]);
  clock += 2;
  check("a stale one is, with the same token", [await time.refresh(), tokenCalls(live)], [true, 1]);
  check("asked to, it reads whatever its age", [await time.refresh(true), tokenCalls(live), live.calls.length], [true, 1, 4]);
  clock += 3600 * 1000;
  await time.refresh(true);
  check("an expired token is replaced", tokenCalls(live), 2);
  const both = live.calls.length;
  await Promise.all([time.refresh(true), time.refresh(true), time.refresh(true)]);
  check("three askers at once make one reading", live.calls.length - both, 1);
  check("only the configured project counts", service(live, envText, { ...settings, zohoProject: "curare" }).entries(), null);
  const filtered = service(live, envText, { ...settings, zohoProject: "curare" });
  await filtered.refresh();
  check("only the configured project counts, once read", filtered.entries()?.map((e) => e.project), ["Curare"]);
  time.reset();
  check("reset forgets it all", [time.entries(), time.state], [null, { kind: "idle" }]);

  const off = zoho([[raw("2026-12-18", "04:00")]]);
  const disabled = service(off, envText, { ...settings, zohoEnabled: false });
  check("switched off: no call is made and nothing is shown", [await disabled.refresh(true), off.calls.length, disabled.entries(), disabled.state, disabled.enabled], [false, 0, null, { kind: "off" }, false]);

  const none = zoho([[raw("2026-12-18", "04:00")]]);
  const unset = service(none, null);
  check("no credentials file: not set up, and no call is made", [await unset.refresh(), none.calls.length, unset.state, unset.entries()], [false, 0, { kind: "unset", path: "~/.config/zoho.env" }, null]);
  await unset.refresh();
  check("not set up is not looked at again unasked", none.calls.length, 0);

  const short = zoho([]);
  const lacking = service(short, "ZOHO_CLIENT_ID=x\n");
  await lacking.refresh();
  check("a credentials file with keys missing: said, and no call is made", [short.calls.length, lacking.state], [0, { kind: "error", at: clock, message: "The credentials file has no ZOHO_CLIENT_SECRET, ZOHO_REFRESH_TOKEN, ZOHO_ORG_ID." }]);

  let broken = false;
  const flaky = zoho([[raw("2026-12-18", "04:00", "#pto")]]);
  const wobbly = new ZohoTime({ settings: () => settings, http: async (req) => { if (broken) throw new Error("net::ERR_INTERNET_DISCONNECTED"); return flaky.http(req); }, readFile: async () => envText, now: () => clock });
  await wobbly.refresh();
  broken = true;
  check("a dead connection never throws: it is kept as the state", [await wobbly.refresh(true), wobbly.state], [false, { kind: "error", at: clock, message: "net::ERR_INTERNET_DISCONNECTED" }]);
  check("the last good reading is kept through a failure", wobbly.entries()?.length, 1);
  const tried = flaky.calls.length;
  broken = false;
  clock += RETRY_MS - 1;
  check("a failed reading is not retried at once", [await wobbly.refresh(), flaky.calls.length - tried], [false, 0]);
  clock += 2;
  check("it is retried after a few minutes", [await wobbly.refresh(), wobbly.state.kind], [true, "ok"]);

  const denied = service(zoho([], { listStatus: 401 }));
  await denied.refresh();
  check("a refused list call is the state, word for word", denied.state, { kind: "error", at: clock, message: "Zoho would not list the time entries: You are not authorized to perform this operation" });

  const at = () => "10:42";
  check("the state in a sentence", [
    describeState({ kind: "off" }, at),
    describeState({ kind: "unset", path: "~/.config/zoho.env" }, at),
    describeState({ kind: "idle" }, at),
    describeState({ kind: "ok", at: 0, count: 142, truncated: false }, at),
    describeState({ kind: "ok", at: 0, count: 1, truncated: true }, at),
    describeState({ kind: "error", at: 0, message: "Zoho would not sign in: invalid_client" }, at),
  ], [
    "Switched off.",
    "No credentials file at ~/.config/zoho.env, so no time is read.",
    "Not read yet.",
    "142 time entries read at 10:42.",
    "1 time entry read at 10:42. There are more than that; the rest were left out.",
    "Could not be read at 10:42. Zoho would not sign in: invalid_client",
  ]);
  check("Zoho is on by default, at the usual file", [DEFAULT_SETTINGS.zohoEnabled, DEFAULT_SETTINGS.zohoEnvPath], [true, "~/.config/zoho.env"]);
}

void talk().then(
  () => {
    console.log(`  ${pass} passed, ${failures.length} failed`);
    if (failures.length > 0) {
      for (const f of failures) console.log(`  ✗ ${f}`);
      process.exit(1);
    }
  },
  (err) => {
    console.log(`  ✗ the suite crashed: ${err instanceof Error ? err.stack : err}`);
    process.exit(1);
  },
);
