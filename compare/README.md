[Centimanus](../README.md) / [Reference](../docs/README.md)

# Compare

Two agents and you edit one folder, and nothing is committed yet. A check fails. Compare builds the versions nobody saved (neither change, A alone, B alone, both), runs one check on each and shows whether the failure needs both.

[Commands](#commands) · [A recipe](#a-recipe) · [Outcomes](#outcomes) · [What it does](#what-it-does) · [Proofs](#proofs) · [Limits](#limits)

Compare only ever reads the worktree it compares. It pays for nothing and starts no vendor. Sessions stay free to work: nothing in the worktree is paused or locked.

## Commands

```
npm run compare -- pin  --root <dir> [--recipe <file>]
npm run compare -- now  --root <dir>
npm run compare -- run  --root <dir> --a <units> --b <units> --recipe <file> [--twice]
npm run compare -- show --root <dir>
```

`pin` is the start: capture now. `now` is the finish: capture again and list the units changed since the start, each with a number and a name of six characters. `run` takes numbers or names, comma separated, as A and B, and prints the four rows. A number belongs to one `now`: after another save the next `now` may give it to another unit. A name is made of the start, the finish and the unit itself, so one the last `now` did not list is refused. `show` prints the last run again, says where its traces are and whether the worktree has moved on since. A relative `--recipe` is read from `--root`. Exit 0 whatever the cells came to; 2 when refused, with the reason.

Units in neither A nor B are held: they are in every cell, so "both" with everything else is the finish exactly. The table says how many are held. When a unit of one side lies between two of the other side in one file, the table warns that this side alone may run somewhere it was not written for: a line changed inside a function that the other side put around it runs, alone, outside any function.

To see it on this repository's own source, run `node scripts/probes/compare-inbox-permission.mjs`. It works in a throwaway copy of what is committed.

## A recipe

A JSON file in the repository being compared. Only you start a run.

```json
{
  "capture": { "exclude": ["logs/"] },
  "build": ["node", "scripts/build.mjs"],
  "check": ["node", "scripts/check.mjs"],
  "pinned": ["scripts/check.mjs"],
  "timeoutMs": 60000,
  "env": ["MY_SETTING"]
}
```

Only `check` is needed. `capture.exclude` adds ignore patterns to the worktree's own, and only leaves files out: a pattern starting with `!` is refused; pin with the same recipe (`pin --recipe`) when it has any. `pinned` names the check's own files, or folders of them, from the top of the tree. The check must be the same in every cell, so a unit that touches a pinned file is refused in A and in B. In neither it is held: every cell has it. The recipe itself is always pinned when it is in the tree. Only what is named is pinned, so name what the check imports from the tree for its own use. The run keeps the SHA-256 of the recipe as it was read and of each pinned file as the cells have it, and the table prints them shortened; a pinned path that names nothing is said to be in no cell.

A command is a program and its arguments, started with no shell in the cell's folder. `node` means the Node compare runs on. `env` names the variables a cell is given; it gets no others, except those Windows adds to every process and `GIT_CEILING_DIRECTORIES`.

A check says its verdict. The last line of its standard output is one JSON object with `"verdict": "pass"` or `"verdict": "fail"`, and the exit code agrees: 0 for pass, 1 for fail. An exit code alone is not a verdict, since Node exits 1 on an error nobody caught. Set `process.exitCode` and let the process end. That object is the trace: it is kept, and its `summary` is shown in the table. [The check here](recipes/inbox-permission.check.mjs) allows two states and no others, and holds an anchor at each end, so two readings that are equally wrong do not pass.

## Outcomes

| outcome | means |
| --- | --- |
| pass | the check exited 0 and said pass |
| fail | the check exited 1 and said fail: the only failed check |
| does not build | the recipe's build exited with anything but 0 |
| timed out | the build or the check outlasted `timeoutMs` |
| crashed | the check gave no verdict, its exit code and verdict disagree, it exited with another number or was ended, or a command could not start |
| differs between runs | under `--twice`, the two attempts at one cell came to different outcomes, or gave different summaries. Both outputs are kept |
| cannot be built | these units cannot be laid on the start without the others: a file would stand where a folder must, or two names would differ only by letter case; not run |
| not available | a manifest or lockfile changed in this cell, and no cell has other installed packages; not run |

## What it does

- **Store.** A private bare git repository per worktree, under `<data>/compare/<key>/`, where `<data>` is `CENTIMANUS_DATA`, else `data/` in the main checkout. Every git command names the store as its git folder but one: `git ls-files` in the worktree, to learn what it tracks, which only reads. No hook of yours runs. A data folder inside the compared worktree, or inside its repository's git folder, is refused.
- **Capture.** Everything the worktree's repository tracks that is on disk, even when an ignore rule now names it, and everything untracked that the ignore rules let through. The bytes are the bytes on disk: nothing in any `.gitattributes` converts them, and no filter runs. Paths are spelled as the folders spell them; two that differ only by letter case are refused. Left out, and said each time: a repository inside the worktree, a link, a folder that cannot be listed, a file that cannot be looked at (with the error), a file git may not open (with git's reason; a file another program holds shut is one, and if it is let go between the two looks, the next try takes it), and a file whose name git will not take (`nul`, `aux.ts`). Anything else git fails to read ends the capture with git's words. A capture that would hold nothing where there are files is refused. Every look reads every file: size and time never decide that one is unchanged. A capture is two looks that match; after three tries it is "files still changing" and nothing is kept.
- **Lock.** One command at a time on a worktree. A second is refused and names the first: its command, process and start. A lock whose process is gone is taken over, and that is said. It lies in the data folder, and no session in the worktree meets it.
- **Units.** One per zero-context hunk. An added, deleted or binary file is one unit whole, and so is a file whose mode changed, mode and content. One file deleted and one added with the same content are one unit, "moved". Empty files never are, and with more than one of either each is a unit of its own.
- **A cell.** A changed file is the start's lines with each chosen unit's lines replaced by the finish's. The files are placed in a scratch index, giving a tree. It is checked out into a new folder for each attempt, `cells/<run id>/<cell>-<attempt>/`, built and checked, and the folder removed. Output and traces stay under `runs/`. Trouble that is no outcome, such as a full disk, stops the run with its reason, and the cells before it are kept.
- **All units give the finish.** For each file, every unit of it gives the finish's bytes and none of them the start's, or the run stops. So does a run whose units all together do not give the finish tree.

