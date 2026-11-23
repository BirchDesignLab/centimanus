# onetool

One screen for what needs you across every running agent session. The name is a placeholder.

This is the first piece of a larger tool: the inbox. Sessions report through Claude Code's own hooks. The page lists which agents are stopped waiting on you, whose turn has ended, and who is still working. Each row is one click from its evidence (the command it wants to run, the question it asked, what it said when it stopped) and one more from the session itself.

Nothing changes in how the sessions are run. The inbox only watches.

## Run it

Needs Node 24.

```
npm install
npm run build
npm start
```

Then open http://127.0.0.1:7717/.

To look at it without connecting anything:

```
npm run demo
```

That serves a made-up afternoon at http://127.0.0.1:7718/, with one session that keeps changing.

## Connect it

```
npm run hooks -- install
```

This adds one `http` hook per event to `~/.claude/settings.json`, keeps every hook already there, and saves a copy of the file as it was. Claude Code picks the change up in sessions that are already open. `npm run hooks -- status` says whether they are in place, `print` shows the block without writing it, and `uninstall` takes it out again.

To connect one project only, point it at that project's own settings file:

```
npm run hooks -- install --file <project>/.claude/settings.local.json
```

That file holds this machine's hook token, so keep it out of git.

What the hooks can and cannot do:

- They post each event to `127.0.0.1` and nothing else. No command runs.
- The inbox answers every post with an empty 200, which Claude Code reads as "no opinion". So the hooks cannot allow or refuse a tool call, answer a prompt, or keep a turn going.
- If the inbox is not running, the post fails at once and Claude Code carries on. Events sent meanwhile are lost; nothing else is.
- Nothing fires per tool call except for the two tools that stop and wait for you.

## How it decides

Every state comes from a hook event, never from reading what an agent wrote.

| Group | Means | Raised by | Cleared by |
|---|---|---|---|
| Needs you | An agent is stopped until you act | `PermissionRequest` that lasts 6.5 s or is confirmed by the `permission_prompt` notice; `AskUserQuestion`; `ExitPlanMode`; `StopFailure` | The batch coming back, the question's answer, your next prompt, the session ending |
| Your move | A turn ended and you have not looked since | `Stop` | Opening the row and leaving it, "Mark seen", the session coming on screen in the desktop app, your next prompt |
| Working | Mid-turn | Your prompt; a background task reporting back; `Stop` with an agent or workflow still running | `Stop` |
| Background runs | A session nobody opened by hand, mid-turn | The same, for a session the desktop app has no record of | Its end |
| Recent | Seen or idle, with its last prompt or reply inside six hours. The app closing a session does not count | | Six hours with nothing said |
| Quiet | Snoozed, or still for six hours or more | | 48 hours without an event |

Within "Needs you" and "Your move" the longest wait is first, so a new arrival joins the end and the rows already there stay put.

A turn that ends stays under "Working" for two and a half seconds before it becomes "Your move". A prompt you queued in the desktop app is sent as the turn ends, and without the hold the row would flash and raise an alert for nothing.

A headless run (`claude -p`) that finishes is journaled and left out of the list: whoever launched it reads the result.

## Since you looked

`POST /api/looked` records that you looked at the page now and answers `{ ok, looked }`. `GET /api/since` answers what happened after that, per project and per session: failures, stops, turns ended, sessions started and ended, with the totals added up by the server. Before the first look it answers nothing at all, not the whole journal. Only the page's own post moves the mark; the server never calls it. Both addresses keep the `Host` and same-site checks, and the post wants a JSON content type.

It counts what the inbox would have shown, not raw events. Each session's events are replayed through the reducer and the needs it raises are counted. A question arrives as two events and counts once. A `Stop` that leaves an agent or workflow running is not a turn ended. A permission counts as a stop only if it stood: it was confirmed by the `permission_prompt` notice, or lasted 6.5 s before it was answered, or is still waiting 6.5 s on. Headless runs, forgotten and archived sessions are left out whole. A session with nothing to report is left out, and so is a project.

## The trail

A session's events are sorted into five kinds by the event's name and who sent it: yours, turns, waits, agents, tools. A session opens on the newest few of the first three, since those read as the conversation. A chip per kind shows how many there are and filters to it; "All" is every event in the order it arrived. Each row opens to the whole event as it was kept. The trail can be hidden to its line of counts, and the page remembers that and the filter.

