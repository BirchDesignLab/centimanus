[Centimanus](../README.md) / [Reference](../docs/README.md)

# Compare

Two agents and you edit one folder, and nothing is committed yet. A check fails. Compare builds the versions nobody saved (neither change, A alone, B alone, both), runs one check on each and shows whether the failure needs both.

[Commands](#commands) · [A recipe](#a-recipe) · [Outcomes](#outcomes) · [What it does](#what-it-does) · [Proofs](#proofs) · [Limits](#limits)

Compare only ever reads the worktree it compares. It pays for nothing and starts no vendor. Sessions stay free to work: nothing in the worktree is paused or locked.

## Commands

```
npm run compare -- pin  --root <dir> [--recipe <file>]
npm run compare -- now  --root <dir> [--flat]
npm run compare -- chain --root <dir>
npm run compare -- run  --root <dir> --a <units> --b <units> --recipe <file>
                        [--hold <units> | --off <units>] [--on-top] [--twice]
npm run compare -- show --root <dir>
```

`pin` is the start: capture now. `now` is the finish: capture again and list the units since the start, capture by capture, each with a number, a name of six characters and the units it requires. Run `now` whenever you like between edits: each one that finds a change adds a capture to the chain, and a finer chain tells more changes apart. `now --flat` takes the same capture and lists the start against the finish as one diff, whatever lay between: to read, with no number or name, since `run` takes the units of the chain. When the chain has one edge the two are the same, and it prints what `now` does. `chain` lists the captures since the start, with their times, units and files, and takes none. It names the last one `run` takes, and warns of any later one: a `now` can keep a capture and then fail to list its units.

`run` takes numbers or names, comma separated and quoted (`"#1,c4b12d"`), as A and B, and prints a row for each version. A number is written `#12`; a bare `12` is read as one too, but six digits alone are a name, since a name can be six digits. A name is made of the two captures the unit lies between and the unit itself, so it holds until you pin again; one that is not in the chain is refused. It can repeat: a change made, undone and made again gives two units of one name, and that name is refused. The number always works. `show` prints the last run again, says where its traces are and whether the worktree has moved on since. A relative `--recipe` is read from `--root`. Exit 0 whatever the cells came to; 2 when refused, with the reason.

### What is on beside A and B

| you type | on in every version | off in every version |
| --- | --- | --- |
| nothing more | every other unit: "both" is the finish exactly | none |
| `--off <units>` | every other unit but these | these |
| `--hold <units>` | only these (`--hold none`: nothing) | every other unit |

A change made on top of another cannot be there without it. `now` says which: `requires #1 c4b12d`. A version that lacks something it requires is never run, and compare never adds or drops a unit to make one hold. It refuses, names each unit and the switch it needs, and prints what you could ask instead as whole commands, quoted for PowerShell on Windows and for a POSIX shell elsewhere, which it says. When you named what is on beside, each says what it would change of that, and what you asked to hold is listed apart from what is required:

- **B requires A.** There is no version with B alone. `--on-top` runs the two there are, A and both. Where neither side requires the other the flag is refused.
- **A unit left on requires A or B.** `--off` leaves such units off and everything else on. `--hold` keeps only what A and B themselves require, the smallest common context, and leaves everything else off.
- **A unit lies between two of A.** It requires one and the other requires it, so it has to be in A too.

The table says how many units are held, what A and B require, what is off, and whether a cell is the finish all the same (its tree is what tells). Under `--on-top` it names the side that is on in both versions, apart from the other edits held.

When a unit of one side lies between two of the other side in one file, the table warns that this side alone may run somewhere it was not written for: a line changed inside a function that the other side put around it runs, alone, outside any function.

To see it on this repository's own source, run `node scripts/probes/compare-inbox-permission.mjs`. It works in a throwaway copy of what is committed.

### Where a unit could sit elsewhere

Lineage is reconstructed from snapshots. Unmarked matches may also have alternatives. This does not identify the writer.

Take one of two equal lines out and either could be the one that went. Git says one, and what is made later stands on that. Two marks tell where this was seen:

- `Unit c4b12d could remove either line 1 or 2. Replay uses line 2.` The unit's own place could be another, with every other unit of its edge where it is: the same two files come of it. Lines it removes or changes are counted in the file before it, lines it only adds in the file after.
- `depends on a match at unit #1 c4b12d`. A later unit that requires such a unit, itself or through others, or that reads a line another place of it would have touched. The second can be with nothing required.

`now` prints both under the unit and the sentence above once, under the list. `run` prints them for the units in A, in B or held, and the sentence only when there is such a unit. The marks change nothing in what a unit requires or in any version. `run.json` has the offsets, lines and joins of each (`match`), and a wider suspicion (`inferred`): an equal line somewhere in the file, near or not. That one is said of many units that could sit nowhere else, since a blank line or a closing brace has equals all over a file, so it is not printed.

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

Only `check` is needed. `capture.exclude` adds ignore patterns to the worktree's own, and only leaves files out: a pattern starting with `!` is refused; pin with the same recipe (`pin --recipe`) when it has any. `pinned` names the check's own files, or folders of them, from the top of the tree. The check must be the same in every cell, so a unit that touches a pinned file is refused in A, in B and in `--off`, and `--hold` must name it. With none of these it is held: every cell has it. The recipe itself is always pinned when it is in the tree. Only what is named is pinned, so name what the check imports from the tree for its own use. The run keeps the SHA-256 of the recipe as it was read and of each pinned file as the cells have it, and the table prints them shortened; a pinned path that names nothing is said to be in no cell.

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
| cannot be built | these units cannot be laid on the start without the others: a file would stand where a folder must, or two names would differ only by letter case; or a required edit is missing, or the edits could not be replayed exactly. Not run, and the row says which |
| not available | a manifest or lockfile in this cell is not as it was at the start, and no cell has other installed packages; not run, under `--twice` either, and the last lines say how many cells were |

## What it does

- **Store.** A private bare git repository per worktree, under `<data>/compare/<key>/`, where `<data>` is `CENTIMANUS_DATA`, else `data/` in the main checkout. Every git command names the store as its git folder but one: `git ls-files` in the worktree, to learn what it tracks, which only reads. No hook of yours runs. A data folder inside the compared worktree, or inside its repository's git folder, is refused.
- **Capture.** Everything the worktree's repository tracks that is on disk, even when an ignore rule now names it, and everything untracked that the ignore rules let through. The bytes are the bytes on disk: nothing in any `.gitattributes` converts them, and no filter runs. Paths are spelled as the folders spell them; two that differ only by letter case are refused. Left out, and said each time: a repository inside the worktree, a link, a folder that cannot be listed, a file that cannot be looked at (with the error), a file git may not open (with git's reason; a file another program holds shut is one, and if it is let go between the two looks, the next try takes it), and a file whose name git will not take (`nul`, `aux.ts`). Anything else git fails to read ends the capture with git's words. A capture that would hold nothing where there are files is refused. Every look reads every file: size and time never decide that one is unchanged. A capture is two looks that match; after three tries it is "files still changing" and nothing is kept. The newest capture is read once, before the looks, and the store's ref moves only from it: if something else wrote to the store meanwhile, what it put there stays and the capture fails with git's words. A ref git cannot read ends the capture before any look. A program that takes captures itself calls `keepWatch` before its first capture in a store, which writes `watch.json` there with the patterns it leaves out. It can pass `capture` an observer, told of the head, each look and the ref update as they happen, and `keepState` then writes what `pin` and `now` would have, so the commands open its store. The [watch probe](../scripts/probes/README.md#compare-watchmjs) does all three. A watch's store cannot be pinned by hand: the chain has one set of patterns, and after a `pin` that left out other things, files nobody touched would show as deleted and added. `now`, `chain` and `run` work on it, `run` with a recipe whose `capture.exclude` holds exactly the watch's patterns. A watch is refused a store that already has a start of its own.
- **Lock.** One command at a time on a worktree. A second is refused and names the first: its command, process and start. A lock whose process is gone is taken over, and that is said. It lies in the data folder, and no session in the worktree meets it.
- **Chain.** The captures since the pin, each on the one before. Two in a row that hold the same are one point. Units are found between each two that differ, never from the start to the finish at once, so 1 to 2 to 3 is two units, and A to B and back to A is two as well.
- **Units.** One per zero-context hunk. An added, deleted or binary file is one unit whole, and so is a file whose mode changed, mode and content. One file deleted and one added with the same content are one unit, "moved". Empty files never are, and with more than one of either each is a unit of its own.
- **Ranges are written down.** The first time two captures are compared, what git says of them is kept in `edges/<tree>-<tree>.json` beside the store, and a digest of that record in one listing, `edges.json`, before any unit of it is shown. From then on the record is read. Git can line two equal lines up either way, and which way it was decides what a later change stands on, so a record that is gone or not byte for byte as it was listed is refused, and never made again. So is everything when the listing itself is gone or damaged. Each record is also held to its two trees: the paths, modes and contents that changed, and each unit's name. This finds damage. It does not stop someone who rewrites both files to agree, or deletes both.
- **What a unit requires.** Every line that ever was is told apart from every other, whatever its text. A unit requires the units that wrote the lines it takes away. One that only puts lines in requires those that wrote its two neighbours, and those that took out what lay between them. A last line without its newline requires whatever made it the last. A file taken whole (deleted, moved, binary, a mode) requires all that made it as it was, and what is edited in it afterwards requires that. The rule is Codex's; its reference and verifier are in [test/ref](test/ref/lineage-ref.mjs), and the code here is held to them.
- **A cell.** The chosen units are laid on the start capture by capture, each where it was made: by the lines themselves, never by looking for their text. A unit that does not find its lines makes no version, never part of one. The files are placed in a scratch index, giving a tree. It is checked out into a new folder for each attempt, `cells/<run id>/<cell>-<attempt>/`, built and checked, and the folder removed. Output and traces stay under `runs/`. Trouble that is no outcome, such as a full disk, stops the run with its reason, and the cells before it are kept.
- **All units give the finish.** For each file on each edge, its units together give the later capture's bytes, or the command stops. So does a run whose units all together do not give the finish tree, or whose start with none of them is not the start's tree.

