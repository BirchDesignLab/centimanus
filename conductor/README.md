[Centimanus](../README.md) / [Reference](../docs/README.md)

# Conductor

A green run, a merged PR and a human decision mean different things. The conductor reads the evidence for each step of a build and prints the commands that can start next. A fact it cannot read stays unknown. It never starts an engine run.

[Rehearse a release](../docs/programs.md) · [Commands](#commands) · [Program format](#the-model) · [Proofs](#guarantees)

## At a glance

| what | where |
| --- | --- |
| The command line | `npm run conduct -- <command>` |
| The program | JSON, kept in the records as kind `program` (see `records/`) |
| The developer's words | records of kind `ruling` and `done` |
| Pull requests | one `gh pr list` call, the only process it starts |
| Runs | the engine's registrations and journals under the data folder, read only |
| The code | `conductor/src/` |
| The tests | `conductor/test/` |

The conductor may import `records/`. It never imports `engine/` or `server/`; the few engine rules it needs are copied, each marked where it is copied from.

## Commands

`put`, `status`, `dry`, `done` and `rule` read and write the records file (`--db <file>`, else the machine's). A program is found by its name; `--project <p>` says which when two projects keep one of that name. `done` and `rule` take `--who <text>`.

```
npm run conduct -- check <file>
```
Checks a program file. Prints every problem and exits 2, or prints the order of the steps and the longest chain.

```
npm run conduct -- put <file>
```
Checks, then writes the program to the records over its current version. The project is the repository the program's `repo` is in.

```
npm run conduct -- status <name> [--project <p>]
```
Prints each step's state and why, what waits on the developer (with the command to answer it), and what may start now (with the exact engine command, and the worktree to make first if it is missing).

```
npm run conduct -- dry <name> [--project <p>]
```
Forecasts what is left: calls, minutes, five-hour window points per vendor, sittings for the developer and the earliest finish. Every figure is printed with its source. It is rough and says so.

```
npm run conduct -- done <name> <step> [--text <note>]
```
The developer says a `you` step is done. A wave or session step is refused: it is done when its pull request merges.

```
npm run conduct -- rule <name> <ruling> --text <words>
```
The developer makes a ruling, which unlocks every step that needs `ruled:<ruling>`. Ruling again writes over the first.

Exit codes are the records': 0 done, 2 refused or wrong usage, 3 a write landed and the record is now split.

## The model

A program is a JSON object. Unknown keys are refused. Every problem is reported at once, not the first.

```json
{
  "version": 1,
  "name": "docs-site",
  "repo": ".",
  "base": "main",
  "plan": "example-plan.md",
  "atOnce": 2,
  "steps": [
    { "id": "A", "kind": "wave", "tasks": "1,2", "branch": "docs-a", "cap": 6, "then": "pr" },
    { "id": "B", "kind": "wave", "tasks": "3", "branch": "docs-b", "cap": 4, "needs": ["merged:A"] },
    { "id": "rule-theme", "kind": "you", "what": "pick the theme" },
    { "id": "C", "kind": "session", "branch": "docs-c", "brief": "briefs/c.md", "on": "claude", "cap": 2, "web": true, "timeoutMin": 90, "needs": ["merged:B", "done:rule-theme", "ruled:layout"] }
  ]
}
```

Top level: `version` (1), `name`, `repo`, `base` are required. `plan` is optional. `atOnce` is how many steps may run at once, one when absent.

Steps:

| kind | what it is | done when | fields |
| --- | --- | --- | --- |
| `wave` | tasks of a plan run by `engine wave` | its branch has a pull request merged into `base` | `tasks`, `branch`, `cap` required; `needs`, `what` and the wave's engine options optional |
| `session` | one brief run by `engine brief` | same | `branch` required; `brief`, `on`, `cap`, `needs`, `what` and the session's engine options optional |
| `you` | work only the developer does | the developer ran `conduct done` | `needs`, `what` only; no branch |

Engine options: a step names the engine's own options as fields, and `status` prints them in the command, in this order. A flag set `false` is left out.

| field | prints as | steps | value |
| --- | --- | --- | --- |
| `builds` | `--builds` | wave | a non-empty string |
| `commit` | `--commit` | wave | a non-empty string |
| `model` | `--model` | session | a non-empty string |
| `effort` | `--effort` | session | a non-empty string |
| `readOnly` | `--read-only` | session | true or false |
| `web` | `--web` | session | true or false |
| `name` | `--name` | wave, session | a non-empty string |
| `fallback` | `--fallback` | wave, session | true or false |
| `wait` | `--wait` | wave, session | true or false |
| `timeoutMin` | `--timeout-min` | wave, session | minutes above 0 |
| `then` | `--then` | wave, session | `push` or `pr` |

The names say what an option does, never which vendor: `on` alone names the vendor, and the engine maps each option to that vendor's seat. `check` holds each value to its shape only. Which options go together (`then` with `readOnly`, say) is the engine's to rule when the command runs, so that rule lives in one place. The table is `ENGINE_OPTIONS` in `src/program.ts`; a new engine option is one row there.

A need is `merged:<step>` (a wave or session step with a merged pull request), `done:<step>` (any step) or `ruled:<name>` (a ruling record, not a step). A step id and a branch are each used once. Needs may not form a circle.

States:

| state | meaning |
| --- | --- |
| `done` | a pull request merged into `base`, or the developer said a `you` step done |
| `running` | the newest run is live |
| `in review` | a pull request into `base` is open |
| `stopped` | the newest run ended without finishing, or died; it may ask questions |
| `ready` | every need holds and nothing has started it (owned by the conductor, or by the developer for a `you` step) |
| `waits` | a need does not hold, or a finished run has no pull request yet; each blocker is named |
| `not known` | a fact it leans on could not be read |

For a wave or session step the first rule that applies wins: pull request list not known, then a merge into `base` (done whatever the runs say), then a list cut at its limit when the branch was not asked for by name (whatever the list holds for it), then the newest run not known, then a live run (running), then an open pull request (in review), then a run that did not finish (stopped), then the needs. A run that ended at `precondition` never began and is ignored.

Facts it reads, each of which may be not known:

| fact | from |
| --- | --- |
| pull requests | `gh pr list --state all --limit 300`, and when the list is cut at the limit one `--head <branch>` call per step branch that shows no merge into `base` in it |
| rulings | records of kind `ruling` in the project |
| dones | records of kind `done`, named `<program>/<step>` |
| runs | `engine-runs/*.json` registrations whose repo is the step's folder, each run's `journal.jsonl` and `result.json` (from the copy the engine keeps under `engine-runs/<run id>/` once the run folder is gone), and whether its owner process is alive |

A step's folder is a worktree beside the repository, named `<repo folder>-<branch>` with `/` in the branch written as `-`.

```mermaid
flowchart TD
  P["program (records, kind program)"] --> S
  GH["gh pr list"] --> F["facts"]
  R["rulings and dones (records)"] --> F
  E["engine run folders"] --> F
  F --> S["state per step, derived each time"]
  S --> Q["waiting on you: merge, answer, open a pull request, you step, ruling"]
  S --> M["may start: ready steps up to atOnce less running"]
  S --> D["dry: forecast with costs table"]
  M --> C["prints the engine command; starts nothing"]
```

A step that is not known only through a need does not hold a slot. A step not known through its own pull requests or runs may be running, so it does.

## Guarantees

- A fact that cannot be read is not known, never done and never not done, and a step that leans on it is not known. Proved in `conductor/test/state.test.ts`.
- The state is pure: the same program and facts give the same states, and the inputs are not changed. Proved in `conductor/test/state.test.ts`.
- A merged pull request into `base` makes a step done whatever the runs say; one merged elsewhere, or closed, does not. Proved in `conductor/test/state.test.ts`.
- A pull request list cut at its limit never makes a step look ready or in review when another pull request of its branch may be cut away; a targeted call per branch settles it, and a failed call leaves only that step not known. Proved in `conductor/test/state.test.ts`, `conductor/test/facts.test.ts` and `conductor/test/main.test.ts`.
- Nothing starts when the pull request list is not known, and no more than `atOnce` start. Proved in `conductor/test/state.test.ts`.
- A program that fails its check is refused with every problem, as a value and never a throw: bad JSON, unknown keys, wrong types, wrong fields for a kind, duplicate ids or branches, bad task names, needs on missing steps, and cycles (exactly the steps in the circle are named). Proved in `conductor/test/program.test.ts`.
- Reading runs writes nothing, and a run that cannot be read is never taken for no run. Proved in `conductor/test/runs.test.ts`.
- `gh` is the only process started, and by `facts.ts` alone; the conductor imports `records/` and never `engine/` or `server/`. Proved in `conductor/test/main.test.ts`.
- `status` prints the engine command with only the flags the step names, a plan path resolved against the repo, and a continue command that matches what the engine accepts. Proved in `conductor/test/main.test.ts`.
- Every forecast figure carries its source, and a costs table with a figure that has none is refused. Proved in `conductor/test/forecast.test.ts`.
- `done` and `rule` write through the records' own `put`, so who, when and where are kept; saying done twice writes once. Proved in `conductor/test/main.test.ts`.

## Execution boundary

The conductor records programs, completions and rulings through records. It reads GitHub and the run folders to calculate status. A person or authorized session chooses whether to execute a printed command. Forecasts are estimates, and automatic launch and a program view in the inbox remain [future work](../docs/roadmap.md).

## Code map

| file | what it does |
| --- | --- |
| `conductor/src/main.ts` | The command line, the text of `status` and `dry`, the engine commands printed for a step, and the writes of a program, a done and a ruling (through the records). |
| `conductor/src/program.ts` | Reads and checks a program as text; puts steps in an order that respects needs and finds the longest chain. Pure. |
| `conductor/src/state.ts` | The reducer: each step's state, the queue of what waits on the developer, and which steps may start. Pure. |
| `conductor/src/facts.ts` | Reads pull requests through `gh`, and rulings and dones from the records. Read only. |
| `conductor/src/runs.ts` | Reads the engine's registrations and journals for one folder, and whether a run's owner is alive. Read only. |
| `conductor/src/known.ts` | The `Known<T>` value: a fact, or why it is not known. |
| `conductor/src/forecast.ts` | The forecast: calls, minutes, window points, sittings, earliest finish. Pure. |
| `conductor/src/costs.ts` | The costs table, each figure with its source, and the check that refuses one without. |
