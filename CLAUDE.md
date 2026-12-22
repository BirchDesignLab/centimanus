# Centimanus

Centimanus: the one tool over every agent CLI. Its first piece is built: the inbox, one screen for what needs the developer across every running agent session. The repo is `BirchDesignLab/centimanus` (https://github.com/BirchDesignLab/centimanus); the local folder is still `C:\git\onetool`.

## Read first

1. `README.md`: what the inbox and the engine are. Work is tracked in GitHub issues.
2. `CLAUDE.local.md`, if this checkout has one: local planning notes and where they live. Planning material (`docs/private/`, `docs/plans/`) is kept out of the repo on purpose; nothing in it can be undone, so look before overwriting.

## How changes land

Every change lands on `main` by pull request. CI (typecheck, tests, build on Windows) must pass. Issues and the project board track the work.

## Commands

- `npm test`: the server's, the engine's, the records', the conductor's, the wire's and compare's tests. Run after any change under `server/`, `engine/`, `records/`, `conductor/`, `wire/` or `compare/`.
- `npm run mutants`: breaks the reducer one rule at a time in a copy; every break must fail a test. Run after any change to `server/src/reduce.ts`. A new rule gets a mutant; a survivor gets a test, or an `accept` saying why it makes no difference.
- `npm run typecheck`: server, engine, records, conductor, wire, compare and interface.
- `npm run build`: the interface into `web/dist`, which the server serves.
- `npm start`: the inbox on 127.0.0.1:7717.
- `npm run demo`: a made-up afternoon on 7718. Use this to look at a change.
- `npm run engine -- run <script> --cap <n> [--args <file>] [--seats <file>] [--run-dir <dir>]`: runs a workflow script over the vendors' CLIs. It is paid: ask first, with every seat's model, effort and permission mode, and the cap. It wants a clean tree and takes the checkout for itself.
- `npm run engine -- wave --plan <plan.md> --task <n,m> --repo <dir> --cap <n> [--kit <dir>] [--retries <n>] [--wait] [--then push|pr]`: one command for a wave of a plan's tasks. Installs the kit in the repo if it is not there (from `--kit` or `CENTIMANUS_KIT`), builds the args with the kit's own builder, runs the wave, and goes on by itself from a run whose calls failed. It prints what a stop asks and the command that answers it. `--wait` starts it even when Codex's or Claude's window has no room, if the reset is within the longest hold; the first call on that vendor waits for it. Paid like any run: ask first. `--then` is a go-ahead given at launch; name it only when the developer did.
- `npm run engine -- brief <file | -> --on claude|codex --repo <dir> --cap <n> [--model <m>] [--effort <e>] [--name <text>] [--read-only] [--then push|pr] [--fallback]`: runs one free-form brief on either vendor, through the same room check, journal, inbox row, `continue` and commit as any run. The engine commits a writable brief's work for the seat. `--read-only` commits nothing: hard on Codex (read-only sandbox), but on Claude only Edit and Write are dropped. Paid like any run: ask first. `--then` is a go-ahead given at launch; name it only when the developer did.
- `npm run engine -- continue <run id> [--answer <text>] [--args <file>] [--cap <n>]`: goes on from a run that stopped, was capped or ended. A new run that names the one it follows; calls that run made are answered from its journal and not paid for, up to the first that differs. It is paid like any run: ask first.
- `npm run engine -- room [--json] [--refresh] | --set <claude|codex>.<five-hour|weekly|reserve|weekly-reserve>=<n|default> | --set claude.ping-after=<minutes|default>`: where Claude's and Codex's five-hour and weekly windows stand, their limits and per-call reserves and where each came from (default, `limits.json` in the data folder, or a run's seat map), the paid calls out across every run, and whether one more may start. `--set` writes the limit (1 to 100) or the reserve (0 to 100) to `limits.json`; `=default` takes it away. `--json` prints the same as one JSON object (the inbox page reads it through the server). Codex's windows are read live from its account; Claude's come from the last Claude call, and a launch with a Claude seat makes one Haiku ping first when they are older than `claude.ping-after` (60 min by default). `room` alone pays for nothing; `--refresh` makes that ping now. A launch is held to it for every vendor with a seat (Claude's after the ping): refused with the knob named, or started with `--wait` when the reset is within the longest hold. Every paid call is held to that check before it starts, so a run waits at a window instead of hitting it.
- `npm run engine -- clear <run id> [--release]`: what a run that died left. It ends nothing; `--release` gives the checkout back, on the developer's word only.
- `npm run engine -- wait <run id> [--timeout-min <n>]`: returns when a run ends and says what it came to: exit 0 complete, 3 needs the developer, 4 died or its folder is gone, 5 still running at the timeout. Reads only; pays for nothing. A session that launched a run in the background waits on it with this.
- `npm run records -- put|add|drop|get|list|history|search|projects|import|scratch ...`: the one append-only file (`data/records.db`) for what people and agents write: plans, rulings, handoffs, ledger lines, briefs, findings, notes. A `put` on a name that exists must name the version it writes over (`--over <id>`); `get` prints the body and nothing else. `--help` has the rest.
- `npm run conduct -- check|put|status|dry|done|rule ...`: a program (the steps of one build and what each needs, kept in records) read against `gh`, the engine's run folders and the developer's rulings. `status` prints each step's state, what waits on the developer and the exact engine command for each step that may start; it starts nothing and pays for nothing. `dry` forecasts what is left (calls, minutes, window points, your sittings, earliest finish) from `conductor/src/costs.ts`, every figure with its source; it is rough, from few runs.
<<<<<<< HEAD
- `npm run wire -- who|claims|claim|release|say|hear|ask|asks|answer|log|state|mcp|print|status|install|uninstall ...`: the bus sessions of both vendors join (`wire/README.md`). `claim <thing>... --for <minutes> [--in <dir>]` takes folders, files or shared things, all or none; `say <to> <text> [--re <id>] [--done|--refused] [--blocking] [--file <path>]...` sends or answers; `hear [--again|--sent]` shows what waits, what was heard or what you sent; `release --force` releases another hand's claim, on the developer's word only. `mcp` is the MCP server; a client starts it as `node wire/src/main.ts mcp`, since npm writes on standard output. `print` and `status` say what registering the server with Claude Code and Codex would do and whether it is done; `install` and `uninstall` do and undo it, and are the developer's own, in a terminal. It pays for nothing.
- `npm run compare -- pin|now|run|show --root <dir> ...`: which changes, together, made a check fail, in a folder several hands edit (`compare/README.md`). `pin` captures the start, `now` lists the units since, `run --a <units> --b <units> --recipe <file> [--twice]` runs the recipe's check on neither, A, B and both, `show` prints the last run. It runs the project's own code with no sandbox, so only the developer starts a run. It pays for nothing.
=======
- `npm run wire -- who|claims|claim|release|say|hear|ask|asks|answer|log|state|mcp|print|status|install|uninstall|pair ...`: the bus sessions of both vendors join (`wire/README.md`). `claim <thing>... --for <minutes> [--in <dir>]` takes folders, files or shared things, all or none; `say <to> <text> [--re <id>] [--done|--refused] [--blocking] [--file <path>]...` sends or answers; `hear [--again|--sent]` shows what waits, what was heard or what you sent; `release --force` releases another hand's claim, on the developer's word only. `mcp` is the MCP server; a client starts it as `node wire/src/main.ts mcp`, since npm writes on standard output. `print` and `status` say what registering the server with Claude Code and Codex would do and whether it is done; `install` and `uninstall` do and undo it, and are the developer's own, in a terminal. `pair` makes the key a browser is paired with for the inbox page; it is the developer's own, in a terminal, never a session's. `state --page` and `answer --page` are what the inbox server runs. It pays for nothing.
>>>>>>> origin/main
- `npm run hooks -- status | print | install | uninstall`.

## Rules

- **Do not install hooks or touch `~/.claude` or `~/.codex` without the developer's yes, and `wire install` and `wire uninstall` are run by the developer in a terminal, never by a session.** `--file` points the hooks script at a throwaway settings file for testing; `--claude-settings` and `--codex-config` do the same for the wire's `print` and `status`.
- **The address the engine posts to answers an empty 200, always, and carries a run id only.** The inbox reads a run from the run's own folder; nothing from a post is journaled or joined to a path.
- **The hook address answers an empty 200, always.** It must never return a decision, block, or delay. A hook that misbehaves stalls every session on the machine.
- **State comes from the vendor's own events, not from output text.** Text is used only to pick which line to show.
- **The reducer is pure.** Same journal, same state. When its rules change, bump `REDUCER_VERSION` and add a test. Shapes it relies on must come from a real capture (`scripts/probes/`) or the docs, and the test that relies on it says which.
- **The conductor may import `records/`; it never imports `engine/` or `server/`.** It starts `gh` as a process and, from slice 1b, the engine; nothing else.
- **The wire may import `records/`; it never imports `engine/` or `server/`.**
- **The server starts the wire as a process and never imports it** (`server/src/wire.ts`; `server/test/boundary.test.ts`).
- **The wire's MCP server answers every call at once and never stalls a session.** A failure is an error result, never a throw, and nothing but protocol lines goes to standard output.
- **Compare only ever reads the worktree it compares.** Its one command on that repository is `git ls-files`, and a data folder inside the worktree or its git folders is refused. `compare/src` imports only Node's own modules and itself.
- **Records are append only.** Nothing in `data/records.db` is updated or deleted; a writer names the version it writes over, and two writers on one version both land.
- **The desktop app's records are read only and optional.** Every use must degrade to "nothing known".
- **The server takes no dependencies, and neither does the engine.** Node 24 runs the TypeScript directly, so only erasable syntax: no enums, no parameter properties, imports end in `.ts`. Neither imports the other; a test may.
- **The look is fixed:** Birch Design Lab's palette and typefaces, hairlines, no glass, no glow, no gradients. Tokens live at the top of `web/src/styles.css`.
- **No em dashes** in anything a person reads: interface copy, README, comments.
- Probes and one-off scripts go under `scripts/` and are committed. Their raw output goes under `sandbox/`.
- Say what was run and what was not, in the pull request and on its issue.
