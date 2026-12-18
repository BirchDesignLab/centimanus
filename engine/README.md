# The engine

The engine runs a workflow script, or one free-form brief, over the command-line agents installed on this machine (Claude Code and Codex), and leaves a record the inbox reads.

Why it exists: one run should work the same on any vendor, a paid call should never be a surprise, and finished work should never be lost. So every paid call is counted against a cap you name at launch, held to a usage-window check before it starts, and written to a journal before it runs. A run that stops can be continued: the calls it already made are answered from its journal and are not paid for twice. The engine takes no dependencies. Node 24 runs the TypeScript directly.

## At a glance

| What | Where in code |
| --- | --- |
| Command line, one entry for every command | `engine/src/main.ts` |
| The run: reserve, call, journal, commit, end | `engine/src/runtime.ts` |
| Checks before anything is paid for | `engine/src/preflight.ts` |
| Usage windows and the limit on them ("room") | `engine/src/seats/room.ts`, `engine/src/budget.ts` |
| Claude and Codex seats, and the fake seat for tests | `engine/src/seats/` |
| One checkout, one owner | `engine/src/checkout.ts` |
| The journal, one file per run | `engine/src/journal.ts` |
| Going on from a run that ended | `engine/src/continue.ts` |
| One brief on either vendor | `engine/src/brief.ts`, `engine/workflows/brief.js` |
| A wave of a plan's tasks | `engine/src/wave.ts`, `engine/src/kit.ts` |
| Commits made for a seat | `engine/src/seatcommit.ts` |
| Telling the inbox to look | `engine/src/post.ts` |
| Where the engine keeps its files | `engine/src/paths.ts` |

## Commands

Run from the repo root as `npm run engine -- <command> ...`. Paid commands are marked. Ask before running one, and name the cap.

### seats

```
npm run engine -- seats <script.js> --cap <n> [run's options]
```

Prints who runs each seat, on which model and effort, with each seat's permissions and the cap. It checks nothing, runs nothing of the script and pays for nothing. It is what a paid-run ask shows.

### run (paid)

```
npm run engine -- run <script.js> --cap <n> [--args <file>] [--seats <file>] [--fallback]
                      [--builds claude|claude-only|codex|codex-only]
                      [--cwd <dir>] [--run-dir <dir>] [--add-dir <dir>]...
                      [--timeout-min <n>] [--at-once <n>] [--permission-mode <mode>]
                      [--default-context] [--hold-max-min <n>] [--wait]
```

Runs a workflow script. `--cap` is the most paid attempts the run may make, and there is no default. `--seats` is a JSON seat map. Without it, a kit script (`sdd-task`, `sdd-wave`, `branch-review`) runs on the kit's default seat map and any other script runs on Claude alone. `--fallback` sends Codex's seats to Claude Opus high for the whole run when Codex has no room. Without it such a run stops at precondition. `--builds` picks who takes the kit's build seats. `--timeout-min` is thirty by default, and `--at-once` is four. `--hold-max-min` is how long a call waits for Codex's window to reset (330 by default, 0 never waits). `--wait` starts a run that Codex's window has no room for when the reset is within `--hold-max-min`: Codex keeps its seats and the first Codex call waits for the reset. Without it, such a launch is refused, and the refusal names `--wait` and the reset time.

### wave (paid)

```
npm run engine -- wave --plan <plan.md> --task <n[,m...]> --repo <dir> --cap <n>
                       [--name <wave>] [--budget <b>] [--carries <text|@file>] [--commit <mode>]
                       [--kit <dir>] [--retries <n>] [--then push|pr] [run's options]
```

One command for a wave of a plan's tasks. It installs the kit in the repo if it is not there (from `--kit` or `CENTIMANUS_KIT`), builds the wave's args with the kit's own builder, runs the wave, and goes on by itself from calls that failed, `--retries` times (one by default). A stop that asks something is never gone on from without its answer: the questions and the command that answers them are printed. `--then push|pr` is a go-ahead given at launch for a wave that came out complete. It never merges. Exit 0 means complete, 3 means it needs an answer or a ruling.

