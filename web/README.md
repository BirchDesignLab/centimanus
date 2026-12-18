# The interface

The page the inbox serves: one screen for what needs the developer across every running agent session, and a picture of each workflow run.

It is a writing desk, not a dashboard. The page opens on what matters: who is stopped and waiting, then whose turn ended. Everything else is one click away and never dumped on the page. A group folds to its heading and count. A session opens to a sheet, and the sheet opens to its trail, and the trail opens to the event as it was kept. The page watches. It does not answer a session on the developer's behalf, and the one thing it changes is a window limit or a reserve, in the room (below).

It is React 19 and Vite, with no state library and no router. The server serves the built files from `web/dist` and the page calls the server's `/api` on the same origin.

## Run it

```
npm run build        # the interface into web/dist, which the server serves
npm start            # the inbox on http://127.0.0.1:7717/
npm run demo         # a made-up afternoon on http://127.0.0.1:7718/
npm run dev:web      # live reload on http://127.0.0.1:5177/, /api passed on to a running inbox
npm run typecheck    # includes the interface
```

`dev:web` needs an inbox running. It proxies to port 7717, or to `CENTIMANUS_PORT` when that is set. The inbox refuses a request that names another origin, so the proxy drops the `Origin` header. To look at a change with something on the page, run `npm run demo` and point `CENTIMANUS_PORT=7718` at it.

The page keeps its choices in `localStorage` under `inbox.*`: the face, the alert level, which groups are folded, the trail's filter, and whether a run is shown. Where storage is blocked, a choice lasts for the visit.

## What is on the page

One screen in two parts. On the left, the list of sessions, in groups. On the right, whatever is open. Under 900 pixels the two stack: the list, then the sheet with a "Back to the list" button.

### The masthead

The word Inbox, a tally, and two buttons. The tally says how many sessions need the developer, how many are the developer's move, and how many are working. When none is waiting it says "Nothing needs you." The alerts button cycles off, stops, all: a desktop notification for a stopped agent, and for a finished turn at "all". It never notifies for what was already on the page when it opened, nor while the page is in front. The other button swaps the night and day faces. The tab title carries the unseen count, and the tab icon gains a dot when something is unseen (warm for a stopped agent).

<!-- SCREENSHOT: masthead.png (docs/img/) -->

### The groups

Six groups, in this order. Each folds to its heading and count. The page remembers which are folded, and Background runs start folded.

| Group | What is in it |
| --- | --- |
| Needs you | An agent is stopped until the developer acts: a permission, a question, a plan, an error. |
| Your move | A turn ended and the developer has not looked at it since. |
| Working | Mid-turn. Nothing to do. |
| Background runs | Headless runs nobody opened by hand. |
| Recent | Nothing to do. Active in the last six hours. |
| Quiet | Snoozed, or still for six hours or more. |

A group with no sessions is not drawn. With no sessions at all, the right side says how to connect the hooks. With sessions and nothing open, it says how to read the groups and lists the keys: `j` and `k` to move, `o` to open in Claude, `e` for seen, `s` to snooze, `esc` to close.

<!-- SCREENSHOT: groups.png (docs/img/) -->

### A row

Two lines and a quiet third. The title and how long it has waited (or run, or been still). Then the project and branch, a state in a few words ("asks permission", "working", "idle", "snoozed until 14:10"), and the session's token count. A Codex lane says so first, with its model and effort. Under that, a headline of what it wants or last said, and the ask when there is one. A permission's headline is set in the monospace face.

<!-- SCREENSHOT: row.png (docs/img/) -->

### A session's sheet

Opening a row opens its sheet on the right, and the address gains `#/<session id>` so the sheet can be linked. The head has the title, a line of facts (project, state, permission mode, turns) and the actions: Open in Claude, Mark seen or unseen, Snooze an hour or Wake now, and Forget. Below it, in this order, only the parts that exist:

- What the session needs (a permission, a question, a plan, what went wrong), with how long it has waited.
- A workflow run that is still running, opened.
- What it said last, set as plain reading matter.
- What it left running.
- Its other runs, a line each.
- What the developer asked.
- Cost: tokens in all, split into session and subagents, by model, and a dollar figure at list price when one is known.
- The trail.

A finished turn counts as seen once it has been opened and left. The sheet refreshes whenever the server says something changed.

<!-- SCREENSHOT: sheet.png (docs/img/) -->

### The trail

A session's events, newest first. Closed it is one line of counts. Open, it starts on the key events, eight of them, taken from the sheet's own data so no second request is made. A chip row filters by kind:

| Chip | What it shows |
| --- | --- |
| Key | What the developer asked, turns ending, and anything that stopped to wait. |
| You | The developer's prompts, and marks on the row. |
| Turns | Turns ending or failing, wake-ups, the session starting and ending. |
| Waits | Permissions, questions, plans and notices. |
| Agents | Everything subagents and workflow agents did. |
| Tools | Each batch of tool calls coming back. |
| All | Every event, in the order it arrived. |

