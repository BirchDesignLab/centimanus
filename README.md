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

## The engine

```
npm run engine -- seats <script> --cap <n>     # who runs each seat, on which model; pays nothing
npm run engine -- run <script> --cap <n> [--args <file>] [--seats <file>] [--fallback]
npm run engine -- wave --plan <plan.md> --task <n,m> --repo <dir> --cap <n> [--then push|pr]   # one command: kit installed, args built, wave run, failed calls tried again
npm run engine -- continue <run id> [--answer "<text>"]   # go on from a run that stopped; what it already did is not paid for again
npm run engine -- room   # where each vendor's usage windows stand, and whether one more call may start
npm run engine -- clear <run id> [--release]   # what a dead run left
```

A run is paid: every seat starts a vendor's CLI on this machine's login. It wants a clean tree, holds the checkout until it ends, and stops before its first paid call if anything is wrong.

## Develop

```
npm test           # server and engine
npm run typecheck
npm run mutants    # after any change to server/src/reduce.ts
```

The server and the engine take no dependencies. See [CONTRIBUTING.md](CONTRIBUTING.md); work is tracked in issues.

## Safety

Listens on `127.0.0.1` only. The hook address carries a random token. Everything it records stays in `data/` on this machine.
