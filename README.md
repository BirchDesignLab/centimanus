<p align="center">
  <img src="docs/img/banner.svg" alt="One screen for what needs you. Six agent lanes on hairlines; one has stopped on a question and its thread is pulled to now." width="100%">
</p>

# onetool

**One screen for what needs you, across every agent session you have running.** It sits over the command-line agents you already use (Claude Code and Codex today), watches them through their own events, runs work on whichever has room, and never spends a cent you did not ask it to.

*The name is a placeholder.*

---

## Why

Running six agents at once is easy now. Keeping track of them is not. Which one stopped on a question twenty minutes ago? Which finished and is waiting for a look? Which is burning through the weekly window? Is the Codex lane you started by hand still alive?

The builds are not the hard part. The mental load of watching them is. This tool takes that load:

- **It watches, from the source.** State comes from the vendors' own hook events and session files, never guessed from output text.
- **It runs, on any vendor.** "Run this in Codex" works the same as "run this in Claude": same journal, same cap, same row on the page.
- **It asks before it pays.** Every paid call is capped, reserved before it starts, and held while a usage window is fuller than you allow.
- **It never gets in the way.** The hook address answers an empty 200 at once. If the tool is down, your sessions carry on as if it were never there.

## What is here

| Part | What it does | Status |
|---|---|---|
| [**The inbox**](server/README.md) | Every Claude Code session and Codex lane on one page, grouped by what it needs from you: a question, a look, or nothing yet | Built |
| [**The engine**](engine/README.md) | Runs a workflow script or a free-form brief over Claude Code or Codex, with a cap, a window check, a journal, and `continue` | Built |
| [**The records**](records/README.md) | One append-only store for what people and agents write: plans, rulings, handoffs, findings | Built |
| [**The conductor**](conductor/README.md) | Reads a build's program against GitHub, runs and rulings, and prints exactly what may start next | Built, read only |
| **The rest of the page** | A live picture of a workflow's agents, the program as a view, acting from a phone | [Planned](docs/roadmap.md) |

## How it fits together

```mermaid
flowchart LR
  CC[Claude Code] -- hooks --> SV[server<br/>journal + reducer]
  CX[Codex] -- rollout files --> SV
  EN[engine] -- starts --> CC & CX
  EN -- run id --> SV
  SV --> WB[the page]
  CD[conductor] --> RC[(records)]
  CD -- gh --> GH[(GitHub)]
  CD -. reads runs .-> EN
```

Four parts, one machine, no cloud, no runtime dependencies. The lines between them are hard: the server and the engine never import each other, the conductor never imports either, and the records are never updated in place. [Architecture](docs/architecture.md) has the why.

## Run it

Needs Node 24.

```powershell
npm install
npm run build
npm run demo
```

`npm run demo` serves a made-up afternoon on http://127.0.0.1:7718/, so you can see the page with nothing connected. The real inbox is `npm start`, on http://127.0.0.1:7717/.

<!-- SCREENSHOT: docs/img/inbox.png (the demo, night face) -->

### Connect Claude Code

```powershell
npm run hooks -- install
```

That adds one http hook per event to `~/.claude/settings.json`; `status` and `uninstall` do what they say. The hooks post to `127.0.0.1` only, carry a random token, and get an empty 200 back, so they can never allow, refuse or hold anything.

### Connect Codex

Nothing to install. A `codex exec` started by hand is read from the rollout files Codex writes under `~/.codex/sessions` (or `CODEX_HOME`): read only, today and the two days before, every 15 seconds. It shows under its repository, marked Codex. `ONETOOL_CODEX_DIR=` (empty) turns this off. Interactive Codex sessions and a lane's subagents are not shown yet.

## Run work

A run is **paid**: every seat starts a vendor's CLI on this machine's login. It wants a clean tree, holds the checkout until it ends, and stops before its first paid call if anything is wrong.

```powershell
npm run engine -- brief brief.md --on codex --repo C:\git\app --cap 2
```

```powershell
npm run engine -- room
```

`brief` runs one free-form task on either vendor. `room` shows where each vendor's five-hour and weekly windows stand, the limit on each and where it came from, and pays for nothing. Every command, flag and guarantee: [engine/README.md](engine/README.md).

## Built to be checked

This tool spends money and sits in the path of every session on the machine, so it is built to be checked, not trusted.

| | |
|---|---|
| **990 tests**, green on Windows CI | Server, engine, records, conductor and the CI scripts themselves |
| **124 mutants** on the reducer | Each breaks one rule; each must fail a test, or carry a written reason it cannot |
| **Sensitive paths** | Money, where runs write, the hook address: a change there must change a proof test too |
| **Zero runtime dependencies** | Node 24 runs the TypeScript directly; nothing to audit but this repository |
| **Shapes from captures** | Every vendor event the reducer relies on was captured by a committed [probe](scripts/probes/README.md) |
| **Loopback only** | Listens on `127.0.0.1`; everything it records stays in `data/` on this machine |

The gate, the mutants and the rules in full: [How it is built](docs/engineering.md).

## Develop

```powershell
npm test
```

```powershell
npm run ci
```

`npm run ci` runs every check CI runs, in the same order, and stops at the first failure. After any change to `server/src/reduce.ts`, run `npm run mutants`. Every change lands by pull request: [CONTRIBUTING.md](CONTRIBUTING.md).

## Docs

| | |
|---|---|
| [Architecture](docs/architecture.md) | The parts, the lines between them, how a moment flows |
| [How it is built](docs/engineering.md) | The gate, mutation testing, sensitive paths, paid work |
| [Where it is going](docs/roadmap.md) | Built, building, planned, open |
| [Words used here](docs/glossary.md) | One sense each |
| Each part | [server](server/README.md) · [web](web/README.md) · [engine](engine/README.md) · [records](records/README.md) · [conductor](conductor/README.md) |

## License

<!-- TODO: not chosen yet. Until one is, all rights are reserved. -->
Not chosen yet.
