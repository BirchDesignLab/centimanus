# onetool

One screen for what needs you across every running agent session. The name is a placeholder.

- **The inbox** watches Claude Code sessions through their own hooks and lists which agents are waiting on you, whose turn has ended, and who is still working. It only watches.
- **The engine** runs a workflow script over more than one vendor's command-line agents (Claude Code, Codex) and leaves a record the inbox shows.

## Run it

Needs Node 24.

```
npm install
npm run build
npm start          # the inbox on http://127.0.0.1:7717/
npm run demo       # a made-up afternoon on http://127.0.0.1:7718/
```

## Connect it

```
npm run hooks -- install     # one http hook per event in ~/.claude/settings.json
npm run hooks -- status
npm run hooks -- uninstall
```

The hooks post to `127.0.0.1` only and get an empty 200 back, so they can never allow, refuse or hold anything. If the inbox is not running, Claude Code carries on.

Codex needs nothing installed. A `codex exec` started by hand (a lane outside the engine) is read from the rollout Codex writes under `~/.codex/sessions` (or `CODEX_HOME`): read only, the last two days, every 15 seconds. It shows under its repository, marked Codex, at work until its task is complete. `ONETOOL_CODEX_DIR=` (empty) turns this off. Interactive Codex sessions and a lane's subagents are not shown.

## The engine

```
npm run engine -- seats <script> --cap <n>     # who runs each seat, on which model; pays nothing
npm run engine -- run <script> --cap <n> [--args <file>] [--seats <file>] [--fallback]
npm run engine -- wave --plan <plan.md> --task <n,m> --repo <dir> --cap <n> [--then push|pr]   # one command: kit installed, args built, wave run, failed calls tried again
npm run engine -- brief <file | -> --on claude|codex --repo <dir> --cap <n>   # one free-form brief on either vendor
npm run engine -- continue <run id> [--answer "<text>"]   # go on from a run that stopped; what it already did is not paid for again
npm run engine -- room   # where each vendor's usage windows stand, their limits, and whether one more call may start
npm run engine -- room --set claude.weekly=95   # change a window limit (claude|codex, five-hour|weekly, 1 to 100, or default)
npm run engine -- clear <run id> [--release]   # what a dead run left
```

A run is paid: every seat starts a vendor's CLI on this machine's login. It wants a clean tree, holds the checkout until it ends, and stops before its first paid call if anything is wrong.

### Window limits

No paid call starts while a vendor's five-hour or weekly window is over its limit, 90 percent by default, so the rest is left for your own sessions. The limits are a setting, not a rule: `npm run engine -- room --set claude.weekly=95` writes `limits.json` in the inbox's data folder (every key optional, each a whole number from 1 to 100; `--set claude.weekly=default` takes one away). The order is the default, then `limits.json`, then a run's own seat map (`claude` or `codex` in the `--seats` file), which is for a one-off run. `room` shows each limit and where it came from, the seat lines printed before a run show the limits in force, and every refusal for a full window ends with the command that raises that limit. A `limits.json` that cannot be read is the defaults, and is said.

### Run one brief

A brief is a free-form task in a file, or on stdin with `-`. `--on` picks the vendor. It goes through the same room check, journal, inbox row, `continue` and commit as any run, and the engine commits a writable brief's work for either vendor.

```
npm run engine -- brief brief.md --on claude --repo C:\git\app --cap 2 --model sonnet --effort high
cat brief.md | npm run engine -- brief - --on codex --repo C:\git\app --cap 2 --name "fix the parser"
```

`--read-only` is for research or review: nothing is committed. On Codex that is a read-only sandbox. On Claude only Edit and Write are dropped, so it is softer. `--then push|pr` is a go-ahead for after the run; `--fallback` (Codex only) goes to Claude Opus high when Codex has no room.

The Codex seat passes `approval_policy="never"`, and the sandbox is the limit. Without it a seat takes `~/.codex/config.toml`, which can ask for approval; `codex exec` has no one to ask and rejects every such request without saying so, so work stops mid-way.

## The records

```
npm run records -- put <kind> <name> [--over <id>] [--text <text> | --file <path>]   # a versioned record: plan, ruling, handoff, brief, note
npm run records -- add <kind> <name> [--text <text> | --file <path>]                 # a list: ledger lines, findings
npm run records -- get <kind> <name>     # the body, and nothing else, on stdout
npm run records -- list | history <kind> <name> | search <words> | projects
npm run records -- import <folder> --kind <k> [--dry]   # loose files in, the folder untouched
npm run records -- scratch               # a new scratch folder under data/, recorded
```

One SQLite file for the whole machine (`data/records.db`, or `ONETOOL_RECORDS`) holds what people and agents write while working, so it is not loose files inside checkouts where a worktree cannot see it. It is append only. A writer names the version it writes over; two writers on one version both land, and the record shows as split until a later write is over both.

## The conductor

```
npm run conduct -- check|put <program.json>      # a build's steps and what each needs, checked, then kept in the records
npm run conduct -- status <name>                 # where each step stands, what waits on you, the engine commands that may start; starts nothing
npm run conduct -- dry <name>                    # what is left in calls, minutes, window points and your sittings, a rough figure with its source beside each; pays for nothing
npm run conduct -- done <name> <step> | rule <name> <ruling> --text <words>   # your word, kept in the records
```

It reads GitHub (`gh`), the engine's run folders and the records, and prints the commands to run. It pays for nothing and starts nothing.

## Develop

```
npm test           # server, engine, records and conductor
npm run typecheck
npm run mutants    # after any change to server/src/reduce.ts
```

The server, the engine, the records and the conductor take no dependencies. See [CONTRIBUTING.md](CONTRIBUTING.md); work is tracked in issues.

## Safety

Listens on `127.0.0.1` only. The hook address carries a random token. Everything it records stays in `data/` on this machine.
