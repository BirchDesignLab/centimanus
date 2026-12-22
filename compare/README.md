[Centimanus](../README.md) / [Reference](../docs/README.md)

# Compare

Two agents and you edit one folder, and nothing is committed yet. A check fails. Compare builds the versions nobody saved (neither change, A alone, B alone, both), runs one check on each and shows whether the failure needs both.

[Commands](#commands) · [A recipe](#a-recipe) · [Outcomes](#outcomes) · [What it does](#what-it-does) · [Proofs](#proofs) · [Limits](#limits)

Compare only ever reads the worktree it compares. It pays for nothing and starts no vendor. Sessions stay free to work: nothing is paused or locked.

## Commands

```
npm run compare -- pin  --root <dir> [--recipe <file>]
npm run compare -- now  --root <dir>
npm run compare -- run  --root <dir> --a <units> --b <units> --recipe <file> [--twice]
npm run compare -- show --root <dir>
```

`pin` is the start: capture now. `now` is the finish: capture again and list the units changed since the start, each with a number. `run` takes those numbers, comma separated, as A and B, and prints the four rows. `show` prints the last run again, says where its traces are and whether the worktree has moved on since. A relative `--recipe` is read from `--root`. Exit 0 whatever the cells came to; 2 when refused, with the reason.

Units in neither A nor B are held: they are in every cell, so "both" with everything else is the finish exactly. The table says how many are held.

To see it on this repository's own source, run `node scripts/probes/compare-inbox-permission.mjs`. It works in a throwaway copy of what is committed.

## A recipe

A JSON file in the repository being compared. Only you start a run.

```json
{
  "capture": { "exclude": ["logs/"] },
  "build": ["node", "scripts/build.mjs"],
  "check": ["node", "scripts/check.mjs"],
  "timeoutMs": 60000,
  "env": ["MY_SETTING"]
}
```

Only `check` is needed. `capture.exclude` adds ignore patterns to the worktree's own; pin with the same recipe (`pin --recipe`) when it has any. A command is a program and its arguments, started with no shell in the cell's folder. `node` means the Node compare runs on. `env` names the variables a cell is given; it gets no others, except those Windows adds to every process and `GIT_CEILING_DIRECTORIES`.

A check exits 0 for pass and 1 for fail. Any other exit is not a failure of the code. Node exits 1 on an uncaught error, so a check must catch what it cannot decide and exit with something else, as [the one here](recipes/inbox-permission.check.mjs) does. Standard output may carry one JSON object, the trace: it is kept, and its `summary` is shown in the table.

## Outcomes

| outcome | means |
| --- | --- |
| pass | the check exited 0 |
| fail | the check exited 1: the only failed check |
| does not build | the recipe's build exited with anything but 0 |
| timed out | the build or the check outlasted `timeoutMs` |
| crashed | the check exited with another number or was ended, or a command could not start |
| differs between runs | under `--twice`, two runs of one cell came to different outcomes |
| cannot be built | these units cannot be laid on the start without the others; not run |
| not available | a manifest or lockfile changed in this cell, and no cell has other installed packages; not run |

## What it does

- **Store.** A private bare git repository per worktree, under `<data>/compare/<key>/`, where `<data>` is `CENTIMANUS_DATA`, else `data/` in the main checkout. Every git command names the store as its git folder. A data folder inside the compared worktree is refused.
- **Capture.** Every file the worktree's ignore rules let through, and every file it tracks, as the bytes on disk. Line endings are not converted, whatever `.gitattributes` says. A repository inside the worktree and a link are left out, and said. A tree with filter attributes (LFS) is refused. The worktree is looked at twice and the two must match; after three tries it is "files still changing" and nothing is kept.
- **Units.** One per zero-context hunk. An added, deleted, binary or empty file, or a mode change, is one unit whole.
- **A cell.** The chosen units laid on the start in a scratch index, giving a tree. It is checked out into a fresh folder outside the worktree, built and checked, and the folder removed. Output and traces stay under `runs/`.
- **All units give the finish.** If they do not, the run stops and no version is trusted.

## Proofs

The tests are in `compare/test/`, one or more for each rule: nothing in the worktree or its repository changes, byte for byte; a capture is the working bytes; a save between the two looks gives another try; "B alone" holds B's edit and not A's; each outcome is told apart; a save made while cells run survives and the table still names its own finish; `compare/src` imports only Node's modules and itself.

## Limits

- It proves things about code, on one check, with everything else held as it was. It says nothing about what an agent would have written without the other.
- A capture is what was on disk and still for a moment. It can be a half-made change.
- This first step runs only code that needs no installed packages and no build of them. A cell's folder has none. When the data folder is inside another checkout, Node can still find that checkout's `node_modules` above a cell.
- Running a cell runs the project's own code as you, with no sandbox. Recipes are yours.
- A program a check starts and leaves behind is not ended.
- Units are the differ's hunks: two edits on neighbouring lines are one unit, and two changes to one line cannot be told apart.
- The repository's `.git/info/exclude` and your own global ignore file apply. A `core.excludesFile` set in the repository's own config does not.
- Two commands at once on one worktree are not supported.
- Windows file names and modes: the executable bit is not captured there.

Needs Node 24 and git. No dependencies.
