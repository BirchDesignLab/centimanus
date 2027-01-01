[Centimanus](../README.md) / [Reference](../docs/README.md)

# Inbox server

The server turns hook events, rollout files and engine journals into a sortable inbox. Text supplies the headline. Structured events determine the state. A fast acknowledgement lets a session continue while the inbox processes its evidence.

[Connect a source](../docs/start.md) · [Trace a permission request](../docs/architecture.md) · [HTTP API](#the-api) · [Code map](#code-map)

## At a glance

| What | Where |
|---|---|
| Start it | `npm start` (inbox on `127.0.0.1:7717`), or `npm run demo` (made-up afternoon on `127.0.0.1:7718`) |
| Entry point | `server/src/main.ts` |
| Routes and the hook address | `server/src/http.ts` |
| The rules that turn events into state | `server/src/reduce.ts` |
| The journal | `data/journal.db` (SQLite), `server/src/store.ts` |
| What the page is shown | `server/src/view.ts` |
| Tests | `server/test/` (`npm test`) |
| The reducer's gate | `npm run mutants` |
| The page it serves | `web/dist` (`npm run build`) |

## The data flow

```mermaid
flowchart TD
  H["Claude hooks"] --> J[("Event journal")]
  C["Codex rollout reader"] --> J
  E["Registered run reader"] --> J
  J --> R["Reducer"]
  R --> S[("Session state")]
  S --> V["View"]
  V -->|JSON| W["Web interface"]
  S -.->|Change notification| W
```

Claude Code posts each hook event to the hook address. The server answers, then journals the event and runs it through the reducer. The new state is saved, and open pages are told over the event stream that something changed. The page then asks for the inbox again.

Codex needs nothing installed. `codex-lanes.ts` reads the rollout files Codex writes, at start and every 15 seconds: those of `codex exec` runs (lanes), of threads opened in the desktop app, and of the helpers those threads start. It journals at most one fact per line. Reasoning, tool output, the instructions and account ids are never journaled, and of a thread's token counts only the last total, on the end of its turn.

The day folder is the day a session was opened, so it looks back 31 days, and takes a file as recent by the later of its modified and change times (on Windows the modified time is often when the file was made). One turn of the loop opens at most 50 files, reads at most about 4 MB and journals at most 500 facts, counted across all the files, and what is left is taken on the turns right after. After a start, a rollout has no row and counts for nothing until it has been read to its end once. On a very dense rollout, old command lines can be dropped from the trail; state is not affected. A file whose first line says it is not one to read (Codex's approval reviewer, a review, a terminal session) is stepped once and left alone.

The engine writes a small registration file for each run under `<data>/engine-runs/`, and a `journal.jsonl` in the run's own folder. When a run ends the engine copies that folder to `<data>/engine-runs/<run id>/`; once the run folder has no journal (its worktree was removed), the inbox reads the copy instead, found by the listed registration's run id, never by a path from a post. `engine-runs.ts` reads the new lines of each registered run that has no end yet, on a post that says "look now" and every 15 seconds. It journals each line once, by run id and line number. One turn of the loop reads at most 4 MB and journals at most 500 lines, counted across all the runs it looks at, so the first look at many runs is not all their work at once; what is left is taken on the turns right after. A run's owner is found alive by its lock's touch, read only from the inbox's own `engine-locks` folder, which is compared by the folder the disk names (case, short names and junctions resolved), not by how either side spelled it.

A transcript or run folder is never read inside a request. Requests are answered from what one background queue (`reads.ts`, `tail.ts`) has already folded.

The desktop app's own session records are read for a title, a link and when a session was last on screen. This is optional. Without them the inbox runs on hooks alone.

## The hook address

`POST http://127.0.0.1:<port>/hook/<token>`

- **Loopback only.** The server listens on `127.0.0.1`. A request whose `Host` is not `127.0.0.1:<port>`, `localhost:<port>` or `[::1]:<port>` is refused with 403 on every address but the two posting addresses (below), so a web page that points a name at `127.0.0.1` gets nothing.
- **A token in the address.** The token is 24 random bytes, written once to `<data>/token`. A web page can reach `127.0.0.1` but cannot guess it. It is compared in constant time.
- **A right-token POST gets an empty 200, whatever the body.** The 200 is sent before the body is parsed or journaled. Junk, an oversized body (over 8 MB), an unknown shape and a made-up internal name all get the same answer. The body is dropped and counted in `dropped` on `/api/health`.
- **The answer carries no decision.** An empty 200 reads to Claude Code as "no opinion". The address cannot allow or refuse a tool call, answer a prompt, or hold a turn open.
- **Other requests are not hook posts, and are answered the same way.** A wrong `Host`, a method other than POST or a wrong token gets an empty 200 at once, before the body is read, and nothing is journaled. A hook installed before the token changed is a wrong token: those are counted in `staleToken` on `/api/health`, apart from `dropped`, so a stale install can be told from a body that was thrown away. A wrong `Host` or method is not counted at all.
- **Names that belong to the inbox are not accepted from a post.** An event name beginning `Inbox.`, `Engine.` or `Codex.` is dropped. Those are journaled by the inbox alone.

The hooks are installed at user scope, so a slow or hung inbox would delay every hook in every session on the machine. The installer (`scripts/hooks.mjs`) sets a 2 second timeout on each hook and registers only the events the reducer reads. It registers `PreToolUse`, `PostToolUse` and `PostToolUseFailure` only for `AskUserQuestion` and `ExitPlanMode`, so nothing fires per tool call.

The engine's address, `POST /engine/<token>`, is stricter still. It answers an empty 200 for every request: a wrong host, a wrong token (counted in `staleToken` too), a wrong method, an oversized body (over 1 KB), an unlisted id. The first three are answered before the body is read. Its body is a run id and nothing else. The server looks that id up among the runs the engine registered, and nothing from the address or body is joined to a path.

## The wire

The page also shows [the wire](../wire/README.md): who is on it, what each holds, what they say and what they ask. `wire.ts` runs the wire's own command (`wire state --page`) as a child process and keeps the answer. The server imports nothing of the wire, so a slow or broken read cannot hold the hook address.

It reads only while a page is open, at once when one opens and then on a 2.5 second timer:

- With no `<data>/wire/hands` folder the wire is not in use, and nothing is started.
- It looks at the size and modified time of the records file and its `-wal` file, and at the names in the hands folder. A look that differs from the one taken before the last read brings a read, and so does a last read 30 seconds old.
- Never two reads at once, never sooner after one than ten times what it took, and after one that failed not for 30 seconds.

An answer from the page goes the other way, to `wire answer --page`. The server holds no secret and decides nothing about the key: [the wire checks it](../wire/README.md#the-inbox-page).

A read that fails, hangs past 10 seconds, prints something unreadable or prints more than 4 MB leaves the last good answer, with its time. With none, the answer is that the wire is not known, and why. `GET /api/wire` serves one text for each answer kept, made once however many pages fetch it. Until the first read ends it is not known, "not read yet": "nothing has joined" is said only while there is no hands folder. The number `wire` on `/api/inbox` moves only when the answer differs in more than times of day, and open pages are told then.

## A build

The server can say [where each step of a build stands](../atlas/README.md#work-state): who has it, what waits on you, what may start. `work.ts` runs the atlas's own commands (`atlas programs --json`, `atlas work --json`) as child processes and keeps what they print. The server imports nothing of the atlas, and the shapes in `types.ts` are held to what it prints by `server/test/work-types.test.ts`. The inbox page draws it ([web](../web/README.md#builds)).

It reads only when a page asks, since `work` asks GitHub through `gh`:

- One read at a time for the list and for each program, and a second ask joins it.
- An answer is kept 60 seconds from the end of its read, one that did not work too. `fresh=1` reads again no sooner than 5 seconds after that end.
- At most two children at once. At most 8 reads wait for a turn, and past that an ask is answered without one. At most 100 answers are kept.
- A child is ended after 90 seconds, or when it prints more than 4 MB.

Every answer has `at`, when its read began. A read that fails keeps the last good answer, with `failed: { at, reason }` beside it. With none it is `{ known: false, at, reason }`, with a 200.

## Start from the page

A paired browser may start a step of a build, have its red pull request mended or its branch reviewed, go on from a run that ended, see to one that died, stop a run, say a step done, rule and change a limit. Nothing else in the page spends money. `go.ts` holds the rules, `child.ts` starts the processes.

- **The key first.** Every one of these asks the wire whether the key is right (`wire key --page`, on standard input) before anything else is run. With a wrong key, or no browser paired, that is all that is said. The key is in no argument, log line, file or answer.
- **A look, which pays for nothing.** For a step the atlas is asked anew and the start must be clear. The command is the step's own arguments (`dispatch.launch`), never text from the page; the page adds only the vendor and the cap where the step leaves them out, and `--then pr` when it names no `--then`. The step's worktree is made (`engine folder`), then `--show` says what the launch would be. What was brought into the folder besides what git tracks, a copied `.env` or a linked `node_modules`, is said first in the look's notes. A look with no problem gives a ticket.
- **A run is gone on from only in the way it ended for** (`runWaits`, `server/src/go.ts`): as it is when it was capped (with a cap), ended early, left a wave unfinished or wants a fresh review; with an answer to its question; with a decision and a reason for each finding a ruler escalated. A later run in its checkout means no. What it left is read from its registered folder or the kept copy (`left.ts`): at most 4 MB and 50 findings, refused when it says another end or another task than the journal, or names one finding twice with other words. At the go it is read again, and refused when the file is not byte for byte the one of the look; so is that of a wave to go on with and of a review. A round of fixes is not settled here: what it leaves does not tell what is open in it from what was parked before.
- **A red pull request is mended** only where the atlas says so (`mend`, [what stands against it](../atlas/README.md#mended-and-reviewed)). The conductor makes the brief (`conduct fix --json`, `mend.ts`): one paid call, and what it changed is pushed to that pull request. The look has the whole brief as it stands in its file, tabs too, with the logs in it as text, and says how many logs are there and which could not be read. No word of a log is in a command, a note or an error. Refused, with the free command that settles it: a folder that is not on the step's branch at the very head of the pull request. What a review of the step left is settled first, a later run or none. At the go it must still be red at that head, for the same checks and the same word on conflicts (yes, no and not known are three), with no run of the step since, and the brief's file must have the words that were looked at.
- **Where it goes is as of the look.** Each look of a step carries the pull request of the step's own that is open then, by its number and its commit, or that none is (`dest`), and the go is refused where that is another one. Going on from a run with a push has it too, where the page names the run's step (`of`) and the atlas has the run there. One from another repository, a fork with a branch of that name, is not the step's: the engine looks past it, and no mending and no review is offered over it.
- **A branch is reviewed** only where the atlas says so (`review`): a wave complete by its newest run, at a commit that no review of the whole branch had, which is the commit of its pull request where a red one is open. The command is the step's own (`engine review ... --then pr`), with its cap for the review or 8, so an approved branch is pushed and its pull request opened or updated. Who reviews is the step's word. Where it has none the engine goes by who built the branch, and where it cannot tell that the refusal says so (`asks: "on"`) and the page's next look names one (`on`). A new commit on either side between the look and the go means a new look.
- **What was to come after is asked again.** A wave or a review is gone on from with `--then pr` when the page sends `push: true`, and with nothing pushed when it does not. For any other run that is refused before the engine is asked, since `continue` takes no `--then` there.
- **A run that died.** `engine clear` says what it left, shown whole. `--release` is taken only within ten minutes after that was shown, once for each showing. A look is a showing only when the engine said that no process holds the folder and all of it was shown (64,000 characters at most; longer is for a terminal), and the engine refuses it for a run whose owner lives. A step is started again (`after`) only when the atlas says that this very run is the step's newest, that it died, and that nothing else is against a start. Both the look and the go ask.
- **Your words stay on this machine.** An answer, a decision and its reason go to the engine as arguments. A decision's reason is then in the args and the result in the run's own folder (and in the copy the engine keeps of it), and goes to the later agents of that run as part of their prompt; the run's journal and its output have the finding's name and the decision's word. The server puts none of your words in a log line, an error or the name of a file, and the output it keeps of a start says where the result is, not what is in it. One answer is an exception: the kit prints the words of an answer at its `budget` stop, so they are in the journal and in that output. They are at most 8,000 characters in one post.
- **One go.** A ticket is good once, for ten minutes, for what was looked at, and gone when the server is. The step or run is asked about once more, and the engine starts with the digest of the look (`--expect`), so it starts that launch or refuses. Nothing here ever starts one again by itself. A ticket that was used and is posted again is answered with its run, or as not known.
- **A run outlives the server.** The engine is its own detached process, with its output in `<data>/go/`, named by the ticket's hash and removed after 14 days. The server waits up to 60 seconds for the run's id. With none it says what is known: not started, ended with the engine's words, or not known yet. It never says that nothing was paid. A start that is out is also written down there with the engine's process id, until it ends, so that a server started anew refuses a look and a go for the same thing while that process lives and has named no run, for an hour at most.
- **One at a time.** One look, one go and one other act; another is told to wait. A stop waits only for a stop of the same run. What was started from here and has no end yet is not looked at or started again.
- **No test and no demo starts the real engine.** In a test `child.ts` refuses any engine but a stand-in. The demo's stand-in is `scripts/demo-go.mjs`.

A brief named by a relative path is looked for in this checkout, as with the printed command.

## Run until it needs me

One yes to several steps of a build: at most so many paid calls in all, for so many hours. Each step is started when it becomes clear, you merge as always, and at the first other thing that is yours to decide it stops. `ahead.ts` holds the rules.

- **The look makes nothing.** For each step the engine is asked who would be paid (`--show --seats-only`), clear or not. Refused with every reason at once: a step that is not there, done, running or in review, one of your own, one whose run waits to be settled, one that leaves out more than the page fills in, and a cap under what the dearest step can take. A step the engine cannot answer for is not one of them, and why is said. How many small calls may come beside a step's cap is the engine's word too, and a start whose own look names one where the yes had none is stopped unpaid.
- **One way in.** A start is the look and the go of `go.ts`, one at a time, with the atlas asked anew before each. It stops when the program, a step's file (its plan or brief, not what that names), its seats or its cap are not what your yes was to.
- **The cap** counts what was really paid, read from the journal of every run the start made: its review, and one that went on by itself. A run that is out, or cannot be read, counts with the most it can take, and one small call before each run is counted where the yes had one, since no journal says whether it came. When the next step does not fit into what is left, it stops.
- **What you start by hand** from this inbox for one of its steps counts as at work too, until its engine has ended. A start from a terminal it knows only as the atlas does, so between two runs of that one it can stop.
- **It waits** for a merge, a step of your own, a ruling, a run that is out, somebody who holds the step, or a free place. While it cannot be read where a named step stands, or what the newest review or run beside its open pull request came to, nothing is started, and since when is said.
- **A pull request can show late.** Once a launch that was to open one (`then: pr`) has ended well, it waits two minutes for it, says that it is not seen yet, and looks again after 10, then 20, then each 30 seconds. No step that needs it starts meanwhile. A run that ends while the build is being read counts as at work for that reading.
- **It stops for good** at anything else: a run that did not come to complete, a review that did not approve or did not finish, also beside an open pull request, a run that asks beside one, no pull request, a look with a problem, a vendor with a seat that has no room now (a step's `wait` holds for a start by hand), an engine that named no run. What runs is left to finish. It never merges, answers, decides, clears, mends, reviews, starts a step again or changes a limit.
- **To end it** is let through with the key its yes was given with while the wire does not answer. A key that the wire calls wrong is refused, and nothing else is let through.
- **When it looks:** once a minute while it is live, sooner for a pull request that is not seen yet, and when a run of it ends. Each look is one read of the build, which asks GitHub.
- **It ends with the server.** It is in memory. `<data>/go/ahead.json` says what the yes was and what came of it, for the page. A server started anew says that it ended, and never goes on. The file has no key and no ticket, and one of another form is taken for none.
- **One for all inboxes over a data folder.** The file names the server that has it, its port, and when it was last at work, at least once a minute. While that process is there and that is under three minutes ago, another inbox shows it as that one's, writes nothing over it, and refuses a look, a go and an end. A look at the file and the write after it are one act, held by an open transaction on `ahead.json.hold`, so of two that are told to start in one moment one does.

## A plan goes in from the page

A paired browser may also turn an approved plan into a program, which is `conduct plan` ([what a plan says](../conductor/README.md#a-plan-becomes-a-program)). `plan-in.ts` runs it as a child process, on this server's records, and has no rule of its own of what a plan is. It starts nothing and pays for nothing.

- **The key first,** for a look too, since that reads a file of this machine. With a wrong one nothing is said of the file.
- **The file** is a full path on a disk of this machine that ends in `.md`: a file itself, no link, folder, share or device, of at most 1 MB. Only the file is looked at for that: a folder above it may be a link, and then the file behind it is read. Anything else is refused before the conductor is started. The repository, where one is given, is a full path too.
- **A look keeps nothing** (`--show --json`). It gives each step, what changes, what is kept and a digest, or every problem with its line and, for a plan with no table, a draft of one.
- **A file that is no plan** is read as one, so a look at a wrong path can show some of its text, to the paired browser alone: the names and lines of its `Task` headings, the whole of one with a heading `Steps` under it, a line under one that starts with `Needs` or `Depends on`, and the heads and cells of a table under a heading `Steps`. Nothing else of what is in it.
- **Keep is held to that look** (`--json --expect <digest>`). Another plan, another version of the program or of the plan's words that are kept, or other fields are refused, with what differs, and nothing is written.
- **Not known is said.** A child that dies, runs over 60 seconds or says something else leaves it not known whether the plan was kept, with how to see.
- One look and one Keep at a time. After a Keep the builds are read again. No log line has what was typed.

## The reducer

`reduce(prev, event, at)` in `server/src/reduce.ts` is pure: the same journal always gives the same state. It reads no clock, file or network. It is handed the time.

`REDUCER_VERSION` is stored in the journal's `meta` table. When the rules change, the version is bumped. On the next start the store sees a different version, drops its cached `sessions` table, and replays every journaled event through the new rules. The `events` table is the source of truth. The `sessions` table is a cache.

Events it reads:

- **Claude Code hooks:** `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`, `PermissionDenied`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch`, `Notification`, `Stop`, `StopFailure`, `SubagentStart`, `SubagentStop`, `SessionEnd`.
- **The developer's marks:** `Inbox.Seen`, `Inbox.Unseen`, `Inbox.Snooze`, `Inbox.Forget`. These say nothing about the session itself.
- **An engine run's journal:** `Engine.run_start`, `preflight_ok`, `preflight_failed`, `workflow_start`, `workflow_end`, `agent_reserved`, `agent_start`, `agent_end`, `agent_session`, `run_end`. A run is one row.
- **A Codex lane's facts:** `Codex.start`, `context`, `prompt`, `task_started`, `tool`, `task_complete`.
- **A Codex thread's facts:** `Codex.opened`, `context`, `turn_started`, `said`, `asked`, `answered`, `turn_ended`, `turn_stopped`, `ran`, `agent`.

The shapes it relies on come from real captures (`scripts/probes/`) or the docs, and the test that relies on one says which.

### The mutants gate

`npm run mutants` copies the server to `sandbox/mutants/work-<i>` (one copy per worker, up to 4, `--jobs <n>`) and breaks `reduce.ts` one rule at a time, with one find-and-replace each. There are more than 120 mutants. Every one must fail a test. A mutant runs only the server test files that reach the reducer by import (`--full` runs them all), and the baseline runs them all. A mutant that survives is a rule no test holds, unless it carries an `accept` saying why the change makes no difference. A mutant whose `find` no longer matches exactly once is stale and fails the run. Run it after any change to `reduce.ts`. A new rule gets a mutant. A survivor gets a test, or an `accept`.

Tests of the reducer: `server/test/reduce.test.ts` (Claude Code hooks, against real captures in `server/test/fixtures/`), `server/test/reduce-engine.test.ts` (engine runs), `server/test/codex.test.ts` (Codex lanes), `server/test/codex-threads.test.ts` (Codex threads, their view and the read loop), `server/test/digest.test.ts` (the digest replays events through the reducer).

## The API

All `/api/` routes refuse a request that is cross-site (`Sec-Fetch-Site` other than `same-origin` or `none`, or an `Origin` that is not this machine) with 403. A POST must be `application/json`, or it is 415. The only other things served are hook and engine addresses above, and the page.

| Method | Path | Returns |
|---|---|---|
| GET | `/api/inbox` | Every session's row for the page, grouped as the inbox shows them, with the current `revision`, and `wire`, the number that moves when `/api/wire` would answer otherwise. |
| GET | `/api/sessions/:id` | One session's detail: its state, cost, and the first few trail items (you, turn, need), with counts per trail kind. 404 for an unknown session. |
| GET | `/api/sessions/:id/left` | What an engine run left to be ruled on, read now from its own `result.json`: `{ known: true, decide, others, more, problem, asIs }` or `{ known: false, why }`. |
| GET | `/api/sessions/:id/trail` | A page of the trail. Query: `kinds` (any of `you,turn,need,agent,tool`; none means all), `before` (an event id), `limit` (default 50). |
| GET | `/api/sessions/:id/runs` | The session's workflow runs, read through the queue. |
| GET | `/api/sessions/:id/runs/:run` | One run. The name must be a workflow run folder (`wf_...`) or an engine run id (`en_...`). 404 otherwise. |
| POST | `/api/sessions/:id/seen` | Marks the row seen. Journals `Inbox.Seen`. Returns `{ ok: true }`. |
| POST | `/api/sessions/:id/unseen` | Clears the mark. Journals `Inbox.Unseen`. |
| POST | `/api/sessions/:id/snooze` | Snoozes the row. Body: `{ "minutes": n }`, 0 to 1440, default 60, 0 clears. |
| POST | `/api/sessions/:id/forget` | Puts the row away until the session next does something. |
| GET | `/api/events/:id` | One journaled event, whole. What a row of the trail opens to. 404 if none. |
| GET | `/api/since` | What happened since the page was last in front: failures, stops, turns ended, sessions started and ended, by project. Empty until the page has been looked at once. |
| POST | `/api/looked` | Sets "last looked" to now. Only the page's own post moves it. Returns `{ ok, looked }`. |
| GET | `/api/room` | The room as the engine says it (`room --json`): `{ known: true, room }` with each vendor's sign-in state and plain step, windows, limits and reserves with their sources, calls out and whether one more call may start; or `{ known: false, reason }` when the engine fails, times out or answers something unreadable, always with a 200. The answer is kept for 30 seconds (5 when not known), and a read already out is shared. The engine is run as a child process (`process.execPath` with `engine/src/main.ts`, `execFile`, no shell, a 30 second timeout, the server's own environment and no secret in the arguments). |
| POST | `/api/room/set` | Changes one limit or reserve. For a paired browser, held to the checks of `/api/go/look`. Body `{ "pairing": the pairing key, "vendor": "claude" or "codex", "key": "five-hour", "weekly", "reserve" or "weekly-reserve", "value": a whole number 0 to 100, or "default" }`, each checked against that list (400 otherwise, and no child is started). `key` names the limit, so the browser's key is `pairing`, and it is checked before the engine is started; the server builds the spec `<vendor>.<key>=<value>` itself and runs `room --set <spec>`. Answers `{ ok: true, line }` with the engine's result line, or 422 `{ ok: false, error, key }` with its words (the engine decides the rest, such as a limit of 0). Drops the cached room. Changes go one at a time. |
| GET | `/api/wire` | What is kept of [the wire](#the-wire), at once, never waiting for a child: `{ known: true, used, at, hands, claims, refusals, asks, answered, messages, more }`, or `{ known: false, reason }`. `used` is false when nothing has joined the wire. The shapes are in `types.ts`. |
| POST | `/api/wire/answer` | Answers one open ask. JSON only (415), and `Sec-Fetch-Site: same-origin` has to be there, not only not wrong (403). Body `{ "key", "ask", "text" }`: the pairing key, the ask's number, your words (413 over 64 KB, 400 when a field is missing or of another kind; extra fields are dropped). No child is started for any of those. The three go to `wire answer --page` on its standard input, never in an argument or a log line, one answer at a time. At most 20 wait behind the one that is out: past that a post is refused at once (422, `key: false`) and nothing of it is queued. Answers `{ ok: true }`, or 422 `{ ok: false, error, key }` with the wire's words, `key: true` when it was the key that was refused. A good answer brings a read at once. |
| POST | `/api/go/look` | [What a start would be](#start-from-the-page). Body `{ "key", "what" }`, `what` being `{ "step": { "project", "program", "id" }, "on"?, "cap"?, "push"?, "after"? }` (`after`: the step's newest run, which died) or `{ "run", "cap"? }` with `"answer"`, with `"decisions": [{ "item", "decision": "fix", "stands" or "verified", "reason" }]` or with neither. This and the seven below are held to the checks of `/api/wire/answer`, in the same order and by the same code, but a field that is not known is refused (400). 200 `{ ok: true, look, ticket }`, `ticket` null when the look has problems. Else 422 `{ ok: false, error, key }`. |
| POST | `/api/go/start` | Starts what was looked at. Body `{ "key", "ticket" }`. 200 `{ ok: true, run }`, else 422 with `began` beside the error: `no`, `ended` or `not known`. |
| POST | `/api/go/stop` | `engine stop` for a run the inbox knows. Body `{ "key", "run" }`. 200 `{ ok: true, line }` or 422. |
| POST | `/api/go/clear` | `engine clear` for a run the inbox knows that named no end. Body `{ "key", "run", "release" }`: `false` says what it left, `true` gives its folder back once that was shown. 200 `{ ok: true, line }` or 422. |
| POST | `/api/work/done` | `conduct done`, said to come from the page. Body `{ "key", "project", "program", "step" }`. |
| POST | `/api/work/rule` | `conduct rule`, the same. Body `{ "key", "project", "program", "ruling", "text" }`. |
| POST | `/api/plan/look` | [What a plan would make](#a-plan-goes-in-from-the-page). Body `{ "key", "file", "program", "repo"?, "base"?, "atOnce"? }`, each text of 1 to 1,000 characters, held to the checks of `/api/go/look`. 200 `{ ok: true, look, problems, draft }`, `look` null when there are problems. Else 422 `{ ok: false, error, key }`. |
| POST | `/api/plan/keep` | Keeps what was looked at. The same body with `"digest"`. 200 `{ ok: true, project, name }`, else 422 with `kept` beside the error: `no` or `not known`. |
| GET | `/api/work` | [The builds](#a-build): `{ known: true, at, programs, failed }`, each program with its project, name, repo, how many steps, when it was written, and `trouble` when it cannot be read or is split. Or `{ known: false, at, reason }`, such as with no records file. GET only (405). |
| GET | `/api/work/program` | One program: `{ known: true, at, view, failed }`, with what `atlas work --json` prints as `view`, or `{ known: false, at, reason }`. Query: `project`, `name`, each 1 to 200 characters with no control characters and no leading `-` (400, and no child is started), and `fresh=1`. GET only (405). |
| GET | `/api/ahead` | [The go-ahead](#run-until-it-needs-me) there is, or the last one: `{ now, ahead }`, `ahead` null when there was none. It needs no key. GET only (405). |
| POST | `/api/ahead/look` | What a go-ahead would be. Body `{ "key", "what": { "project", "program", "steps": [{ "id", "on"?, "cap"?, "push"? }], "cap", "hours" } }`, `cap` for all together and `hours` 1 to 24. This and the two below are held to the checks of `/api/go/look`. 200 `{ ok: true, look, ticket }`, else 422 `{ ok: false, error, key }`. |
| POST | `/api/ahead/start` | The yes to what was looked at. Body `{ "key", "ticket" }`. 200 `{ ok: true, line }` or 422. |
| POST | `/api/ahead/stop` | Ends it: nothing more is started, and what runs is left alone. Body `{ "key" }`. 200 `{ ok: true, line }` or 422. |
| POST | `/api/talk` | Something to do in [a conversation](../talk/README.md#the-pages-side) on the canvas: `{ "do": "start", "preview", "send", "cancel", "retry", "new thread" or "direct", ... }`. Held to the same as an answer on the wire (415, 403, 413, 400), and cut down to the fields a page may name. 422 when it is refused, 404 when there is no such conversation in that project, 503 when the process that has the conversations is not there. |
| GET | `/api/talk` | Every line of a conversation. Query: `project`, `conversation`. |
| GET | `/api/talk/stream` | The same as server-sent events, then the lines to come. Query: `project`, `conversation`, `after`; a `Last-Event-ID` header goes before `after`. |
| GET | `/api/talk/state` | Who can answer: `{ providers, first, provider, ready, why }` ([Talk](../talk/README.md#the-pages-side)). `providers` says of each who it is, where the text goes, what it can and whether it is ready. |
| GET | `/api/talk/look` | What a first message needs, whether each thing is there and what would put it right: `{ provider, ready, items, unseen }` ([Talk](../talk/README.md#can-a-conversation-start)). Query: `provider`, or the first of them. `Sec-Fetch-Site: same-origin` has to be there (403), since it starts programs. Looks at once at the same one share one, and none is kept. One that takes over a minute is a 503, and the process that has the conversations stays. |
| GET | `/api/stream` | Server-sent events. Sends the `revision` on connect and on each change, and a keep-alive every 20 seconds. |
| GET | `/api/health` | `{ ok, revision, dropped, staleToken, watching, desktopKnown, data, events, sessions }`. |
| POST | `/hook/:token` | The hook address. See above. |
| POST | `/engine/:token` | The engine's "look now". See above. |
| GET, HEAD | anything else | The built page from `web/dist`. A path with no file extension falls back to `index.html`, so the app routes itself. With no build, a one-line message says to run `npm run build`. |

Pages are served with a content security policy of `default-src 'self'`, `nosniff` and no referrer.

## Configuration

| Variable | Default | Effect |
|---|---|---|
| `CENTIMANUS_PORT` | `7717` | The port. Anything that is not a whole number from 1 to 65535 falls back to 7717. |
| `CENTIMANUS_DATA` | `data/` in the main checkout | The data folder: `journal.db`, `token`, `engine-runs/`. In a linked git worktree the default is the main checkout's `data/`, found by reading the worktree's `.git` file and its `commondir`, so every worktree shares one. `/api/health` reports the folder in use as `data` (`dir` and `why`). |
| `CENTIMANUS_RECORDS` | `records.db` in the data folder | The records file [the wire](#the-wire) is read from. |
| `CENTIMANUS_CODEX_DIR` | `<CODEX_HOME>/sessions` | Where Codex's rollouts are read. Set and empty turns the reading off. |
| `CODEX_HOME` | `~/.codex` | Used for the default above. |
| `CENTIMANUS_DESKTOP_DIR` | the desktop app's `claude-code-sessions` folder for the platform | Where the desktop app's session records are read. Set and empty turns the reading off. |
| `CENTIMANUS_TALK` | not set | Who answers on the canvas: `offline`, `codex`, `claude`, or several with commas, the first for new conversations. Not set, nobody does and no process is started. `codex` needs `CENTIMANUS_TALK_LIVE=yes` (or `codex`) as well, and `claude` needs its own name there, since a message to either leaves this machine and uses your allowance ([Talk](../talk/README.md)). |
| `CENTIMANUS_KIT` | not set | The kit's folder. The server only passes it on: the engine needs it for a wave started from the page ([where it comes from](../docs/runs.md#where-a-waves-kit-comes-from)). |
| `CENTIMANUS_DEMO_PORT` | `7718` | The demo's port. Each port has a data folder of its own, `sandbox/demo-data/<port>`, which the demo empties once it has the port, so two can run side by side. It uses a fixed token and reads nothing of the developer's settings. |

Every variable was named `ONETOOL_*` before the rename. The server, the engine and the records still read the old name when the new one is not set, with one line on stderr per variable naming the new one; when both are set the new one wins and nothing is said. The demo, the probes and the dev proxy (`web/vite.config.ts`) read only the new names.
The server listens on `127.0.0.1` and nowhere else. It has no setting for another address.

The journal keeps 30 days of events. Older events and sessions are pruned when the server starts.

Prices (`prices.ts`) are empty on purpose. Until a price list and its date are filled in, token counts are shown and dollar figures are "nothing known".

## Guarantees

- **A hook post is journaled and answered with an empty 200, and junk changes nothing.** `server/test/http.test.ts`.
- **The hook address and the engine's answer a wrong token, method or host with an empty 200 at once, before the body is read, and journal nothing. A wrong token is counted apart from a dropped body.** `server/test/http.test.ts`.
- **The rest of the server only answers this machine's own address.** `server/test/http.test.ts`.
- **A page on another site cannot read or act.** `server/test/http.test.ts`.
- **A hook post made while a 20 MB transcript read is queued is answered before that read finishes.** `server/test/http.test.ts`.
- **A hook post, the inbox and a session open no transcript.** `server/test/http.test.ts`.
- **The wire is read by one child at a time, only when something is there to read and only while a page is open, and a hook post and `/api/wire` are answered while that child hangs.** `server/test/wire.test.ts` and `server/test/http.test.ts`.
- **An answer is posted only by the page itself, as far as a browser can say so, and the key and your words reach the child on standard input alone.** `server/test/http.test.ts`, and the whole way through the real wire in `server/test/wire.test.ts`.
- **With `CENTIMANUS_TALK` not set no process is started for a conversation, and a hook post is answered while that process hangs or a look is out.** `server/test/talk.test.ts`.
- **A build is read only when a page asks, by at most two children at once, and a hook post is answered while they hang.** `server/test/work.test.ts`.
- **A start is of what was looked at, once, by a paired browser, and no refusal starts anything.** `server/test/go.test.ts`, for a mending, a review and what comes after a run `server/test/go-rest.test.ts`, `server/test/left.test.ts`, `server/test/http-go.test.ts` and, for the page, `server/test/go-page.test.ts`.
- **A go-ahead starts only the steps of its yes, each once and through the go of a click, within its cap and its time, and stops at whatever else is yours to decide.** `server/test/ahead.test.ts`, the whole way over a made-up engine and atlas; the page, `server/test/ahead-page.test.ts`.
- **A plan is looked at and kept only by a paired browser, what is kept is what was looked at, and a file that cannot be a plan is refused before the conductor is started.** `server/test/plan-in.test.ts` and `server/test/http-go.test.ts`; the page, `server/test/plan-page.test.ts`.
- **A run started from the page goes on when the server ends, and no test starts the real engine.** `server/test/child.test.ts`.
- **`server/src` imports nothing from `wire/`, `engine/`, `records/`, `conductor/`, `talk/` or `atlas/`.** `server/test/boundary.test.ts`.
- **A burst of notices reaches an open page as one message.** `server/test/http.test.ts`, and `server/test/gather.test.ts` for the page's own batching.
- **The engine's address answers an empty 200 to a wrong id, a path, a wrong token, a wrong method and an oversized body, and changes nothing.** `server/test/http-engine.test.ts`.
- **A post from outside cannot journal an engine run's line.** `server/test/http-engine.test.ts`.
- **A run that stops touching its lock reads as not running, and one that keeps touching it does not, however old its last line.** `server/test/http-engine.test.ts`.
- **The lock is found whatever way the data folder is spelled** (another case, a short name, a junction), on either side. `server/test/engine.test.ts`.
- **The first look at many runs, and every turn after, reads and journals a bounded amount across all of them.** `server/test/engine.test.ts`.
- **The reducer is pure and held by its mutants.** `server/test/reduce.test.ts` and `npm run mutants`.
- **A Codex lane journals each fact once and replays to the same state, and leaves out the instructions and account.** `server/test/codex.test.ts`.
- **A Codex thread replays to the same state, and one turn of the Codex loop reads and journals a bounded amount across all rollouts.** `server/test/codex-threads.test.ts`.
- **A followed file is read once, read again only from where it grew, and a half-written line is counted once it is finished.** `server/test/tail.test.ts`.
- **A missing or unknown desktop record is "nothing known", not an error.** `server/test/desktop.test.ts`.
- **A folder in a worktree is shown under its repository.** `server/test/repo.test.ts`.
- **Cost is a figure only when every model in it has a price.** `server/test/cost.test.ts`.
- **The digest counts what the inbox would have shown, leaves out a seat's hook session that an engine run claimed, and is empty until the page has been looked at.** `server/test/digest.test.ts` and `server/test/http.test.ts`.

## Scope

The inbox observes recent `codex exec` lanes and Codex desktop app threads, from their rollouts alone. Terminal sessions, approval waits, lane token evidence and links back to Codex are tracked in [#104](https://github.com/BirchDesignLab/centimanus/issues/104). Desktop alerts already run in [the browser](../web/README.md#the-masthead). The demo injects a read-only Room fixture so that polling it cannot reach real accounts or change shared limits. It answers `/api/work` with five made-up programs (`scripts/demo-work.mjs`), with no `gh`, records or child; with `CENTIMANUS_DEMO_GITHUB=away` GitHub answers none of them. What its page starts is a stand-in (`scripts/demo-go.mjs`) that writes a made-up run of 25 seconds; a done or a ruling is kept in memory. It keeps no plan, and says so.

## Code map

All in `server/src/`.

| File | What it does |
|---|---|
| `main.ts` | Starts the server: reads the token, opens the journal, starts the engine and Codex loops, listens on `127.0.0.1`, closes on SIGINT and SIGTERM. |
| `config.ts` | The port, the data folder (and why it is that one), the hook token and the hook address. |
| `env.ts` | Reads a `CENTIMANUS_*` variable, or its old `ONETOOL_*` name with a notice. |
| `http.ts` | The hook address, the engine's address, the `/api/` routes, the event stream and the static page. |
| `room.ts` | Runs the engine's `room --json` and `room --set` as a child process, keeps the answer 30 seconds, and checks a change against the fixed list. It copies none of the engine's rules. |
| `wire.ts` | Runs the wire's `state --page` as a child process, looks for when to run it again and keeps the answer, passes an answer from the page to `answer --page` and checks a key with `key --page`. It copies none of the wire's rules. |
| `work.ts` | Runs the atlas's `programs` and `work` as child processes when a page asks, keeps each answer 60 seconds and bounds how many run and wait. It copies none of their rules. |
| `go.ts` | Starting a step, going on from a run, seeing to one that died, stopping, done and ruled from a paired browser: the key, the look, the ticket and the one go. |
| `mend.ts` | The brief that mends a red pull request, from the conductor: held to what the atlas said, to its own digest, and at the go to the same file. |
| `said.ts` | What a child printed, as plain text or as an object. |
| `ahead.ts` | One yes to several steps: what it covers, whose turn it is, what was paid, and all that ends it. It starts only through `go.ts`. |
| `left.ts` | What a run left to be ruled on, from its own result, and whether that goes with what is asked. |
| `plan-in.ts` | An approved plan becomes a program from a paired browser: the key, the file, the look and Keep. |
| `child.ts` | The one place that starts the engine for `go.ts`, detached for a start, and the conductor's `done`, `rule`, `plan` and `fix`. Refuses the real engine in a test. |
| `talk.ts` | Starts the conversations (`talk serve`) as a child process when a page first asks, passes requests on and tells the page what comes back. It copies none of their rules. |
| `store.ts` | The SQLite journal: appends events, keeps each session's state, replays on a reducer version change, prunes at 30 days. |
| `reduce.ts` | The pure reducer, `REDUCER_VERSION`, and the rules for hook events, the developer's marks, engine runs, Codex lanes and Codex threads. |
| `types.ts` | The shapes: a hook event, a need, a session's state, rows, details, trail items, runs. |
| `view.ts` | Turns state into the inbox and a session's detail: grace periods, which rows are first class, which run, lane or helper thread is shown under which row. |
| `describe.ts` | One line for what a tool call would do, and reads of a stop's background tasks and of a wake prompt. |
| `text.ts` | Clipping and one-line summaries of text. |
| `digest.ts` | The "since you last looked" counts, from replaying journal events through the reducer. |
| `engine.ts` | Reads the engine's `journal.jsonl` text into lines, tolerant of damage and gaps. Does not import the engine. |
| `engine-runs.ts` | The loop that reads registered engine runs from their folders and journals new lines. |
| `engine-run.ts` | One engine run as a run, with its billing over time. Pure. |
| `codex.ts` | Reads a Codex rollout's text into facts. Pure. `codex exec` lanes, desktop app threads and their helpers. |
| `codex-lanes.ts` | The loop that follows recent rollout files and journals their facts. |
| `desktop.ts` | Reads the desktop app's session records for title, link and last on screen. Read only, optional. |
| `repo.ts` | Finds a folder's repository and worktree from its `.git` entry, without running git. |
| `reads.ts` | The one queue every transcript read goes through, answered from what is already folded. |
| `tail.ts` | Follows files as they grow, in bounded steps, handling a half-written line and a replaced file. |
| `usage.ts` | Token totals from a transcript's text. |
| `cost.ts` | A session's tokens and dollars, from the queue. |
| `prices.ts` | The price table (empty for now) and the dollars for a usage. |
| `run.ts` | One workflow run from its journal, its agents' transcripts and the wake that ended it. Pure. |
| `runs.ts` | Finds a session's workflow runs and engine runs and serves them. |
