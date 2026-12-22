# Home Page Tasks Plus

A task-focused home page for Obsidian. Hearth-shaped, but built around the
three things that actually matter in a work vault: **tasks**, **daily notes**
and **tickets**.

No calendar, no bookmarks, no favourites.

## What it does

A single home page view with five sections, each of which can be shown,
hidden and reordered from settings:

| Section | What it shows |
| --- | --- |
| **Tasks by date** | Overdue · Today · Tomorrow · Upcoming · No date, with inline checkboxes, priority badges and date chips. Sort order and completed tasks switch from the card |
| **Priority board** | One lane per priority — drag a task between lanes to re-prioritise it in the markdown |
| **Active tickets** | Tickets from your `Tickets/` folder with their open task counts, newest and busiest first |
| **Recent daily notes** | The last few daily notes with a one-line preview |
| **Stats** | Open / due / overdue / completed counts, a seven-day completion bar and a streak |

Above them sits a bar with a greeting, live counts, and a one-line quick-add
field. The two task sections can be split into [task groups](#task-groups) by
folder.

## Task groups

**Tasks by date** and the **Priority board** can be split into up to three
groups, by the top-level folder a task's note lives in:

```
Work       Tickets, Projects
Personal   Personal, Vault root
```

Define the groups under **Settings → Task groups**: add a group, name it, then
pick a group for each top-level folder. A group can hold several folders; a
folder belongs to one group at most. **Vault root** stands for notes that are
not inside any folder. Each folder row shows its open task count, so it is
easy to see which ones matter.

On the home page each group gets its own block in both sections — its own
date buckets, and its own board of priority lanes. Click a group's header to
fold it away.

- Tasks in folders without a group are collected under **Other**, so nothing
  goes missing. To hide a folder outright, add it to **Exclude folders**.
- A group with nothing to show is left out until it has tasks again.
- On the board, a task can only be dragged between the lanes of its own
  group: a task's group follows the folder it is filed in, so dropping it on
  another group's lane could not move it there.
- Renaming a top-level folder keeps it in its group.
- With no groups defined, both sections show one combined list.

### Sorting and completed tasks

The bar at the top of **Tasks by date** changes how the card reads without a
trip to settings, and remembers the choice:

- **Sort order** — by date (earliest or latest first), priority (highest or
  lowest first) or name. It applies inside each date bucket; the buckets
  themselves stay in order. Undated tasks always sort after dated ones.
- **Show completed** — adds done and cancelled tasks to their buckets, below
  the open ones. Counts then read `6 open · 2 closed`.

The priority board keeps its own **Hide completed tasks on the board**
setting.

## Tasks are plain markdown

Tasks are stored in [obsidian-tasks-plugin](https://publish.obsidian.md/tasks/)
format, so everything here stays interoperable with the Tasks plugin, Kanban,
checkbox-sync and your own hand-editing:

```markdown
- [ ] Fix UPS service mapping ⏫ 📅 2026-11-06 #ticket/T3F-340
- [x] Deploy EPCIS changes ✅ 2026-11-03
- [ ] Review AS2 MDN MIC 🔽 📅 2026-11-10
```

Priorities are `🔺` highest, `⏫` high, `🔼` medium, none, `🔽` low, `⏬`
lowest. Dates are `📅` due, `⏳` scheduled, `🛫` start, `➕` created,
`✅` done, `❌` cancelled. Checkbox states `[ ]`, `[x]`, `[/]` in progress and
`[-]` cancelled are all understood.

### Round-trip safety

This is the part worth trusting, because the plugin writes into notes you
care about:

- Anything on a task line the plugin does not understand — unknown emoji
  fields, block references, recurrence rules — is preserved verbatim.
- A line's exact whitespace shape is preserved: indentation, the gap between
  the checkbox and the text, hand-aligned columns, and trailing spaces (two
  trailing spaces are a markdown line break, so they are content).
- Before any write, the stored line is re-read and compared to what the home
  page last saw. If it changed underneath, the write is refused and the page
  refreshes instead of editing the wrong line.
- Task-like lines inside fenced code blocks are ignored, so the JSON samples
  in ticket notes are never mistaken for tasks.

The test suite checks this against every task line in a real 500-note vault:
all 1241 of them round-trip byte for byte.

The one deliberate change: metadata is written in the Tasks plugin's field
order (description, then emoji fields). A tag typed *after* the metadata moves
in front of it the first time the plugin rewrites that line.

## Adding tasks

**Quick add** — the field on the home page takes shorthand:

```
Ship the AS2 fix !1 @tomorrow #ticket/T3F-340
```

| Token | Meaning |
| --- | --- |
| `!1` … `!5` | Priority, highest to lowest |
| `!high`, `!medium`, `!low`, `!urgent` | Priority by name |
| `@today`, `@tomorrow`, `@mon`…`@sun` | Due date |
| `@2026-11-20`, `@11/20`, `@+10` | Due date, ISO / US / days ahead |
| `#tag`, `#ticket/KEY` | Left in the text; `#ticket/KEY` links the task to a ticket |

Unrecognised `!` and `@` text is left alone, so "Ship it! now" stays intact.

**Add task dialog** (ribbon, command, or the gear in the quick-add row) gives
you priority, due and scheduled date pickers, and a target: the inbox file,
today's daily note, or any ticket note. The optional **Link** box takes a note
(with autocomplete) or a URL for an outside ticket; it is appended to the task
as `[[Note]]` or `[host](url)` and shows on the task as a clickable link chip.
Links typed into a task by hand get chips too.

## Marking and editing

- **Click the checkbox** to complete a task — it stamps `✅ <today>`, which is
  what feeds the completion stats.
- **Click the priority badge** or drag the task between board lanes to change
  priority.
- **Click the date chip** for a quick menu: today, tomorrow, in 3 days, next
  week, in two weeks, or clear it.
- **Click the text** to open the task in its file; **double-click** (or
  **Edit task…** in the menu) to edit it: text, link, status, priority, due,
  scheduled and start dates, and repeat rule. Tags, the created date and any
  metadata the dialog doesn't show are kept as they are.
- **Right-click** (or the ⋮ button) for everything else: status, priority,
  open in a new tab, delete.

### Status

Every task row starts with a status chip. Click it, or use the row's menu or
the edit dialog, to move the task:

| Status | Written as | On the home page |
| --- | --- | --- |
| **Backlog** | `- [ ] text #backlog` | Leaves the date groups for a **Backlog** group at the end, stays off the priority board, and is never counted late |
| **To do** | `- [ ] text` | The default |
| **In progress** | `- [/] text` | Blue chip |
| **Blocked** | `- [ ] text #blocked` | Red chip. `#waiting` counts too |
| **Complete** | `- [x] text ✅ 2026-12-18` | Same as ticking the checkbox |
| **Cancelled** | `- [-] text ❌ 2026-12-18` | |

Moving a task changes its checkbox and the one tag, and nothing else on the
line. Completing a task removes `#blocked` or `#backlog`.

In the [weekly review](#weekly-review), a blocked task is listed under
**Blocked or waiting**. When the task is a ticket's line in the task list, the
ticket follows it: blocked puts the ticket under **Blocked or waiting**, and
backlog puts it under **On hold**.

## Tickets

Both layouts are detected, so an existing vault needs no migration:

```
Tickets/T3F-340.md            a flat note
Tickets/T3F-340/T3F-340.md    a folder, so attachments have somewhere to live
```

For the folder form the primary note is `KEY.md`, else `index.md`,
`README.md`, `notes.md`, else the note your task list links to, else the most
recently modified note in the folder.
Status, priority and date are read from frontmatter (`status`, `priority`,
`date`/`due`, with a few aliases); `priority` accepts words or `p0`–`p4`.

A task belongs to a ticket when it lives inside the ticket's note or folder,
or when its text carries `#ticket/KEY` or a bare key like `T3F-340`.
Subfolders listed under **Not tickets** (default: `Archive`, `extra notes`)
are skipped.

New tickets get a frontmatter stub with Requirements / Tasks / Notes headings.

### The green check

A ticket's *tracking task* is a task outside the ticket that links to it, such
as the inbox line `- [ ] Fix the import [[Fix the import]]`. Tick that task,
on the home page or in the note, and the ticket's icon turns into a green
check. The link to the ticket on the finished task's row gets the same check.

The check says the task is ticked, not that every step in the ticket is. Steps
still open are counted on the card and named in the icon's tooltip. Reopen the
task, or add another open task that links to the ticket, and the check goes.

When you tick a ticket's task while checkboxes inside the ticket are still
open, a notice says so: how many are open, the first three by name, and a link
to the ticket. It shows whether you tick on the home page or in the note, and
stays until you click it. Ticks that were already there when Obsidian started
are not brought up. **Warn about open checkboxes** in the settings turns it
off.

### Backlog

A ticket you have parked on purpose does not belong among the active ones.
Hover a ticket card and press the archive button to move it to the backlog. It
then sits behind **Show N in the backlog** at the bottom of the card, and the
weekly review lists it under **On hold**, never as open, late or waiting.

The button writes `backlog: true` to the ticket note's frontmatter, and
`backlog: false` to take it back out. A `status` of `backlog`, `parked`,
`on hold` or `deferred` counts too. The ticket's tasks still show in the task
sections.

### Time from HoboZoho

If you log your hours in HoboZoho (the time tracking and invoicing app on this
computer), the plugin adds them up per ticket. Each ticket card gets a chip,
and a line under the cards gives the week so far:

```
#pto · 4h 30m this week · 14h 30m total
This week: 13h 15m, 3h 30m of it with no ticket. Not billed yet: 12h 45m, $1,020.
```

**Logging time.** Press ▶ on a ticket card to start HoboZoho's timer on that
ticket, and ■ to stop it. ■ asks what you did: that text goes on the invoice
and in your weekly review. The running timer also shows in the status bar;
click it to stop. A ticket keeps the project it was last worked under, and the
first time it gets the **Project for new timers** from the settings.

You can also log time in HoboZoho itself, where your tickets are in a list, or
put a ticket's tag in the entry's notes. Give the ticket a short code in its
frontmatter, with no `#`:

```yaml
time_tag: pto
```

and write `#pto` anywhere in the notes. Click the chip to copy the tag. A list
(`time_tag: [pto, timeoff]`) gives a ticket more than one. The older name of
the line, `zoho:`, still works.

| What the entry has | Where its time goes |
| --- | --- |
| A ticket picked in HoboZoho, or started with ▶ | That ticket |
| `#pto` in the notes | The ticket with `time_tag: pto` |
| A ticket's name with dashes, e.g. `#rp1` or `#pto-time-off` | That ticket, with no `time_tag:` line needed |
| Neither, and a project named after a ticket or its code | That ticket |
| A general tag, e.g. `#server` | That tag: work that belongs to no ticket |
| No tag, and a project with a general tag as a word of its name, e.g. "Curare Meeting" | That general tag (`#meeting`) |
| Two known tags | Split evenly between them |
| Any other tag | Named as an unknown tag, so a typo shows |
| None of these | "No ticket" |

**General tags** are for work that is nobody's ticket: adding log rotation to
the server, a meeting, the weekly update. They are `#server`, `#meeting` and
`#admin` unless you change the list in the settings.

"This week" is Monday to today on the home page, and the review's own days in
the [weekly review](#weekly-review). Totals count every tagged entry, billed
or not.

**In the weekly review** the hours are in the part you send, under **Time this
week**:

```
- **PTO time off**: 4h 30m this week, 14h 30m in total.
- **Server upkeep**: 2h this week.
- **Meetings**: 1h this week.
- **Other work**: 1h 15m this week.
- **Total**: 8h 45m this week.
```

A ticket shows the week and all the time it has taken. General work shows the
week only: it never ends, so a running total would say nothing. A general tag
is written in words there (`server` is "Server upkeep", `on-call` is "On
call"). **Other work** is time with no ticket, or with a tag nothing answers to.
Money and the text of your time entries are never in this part. They are in
your [notes to self](#notes-to-self): the hours by tag, which tags are unknown,
what is not billed yet, and the week day by day.

**Estimates.** Add `estimate: 20` to a ticket (hours; `1h 30m` and `90m` also
work) and turn on **Show estimated time left**. The chip then ends with
`25h 30m left`, or `4h 30m over`.

**Setting it up.** HoboZoho has to be running; its `deploy/install-service.sh`
starts it at every login. Then pick this vault's **Client** in the settings.
Each vault has its own client, even when vaults share this plugin's folder. A
vault with no client never calls HoboZoho.

The plugin sends HoboZoho the names, tags and note paths of your tickets, and
nothing else from the vault. Only an address on this computer is accepted, so
none of it leaves here. Time is read when the home page opens, when you come
back to Obsidian, when the weekly review is written, and when you run **Read
time from HoboZoho now**. If HoboZoho isn't running, the page says so and
everything else still works.

## Daily notes

The **New daily note** button creates today's note in the configured folder
using a moment-style filename format, optionally from a template
(`{{date}}`, `{{title}}`, `{{time}}`, `{{date:FORMAT}}` are substituted).

**Import from Periodic Notes** in settings copies the folder, format and
template from the Periodic Notes plugin, or the core Daily Notes plugin.

### The AI summary

**Summarise today** writes a summary of what the home page is showing into
today's daily note, under a configurable heading (default `## Daily Summary`),
replacing whatever was there before.

It works by running the **Claude Code CLI** locally:

- No API key is stored anywhere — it uses your existing `claude` sign-in.
- Nothing is sent until you press the button.
- The prompt carries the home page's own numbers as text, and tells the model
  not to read files or use tools, so the summary describes exactly what you
  were looking at and returns in one round trip.
- The vault is the process's working directory.

If the CLI is missing, unauthenticated or times out, a **generated summary**
is written instead — the same content, assembled locally — and the error is
reported in a notice. Turning **Enable AI summary** off always uses that path.

Settings let you set the executable path (useful when Obsidian's `PATH` does
not include `~/.local/bin`), a model override, the timeout, the heading, and
extra prompt instructions. **Run test** confirms the CLI is reachable.

## Weekly review

**Weekly review** on the home page writes a status update for the last seven
days, today included, and opens it in a new tab. Run every Friday, each one
covers Saturday to Friday, so no day is in two updates. A step ticked after
you run it on the last day is in neither, unless you run it again that day. It is written to be sent to the people you
work for, and reads from least to most detail: one line of counts, a
**Summary** in everyday words for readers who are not technical, then
**Details**, item by item. Nowhere does it carry checklist text, step counts,
file names, branch names or commits. How far along a piece of work is, is
said in words: "about half done". The counts behind the words are kept for you,
in the [notes to self](#notes-to-self).

| Section | What it lists |
| --- | --- |
| **Summary** | With **Enable AI summary** on: what got done, what is next and what needs attention. Written for managers: everyday words, no technical terms |
| **Details** | The heading everything below sits under |
| **Done this week** | Tickets [done](#done-means-merged) in the window, steps left or not, and tickets whose last step was ticked. Then other finished work |
| **In progress** | Tickets with work left that had a step ticked or time logged in the window, as "about half done" |
| **Still to do** | Tickets with work left, nothing ticked and no time logged in the window |
| **Blocked or waiting** | Tickets and tasks that wait on someone, with the reason |
| **On hold** | Tickets in the [backlog](#backlog) |
| **Time this week** | With [time from HoboZoho](#time-from-hobozoho) on: hours per ticket, this week and in total, then general work, this week only |

Tickets are in order of priority, then due date. A due date that has passed
is marked "(overdue)".

A ticket's state comes from the steps (checkboxes) in its own note or folder,
and from its *tracking task*: a task outside the ticket that links to it, such
as the inbox line `- [ ] Fix the import [[Fix the import]]`. A wiki link, a
path, an `obsidian://` address and a bare ticket key all count.

Both the `✅ 2026-12-17` stamp and the Dataview `[completion:: 2026-12-17]`
field date a finished step.

A ticket is named by the `title` in its frontmatter, or else by its note or
folder name.

### Done means merged

A ticket is done when its branch is merged, whatever steps are still unticked.
Name the branch in the ticket's frontmatter:

```yaml
branch: feature/pto-in-rms
```

The review looks for that branch in the [code repositories](#settings) you
name, and calls the ticket done from the day the branch reached `develop`,
`main` or `master`. Git outranks the task list both ways: a merged branch is
done even if its tracking task is still open, and a ticked tracking task is
not done while its branch is unmerged. A branch that was only created, with no
commit made on it yet, is not merged, even though git has its commit in
`main`.

A ticket with no `branch:` line, or whose branch cannot be found, is done when
its tracking task is ticked.

A done ticket is listed under **Done this week** in the week it was done. If
steps are still open, its line adds "wrap-up tasks to follow", and that is all
the people you send the update to hear of them: work reported finished one week
is never reported as pending the next. The ticket stays in your
[notes to self](#notes-to-self), under **Pending**, until the steps are ticked.
A due date is shown only while the tracking task is open.

### Blocked or waiting

Any of these puts a ticket under **Blocked or waiting**:

- a frontmatter line: `blocked: no VPN access`, `waiting_on: Jerry` or
  `blocked: true`
- a `status` that says so, such as `waiting on hand-off`
- an open step in the ticket tagged `#blocked` or `#waiting`

An open task outside any ticket with one of those tags is listed there too.
`blocked: false` switches it off whatever the status says.

### Notes to self

The note ends with an Obsidian comment (`%% … %%`). It lists what only you
need: a ticket where git and
the task list disagree (ticked but not merged, or merged but not ticked), a
branch that could not be checked, a ticket whose steps are all ticked but is still open in the task list, a ticket with no line
in the task list, and each repository's branch and uncommitted files. Under
**Pending** it lists finished tickets that still have steps open, whenever
they were finished, with the day and the number of steps. Under
**Time** it gives the hours logged per ticket, when
[that is on](#time-from-hobozoho): "PTO time off: 4h 30m this week, 14h 30m
in total", and what is not billed yet, in hours and dollars. Under
**Day by day** it lists every time entry of the week with its ticket and
notes. Under
**Step counts** it gives the numbers the update leaves out, one line per piece
of work: "PTO time off: 27 of 48 steps done, 11 this week." Under **Code** it
lists the commit subjects from each repository you name, without hashes;
merges are counted, not listed. Obsidian
shows a comment while you edit and leaves it out of Reading view and PDF
export, so send the update from one of those.

The note is saved as `Weekly Reviews/Weekly review YYYY-MM-DD.md`. Pressing the
button again on the same day rewrites that day's note, so keep your own notes
somewhere else. It holds no checkboxes, so it never adds to your task counts.

Commits and merges are read with `git log`, `rev-parse`, `status`, `reflog
show`, `merge-base` and `rev-list`; nothing is written to a repository. The AI summary is built from the note's own text and
the steps behind each item. If the CLI fails, the note is written without
that section.

## Settings

**Sections** — show, hide and reorder the five blocks.

**Task groups** — up to three named groups, and which group each top-level
folder belongs to. See [Task groups](#task-groups).

**Tasks** — task folder and inbox filename for new tasks; an optional heading
to append under; which folders to scan (empty means the whole vault) and which
to exclude; the upcoming window; whether the board hides completed tasks; how
many tasks a group shows before "show all"; whether to stamp a created date;
and whether to open the home page on startup.

A bare exclude name like `Archive` matches a folder of that name at **any**
depth, so it covers `Daily Notes/Archive` and `Tickets/Archive` both. An entry
containing a slash is treated as a path from the vault root.

**Tickets** — ticket folder, non-ticket subfolders, and whether new tickets
get their own folder.

**Daily notes** — folder, filename format, template, how many to list, and the
Periodic Notes import.

**AI daily summary** — as described above.

**Weekly review** — the folder reviews are saved in, how many days they cover,
and the code repositories to read, one full path per line.

**Time from HoboZoho** — its address on this computer, the client this vault is
about, the project for new timers, the general tags, and whether to show
estimated time left. See [Time from HoboZoho](#time-from-hobozoho).

## Commands

All available from the command palette, and bindable to hotkeys:

- Open home page — also on the ribbon (house icon)
- Add task
- Focus quick add
- Open today's daily note
- Summarise today into the daily note
- Write the weekly review
- Read time from HoboZoho now
- Stop the timer
- New ticket
- Refresh home page

## Development

```bash
npm install
npm run dev        # esbuild watch
npm run build      # typecheck, then a production bundle
npm run typecheck
npm test           # unit suites: parser round-tripping, dates, aggregation, groups
```

The parser's guarantees are worth checking against your own vault before
trusting it with one:

```bash
VAULT="/path/to/your/vault" npm run test:vault
```

That is read-only. It reports how many tasks were found, how many were in
scope, how many task-like lines inside code blocks were correctly skipped,
and — the number that matters — how many task lines would **not** round-trip
byte for byte. It should be zero.

### Layout

```
src/
  main.ts            plugin entry: view, commands, ribbon, vault watchers
  view.ts            the home page: hero bar, quick add, section dispatch
  settings.ts        settings shape, defaults, settings tab
  types.ts           Task, Ticket, DailyNote
  taskFormat.ts      parsing and serialisation of Tasks-plugin format
  stage.ts           a task's status: backlog, to do, in progress, blocked, complete
  taskStore.ts       vault scanning and the safe write path
  ticketStore.ts     ticket discovery across both folder layouts
  ticketLinks.ts     which tasks belong to, link to and close a ticket
  dailyNotes.ts      daily note discovery, creation, summary insertion
  claude.ts          Claude Code CLI child process
  summary.ts         summary prompt and the local fallback summary
  weeklyReview.ts    weekly review: ticket states, finished work, the note
  git.ts             reads commits from local repositories
  timeLog.ts         logged time shared out between tickets, and its wording
  hobozoho.ts        talks to HoboZoho: reads time, sends tickets, runs the timer
  homeData.ts        the snapshot both the view and the summary are built from
  groups.ts          task groups: folders to groups, tasks to group blocks
  dates.ts           local-time date helpers
  quickParse.ts      quick-add shorthand
  ui/                card shell, task group block, task row
  sections/          the five sections
  modals/            add task, text prompt
```

`homeData.ts` is the hinge: the view renders from that snapshot and the AI
summary is built from the same object, which is what makes the daily note a
summary of the home page rather than a second opinion about the vault.

## Installing

Desktop only — the AI summary shells out to a local process.

Copy `main.js`, `manifest.json` and `styles.css` into
`<vault>/.obsidian/plugins/home-page-tasks-plus/`, or symlink a checkout:

```bash
ln -s "$(pwd)" "<vault>/.obsidian/plugins/home-page-tasks-plus"
```

Then enable it under **Settings → Community plugins**.