## Workflow runs

`GET /api/sessions/<id>/runs` answers the session's workflow runs, newest first, one line each: its name, state, when it started, ended and was last heard from, how many agents, how many at work, the tokens billed, how many checks said no, and how many things the records hold for you. `GET /api/sessions/<id>/runs/<run>` answers one run whole, or 404. A session's detail carries the same lines as `runs`, empty when nothing is known. A run is a folder under `<session>/subagents/workflows/` that holds a `journal.jsonl`. `<run>` must be `wf_` and then up to 64 letters, digits, `_` or `-`, and the name of one of that session's own folders as listed; nothing from the address is joined to a path. Both addresses are GET only and keep the `Host` and same-site checks. Neither reads a file: each answers from what the queue has read, so the first answer can be empty, and while a run's files are still being read it answers what has been read, with `reading: { done, of }`: agents whose files are read, of agents started.

A run is in one of three states:

- **Ended**, only on the vendor's own word: a wake (a `UserPromptSubmit` whose prompt begins `<task-notification>`) with a status of `completed`, `failed` or `killed`, whose `<diagnostics>` name the run's folder as a whole path segment and name no other run folder. A run id elsewhere in the wake, in its result text or in `resumeFromRunId: '<run>'`, does not count. The run's name is the one a `Stop` listed in `background_tasks` under the wake's task id.
- **End unconfirmed**, when its session ended and the run said nothing after, or nothing was heard from it for an hour. Never shown as ended. If it writes again it is running again. A reply is known only by the 10 s slice it was billed in, so a reply in the slice the session ended in counts as said before the end. The session's end is the time of its own `SessionEnd`, not of any agent's event after it.
- **Running**, otherwise.

When each agent started and stopped comes from the `SubagentStart` and `SubagentStop` hooks of `workflow-subagent`s, by agent id; the rest from the run's own files. A question or permission one of the run's agents raised is found by replaying the session's events through the reducer as it is, as the digest does, and kept with when it was raised and cleared; a permission only if it stood. The reducer is unchanged.

## What it reads

1. **Hook events.** Documented and supported by Claude Code. The whole feed.
2. **The desktop app's session records**, read only, for three things the hooks do not carry: the title you see in the sidebar, a link that opens the session in the app, and when the session was last on screen (which is how a row becomes "seen" without touching the inbox). Nothing documents that format. If it changes or is missing, the inbox runs on hooks alone.
3. **The session's transcripts** (the main file and its `subagents/agent-*.jsonl`), read only and optional, for token counts. Nothing documents that format. If a file is missing or unreadable, the session simply has no cost. No request reads them: one queue (`server/src/reads.ts`) reads every transcript a step of at most 1 MB at a time, from where it last stopped, and a request is answered from what it has already read. Until a session's files are read its cost is not shown, and then it is.
4. **A workflow run's folder** (`subagents/workflows/<run>/`: its `journal.jsonl`, and each agent's transcript and meta file), read only and optional, for who ran, what each returned and when its tokens were billed. Nothing documents that format; anything unexpected in it is "nothing known". `server/src/run.ts` turns those records into one run, and `server/src/runs.ts` reads them through the same queue as the transcripts. A meta file is one JSON object with no newline after it, so it is read whole (64 KB at most) rather than a line at a time. Only files the run's folder lists are asked for, so an agent id in a journal is never made into a path.

## Where things are kept

`data/journal.db` (SQLite, not committed) holds every event as it arrived, clipped of tool output, for 30 days. Session state is a cache over that journal: change the rules in `server/src/reduce.ts`, bump `REDUCER_VERSION`, and the next start replays the journal through them.

The engine that will run workflows over more than one vendor's command-line agent writes to the same journal, under its own `source`.

## Safety

- Listens on `127.0.0.1` only, and refuses any request whose `Host` is not that address.
- The hook address carries a random token, so a web page cannot post made-up events.
- The API refuses requests from other sites.
- Prompts and tool inputs are stored on this machine, in `data/`. Nothing is sent anywhere.

## What was checked, 11-21-26 and 11-22-26