### brief (paid)

```
npm run engine -- brief <file | -> --on claude|codex --repo <dir> --cap <n>
                        [--model <m>] [--effort <e>] [--name <text>] [--read-only]
                        [--then push|pr] [--fallback] [run's options]
```

Runs one free-form brief (a file, or `-` for stdin) as one call on either vendor, through the same path as `run`. A writable brief's seat is told not to commit, and the engine commits what it left, for either vendor and in any folder. `--read-only` commits nothing: it is hard on Codex (read-only sandbox), but on Claude only the Edit and Write tools are dropped, so a dirty tree afterward is reported, not prevented. `--fallback` applies to Codex briefs only.

The seat may stop to ask: the brief workflow tells it to make the last line of its answer `STOP: <question>`. The run then ends stopped at `STOP`, its work committed as above, and the question is printed, kept in the run's end and shown in the inbox. `continue <run id> --answer "<text>"` goes on in the same checkout: the first call is answered from the journal, unpaid, and one new call is made with the brief, what the seat said and the answer. Exit 0 means complete, 3 means the seat stopped to ask, a call failed, or a commit could not be made.

### continue (paid)

```
npm run engine -- continue <run id> [--answer <text>]... [--args <file>] [--cap <n>] [run's options]
```

Goes on from a run that stopped, was capped, was ended, or whose script threw. It is a new run in its own folder that names the one it follows. It takes that run's script, args, seat map and options, and what is left of its cap, unless named again. Calls that run made are answered from its journal and not paid for, up to the first call that differs. `--answer` goes to a kit task's or wave's stop, or to a brief whose seat stopped on `STOP:`. A brief's run is judged by the brief's rules. `--then` is not carried over, because a continue is a new launch. `run` and `continue` exit 0 when the script returned, but 3 when a reader knew it (a kit task, wave or review, or a brief) and it came out stopped or parked.

### room

```
npm run engine -- room [--json] [--refresh] | --set <claude|codex>.<five-hour|weekly|reserve|weekly-reserve>=<n | default> | --set claude.ping-after=<minutes | default>
```

Free. Codex's windows are read live from its account (`codex app-server`, `account/rateLimits/read`: no model call, about a second), and from its last session's files when that read fails. Claude has no free read, so its figures are from the last engine Claude call; when they are older than `claude.ping-after` (60 minutes by default, `0` never), a launch with a Claude seat first makes one Haiku call with a one-word answer, whose stream carries both windows, and says so (a fraction of a cent; only once every other check has passed). `--refresh` makes that ping now, whatever the figures' age; `room` alone pays for nothing. Each line says where its figures came from (`live from the account`, or `from the last call`), and `--json` gives it as `source`. The same live read is made before every paid Codex call. Names the data folder it is using and why (`CENTIMANUS_DATA`, the main checkout's, or this checkout's own). Shows whether each vendor is signed in, where its five-hour and weekly windows stand, the limit on each and the reserve (the points of a window one call is allowed) and where each came from, how many paid calls are out across every run, and whether one more may start. `--set` writes a limit (`five-hour` or `weekly`, a whole number from 1 to 100) or a reserve (`reserve` or `weekly-reserve`, a whole number from 0 to 100; 0 holds no points back for a call) to `limits.json` in the data folder, as the keys `fiveHourMax`, `weeklyMax`, `reserve` and `weeklyReserve`. `=default` takes it away and keeps the other keys.

`--json` prints the same facts as one JSON object, for the inbox page, and the text form is unchanged. Per vendor (`vendors.claude`, `vendors.codex`): `signIn` (`state`: `signed in`, `signed out`, `signed out with user token`, `failed` or `timed out`; and `step`, the plain step it needs, or null), `windows` (`fiveHour` and `weekly`, each `usedPercent` and `resetsAt` in ms, null when not known), `figuresAt` and `ageMinutes`, `limits` and `reserves` (each `fiveHour` and `weekly` as `{ value, source }`, the source being `default`, `limits.json` or `seat map`), `callsOut`, and `mayStart` (`ok`, and `refusal`, the one sentence that says why not, or null). Beside them: `at`, `problems` (what was said of `limits.json`), `dataFolder` (`dir`, `why`) and `limitsFile` (`path`, `exists`). It holds no token and no text a CLI printed. It cannot be given with `--set`.

