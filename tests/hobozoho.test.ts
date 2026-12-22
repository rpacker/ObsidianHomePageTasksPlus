import { FRESH_MS, HoboZoho, RETRY_MS, describeState, localAddress, timerLabel, timerOn, toEntry, toLog, type Http, type HttpRequest, type HoboSettings, type TicketList } from "../src/hobozoho";
import type { Ticket } from "../src/types";

let pass = 0;
const failures: string[] = [];
function check(name: string, actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; return; }
  failures.push(`${name}\n    expected: ${e}\n    actual:   ${a}`);
}
const ticket = (path: string, notes = [path]): Ticket => ({ key: path, notePath: path, notes }) as Ticket;

// ---------------------------------------------------------------- the address
check("only this computer is ever called", ["http://localhost:4747/", "localhost:5000", " http://127.0.0.1:1/x?y ", "http://[::1]:9", "http://evil.example", "http://localhost.evil.example", "http://localhost@evil.example", "ftp://localhost", "", 7, null].map(localAddress), ["http://localhost:4747", "http://localhost:5000", "http://127.0.0.1:1", "http://[::1]:9", ...Array(7).fill("http://localhost:4747")]);

// ---------------------------------------------------------------- the reply
const raw = { date: "2026-12-18", seconds: 5400, project: "Dev", notes: "#pto", billed: false, ticket: null };
check("an entry", [toEntry(raw), toEntry({ ...raw, ticket: { path: "a.md", tags: ["pto", 3], name: "PTO" } })?.ticket], [{ date: "2026-12-18", minutes: 90, project: "Dev", notes: "#pto", ticket: null }, { path: "a.md", tags: ["pto"], name: "PTO" }]);
check("no usable day, no entry", [toEntry({ ...raw, date: "today" }), toEntry(null), toEntry("x")], [null, null, null]);
check("missing fields are empty, not a crash", toEntry({ date: "2026-12-18" }), { date: "2026-12-18", minutes: 0, project: "", notes: "", ticket: null });
check("a reply that is not HoboZoho's", [toLog(null), toLog([]), toLog({ hello: 1 }), toLog("<html>")], [null, null, null, null]);

// ---------------------------------------------------------------- the timer
const timer = { startedAt: 1000, client: "Curare", project: "Dev", notes: "", ticket: { path: "T/a.md", name: "PTO" } };
check("the timer is on the ticket whose note it names", [timerOn(timer, ticket("T/a.md")), timerOn(timer, ticket("T/b.md", ["T/b.md", "T/a.md"])), timerOn(timer, ticket("T/c.md")), timerOn(null, ticket("T/a.md")), timerOn({ ...timer, ticket: { path: "", name: "Server upkeep" } }, ticket("T/a.md")), timerOn({ ...timer, ticket: null }, ticket("T/a.md"))], [true, true, false, false, false, false]);
check("the status bar", [timerLabel(timer, 1000_000), timerLabel(timer, 1000_000 + 3_900_000), timerLabel({ ...timer, ticket: null }, 1000_000 + 59_000)], ["PTO · 0h", "PTO · 1h 5m", "Dev · 0h"]);

// --------------------------------------------------------------- the service
const list = (name: string): TicketList => ({ tickets: [{ path: "T/a.md", name, tags: ["a"], open: true }], general: [{ tag: "server", name: "Server upkeep" }] });