- `npm test`: 251 tests, four of them replays of real hook posts.
- The trail, against a real session of 428 events, 11-22-26: it opens on the eight newest events worth reading first (your prompts, turns ending, waits), filters by kind with a count on each, pages back through all of them, hides to one line, and each row opens to the event as it was journaled. Looked at in the night face at phone width only.
- `npm run mutants`: 53 mutants of the reducer, each breaking one rule in a copy of the server. All 53 are caught. The first run caught 36; the other 17 were rules no test held, and each now has one. The view's rules have no mutants yet.
- `server/src/usage.ts`: token totals per model from a transcript's text, a reply counted once from its last line. Held by two real, scrubbed transcripts (`server/test/fixtures/transcript-main.jsonl`, `transcript-agent.jsonl`) and made-up cases.
- `scripts/probes/hook-probe.mjs`: four real `claude -p` runs. Event order, fields, background tasks, subagents, a dead endpoint.
- `scripts/probes/end-to-end.mjs`: a real inbox, hooks installed by the real script into a throwaway project, one real run, and the desktop app's records matched by id.
- The interface, by eye, in both faces and at phone width, against the demo.

- One real desktop session, 11-21-26: hooks installed for this repo only (`.claude/settings.local.json`). The session that was already open picked them up without a restart, `PostToolBatch`, `Stop`, `UserPromptSubmit` and `SubagentStop` arrived from the desktop app, and the row showed the sidebar's title. Four real subagents were seen there too, and a turn that ended with them running stayed under "Working". The desktop app sends one `SubagentStop` of its own a few seconds after each turn, when it guesses your next prompt; the inbox journals it and ignores it. `scripts/probes/journal-peek.mjs` prints what arrived.
- One real workflow in that session, 11-22-26: a turn that ended with it running listed it in `Stop`'s `background_tasks` as `type: "workflow"`, and its 14 agents reported as `workflow-subagent`. The row stayed under "Working". A subagent handing back arrives as a prompt nobody typed, starting `<agent-message from="...">`; the inbox had counted those as your turns and no longer does.
- `server/src/cost.ts`, `prices.ts`: a session's tokens, read from its transcript and subagent files and served in the detail (`cost`) and each row (`tokens`). Held by the two real fixtures laid out as a session in a temp folder, read through the queue: an unchanged file is not opened again, and a grown one is read from its old end to the totals of a fresh read; a figure once known is held while a new subagent file is read, and let go when the transcript is gone. Dollars follow a made-up price table in tests only. The page shows it: tokens per model, session against subagents, and a total in a session's detail, and one quiet figure on each row. The wording is held by `server/test/words.test.ts`. The layout was looked at against a real session, 11-22-26: both faces, and at phone width. A workflow's agents are counted too (`subagents/workflows/<run>/`), which took that session from 41M to 50M tokens.
- `server/src/digest.ts`, `GET /api/since`, `POST /api/looked`: the digest, held by made-up events for each counting rule, the ordering and the totals, a store test for the mark and the journal read, and the two addresses over HTTP. The page shows it as the "since you looked" strip: closed it is one line, opened a line per project, each opening to its sessions (eight, then "N more"). The wording is held by `server/test/words.test.ts`. Looked at 11-22-26 in both faces, at desktop width and at phone width, against the demo and against a copy of the real journal with the mark set six hours back (`scripts/probes/since-look.mjs`): closed, opened, a project opened, a session line opening its row. Closed it stays one line beside the list, cut from the end when the counts do not fit; at phone width the counts take a line of their own, whole, and "Clear" stays reachable. One project is not counted aloud. The demo (`npm run demo`) now opens with a strip.
- Every group of the list (Needs you, Your move, Working, Background runs, Quiet) folds to its heading and count, and the page remembers which. Looked at against the live inbox with 14 sessions, 11-22-26, night face: fold all, reload, open two again. A folded "Needs you" still shows its count, and the line at the top still says how many need you.
- `scripts/probes/codex-probe.mjs`: what Codex keeps on disk and what one real `codex exec --json` emits. Shapes only. The inbox does not read Codex yet.
- `server/src/run.ts`, 11-22-26: one workflow run from its journal, its agents' transcripts, their hook times and the wake. Held by `server/test/run.test.ts`: the real, scrubbed wave w3 (`server/test/fixtures/run-w3/`) reads back as 15 agents all returned, one review that said no, gates that said yes, two implementers with concerns, ended and completed, and each agent's billing adds up to its transcript's tokens. At 40 moments over that run, the run as cut at the moment equals the run built from the inputs as they stood then, rebuilt from the raw fixture. Made-up records hold each way a seat says yes, no or neither, a no beating a yes, the questions and things marked for the developer, a reply whose count grows across three lines, a stop with no result one and eleven seconds old, a failed agent with no transcript, a run with no agent, a session that ended and then wrote again, and an hour of nothing. Nothing on the page shows a run yet.
- The same module against a run followed while it ran, 11-22-26 (`server/test/fixtures/run-live/`, by `scripts/probes/capture-live.mjs`; `server/test/run-captured.test.ts`): three agents, 77 moments over 14 minutes. At 70 of them a build from what had been read equals a cut of the finished run. At the other seven the build knows less, never more: five because the capture read the run's journal five times as often as the hook events, two because a reply line had not yet landed on disk. Each agent's result line was seen 22 to 130 ms after its hook stop.