Before reserving a call, preflight checks each vendor in the settled seat map once. If the CLI reports signed out, run `claude auth login` or `codex login` as indicated. A failed or timed-out check also stops the launch and appears as “sign-in not known” in `room`. When the environment includes `CLAUDE_CODE_OAUTH_TOKEN`, Claude counts as signed in without a status check.

### clear

```
npm run engine -- clear <run id> [--release]
npm run engine -- clear --cwd <dir> [--release]
```

Free. Lists what a run that is no longer running left: the calls its journal says were started and never ended. It ends nothing. `--release` gives the checkout back, on the developer's word only, and never while a process still holds it.

## How a run goes

```mermaid
sequenceDiagram
    participant D as Developer
    participant M as main.ts
    participant R as runtime.ts
    participant P as preflight.ts
    participant B as room and budget
    participant S as Seat (claude or codex)
    participant J as journal.jsonl
    participant I as Inbox

    D->>M: run, wave, brief or continue (with --cap)
    M->>R: launch: script, args, seat map, cap
    R->>R: check and claim the run folder
    R->>P: preflight (free)
    P-->>R: reasons, or ok
    R->>R: take the checkout (one owner)
    R->>J: run_start, preflight_ok
    R-->>I: post the run id
    loop each agent() call in the script
        R->>B: may one more call start?
        B-->>R: yes, wait, fall back, or end the run
        R->>J: agent_reserved (before the call)
        R->>S: one headless call
        S-->>R: result, usage, session
        R->>J: agent_end
        R->>R: commit for the seat, if it is the engine's to do
        R-->>I: post the run id
    end
    R->>J: result.json kept, run_end
    R->>R: give the checkout back
    R-->>I: post the run id (at once)
    R-->>D: what it came to, and the command that goes on
```