## Proofs

The tests are in `compare/test/`, one or more for each rule: nothing in the worktree or its repository changes, byte for byte; a capture is the working bytes; a save between the two looks gives another try, one of the same length and time included; "B alone" holds B's edit and not A's; every choice of units gives the expected bytes, with lines inserted, deleted, repeated or lacking a last newline; every choice of units along a chain gives the bytes of an independent model or is refused; every place a unit is said to have is every place there is, by a second model that tries them all, and a choice with no marked unit holds the same bytes at each; the commands a refusal prints are run as printed; each outcome is told apart; a save made while cells run survives and the table still names its own finish; `compare/src` imports only Node's modules and itself.

`node --disable-warning=ExperimentalWarning scripts/probes/compare-lineage-history.mjs` runs the rule on three files of this repository's history, each commit a capture: 364 units, every capture back byte for byte, 97.2, 98.1 and 99.9 percent of the pairs of units free to be switched apart, and 20 units that could sit elsewhere.

## Limits

- It proves things about code, on one check, with everything else held as it was. It says nothing about what an agent would have written without the other.
- A capture is what was on disk and still for a moment. It can be a half-made change.
- This first step runs only code that needs no installed packages and no build of them. A cell's folder has none. When the data folder is inside another checkout, Node can still find that checkout's `node_modules` above a cell.
- Running a cell runs the project's own code as you, with no sandbox. Recipes are yours.
- A program a check starts and leaves behind is not ended. If it holds the cell's folder, the folder stays and its row names it.
- 4 MB of a check's standard output and 4 MB of its standard error are kept, the end of each, and a row says when more was cut. A verdict line longer than that is lost.
- Units are the differ's hunks: two edits on neighbouring lines between two captures are one unit. Two changes to one line are told apart only when a capture was taken between them. What was saved and saved over between two captures is not known at all.
- "Requires" is about lines, not about meaning. A call can be on without the function it calls: that version is built, and its check says what comes of it.
- It does not say who wrote a change. Nothing here reads a session of either vendor.
- A mark says another place was found by moving one unit with the others of its edge where they are. A file lined up in quite another way, several units at once, is not looked for.
- It does not look for the failing pair. You name A and B.
- The repository's `.git/info/exclude` and your own global ignore file apply. A `core.excludesFile` set in the repository's own config does not.
- No line of a file over 1 MB that came, went or moved is shown beside its unit. A changed file over 64 MB is one unit whole, "too large to split".
- The data folder keeps every store and run, and the scratch folder of a command that was killed. They hold copies of the worktree's files, untracked ones included. Nothing removes them but you.
- With a split index in the compared repository, listing what it tracks sets the time of one file in its git folder, `sharedindex.*`. No byte changes. A partial clone that lacks a folder's listing is never fetched into. Where git then cannot list what it tracks, the command is refused with git's words. Where git lists the rest, compare says nothing of it, and a tracked file in that folder is in the capture only if the ignore rules let it through.
- On Windows the disk has no executable bit, so a capture there holds every file as not executable.

Needs Node 24 and git. No dependencies.