- `server/src/tail.ts`, `reads.ts`, 11-22-26: no request waits on a file. A followed file is read from where the last read ended, in steps of at most 1 MB; one that shrank or whose first 256 bytes changed is read again from the start; a half-written last line waits for its end. Held by `server/test/tail.test.ts` and `reads.test.ts`, and over HTTP: a hook post, the inbox and a session open no transcript on a session whose transcript grew; a hook post made while a 20 MB read is queued is answered before the read ends; ten notices of a changed read within 250 ms reach an open page as one message. Both folds (token totals and task 1's replies) reach what a whole read reaches. The page gathers stream messages within 150 ms into one fetch, held by `server/test/gather.test.ts`.
- `scripts/probes/hook-latency.mjs`, 11-22-26: an inbox over the w3 fixture grown to 100 MB of transcripts, three stream clients fetching as the page does, 200 hook posts over ten seconds while two of the session's files grew every 250 ms. The cold read took 421 ms to the first figure. The 7 posts made during it were answered in a median of 3 ms, 95th and worst 12.2 ms; the 193 after it in a median of 0.9 ms, 95th 1.5 ms, worst 7.7 ms. Every post got its 200, and the figure the queue reached equalled a whole read of every file.
- `server/src/runs.ts`, the store's `agentTimes` and `runWake`, and the two run addresses, 11-22-26. Held by `server/test/runs.test.ts`, which lays the w3 fixture out as a real session in a temp folder, meta files written as the vendor writes them, and feeds the store its hook events: the run reads back exactly as `run.ts` builds it from the same records, ended, completed and named; while its files are read it says how far; a session with no folder, no transcript or no record gives none; a run id that is not a listed run folder is refused, and so is a folder with no journal; a wake whose result names the run but whose diagnostics do not is not its end; a wake naming two folders ends neither; a session that ended leaves the run unconfirmed, also when it ended at the run's last word, inside the slice that word was billed in; the session's end is its `SessionEnd`'s time even when a workflow agent's `SubagentStop` follows it; a made-up question raised by one of its agents and then answered is kept with both times. Made-up events hold the permission rule and one need giving way to another. Over HTTP (`server/test/http.test.ts`): both addresses, the 404s, the 405s, the cross-site and `Host` refusals, and that neither, nor the session's detail, opens a file. That a small file comes whole through the queue, and is not opened again while unchanged, is held by `server/test/reads.test.ts`.
- The same, by hand after the wave that built them, 11-22-26. The probe above run again with the run addresses in place: cold read 750 ms; 14 posts during it, median 3.7 ms, worst 17.5 ms; 186 after it, median 0.9 ms, 95th 1.6 ms, worst 22.7 ms; every post got its 200. And the live inbox, restarted on this code, asked for the two real runs of the session that built it: both read as ended and completed, 3 and 22 agents, the one review that said no counted as a no, the one thing a ruler marked for the developer counted to look at, a run id that is not a folder refused. The page loaded against the real journal with its token figures, looked at once in the night face.
- `web/src/run/model.ts`, `say.ts`, 11-22-26: a run in words at a moment, pure, with durations and counts said by `duration` and `spell` beside `tokenCount` in `web/src/words.ts`. Every reading goes through `at`, which cuts the run by `cutRun` first. Held by `server/test/run-words.test.ts`: the w3 fixture landed reads as two tasks, one that needed no fix and one that needed one fix round, with rework split into fixing and checking the fix; at 40 moments over it, every function says the same of the whole run as of the run cut there. Made-up runs hold each line of the warm line (killed, failed), of the plate's "raised by" line, and of "to look at" (questions, blocked, needing context, things marked, failed, never reported), counted as the list line counts them; a first step with no earlier seat; the same seat earlier in the run as usual; a fix round counted from the rounds seen, so one fixer labelled `-r5` is one; nothing billed for five minutes; no agent; tokens not recorded, for one agent and in a total or a chapter, never said as zero; an end not reported, by silence and by the session ending; a run that stopped for hours and wrote again; a gate that said no with no fix round; a gate that said yes with a ruler last, which is clean; a task where nothing said yes or no; a critic that said no in two of three tasks; 70 unnamed agents that never reported; phases and no tasks; phases that interleave; a fix before review counted as building; a question returned beside a reviewer's yes. Over all of them: no em dash, no word of what comes next, counts up to twelve in words, and "failed" only for an agent or run that failed. Nothing on the page uses these yet.
- `web/src/run/line.ts`, 11-22-26: the line's geometry, pure: what to draw at a moment, in pixels, at the width given (752 and 333 in the tests), and nothing drawn. Held by `server/test/run-line.test.ts`: making above the horizon, checking below, a seat on no side above, and a run with no named seats as one range; over the w3 fixture, area divided by tokens agrees across every agent drawn within five percent, the seats between steps included; an agent with no start is not drawn; the window is two minutes at one minute and the run so far and a tenth at ten, a run that ended fills the width, and one whose end was not reported stops at its last word with a ruled gap and no pen; at moments every 23 s over the fixture nothing lies right of the pen but where a seat usually ends and its words: the pen's time ends at the pen and the seats at work are named just left of it; after its last slice an agent at work is a hairline; a no or a stop, blocked, is the only clay, an agent at work is live whatever it later returns, and done is never a yes; agents at work at once are stacked; an opened task takes two thirds of the width; over the fixture and a made-up fan-out of 80 agents, one label to an agent at most, largest first, no two text boxes overlapping, nothing under 11 px; under 700 px only task numerals and the pen's time. Every text's box holds its words as the bundled Marcellus and Spectral set them, capitals with 0.16 em of letterspacing, so no two set texts overlap either: held against widths measured in headless Chrome by `scripts/probes/type-widths.mjs` (`server/test/fixtures/type-widths.json`), over the same pictures and the fixture every 23 s. A scratch check set every placed text whole in those faces in headless Chrome, 11-22-26: at 62 pictures of the fixture, none wider than its box and no two overlapping. Nothing on the page uses it yet.
- `web/src/run/section.ts`, 11-23-26: the section's geometry, pure: a column per task as wide as its tokens so far, bands of building, unnamed work, checking and rework, a plot per agent, the run's own column with its shares, the measure, and the clock strip, in pixels at the width given (752 and 333 in the tests), and nothing drawn. Held by `server/test/run-section.test.ts`: kinds from the label (implementer, a fixer in a numbered round, another seat in one, a fix before review set apart at the top of the building band, a check, no label); a run with no named seats as one plot; phases as columns and seats in no task last; over the w3 fixture every plot's area divided by its tokens agrees within five percent, and so does the measure; at moments every 23 s over the fixture the columns fill the width in proportion to what has been spent, the clock runs to the moment, and the marks equal those of the run cut there; a ring only for a clean task, a square for each fix round seen, and a task that ended on a no with neither and saying so; a clay corner only for a check that returned a no; a band of more than 16 agents ordered by size; an opened task at two thirds of the width with the measure withheld; each task tied to its hours; the run's rework share the figure `sayCost` gives; over the fixture and a made-up run of 60 agents, nothing under 11 px, no text rotated, a plot's words inside it, and no two text boxes overlapping, set or estimated. Its marks were drawn once into a scratch page and looked at by the session that built them, at 752 and 333, landed, at 5 and 8 minutes, and with a task opened. Nothing on the page uses it yet.
- The words, the line and the section together, by hand after the wave that built them, 11-23-26: said and drawn by a scratch script over a real run of 22 agents and three tasks, one with a fix round, which none of them is tested on; at one minute, a third, two thirds and landed, at 752 px, with a task opened, and at 333 px; looked at as stills from headless Chrome, with stand-in colours, not on the page. The words matched what the run did: three tasks, two that needed no fix, one fix round, the review that said no, 14% of the tokens to rework.

`scripts/probes/README.md` has the findings.
- The run on the page, 11-23-26 (`web/src/Run.tsx`, the run part of `web/src/Sheet.tsx`). Looked at through `scripts/probes/run-look.mjs`, which serves the built page over captured runs, and `scripts/probes/run-shots.mjs`, which takes stills of it by headless Chrome at 1400 and 375 wide, night and day. On the w3 fixture (15 agents): landed; replayed as live at 8x, mid-run; a task opened by its heading; a replay paused part way; a ridge focused, with its readout. On the three-agent capture and on a 22 agent capture kept in `sandbox/`: landed. By script in the pane: every task heading opens its task, Escape closes the task and leaves the sheet open, a focused ridge gives its readout, no console errors, no sideways scroll at 375. The run line's words are held by `server/test/words.test.ts`. `hook-latency.mjs` again with each client also fetching the run, as the page does with a run open: cold read 768 ms; 14 posts during it, median 4.3 ms, worst 16.5 ms; 186 after it, median 0.8 ms, 95th 12.7 ms, worst 32.1 ms; every post 200. The 95th after the cold read was 1.6 ms before the run was fetched too.

## What was not

- **No hook is installed at user scope yet, so the inbox has seen one desktop session, in this repo, and no other project.** From the desktop app, permission, question, plan, notice and failure events have not been seen yet. The docs say it fires the same events as the terminal.
- A permission you approve for a long-running command looks the same as one still waiting until the command returns. No event marks the approval. The row is marked seen once the session has been on screen.
- The hold before "Your move" is sized from three queued prompts, which landed 360, 314 and 1,115 ms after `Stop`. A slower one would still flash. The last two came with a hold in place; the page was not watched at those moments, so that the row stayed put rests on the timing and the test.
- What a desktop session shows while the inbox is down. In `claude -p` it is one line on stderr at exit.
- The hook answer time was measured on the w3 fixture grown with made-up padding, about 1.3 KB a line, not on a real large session. A real transcript can hold a single line of several megabytes; it is carried whole across steps, and how long folding one such line holds a hook post was not measured.
- The page's gathering of stream messages and the queue's re-check every 5 s were held by tests and the probe, not watched in a browser.
- Questions, plans, notices and failed turns follow the documented fields. No real capture backs them yet, so the digest's counts of questions, plans and failures rest on the docs too. Its permission count rests on the 6.5 s hold, which was sized from captures of the host answering quickly, not from a digest run against a real day.
- The strip's real look was at one project with no stop and no error in it; those were seen in the demo only. The fetch on coming to front, the five-second rule and the post on closing the tab were written to the brief and read over, not watched in a browser: focus and tab-close do not happen in the preview pane.
- The `claude://` link is the form the app hands out. Clicking it from a browser was not tried.
- **Dollars.** `server/src/prices.ts` ships empty, so no dollar figure is computed or shown until the developer fills it from the vendor's price list. Tokens are counted, not priced. Tokens from a live session's transcript were not compared against the vendor's own usage page, and the subagent folder layout rests on the one session it was cut from.
- A run whose agent writes after its session ended, in a slice that began before the end, reads "end unconfirmed" until that agent is billed in a later slice: the Run keeps a reply only as its slice, so the line's own time is not known. No capture has a run writing after its session ended.
- Whether a killed workflow agent sends a `SubagentStop` after its session's `SessionEnd` was not seen. If it does, that hook stop is a word after the end, and the run reads running until an hour passes with no word.
- macOS and Linux. The paths for the desktop records there are guesses.
- **A run read while it runs.** `server/src/run.ts` has been held against one capture of a real run, of three agents, none of which failed, was lost or raised a need. A second capture, of 22 agents with one check that said no, was compared by a scratch script and is not in a test: a build equals the cut at 409 of its 432 moments, and whether the build ever knew more at the other 23 was not checked. The 10 s before an agent with a stop and no result reads as lost rests on those 25 agents (14 ms to 2.6 s). A result written before the hook stop, or a wake before an agent's stop, would make a live read and a cut differ. In the 3 to 126 ms between an agent's first transcript line and its hook start, a live read would show it started from its file, and a cut would not show it yet.
- **On the run's page, not seen:** the warm line (no capture holds a run that was killed or failed), "To look at" (none of the three runs looked at holds anything for it), the plate's "Raised by" line (no capture holds a need raised by a run's agent), "Reading N of M agents", a run whose end is unconfirmed, more than three runs in a session, and the fold being remembered. Space for play and pause, the arrow keys along the ridges and the three replay speeds were written and not pressed. A run under `~/.claude/projects` (`run-look.mjs`'s `project:run`) was written and never run. Nothing was watched live: the "live" look is a finished run cut at a moving time, eight times faster than it ran, where a slice's lag is eight times as wide. No one but the session that built it has looked.
- **A reply line lands after its own timestamp.** In the capture, the 40 lines that added billing were first seen on disk a median of 2 s after the time they carry, three of them more than 10 s after and one 110 s after (each figure includes up to 1 s of the capture's own polling). In the second capture, 242 such lines: a median of 1.6 s, 21 more than 10 s after, the worst 61 s. Billing is placed at the line's timestamp, so a slice that has closed can still grow, and a cut of a finished run can show billing that a live read at that moment did not yet have. Nothing sizes or corrects for this yet.
- **The wake's shape** rests on 11 real wakes, of which three were workflows, all `completed`. No `failed` or `killed` workflow wake has been seen; that its diagnostics name the run's folder the same way is assumed. A wake too long for the journal (32,000 characters) is kept as its start and its end: the last diagnostics block and what follows it, up to 4,000 characters, with the middle of its result left out. Held by a made-up wake in `server/test/runs.test.ts`; no real wake that long has been captured. A wake journaled before 11-23-26 was clipped at its end and has lost its diagnostics: it names no folder, and its run still reads as unconfirmed.
- **No capture shows a workflow's agent raising a question or a permission.** That such a need carries the agent's id, and so is kept in the run's stops, rests on the reducer's handling of subagents and on made-up events.
- A run's address asked for before the server has listed the session's folders answers 404 until the queue has listed them. The page reaches a run from the list, which comes after.
- **The run's words have not been read on a page or by the developer.** They are held by tests on the w3 fixture and made-up runs only, not on the 22 agent capture or a larger run. A seat is named from its label as written ("the verify head", "the ruler review"), and which side a seat is on comes from patterns over its label and phase, not from anything the run records.
- **The line has not been drawn on the page.** Its marks were drawn once into a scratch page and looked at by the session that built them, not by the developer. Text widths are estimated, per character, from the widths the faces were measured to set, rounded up; the measures are one character at a time plus the most a pair kerns apart, not every string, and the page's letterspacing on the line's capitals is not set yet: more than 0.16 em would outgrow the boxes. The seats at work are named just left of the pen, never right of it as the proposal had them, and the pen's time ends at the pen, so in its first seconds, when that would leave the frame, it is not shown. Where a seat usually ends is said in the tenth right of the pen in as few words as fit, down to "usual", or not at all. A ridge meets the horizon in a step of one pixel at its agent's start and end, not the proposal's soft shoulder, so that area stays tokens.
- **The section has not been drawn on the page.** It was not looked at by the developer; it was drawn on the w3 fixture, made-up runs and one real run of 22 agents, not on a run of 71 or 129 agents. Band gaps are taken from a column's height, so area per token differs between columns with more bands and fewer: under two percent on the fixture at the heights tested, more on a shorter picture. A plot too small for its name has none, and on a phone most do; a task's pips are dropped where its column is too narrow for them, so a fix round can go unshown on a sliver. A fix before review gets no pip of its own; it is shown only as its part of the building band.
- A reply whose counts grow from line to line. In wave w3 no count changed between the lines of one reply, so billing a reply when each line was written rests on made-up records.

## Layout

| Path | What |
|---|---|
| `server/src/reduce.ts` | The rules: one session's state after one more event |
| `server/src/view.ts` | Where a session sits in the inbox right now |
| `server/src/store.ts` | The journal |
| `server/src/desktop.ts` | The desktop app's records, read only |
| `server/src/runs.ts` | A session's workflow runs, read through the queue and served |
| `server/src/http.ts` | The hook address, the API, the page |
| `web/src/` | The interface: React, no other runtime dependency |
| `scripts/hooks.mjs` | Install, uninstall, status |
| `scripts/demo.mjs` | The made-up afternoon |
| `scripts/mutants.mjs` | Breaks the reducer one rule at a time; every break must fail a test |
| `scripts/probes/` | The checks, and what they found |

The server has no dependencies beyond Node itself.

## The look

Birch Design Lab's palette and typefaces: bark-black and bark-white, leather and forest, moss for the one accent, Marcellus for labels and Spectral for reading. Hairlines, not boxes. A night face by default and a day face.
