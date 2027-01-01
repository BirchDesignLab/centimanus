[Centimanus](../README.md) / [Reference](../docs/README.md)

# Reading the inbox

Start with **Needs you** for a blocked session. Check **Your move** for a finished turn you haven't read. When a run looks expensive, follow it down to the individual attempts in **The books**.

[Walk through the demo](../docs/tour.md) · [Atlas](#atlas) · [Session details](#a-sessions-sheet) · [Run charts](#a-run) · [Room](#the-room) · [Wire](#the-wire) · [Components](#components)

![Illustrated demo. A request to push a branch appears alongside the instruction to stop before publishing.](../docs/img/inbox.svg)

## Atlas

Open **Atlas** in the inbox or visit `/?atlas` in the web app. The page works without an inbox connection. It opens a historical Centimanus example on the first visit.

- **Explore** through Records, change #147, the six writers and the saved result for w2. Each dial track shows one writer's longest write. **Whole system** remembers the original result, revision and viewport while you look elsewhere. Use **Return** to go back.
- **New atlas** opens a personal map. Type, double-click, draw or drop a text file. Drag notes or use the arrow keys on a focused note. The contours follow your arrangement. Use **Link** and choose two items to connect them. Repeat to unlink. Press `0` to fit your work.
- **Thread**, where nobody answers, stores text about the current subject. Paste a reply or write a thought. Try `Sketch → Rehearse → Decide` and choose **Try on map**. Move the drafts and compare with **Before**. **Undo** takes back a draft's moves first. Opening the thread or a panel turns the map to keep the draft in sight, and closing it brings your own view back. **Keep** adds the group as one undoable edit. **Discard** leaves existing work alone. Up to twelve pieces can be previewed at once. Longer lists stay together. A brief is for copying into another session. The page starts nothing by itself.
- **Thread**, where [somebody answers](../talk/README.md), is a conversation. See [below](#a-conversation-and-its-design).
- **Import** accepts text, Markdown, a saved atlas or a report from [`atlas since --json`](../atlas/README.md). A report opens as an evidence atlas of its own.

An **evidence atlas** has a marker for each change and a panel for what the report says of the thing in front. Five things stay apart, each by a word and a mark as well as a color: the result you saved, anything newer beside it (of the same commit or of another, and whether it ran again), what is not known, what waits on a person, and what was only read. **Return** opens the exact place you left, with its view and time, wherever you have been since. **What changed** has every entry of the report. A report whose newer results, heads or place left do not agree with the refs they name is refused with the reason, and so is one with more than 2,000 entries, 500 changes or 10,000 refs. Only `https` addresses become links, and each says the site it goes to. An outcome in words that are not GitHub's own is shown as a quotation. It is a snapshot: it asks no source, it can be stale, and nothing in it is a permission. Verify against the original source before acting.

### A conversation and its design

`npm run demo`, open Atlas, open **Thread** and say what you need. In the demo a script answers and no model is called. The head of the thread always says who it is.

- The answer comes as text, and as a **design** that takes shape where the map is. The page turns to the design once, for the first piece, and not while you have a hand on the map. After that **Map** and **Design** say what is in sight, and only you change it. Something that arrives while you look elsewhere is marked on **Design**.
- Take hold of any piece while the answer is still coming. What you moved or wrote stays, and where the answer wants something else you are asked. **Undo** in the head goes to what is in sight.
- Before the first message, **What would be shared** shows the exact text that Send would share as things stand, who gets it and where it stays. Type on and it says that it is from before your change. **Check** says whether a first message can go: what is missing, what is not known, and what would put each right, as text to read. It can take up to a minute, you can type on meanwhile, and the same button leaves it. Neither comes by itself. With a model named and not ready, what you type is kept and Check says why it cannot be sent.
- **Enter** sends, **Shift+Enter** is a new line. The line above says what goes along: what the message is about, and how much of the design. **What was shared** shows the exact text afterward. Where the tries of a message were given different texts, each is there, with the tries it was for.
- **Keep** waits while a message is on its way, since its answer is written for the revision that is kept now. When nobody can answer a conversation any more, what had arrived can still be kept. When the design took less than the whole answer, the thread says why.
- **Stop** ends an answer and **Try again** asks once more. A second press of a double one asks for nothing. Nothing is sent or asked again without your click. If it is not known whether a message arrived, the thread says so. Sent again it counts once, and it goes to whom it was sent and to nobody else. If they do not answer here any more, nothing is sent and your words are back in the line to type in.
- **New conversation** starts over. The former ones stay under **Earlier**, each with its design. **Remove** takes one out of this browser. The inbox still has what was said in it.
- A message goes to one that you see before you press: in a conversation the one that had its last message, in a new one the first that the server names. Where more than one can answer they stand in a row over the line to type in, and you **choose** who gets the next message, at any time. A choice sends nothing. An answer under way stays with who writes it, and **Try again** asks who had the message. The choice stays when the page is loaded again, for that conversation. One that is not ready can be chosen and says why nothing can be sent. If who had the last message does not answer here any more, nothing is sent, and you choose who goes on. While the page still reads an open conversation it names nobody, and nothing can be sent. What you type stays.
- Each one that answers knows only its own part of the conversation. If the one you chose has not seen all of it, **Send** first shows what goes along, and sends nothing: the messages it has not seen, none of them ticked, where the text goes, and the exact text. Tick those that go along, or none: the text says what was left out. **Send to** is your yes to that very text and that very one. What you change meanwhile, in the words or in the design, makes a new text, and the old one cannot go. **Not now** leaves the words and the choice as they are. After a yes, what you left out is not asked about again on this page. Nor is it where the page showed you what is missing: messages of the same one that ended as failed, or those from before a new thread that you asked for here. A new thread from another tab, or from before you reloaded the page, is told first.
- A yes is also for one place. If the one you chose goes somewhere else by then, under the same name, nothing is sent, and what goes along is shown again. So it is also when the page heard of that by itself after a restart: the next **Send** says so and shows where it goes now. A message that did not get through before that is not tried again there: **Write it as a new message** puts its words back in the line to type in.
- A thread that was kept may be of an account that is not signed in any more, and that cannot always be checked. The page says so before anything goes: **Send to** goes on in that thread, and **Start a new thread** leaves it, for one that has seen nothing. **Try again** asks the same. It is asked once, until the inbox or the page is started again.
- On a phone, and in a small window, the thread has the whole screen, and one touch on **Design** goes there. When a window gets that small while you are at work in the design or on the map, the thread steps aside, and **Thread** brings it back. On a tablet held upright it is under the design.

The server keeps what was said. The browser keeps the design, with what you did to it by hand, in a record of its own for each conversation (`centimanus.atlas.talk.v2.talk.<atlas>.<conversation>`), and beside it the list and what you typed and did not send. Two tabs on one conversation do not write over what you did in the other: the page says so instead. When the browser has no room left the page says so and works on, and the map's own record always has room kept for it. A record that cannot be read is put aside under a name that the page tells you, and the design is made again from the conversation. An exported atlas has no conversations in it.

The dial in the Centimanus example is marked **Historical example** wherever it shows. A report never gets one.

Saved maps, threads and places live in this browser under `centimanus.atlas.v1`. Unkept drafts and undo history last for the visit. Open the **Atlas** menu to switch projects or export the current one. A file contains the text on that map, including imported evidence and replies. Keep it private if the contents are private.

## Keyboard

| Key | Action |
| --- | --- |
| `j` / `k` | Move through the list |
| `o` | Open in Claude when a desktop link exists |
| `e` / `s` | Mark seen or snooze |
| `Esc` | Close the sheet |
| Arrow keys / Space | Explore a focused run or play and pause a replay |

Seen, snooze and forget affect the local inbox. They grant no permissions to an agent. Use the originating session for a decision. A paired browser can change the limits in the live Room panel, answer a question a session put to you on [the wire](#the-wire), start, settle and stop runs, say a step done, rule and add a plan ([Builds](#builds)).

## Run it

The React 19 interface uses Vite. The inbox serves `web/dist` and the browser calls `/api` on the same origin. Run commands from the repository root after `npm ci`.

```
npm run build        # the interface into web/dist, which the server serves
npm start            # the inbox on http://127.0.0.1:7717/
npm run demo         # a made-up afternoon on http://127.0.0.1:7718/
npm run dev:web      # live reload on http://127.0.0.1:5177/, /api passed on to a running inbox
npm run typecheck    # includes the interface
```

`dev:web` needs an inbox running. It proxies to port 7717, or to `CENTIMANUS_PORT` when that is set. The inbox refuses a request that names another origin, so the proxy drops the `Origin` header. To look at a change with something on the page, run `npm run demo` and point `CENTIMANUS_PORT=7718` at it.

The page keeps its choices in `localStorage` under `inbox.*`: the face, the alert level, which groups are folded, the trail's filter, and whether a run is shown. A paired browser keeps its key there too, as `inbox.pairing`. Where storage is blocked, a choice lasts for the visit.

## What is on the page

One screen in two parts. On the left, the list of sessions, in groups. On the right, whatever is open. Under 900 pixels the two stack: the list, then the sheet with a "Back to the list" button.

### The masthead

The masthead shows a tally, an alert control and a theme switch. The tally says how many sessions need the developer (open [asks](#the-wire) among them), how many are the developer's move, and how many are working. When none is waiting it says "Nothing needs you.", or "The wire could not be read." while the wire is not known, since a question may be waiting on it. The alerts button cycles off, stops, all: a desktop notification for an agent that needs the developer, and for a finished turn at "all". It never notifies for what was already on the page when it opened, nor while the page is in front. The other button swaps the night and day faces. The tab title carries the unseen count, and the tab icon gains a dot when something is unseen (warm for an agent that needs the developer).

### The groups

Six groups, in this order. Each folds to its heading and count. The page remembers which are folded, and Background runs start folded.

| Group | What is in it |
| --- | --- |
| Needs you | An agent needs the developer: a permission, a question, a plan, an error. |
| Your move | A turn ended and the developer has not looked at it since. |
| Working | Mid-turn. Nothing to do. |
| Background runs | Headless runs nobody opened by hand. |
| Recent | Nothing to do. Active in the last six hours. |
| Quiet | Snoozed, or still for six hours or more. |

A group with no sessions is not drawn. With no sessions at all, the right side says how to connect the hooks. With sessions and nothing open, it says how to read the groups and lists the keys: `j` and `k` to move, `o` to open in Claude, `e` for seen, `s` to snooze, `esc` to close.

### A row

Two lines and a quiet third. The title and how long it has waited (or run, or been still). Then the project and branch, a state in a few words ("asks permission", "working", "idle", "snoozed until 14:10"), and the session's token count. A Codex lane or thread says so first, with its model and effort. Under that, a headline of what it wants or last said, and the ask when there is one. A permission's headline is set in the monospace face. A session on [the wire](#the-wire) adds one quiet line when there is something to say: what it holds and how many messages it has not heard, and in warm who it waits for.

### A session's sheet

Opening a row opens its sheet on the right, and the address gains `#/<session id>` so the sheet can be linked. The head has the title, a line of facts (project, state, permission mode, turns) and the actions: Open in Claude, Mark seen or unseen, Snooze an hour or Wake now, and Forget. Below it, in this order, only the parts that exist:

- What the session needs (a permission, a question, a plan, what went wrong), with how long it has waited.
- On the wire: its asks, what it holds, and the messages it still has open.
- A workflow run that is still running, opened.
- What it said last, set as plain reading matter.
- What it left running.
- Its other runs, a line each.
- What the developer asked.
- Cost: tokens in all, split into session and subagents, by model, and a dollar figure at list price when one is known.
- The trail.

A finished turn counts as seen once it has been opened and left. The sheet refreshes whenever the server says something changed.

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

### A run

A workflow run is drawn from the run's own files, in two faces of one picture.

- **As it ran.** A line of tokens a minute over time, one ridge to an agent. Making rises above the horizon and checking hangs below it. Area is tokens. A running run opens on this face.
- **What it cost.** The same agents as ground: a column to a task, as wide as its tokens, with building, checking and rework in bands. Tone is by kind of work or by model. A run that ended opens on this face, leading with what share of the cost was rework.

Above the picture sit what needs the developer, a "To look at" list, and a plain account of the run now, or of how it landed. A task's heading opens it on its own scale, and pointing at a ridge says what that agent did. The picture can be read with the arrow keys. A run that is not running can be replayed from zero at three speeds, with the space bar to play and pause. The switch between the faces folds each ridge into its plot, and cross-fades instead for a person who asked for less motion, or for a very large run.

An engine run has its own row. When tasks run in parallel, each task ends with its own workflow or the run. "The books" follows the replay. Each attempt appears when reserved. Its usage, price and refused tool uses appear when the seat reports them. A reported price counts even when usage is missing. Only a reported zero reads as zero.

![Demo timeline drawn from the engine journal. Task 6 needed a fix and a second review.](../docs/img/run.svg)

[Read the timeline minute by minute](../docs/tour.md#follow-the-second-review). The diagram uses elapsed time. The live chart plots token rates, and the cost view uses token share. Cache reads are listed separately.

### The room

**Demo** uses fixed examples. The server rejects setting changes. **Live** reads the engine and can update the shared limits file. [Understand a hold](../docs/runs.md#check-before-spending) before editing anything.

At the top of the list, under the "since you looked" strip, a part called Room. Folded (the start), it says in one line where each vendor stands: ready, held, signed out, or sign-in not known, with a count when a sign-in needs the developer. Open, it has a block for each vendor:

- Its sign-in and the exact step it needs, in the engine's words: "run claude auth login in a terminal". A Claude that runs with the token set for your user is signed in and needs none; the block says which it is. The browser starts no login. The server asks the engine to perform account checks. It never receives or shows a token.
- The five-hour and weekly windows with their figures and reset times, how old the figures are, and how many paid calls are out.
- Whether one more call may start, and the refusal sentence when not.
- The four settings, each with its figure and where it came from (the default, set here in `limits.json`, or a run's seat map): a number field with Set, and Default, which takes the setting away. A run's own seat map still wins for that run.

The figures come from `GET /api/room`, which asks the engine (`room --json`) and keeps the answer about thirty seconds. The page asks when it opens, every half minute while it is in front, and when it comes back to the front. A first read takes a few seconds, because the sign-in checks do. When the engine does not answer, the part says the room is not known and why, with a Try again. Everybody sees the limits and reserves; the fields to change them are there in a [paired browser](#the-wire) only. A change is posted to `/api/room/set`, and the part reads the room again. At phone width the figures stack and the fields and buttons are 44 pixels high.

### The wire

Drawn only when a session on this machine has joined [the wire](../wire/README.md). The server reads it through the wire's own command; the page fetches `GET /api/wire` when `/api/inbox` says it moved, and every ten seconds so that its time stays fresh.

**In the list.** A strip under Room says how many sessions are here, how many claims stand and how many messages are not heard, or `Not known` and why. "open" shows the wire's sheet, at `#/wire`. Above Needs you, **Asks you** has a line for each open question. An ask counts in the tally, the tab and the alerts, once; one made before the page opened raises no alert, and one over a day old whose asker is gone is listed and not counted.

**The sheet.** Who is here, joined to their rows by session id: the row's title and state, what each says it is doing, what it holds, who it waits for. A session with no row says so and is not guessed to be working or finished. With more than five that hold nothing and are neither working nor waiting, they fold into one line. The head says how many working sessions have never used the wire, since it knows nothing of what they use. Then the claims, with who was turned away from each, and the messages, the unsettled ones first. A message not heard by a session that finished its turn says so, in warm when it blocks; it is not counted. Every word a session wrote is set as plain text.

**Answering.** A browser answers only once it is paired. Until then an ask shows the command to copy (`npm run wire -- answer 41 "..."`) and a field for the key, and the wire's sheet shows the field whether or not an ask is open. `npm run wire -- pair`, run by you in a terminal, prints the key: paste it into the field. No address carries it. The page keeps only something of a key's shape and says when what was pasted is not one. The key is sent only in the body of an answer, or of what [a build's controls](#builds) post. An option fills the box and sends nothing; Answer sends. The ask then reads `Answered 12:09, not heard yet`, and later `heard`. A refused answer keeps your words and says why, and a key refused as wrong is forgotten, so the field is offered again. Pairing is per browser and per address: `127.0.0.1`, `localhost` and the dev server pair apart.

### Since you looked

A strip at the top of the list: what happened while the page was not in front. Closed it is one line, "Since 09:40", then errors, stops and turns ended (or sessions started and ended, when none of those happened), and the count of projects when it is more than one. "show" opens a line to a project, and a project opens to its sessions, eight at first. A session in it opens its sheet. "Clear" says all of it was seen.

It is a record of the time away. It is fetched when the page loads and when it comes back to the front, not on every change. Leaving after five seconds or more in front says it was looked at. A shorter glance does not.

## Builds

The list has a group "Builds": a row for each program the records keep (name, project, what waits on you), and each opens a sheet at `#/build/<project>/<name>`. Every command on it can be copied into a terminal, and a paired browser can do the same with the controls beside it (below). With no programs, or no records file, the group is not drawn. "Add a plan" under it is always there.

- **The sheet:** what is not known, a sentence with what waits and what may start, what waits on you as a list, the steps drawn by what they need, and the chosen step. In a window under 700 px the drawing is a list, and the chosen step opens under its row.
- **Add a plan** turns an approved plan into a build ([what a plan says](../conductor/README.md#a-plan-becomes-a-program)), in a paired browser. Paste the full path of the plan's `.md` file and name the program. The repository, the base branch and how many steps run at once are folded away: left out, each is what the program has, and a new program needs its repository.
  - **Look first** keeps nothing. It shows each step (kind, needs, branch, vendor, cap, what is pushed after it, a `you` step's words; new, changed, as it is or kept), what changes and in what, or every problem with its line. A plan with no table of steps gets one to copy into it: the page never writes to the plan.
  - **Keep** keeps what the look showed, or says what changed since and keeps nothing. Then the build opens and the form is empty. A field that changes takes the look and Keep away. A Keep whose answer was lost is said as not known.
- **A start** is offered only where the atlas says `dispatch` is clear, and never from an older reading. Else why is said. A step somebody else says they hold has no command.
- **Start** is two clicks: "Look first", which pays for nothing but makes the step's folder, and the one button under what it showed, "Start, at most 3 paid calls". Where the step names no vendor or cap the page asks. The box that pushes and opens a pull request at the end is off. A problem stands in the button's place, and changing anything takes the look away.
- **Run until it needs me** is one yes for several steps, in a paired browser ([what it starts and what stops it](../server/README.md#run-until-it-needs-me)). The fold has each step that is not done: those that can be are chosen, and why another cannot is said.
  - Fill in who works on a step and its cap where the program leaves them out, the paid calls for all of them, and the hours. The box that pushes and opens a pull request is off: without one there is nothing to merge, so it stops once such a step is complete.
  - **Look first** makes nothing. It shows for each step who would be paid, also that nobody reviews its branch, its cap with the small Haiku calls beside it and what they are for, what is pushed and whether it stops after it, what is copied and linked into its folder and where the project names that, and for how many steps the total is enough for certain. The one button says it whole: "Go ahead: at most 24 paid calls, for 6 hours".
  - While it is live: what it started, what it waits for, what is paid, held and left, its end, and **Start nothing more**. After: why it stopped, and **Go on with the rest**, which fills in the form and looks at nothing. One that is live in another inbox over the same data is shown with its port, and is ended there.
  - The build's row says that one is live or stopped. A stop counts as one thing that waits on you until its steps are done or you give a new yes.
- **A run that is over** is settled in the same two clicks, here and in that run's own sheet, in the one way it ended for. What you typed stays until the run has started.
  - It used its cap: **Go on**, with a new one. It was ended or its script failed: **Go on**.
  - A wave stopped: the page says which it was (a parked task, one that failed, or the wave's own check of the head), and **Go on** runs the tasks that are not done.
  - It asks: **Answer and go on**. A ruler left findings: each with its words, your decision (fix it, stands, verified) and your reason, then **Decide and go on**.
  - A review wants to be made again and its args are good for it: **Review again**.
  - Anything else (a round of fixes, a review with findings, a parked task) says why it is not settled here, what it left, and the command. What it left and could not be read is asked for again when the run's row or the build is next read.
  - A step, what waits and the run's own sheet say and offer the same (`server/test/go-page.test.ts`, one table of ends).
  - **What comes after** is said above the button. For a wave or a review a box asks whether the branch is pushed and a pull request opened once it is complete, for a wave after a review of its own. It is ticked only where that run was started to do that. Where it is only known that it was to push or to open one, it is not ticked, and the page says so. For any other run nothing is pushed, and the command that does it by hand is there. Who reviews a wave that is gone on from, and with what cap, is chosen anew: the page says so, and the look names both.
- **Mend it**, on a step whose pull request failed its checks or has conflicts: the same two clicks. The look makes the brief, which is there whole in a fold with the logs as text. Who built it mends it, or Claude where there are conflicts; where neither is known the page asks.
- **Review the branch**, on a step whose wave is complete and whose branch has a commit that no review of all of it had. The look shows its own cap and that an approved branch is pushed, and its pull request opened or, by its number, updated: the one that is open as the look is made, whatever the page was drawn with. Where the engine cannot tell who built the branch, the page asks who reviews it, and says who builds the step by the program. One that is approved already has the free commands for that, where the review's kept result says so.
- **Another branch than the base.** The engine opens every pull request into origin's default branch. Where the program's base is another one, that stands right above the button, with what the step waits for. It holds nothing back.
- Why one of the two is not offered is said under the step, with the free commands that settle it where there are some: for a branch that is not where its pull request is, such as after a push that failed, and for a run that is to be seen to first. Without a paired browser each is its words and the command to copy.
- **A run that died** has **See what it left** and, only under that, **Give its folder back**. A step whose newest run died can also be started again, but not when that run was a review, or when an earlier run is complete or may be: the page says which.
- **Stop** a live run, **Done** on a step that is yours, **Rule** on what waits for a ruling. After each the build is read again.
- Not paired, the pairing field stands in place of these. A start that gave no run says what is known of it, and never that nothing was paid.
- **Not known** is drawn as that, never as done, ready or waiting: GitHub away, runs that cannot be read, a program that cannot be read or is in two versions, a reading that failed beside an older one, the inbox not answering.
- **When it reads,** only while the page is in front: the list each minute; each row's program once and then every 5 minutes, for the 8 written last (it asks GitHub); the open one when opened and each minute, and at "Read again".
- `src/build/goWords.ts` has the rules and words of starting and answering, `goStore.ts` what is typed and on its way (kept when you look elsewhere), `Go.tsx` the controls. `server/test/build-go.test.ts` and `server/test/go-page.test.ts` hold them, and `scripts/probes/go-page.mjs` works them in Chrome against the demo.
- `src/build/Ahead.tsx` and `aheadStore.ts` are the go-ahead's, held by `server/test/ahead-page.test.ts`.
- `src/build/PlanIn.tsx` and `planStore.ts` take a plan in, held by `server/test/plan-page.test.ts`.
- `src/build/buildsStore.ts` is what the page holds of the builds: of the reads of one thing only the last one asked for counts, and after a Keep the old view of that build goes at once. `server/test/builds-store.test.ts`.
- `src/build/words.ts` (the words and rules) and `src/build/plan.ts` (the layout: one column width, a wide drawing scrolls in its box, threads may cross) have no React in them and are tested by `server/test/build-*.test.ts`.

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

The web build bundles two Fontsource families and uses system fonts for code.

- **Marcellus** for engraved capitals: labels, set at 10.5px with wide spacing.
- **Spectral** for reading: 400, 400 italic, 500 and 600.
- A system monospace stack for code, keys and permissions: Cascadia Mono, then Consolas and the like.

Design conventions follow [the stylesheet](src/styles.css).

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
| `Room.tsx` | The room: each vendor's sign-in and step, windows, calls out, whether a call may start, and the limits and reserves, with a way to change each in a paired browser. |
| `Wire.tsx` | The wire: the strip, the asks, the wire's sheet, an ask with its box or its pairing, and the part of a session's sheet. |
| `Run.tsx` | One run: fetch, the line, the replay, the switch of faces, and the list of a session's other runs. |
| `RunSection.tsx` | The cost face's drawing, its keys, and the shared words set on a picture. |
| `RunFold.tsx` | The animation that folds ridges into plots, and back. |
| `Books.tsx` | An engine run's books: every attempt of every seat, as a table. |
| `Prose.tsx` | Sets an agent's message as paragraphs, headings, lists, code and tables. Nothing is run or linked. |
| `api.ts` | The calls to the server: inbox, session, trail, event, run, since, looked, room, wire, the actions, and the kept pairing key. |
| `words.ts` | The groups and their blurbs, and the few words for a state, a count, a duration, a cost and a digest. |
| `roomWords.ts` | The room in words: the four settings and their help, a window's figure and reset, how old figures are, the closed heading, and whether a typed number may be sent. |
| `wireWords.ts` | The wire in words: the join of its hands to rows, a row's line, the standings, the order, what is counted, and the wire's addresses. |
| `time.ts` | How long ago, a clock time, and a day-aware stamp. |
| `gather.ts` | Joins calls that arrive close together into one. |
| `styles.css` | Every token and every rule. |

`src/build/` draws the builds and has the controls that start, answer and stop: see [Builds](#builds).

`src/atlas/` is the page at `/?atlas`.

| File | What it is |
| --- | --- |
| `Atlas.tsx` | The page: the masthead, the panel, the thread, the dialogs, undo, import, export and what is kept in the browser. |
| `talk/session.ts` | The conversations of one atlas: what is asked, what comes back, what is kept. No React and no browser in it. |
| `talk/lines.ts`, `talk/words.ts`, `talk/sight.ts`, `talk/kept.ts` | What the journal's lines come to for the thread and the design, the words for it, what a key or a button means by what is in sight, and the browser's records as text. Pure. |
| `talk/who.ts` | Who can answer, read from the server's list, and what is said of them. No file of the thread has a name of its own for anybody. Pure. |
| `talk/look.ts`, `talk/Before.tsx` | Before the first message: what a look comes to in words (pure), and the part of the thread that shows it and the text that would be shared. |
| `talk/keeper.ts` | When a record is written, what another tab may have written meanwhile, and room for the map. |
| `talk/client.ts`, `talk/useTalk.ts`, `talk/Thread.tsx` | The server's addresses, the session for React, and the thread itself. |
| `canvas/` | The design: its pieces, by hand and as they arrive, and an offline example of two answers for the tests. |
| `Map.tsx` | The map and what is on it: pan, zoom, drag, draw and the arrow keys, by mouse, touch and keyboard. |
| `Details.tsx`, `Gauge.tsx` | The historical example in words, and its dial. |
| `Evidence.tsx` | What an imported report says of the thing in front. |
| `Icons.tsx` | The icons and the seal. |
| `providers/` | Choosing who answers: the list the server gives, the choice, and what is seen and agreed to before a message goes to one that has not seen all of the conversation. The rules are pure, in `providers.ts`; `talk/session.ts` asks and sends. |
| `evidence.ts` | A report checked whole, and asked what is saved, newer, not known or to be decided. Pure. |
| `workspace.ts` | An atlas as it is kept, checked when it is read again, and the example. |
| `geometry.ts` | Between the screen and the ground, where new pieces go, and the view that has them in sight. Pure. |
| `islands.ts`, `relief.ts` | The contours of a personal map, and the survey of the example. |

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
