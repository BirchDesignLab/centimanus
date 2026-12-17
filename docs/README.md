# The docs

| Read | For |
|---|---|
| [The README](../README.md) | What this is, and how to run it in two minutes |
| [Architecture](architecture.md) | The parts, the lines between them, and how a moment flows through |
| [How it is built](engineering.md) | The gate, mutation testing, sensitive paths, and why paid work is always asked for |
| [Where it is going](roadmap.md) | What is built, what is building, what is planned, what is open |
| [Words used here](glossary.md) | Session, seat, run, stop, room: one sense each |
| [Contributing](../CONTRIBUTING.md) | How a change lands |

## Each part

| Part | README |
|---|---|
| The server: hooks, journal, reducer, API | [server/README.md](../server/README.md) |
| The interface | [web/README.md](../web/README.md) |
| The engine: runs over the vendors' CLIs | [engine/README.md](../engine/README.md) |
| The records: one append-only store | [records/README.md](../records/README.md) |
| The conductor: what may start next | [conductor/README.md](../conductor/README.md) |
| The probes: captures behind every shape | [scripts/probes/README.md](../scripts/probes/README.md) |

<!-- TODO: guides once the pieces are in real use:
  - A first day: install the hooks, watch four sessions, answer a stop.
  - Run a brief on Codex, then check it with Claude.
  - Write a program for a build and let the conductor read it.
  - Raise a window limit for one run, and why you might.
-->