Each chip shows its count, and a kind with no events is disabled. "50 more" pages back, and "All" loads the rest. A row opens to the event exactly as it was journaled. The path of the session's transcript sits under it.

<!-- SCREENSHOT: trail.png (docs/img/) -->

### A run

A workflow run is drawn from the run's own files, in two faces of one picture.

- **As it ran.** A line of tokens a minute over time, one ridge to an agent. Making rises above the horizon and checking hangs below it. Area is tokens. A running run opens on this face.
- **What it cost.** The same agents as ground: a column to a task, as wide as its tokens, with building, checking and rework in bands. Tone is by kind of work or by model. A run that ended opens on this face, leading with what share of the cost was rework.

Above the picture sit what needs the developer, a "To look at" list, and a plain account of the run now, or of how it landed. A task's heading opens it on its own scale, and pointing at a ridge says what that agent did. The picture can be read with the arrow keys. A run that is not running can be replayed from zero at three speeds, with the space bar to play and pause. The switch between the faces folds each ridge into its plot, and cross-fades instead for a person who asked for less motion, or for a very large run.

An engine run has its own row. When tasks run in parallel, each task ends with its own workflow or the run. "The books" follows the replay. Each attempt appears when reserved. Its usage, price and refused tool uses appear when the seat reports them. A reported price counts even when usage is missing. Only a reported zero reads as zero.

<!-- SCREENSHOT: run-line.png (docs/img/) -->
<!-- SCREENSHOT: run-cost.png (docs/img/) -->
<!-- SCREENSHOT: run-books.png (docs/img/) -->

### The room

At the top of the list, under the "since you looked" strip, a part called Room. Folded (the start), it says in one line where each vendor stands: ready, held, signed out, sign-in needed, or sign-in not known, with a count when a sign-in needs the developer. Open, it has a block for each vendor:

