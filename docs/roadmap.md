# Where it is going

The aim: one tool that sits over every agent CLI the developer uses (Claude Code, Codex, local open models, APIs), runs work on whichever has room, has one vendor check another's work, and shows the whole of it on one page that opens on what needs a person and has every detail one click away.

The hard part is not running big builds. It is keeping track of them. Everything below is judged by whether it takes load off the person, not by size.

Status: **Built** is on `main` and tested. **Building** has a plan and work in flight. **Planned** is agreed, not started. **Open** is not decided.

## The inbox

| | Piece | Status |
|---|---|---|
| | Claude Code sessions from their own hooks | Built |
| | Codex lanes from Codex's own rollout files | Built |
| | Engine runs as rows, with their stops and the command that answers each | Built |
| | Cost and tokens per session | Built |
| | The trail: every event, filtered and paged | Built |
| | "Since you looked": what changed while the developer was away | Building |
| | A live picture of a workflow's agents | Planned |
| | The room on the page: each vendor's sign-in and the step it needs, its windows, and its limits and reserves, changed from a phone (#49; the page shows the fix and starts no login) | Built |
| | Act from the page: answers to stops, from a phone | Planned |
| | Alerts | Open |
| | Interactive Codex sessions | Open |

## The engine

| | Piece | Status |
|---|---|---|
| | Workflow scripts over Claude Code and Codex | Built |
| | A free-form brief on either vendor | Built |
| | A cap, reserve-before-start, and window limits as a setting | Built |
| | `continue`: go on from a stop without paying twice | Built |
| | A wave of a plan's tasks in one command | Built |
| | Check every sign-in before the first paid call | Built |
| | Run folders kept out of git by the engine itself | Built |
| | One data folder for every engine on the machine, worktrees included | Built |
| | The per-call reserve as a setting, like the limits | Built |
| | Hold queued work until a window resets, then wake it | Planned |
| | Nested waves | Planned |
| | One vendor builds, the other checks, blind | Planned |
| | Messages between any two sessions, whatever the vendor | Planned |
| | Local open models as seats | Open |

## The records and the conductor

| | Piece | Status |
|---|---|---|
| | One append-only store for plans, rulings, handoffs, findings | Built |
| | A build's program read against GitHub, runs and rulings | Built |
| | A forecast of what is left, every figure with its source | Built |
| | The conductor starts the steps that may start (slice 1b) | Planned |
| | The program as a view on the page | Planned |
| | A board, as one small view among others | Open |

## The rest

| | Piece | Status |
|---|---|---|
| | A name | Open |
| | Public, for others to run | Open |
| | A license | Open |

<!-- TODO: one line per landed piece with its pull request, newest first, once the list is long enough to need it. -->