async function talk(): Promise<void> {
  let clock = 1_000_000;
  let down = false;
  let answer: { status: number; json: unknown } | null = null;
  let body = { client: "C", projects: ["Dev"], entries: [raw], timer: null as unknown, unbilled: { seconds: 5400, cents: 12000 } };
  const calls: HttpRequest[] = [];
  const http: Http = async (req) => {
    if (down) throw new Error("net::ERR_CONNECTION_REFUSED");
    calls.push(req);
    return answer ?? { status: 200, json: req.method === "GET" ? body : {} };
  };
  const settings: HoboSettings = { address: "http://localhost:4747", client: "Curare & Co", project: "Dev", vault: "Curare" };
  const hobo = new HoboZoho({ settings: () => settings, http, now: () => clock });
  const seen = () => calls.splice(0).map((c) => `${c.method} ${c.url.replace("http://localhost:4747/api/", "")}`);

  check("nothing is known before the first reading", [hobo.log, hobo.state, hobo.problem], [null, { kind: "idle" }, ""]);
  hobo.setTickets(list("A"));
  check("the first reading sends the tickets, then reads", [await hobo.refresh(), calls.map((c) => c.contentType ?? ""), JSON.parse(calls[0].body ?? "{}"), seen()], [true, ["application/json", ""], { client: "Curare & Co", vault: "Curare", ...list("A") }, ["PUT tickets", "GET time?client=Curare%20%26%20Co"]]);
  check("what came in", [hobo.log?.entries.length, hobo.log?.unbilled, hobo.log?.timer, hobo.state], [1, { minutes: 90, cents: 12000 }, null, { kind: "ok", at: clock, count: 1 }]);

  clock += FRESH_MS - 1;
  hobo.setTickets(list("A"));
  check("a fresh reading is not repeated, nor the same tickets sent", [await hobo.refresh(), seen()], [false, []]);
  hobo.setTickets(list("B"));
  check("tickets that changed go at once", [await hobo.refresh(), seen()], [false, ["PUT tickets", "GET time?client=Curare%20%26%20Co"]]);
  clock += FRESH_MS + 1;
  check("a stale reading is repeated, and one with nothing new asks for no redraw", [await hobo.refresh(), seen().length], [false, 1]);
  body = { ...body, entries: [raw, raw] };
  check("something new does", await hobo.refresh(true), true);
  seen();
  await Promise.all([hobo.refresh(true), hobo.refresh(true), hobo.refresh(true)]);
  check("three askers at once make one reading", seen().length, 1);

  down = true;
  check("HoboZoho not running: said, never thrown, and the last reading stays", [await hobo.refresh(true), hobo.problem, hobo.log?.entries.length], [true, "HoboZoho isn't running at http://localhost:4747.", 2]);
  down = false;
  clock += RETRY_MS - 1;
  check("a failed reading is not retried at once", [await hobo.refresh(), seen()], [false, []]);
  clock += 2;
  check("it is a moment later, and the problem goes", [await hobo.refresh(), hobo.problem], [true, ""]);

  const failing = async (reply: { status: number; json: unknown }) => { answer = reply; await hobo.refresh(true); answer = null; return hobo.problem; };
  check("HoboZoho's own words, a page that is not it, and a crash", [await failing({ status: 400, json: { error: "HoboZoho has no client called “X”." } }), await failing({ status: 200, json: { hello: 1 } }), await failing({ status: 404, json: null }), await failing({ status: 500, json: { message: "Internal Error" } })], ["HoboZoho has no client called “X”.", "Something other than HoboZoho answered at http://localhost:4747, or it needs updating.", "Something other than HoboZoho answered at http://localhost:4747, or it needs updating.", "HoboZoho answered with an error (HTTP 500)."]);

  seen();
  body = { ...body, timer };
  await hobo.start(ticket("T/a.md"));
  check("starting sends the tickets first, then says which one, then reads", [JSON.parse(calls[1].body ?? "{}"), seen(), hobo.log?.timer?.ticket?.name], [{ client: "Curare & Co", vault: "Curare", project: "Dev", path: "T/a.md" }, ["PUT tickets", "POST timer/start", "GET time?client=Curare%20%26%20Co"], "PTO"]);
  body = { ...body, timer: null };
  await hobo.stop("Did it");
  check("stopping sends the notes, then reads", [JSON.parse(calls[0].body ?? "{}"), seen(), hobo.log?.timer], [{ notes: "Did it" }, ["POST timer/stop", "GET time?client=Curare%20%26%20Co"], null]);
  answer = { status: 400, json: { error: "Pick a default project" } };
  check("a refused start is thrown, to be shown", await hobo.start(ticket("T/a.md")).then(() => "", (e: Error) => e.message), "Pick a default project");
  answer = { status: 200, json: { clients: [{ name: "PMW", projects: ["Web"] }] } };
  check("the clients to pick from", await hobo.clients(), [{ name: "PMW", projects: ["Web"] }]);
  answer = null;

  hobo.reset();
  check("reset forgets it all", [hobo.log, hobo.state], [null, { kind: "idle" }]);
  seen();
  const off = new HoboZoho({ settings: () => ({ ...settings, client: "" }), http, now: () => clock });
  off.setTickets(list("A"));
  check("no client for this vault: no call is made and nothing is shown", [await off.refresh(true), seen(), off.log, off.state, off.problem, off.enabled], [false, [], null, { kind: "off" }, "", false]);

  const at = () => "10:42";
  check("the state in a sentence", [describeState({ kind: "off" }, at), describeState({ kind: "idle" }, at), describeState({ kind: "ok", at: 0, count: 110 }, at), describeState({ kind: "ok", at: 0, count: 1 }, at), describeState({ kind: "error", at: 0, message: "HoboZoho isn't running." }, at)], ["Off in this vault. Pick a client to switch it on.", "Not read yet.", "110 time entries read at 10:42.", "1 time entry read at 10:42.", "HoboZoho isn't running."]);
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