- Its sign-in and the exact step it needs, in the engine's words: "run claude auth login in a terminal", or the message `room` gives when a token is set for the user but not in this process. The page starts no login and runs no vendor command. It never receives or shows a token.
- The five-hour and weekly windows with their figures and reset times, how old the figures are, and how many paid calls are out.
- Whether one more call may start, and the refusal sentence when not.
- The four settings, each with its figure and where it came from (the default, set here in `limits.json`, or a run's seat map): a number field with Set, and Default, which takes the setting away. A run's own seat map still wins for that run.

The figures come from `GET /api/room`, which asks the engine (`room --json`) and keeps the answer about thirty seconds. The page asks when it opens, every half minute while it is in front, and when it comes back to the front. A first read takes a few seconds, because the sign-in checks do. When the engine does not answer, the part says the room is not known and why, with a Try again. A change is posted to `/api/room/set`, and the part reads the room again. At phone width the figures stack and the fields and buttons are 44 pixels high.

### Since you looked

A strip at the top of the list: what happened while the page was not in front. Closed it is one line, "Since 09:40", then errors, stops and turns ended (or sessions started and ended, when none of those happened), and the count of projects when it is more than one. "show" opens a line to a project, and a project opens to its sessions, eight at first. A session in it opens its sheet. "Clear" says all of it was seen.

It is a record of the time away. It is fetched when the page loads and when it comes back to the front, not on every change. Leaving after five seconds or more in front says it was looked at. A shorter glance does not.

<!-- SCREENSHOT: since.png (docs/img/) -->

## The look

Birch Design Lab's palette and typefaces, nothing else. The tokens are at the top of `src/styles.css`, as CSS variables on `html[data-face='night']` and `html[data-face='day']`. Night is the default.

| Token | Night | Day | Use |
| --- | --- | --- | --- |
| `--field` | `#1c1a17` | `#f5f1e8` | The page. |
| `--raised` | `#221f1b` | `#fbf8f1` | A surface lifted from the page. |
| `--sunk` | `#161412` | `#ebe6d9` | Code and quoted text. |
| `--ink` | `#f4f0e6` | `#1f1b15` | Body text. |
| `--soft` | `#d9d3c5` | `#3a342b` | Second-weight text. |
| `--muted` | `#a89f8f` | `#5a5244` | Labels and quiet text. |
| `--line` | `rgba(244, 240, 230, 0.16)` | `rgba(31, 27, 21, 0.2)` | Hairlines that divide. |
| `--hair` | `rgba(244, 240, 230, 0.08)` | `rgba(31, 27, 21, 0.1)` | The faintest rules. |
| `--leather` | `#4a3a2c` | `#4a3a2c` | The masthead rule, a selection, a plate. |
| `--on-plate` | `#f4f0e6` | `#f5f1e8` | Text on leather. |
| `--accent` | `#a3bd8f` | `#2f6644` | Moss, the one accent. |
| `--heading` | `#7fbf9a` | `#2b4a37` | Headings. |
| `--warm` | `#c9a675` | `#8a5a2b` | A stop, and figures that need a look. |
| `--clay` | `#d28b6c` | `#9c4a2e` | A check that said no, rework, an error. |
| `--wash` | `#242e28` | `#e3e9e0` | A faint tint behind a selection. |
| `--grain` | `0.05` | `0.07` | The opacity of the paper tooth. |

Also set on `:root`: `--rail` (the list's width, 440px, full width when narrow).

Typefaces, both from Fontsource and bundled, so the page loads nothing from the network:

- **Marcellus** for engraved capitals: labels, set at 10.5px with wide spacing.
- **Spectral** for reading: 400, 400 italic, 500 and 600.
- A system monospace stack for code, keys and permissions: Cascadia Mono, then Consolas and the like.

The rules:

- Hairlines instead of boxes. A leather rule under the top edge of the masthead.
- No glass, no glow, no gradients. The only texture is a faint paper tooth, fixed behind the text.
- No em dashes in anything a person reads: interface copy, this README, comments.
- Words say what the records say. A check "said no", it did not "fail". A figure the vendor did not report is "not reported", never zero.

## Components

`src/`

| File | What it is |
| --- | --- |
| `main.tsx` | Loads the fonts and styles and mounts the app. |
| `App.tsx` | The page: masthead, tally, groups, rows, the face and alerts, keys, desktop notifications, and the fetch-and-stream loop. |
| `Sheet.tsx` | One session opened: head, actions, what it needs, its run, last message, runs, prompt, cost, trail. |
| `Trail.tsx` | A session's events, filtered by kind, paged, each opening to the raw event. |
| `Since.tsx` | The "since you looked" strip and its project and session lines. |
| `Room.tsx` | The room: each vendor's sign-in and step, windows, calls out, whether a call may start, and the limits and reserves with a way to change each. |
| `Run.tsx` | One run: fetch, the line, the replay, the switch of faces, and the list of a session's other runs. |
| `RunSection.tsx` | The cost face's drawing, its keys, and the shared words set on a picture. |
| `RunFold.tsx` | The animation that folds ridges into plots, and back. |
| `Books.tsx` | An engine run's books: every attempt of every seat, as a table. |
| `Prose.tsx` | Sets an agent's message as paragraphs, headings, lists, code and tables. Nothing is run or linked. |
| `api.ts` | The calls to the server: inbox, session, trail, event, run, since, looked, room, and the actions. |
| `words.ts` | The groups and their blurbs, and the few words for a state, a count, a duration, a cost and a digest. |
| `roomWords.ts` | The room in words: the four settings and their help, a window's figure and reset, how old figures are, the closed heading, and whether a typed number may be sent. |
| `time.ts` | How long ago, a clock time, and a day-aware stamp. |
| `gather.ts` | Joins calls that arrive close together into one. |
| `styles.css` | Every token and every rule. |

`src/run/` is pure: no DOM, no network, no clock. It takes a run and a moment and returns data or words.

| File | What it is |
| --- | --- |
| `model.ts` | A run made ready, and what of it is known at a moment. Every reading of a run goes through it. |
| `line.ts` | The line's marks in pixels for the width it is shown. |
| `section.ts` | The cost face's marks in pixels. |
| `fold.ts` | The geometry of the fold between the two faces. |
| `say.ts` | A run in words at a moment: what it needs, what to look at, what is happening, how it landed. |
| `tables.ts` | What a run cost as tables: by kind of work, by seat, by model. |
| `books.ts` | An engine run's books in words, a row to an attempt. |

## Not built yet

Planned, not here. Each is a view or a control the page does not have.

### A live picture of a workflow's agents

<!-- TODO: the agents of a running workflow, as they work, beyond the run's line and section -->
Show who is working on what now, in one glance, for a workflow that has not ended.

### A build's program, from the conductor

<!-- TODO: read the conductor's state; a step per line, what waits on the developer -->
Show a build's steps, where each stands, what waits on the developer, and the command that may start next.

### Acting on a sign-in from the page

<!-- TODO: only if the developer rules it: the page shows the step a sign-in needs and starts none -->
The developer ruled on 12-17 that the page shows the fix only: the sign-in step, never a login started from the page and never a token. Limits and reserves are changed from the room. Nothing else is changed from the page yet.

### Messages between sessions

<!-- TODO: a thread beside a session -->
Show what one session sent to another, and let the developer add a word to it.

### A board as one small view

<!-- TODO: the project board in one place, not a page of its own -->
Show the board's columns as one small view on the same desk, and leave the rest to GitHub.