## Proofs

The tests are in `compare/test/`, one or more for each rule: nothing in the worktree or its repository changes, byte for byte; a capture is the working bytes; a save between the two looks gives another try, one of the same length and time included; "B alone" holds B's edit and not A's; every choice of units gives the expected bytes, with lines inserted, deleted, repeated or lacking a last newline; each outcome is told apart; a save made while cells run survives and the table still names its own finish; `compare/src` imports only Node's modules and itself.

## Limits

- It proves things about code, on one check, with everything else held as it was. It says nothing about what an agent would have written without the other.
- A capture is what was on disk and still for a moment. It can be a half-made change.
- This first step runs only code that needs no installed packages and no build of them. A cell's folder has none. When the data folder is inside another checkout, Node can still find that checkout's `node_modules` above a cell.
- Running a cell runs the project's own code as you, with no sandbox. Recipes are yours.
- A program a check starts and leaves behind is not ended. If it holds the cell's folder, the folder stays and its row names it.
- 4 MB of a check's standard output and 4 MB of its standard error are kept, the end of each, and a row says when more was cut. A verdict line longer than that is lost.
- Units are the differ's hunks: two edits on neighbouring lines are one unit, and two changes to one line cannot be told apart.
- The repository's `.git/info/exclude` and your own global ignore file apply. A `core.excludesFile` set in the repository's own config does not.
- No line of a file over 1 MB that came, went or moved is shown beside its unit. A changed file over 64 MB is one unit whole, "too large to split".
- The data folder keeps every store and run, and the scratch folder of a command that was killed. They hold copies of the worktree's files, untracked ones included. Nothing removes them but you.
- With a split index in the compared repository, listing what it tracks sets the time of one file in its git folder, `sharedindex.*`. No byte changes. A partial clone that lacks a folder's listing is never fetched into. Where git then cannot list what it tracks, the command is refused with git's words. Where git lists the rest, compare says nothing of it, and a tracked file in that folder is in the capture only if the ignore rules let it through.
- On Windows the disk has no executable bit, so a capture there holds every file as not executable.

Needs Node 24 and git. No dependencies.