1. **Launch.** `main.ts` reads the script, args and seat map. It prints both seat maps the run may settle on, with each seat's permissions and the cap, before anything is paid for.
2. **Run folder.** Before anything is written, the folder is checked: it must be inside the worked repo, ignored by git, and not named by a lock or marker. A launch claims it with a file only one launch can make (`launch.claim`). A folder that holds a run is refused. A launch refused for its folder is recorded under the data folder in `engine-refused/` so the inbox still lists it.
3. **Preflight.** Free, and every reason found is given, not only the first. It checks the cap, the seat map, each seat's program on PATH, Codex's room, that the checkout is a clean git checkout on the branch and HEAD the args name, that the checkout is free, and that every output the run writes lands inside the worked repo. A failure ends the run at precondition with nothing reserved.
4. **Own the checkout.** The run listens on a pipe named from the checkout's top folder. Only one process can, so only one run works a checkout at a time. A lock file in the data folder is touched every ten seconds, and a marker lives in the checkout's git folder. A run that died leaves both, and they are not taken over until `clear --release`.
5. **Room check.** Before every paid call the engine reads the vendor's windows and the calls out on that vendor across all runs. A call that may not start waits for calls to come back or for the window to reset. If the reset is past `--hold-max-min`, Codex's seats go to the named fallback, or the run is ended so it can be continued after the reset.
6. **Reserve, then call.** `agent_reserved` is written to the journal before the seat starts, and a call that cannot be written is not started. The cap counts reservations. At the cap the run ends as capped and the script is told nothing.
7. **Seat call.** One headless process per call, started without a shell, with its raw output kept in the run folder. Every seat is told to leave out and report anything a check refuses. Replay matches the script's original prompt before the engine adds instructions.
8. **Commit.** For a brief, or for a Codex build seat in a linked worktree (where Codex's sandbox cannot commit), the engine stages and commits what the seat left, and journals `seat_commit`.
9. **End.** The result is kept whole in `result.json`, the checkout is given back, and `run_end` is the last line.
10. **Post.** Each journal line asks the inbox to look. A burst is one post, and the end is posted at once. The post carries the run id and nothing else, and the engine never reads the answer. The inbox reads the run's own journal.

## Seats

A seat is one vendor's command-line agent, run headless for one call. The seat for a call is picked by the script's label for it: an exact label first, then the longest `prefix*` rule, then the seat map's default (Claude). A rule may replace the model or effort the script asked for.

**Claude** (`engine/src/seats/claude.ts`) runs `claude -p` with these settings:

- `--model` (Sonnet if none is given) and `--effort`, except Haiku, which takes none.
- `--output-format stream-json --verbose`, and `--json-schema` when the call has a schema.
- Lean by default: `--setting-sources project`, `--strict-mcp-config`, `--disable-slash-commands`, `--exclude-dynamic-system-prompt-sections`. A lean seat sends the inbox no hook events of its own. `--default-context` turns this off.
- `--tools` is `Bash,Read,Edit,Write,Glob,Grep` for a writable call and `Bash,Read,Glob,Grep` for a read-only one.
- `--permission-mode` is `auto` unless `--permission-mode` is given.
- `--add-dir` for each extra folder, and a `--session-id` the engine picks, so it is known before the process starts.
- The environment keeps `CLAUDE_CODE_OAUTH_TOKEN` and drops every other `CLAUDE*`, `ANTHROPIC*`, `OPENAI*` and `CODEX*` variable. No API key is passed on: a seat uses the CLI's own login.

**Codex** (`engine/src/seats/codex.ts`) runs `codex exec` with these settings:

- `-m` for the model, and `-c model_reasoning_effort=...` for the effort (`max` is sent as `xhigh`).
- `-c approval_policy="never"`. Without it the seat takes its approval setting from the developer's Codex config, and a setting that asks has nobody to ask, so the call fails with no word. The sandbox is the limit.
- `--sandbox workspace-write` for a writable call, `--sandbox read-only` otherwise, with `-C <cwd>`, `--skip-git-repo-check` and `--add-dir` for extra folders.
- `--json` for events, `--output-schema` when the call has a schema (made strict: optional properties become nullable, and the nulls are dropped from the answer), and `-o last.json` for the last message. The prompt comes on stdin.
- The environment keeps `CODEX_HOME` and drops the other agent variables, as above.

**Tiers** (`engine/src/seats/tiers.ts`) are the one place a default model is spelled: the kit's Codex seats run `gpt-6.3-astra`, the build seat is Claude Sonnet, and the fallback is Claude Opus high. The kit's default names no effort for a seat except the reviewers (Codex high) and, on Codex, the head checks (low): every other call takes the effort the kit asks for its role (implementer, fixer and re-review medium and ruler and gate low on the lean preset, raised by the kit's risk tiers), and the run banner says so. A free-form `brief` has no kit role, so it keeps its own defaults: Codex high, Claude Sonnet high. A `--seats` file names its own. `--builds` picks who takes the kit's seats (`engine/src/seats/defaults.ts`): `claude` (the default) has Claude build and Codex review, `claude-only` puts every seat on Claude, `codex` also gives Codex the build and fix seats, and `codex-only` gives Codex every seat except the kit's committer.

**Fake seat** (`engine/src/seats/fake.ts`) starts nothing. A test tells it what each call comes to: an answer after a time, a failure, refused commands, a file written, a call that never returns, or a process the engine cannot end. Tests use it in place of a vendor.

## Guarantees

Each is held by tests in `engine/test/`. The sensitive paths these fall under (S1 money, S2 where runs write, S4 a run's record) are listed in `scripts/ci/sensitive.json`.

- **A run never makes more paid attempts than its cap.** A cap met inside `parallel` starts nothing past it, and a call waiting for a slot is not reserved. Proved by `runtime.test.ts`, `guarded.test.ts` and `continue.test.ts` (a call answered from a journal does not count against the cap).
- **A paid call is written down before it starts.** A call whose reservation cannot be written is not started. Proved by `runtime.test.ts` and `lifecycle.test.ts`.
- **No call starts while a window is over its limit.** The default is 90 percent of either window, and it is a setting. Proved by `budget.test.ts`, `room.test.ts` and `guarded.test.ts`.
- **A refusal names the knob that changes it.** It says the window, the limit, where the limit came from (default, `limits.json` or the run's seat map) and the command that changes it. A refusal a per-call reserve causes does the same for the reserve, with the largest figure that lets the call past. Proved by `budget.test.ts` and `room.test.ts`.
- **Nothing is paid for until the checks pass.** The tree must be clean, on the branch and HEAD the args name, with each seat's program found and Codex with room. A continued run takes the tree as the run before left it. Proved by `preflight.test.ts` and `continue.test.ts`.
- **A run writes nothing outside the worked checkout.** The run folder and every output must land inside the worked repo and be ignored by git, through links and junctions, and a refused launch writes nothing in the folder. Proved by `runfolder.test.ts`, `shortpath.test.ts`, `preflight.test.ts` and `guarded.test.ts`.
- **One checkout has one owner.** A second run on a checkout is refused while the first runs. A run that died leaves its record until `clear --release`, and a live run is never released. Proved by `guarded.test.ts`, `lifecycle.test.ts` and `checkout.test.ts`.
- **The journal is append only and survives a torn write.** Lines are numbered from 1 with no gaps, and a write cut short is mended on open. Proved by `journal.test.ts`.
- **Finished calls are not paid for twice.** A continued run answers a call from the journal when its label, prompt and place match, and from the first call that differs every call runs. A failed call is made again. Proved by `continue.test.ts`.
- **The engine's own failure ends the run, not the script.** A journal that will not take a line ends the run as broke, the seats are ended, and the checkout is given back or left held with a reason. Proved by `lifecycle.test.ts`.
- **Codex never waits on an approval nobody can give.** Proved by `seats.test.ts`, which also proves a seat's environment holds none of the launching session's agent variables, and that Claude keeps `CLAUDE_CODE_OAUTH_TOKEN` and nothing else of them.
- **A usage refusal from Codex is handled, not failed.** With a fallback named, its seats go to it for the rest of the run. With none, the call is held until the window resets, within `--hold-max-min`. Proved by `continue.test.ts` and `budget.test.ts`.
- **The post to the inbox carries a run id and nothing else.** A lost post breaks nothing. Proved by `guarded.test.ts`.
- **A brief's commits are the engine's.** A read-only brief commits nothing, and what it left changed is kept as `left.diff` and reported. Proved by `seatcommit.test.ts` and `brief.test.ts`.

## Files a run leaves

The run folder is `sandbox/engine/<run id>` in the worked repo, unless `--run-dir` names another inside it.

If Git does not already ignore the folder, the engine adds `/sandbox/engine/` or the specific `--run-dir` to the repo's local `info/exclude` and reports the entry. Linked worktrees share that file. The engine checks again before writing to the folder. You still need to ignore work folders and any `--add-dir` folders inside the checkout.

```
<run folder>/
  launch.claim            held while the launch is made, then dropped
  args.json               the args the run was given, as given
  seats.json              the seat map the run was given
  journal.jsonl           one JSON object per line, append only
  result.json             what the script returned (or { "error": ... })
  agents/
    01-<label>/           one folder per call, numbered in order
      argv.json           the exact command line the seat was started with
      events.jsonl        the vendor's stream, written as it arrives
      stderr.txt
      last.json           Codex's last message
      schema.json         Codex's strict output schema
      permission-denials.json   Claude's refused commands, when there were any
      commit-message.txt        the message a seat left for the engine's commit
      left.diff           what a failed or read-only call left changed in the tree
```

Journal lines include `run_start`, `preflight_ok`, `workflow_start`, `phase`, `log`, `agent_reserved`, `agent_start`, `agent_session`, `agent_end`, `agent_replayed`, `seat_commit`, `capped`, `files_added`, `workflow_end` and `run_end`. A run that is continued names the one it follows in `run_start`.

Under the data folder the engine keeps what the inbox and other runs share. The folder is `CENTIMANUS_DATA` when that is set, else `data/` in the main checkout. A linked worktree (how lanes run) finds its main checkout by reading its `.git` file and the `commondir` it points to, with no process started, so every worktree of a repo shares one folder. If that cannot be read, the checkout's own `data/` is used. `room` prints which folder it is using and why on one line. The server and the records package follow the same rule.

```
<data>/
  engine-runs/<run id>.json     makes a run known to the inbox: its folder and repo
  engine-locks/<key>.json       one lock per checkout a run owns
  engine-refused/<run id>/      a launch refused for its run folder, with its journal
  engine-room/                  Claude's last-known windows, and one file per paid call out
  limits.json                   the window limits and reserves set with `room --set`
```

A checkout's marker, `onetool-checkout.json`, lives in the checkout's own git folder, outside the tree, so the tree stays clean.

## Not built yet

These are plans. None has a date.

- Local open-source model seats, so a run can use a model on this machine. <!-- TODO -->
- Nested waves: a wave whose tasks are themselves waves. <!-- TODO -->
- Messages between sessions, so a running session can be told something by another. <!-- TODO -->
- Holding queued work until a window resets, so a run waits across a reset instead of ending to be continued. <!-- TODO -->

## Code map

`engine/src/`

| File | What it does |
| --- | --- |
| `main.ts` | The command line: `run`, `continue`, `wave`, `brief`, `seats`, `room`, `clear`. Launches a run and says what it came to. |
| `launch.ts` | Parses a launch's options, picks the seat map, and describes the seats before anything is paid for. |
| `preflight.ts` | The free checks before the first paid call, and the run folder's claim and checks. |
| `runtime.ts` | Runs a script: `agent`, `parallel`, `pipeline`, `phase`, `log`, `workflow`. Reserves, calls, journals, caps, ends. |
| `journal.ts` | The append-only journal, its reader, and the keys that identify a call. |
| `checkout.ts` | One owner per checkout: the pipe, the lock, the marker, and `clear`. |
| `continue.ts` | Works out how to go on from a run that ended, from what it left. |
| `budget.ts` | Claude's windows as last heard, and the calls out on each vendor across all runs. |
| `brief.ts` | The `brief` command's options, seat map and args, and what a brief came to. |
| `wave.ts` | The `wave` command: installs the kit, builds the args, and says what to do next. |
| `kit.ts` | What the kit's scripts are and which roles they dispatch, known from data, never by running them. |
| `seatcommit.ts` | Commits made by the engine for a seat, and what a brief's calls left in the tree. |
| `reader.ts` | Reads a kit script's result into an outcome. A script with no reader only "returned". |
| `post.ts` | Tells the inbox to look at a run now, with the run id and nothing else. |
| `paths.ts` | The data folder (and why it is that one), its subfolders, and path and git helpers. |
| `load.ts` | Loads a workflow script as a module without changing its text. |
| `strays.ts` | One catch for a promise a script left failing, for the run's length. |
| `seats/claude.ts` | The Claude seat. |
| `seats/codex.ts` | The Codex seat. |
| `seats/proc.ts` | Starts a seat's process, ends its tree, builds its environment, finds a program on PATH. |
| `seats/room.ts` | Codex's windows from its own files, the limits and where they come from, and the room check. |
| `seats/defaults.ts` | The kit's default seat maps. |
| `seats/tiers.ts` | The default models and efforts, in one place. |
| `seats/effort.ts` | The effort each seat's adapter really sends. |
| `seats/fake.ts` | A seat that starts nothing, for tests. |
| `seats/types.ts` | The seat, request and result types. |
