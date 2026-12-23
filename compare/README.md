[Centimanus](../README.md) / [Reference](../docs/README.md)

# Compare

Two agents and you edit one folder, and nothing is committed yet. A check fails. Compare builds the versions nobody saved (neither change, A alone, B alone, both), runs one check on each and shows whether the failure needs both.

[Commands](#commands) · [A recipe](#a-recipe) · [Installed packages](#installed-packages) · [Outcomes](#outcomes) · [What it does](#what-it-does) · [Proofs](#proofs) · [Limits](#limits)

Compare only ever reads the worktree it compares. It pays for nothing and starts no vendor. Sessions stay free to work: nothing in the worktree is paused or locked.

## Commands

```
npm run compare -- pin  --root <dir> [--recipe <file>]
npm run compare -- now  --root <dir> [--flat]
npm run compare -- chain --root <dir>
npm run compare -- run  --root <dir> --a <units> --b <units> --recipe <file>
                        [--hold <units> | --off <units>] [--on-top] [--twice] [--work <dir>]
npm run compare -- show --root <dir>
```

`pin` is the start: capture now. `now` is the finish: capture again and list the units since the start, capture by capture, each with a number, a name of six characters and the units it requires. Run `now` whenever you like between edits: each one that finds a change adds a capture to the chain, and a finer chain tells more changes apart. `now --flat` takes the same capture and lists the start against the finish as one diff, whatever lay between: to read, with no number or name, since `run` takes the units of the chain. When the chain has one edge the two are the same, and it prints what `now` does. `chain` lists the captures since the start, with their times, units and files, and takes none. It names the last one `run` takes, and warns of any later one: a `now` can keep a capture and then fail to list its units.

`run` takes numbers or names, comma separated and quoted (`"#1,c4b12d"`), as A and B, and prints a row for each version. A number is written `#12`; a bare `12` is read as one too, but six digits alone are a name, since a name can be six digits. A name is made of the two captures the unit lies between and the unit itself, so it holds until you pin again; one that is not in the chain is refused. It can repeat: a change made, undone and made again gives two units of one name, and that name is refused. The number always works. `show` prints the last run again, says where its traces are and whether the worktree has moved on since, and names whatever started in any run and has no end: a run that was killed or stopped. While a run is on it says so, and shows the one before it. A relative `--recipe` is read from `--root`. Exit 0 whatever the cells came to; 2 when refused, with the reason.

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

Only `check` is needed. A recipe for code that needs installed packages has [four more keys](#installed-packages). `capture.exclude` adds ignore patterns to the worktree's own, and only leaves files out: a pattern starting with `!` is refused; pin with the same recipe (`pin --recipe`) when it has any. `pinned` names the check's own files, or folders of them, from the top of the tree. The check must be the same in every cell, so a unit that touches a pinned file is refused in A, in B and in `--off`, and `--hold` must name it. With none of these it is held: every cell has it. The recipe itself is always pinned when it is in the tree. Only what is named is pinned, so name what the check imports from the tree for its own use. The run keeps the SHA-256 of the recipe as it was read and of each pinned file as the cells have it, and the table prints them shortened; a pinned path that names nothing is said to be in no cell.

What is pinned has to be, in the cell, what the cell's tree holds, so that a build cannot put another judge in its place. It is looked at twice, for every recipe: just before the check starts and right after it ends. A pinned file has the tree's bytes, a pinned folder has exactly the tree's files at any depth, a path the tree has nothing at has nothing there, and there is no link at, under or on the way to any of them. No link is followed to look. A difference before the check means the check does not start; after it, its verdict does not count. Either way the cell is "indeterminate" and its row names the first path. So pin nothing that the install, the build or the check writes to.

A command is a program and its arguments, started with no shell in the cell's folder. `node` means the Node compare runs on, and `npm` the npm that came with it, started by that Node (`npm-cli.js`): it is looked for beside the Node, then under `../lib` as Linux and macOS keep it; where there is none the recipe is refused, and the program is then named by its full path. `env` names the variables a cell is given; it gets no others, except those Windows adds to every process and `GIT_CEILING_DIRECTORIES`.

A check says its verdict. The last line of its standard output is one JSON object with `"verdict": "pass"` or `"verdict": "fail"`, and the exit code agrees: 0 for pass, 1 for fail. An exit code alone is not a verdict, since Node exits 1 on an error nobody caught. Set `process.exitCode` and let the process end. That object is the trace: it is kept, and its `summary` is shown in the table. [The check here](recipes/inbox-permission.check.mjs) allows two states and no others, and holds an anchor at each end, so two readings that are equally wrong do not pass.

## Installed packages

```json
{
  "install": ["npm", "ci", "--ignore-scripts", "--offline"],
  "manifests": ["package.json", "package-lock.json", "web/package.json"],
  "packages": ["node_modules"],
  "artifacts": ["web/dist"],
  "build": ["npm", "run", "build"],
  "check": ["node", "scripts/check.mjs"]
}
```

| key | names |
| --- | --- |
| `install` | the command that installs. It needs `manifests` and `packages`, and neither goes without it |
| `manifests` | the files the install reads. Exact paths, no patterns. One a version does not have is left out of its install |
| `packages` | the folders the install makes. One that any capture holds something of is refused |
| `artifacts` | files or folders the build makes, kept by their digest. One that any capture holds something of, or a file where a folder of it has to be, is refused: leave the path out of the repository (ignore it), or do not name it. It can be used with no `install` |

All paths are from the top of the tree. The install runs with the recipe's `env` and `timeoutMs`, so give it the time it needs: the default is a minute. `npm` finds its cache through your environment: name `APPDATA`, `HOME` and `LOCALAPPDATA` on Windows, `HOME` elsewhere.

- **A layer.** The install runs once for each set of manifests, in a folder that holds those manifests and nothing else of the project. A file it reads and the recipe does not list is missing there, so the install fails or says so. It never runs in a cell or in the worktree, and the worktree's own `node_modules` is never read, copied or linked. It runs in the run's [work folder](#where-cells-are-made), `installing/<key>-<random>/`, and the folders of `packages` are then moved into a layer, `layers/<key>/tree/`, or copied where the system will not move them, as to another drive. Each link in them is made again to the same place in the layer. `layer.json` is written last. An install that failed, or was killed, leaves nothing in `layers/`. The end of what each install said, 64 KB of each, is kept with the run that made it, in `runs/<run id>/install-<n>.out` and `.err`, whether it failed or not. None is written over: a layer installed again is another install with files of its own. Those two files hold the program's own words whole, and can hold paths of your machine. The note of a failed install quotes one line of them: for npm, never the lines it ends with about its own log.
- **The key only finds a layer.** It is a hash of the command, the manifests' contents, the names in `packages` and `env`, Node's version, npm's when it installs, and the system. The next run finds the layer by it, writes no line for an install, and its attempts name the install that made the layer. A failed install is tried again by the next run. When the program is neither `node` nor `npm`, or `env` names a variable, the install has inputs no key can hold, and the layer is used in that run alone. The exception is npm with no name but `APPDATA`, `HOME` and `LOCALAPPDATA`. The same goes for every layer made while something was [above the work folder](#where-cells-are-made): the install could have used a package that nothing records, so no later run finds it, whatever installed it.
- **What npm is configured with is in the key.** npm reads your `.npmrc` and the machine's whether `env` names a variable or not. So a run with an npm install asks once what `npm config list --json` prints, in the environment the install gets, and the key holds the SHA-256 of that. A line that changes in `.npmrc` makes another layer. If npm does not say, the layer is that run's alone and the row says so. Nothing npm printed is kept or shown.
- **A version with no `package.json`.** npm would go up to the nearest folder that has one and install there. So when the install folder has no `package.json` at its top, an npm install is not started, unless its command names `--prefix` or `-C`: those cells "do not install".
- **A digest says what is in it.** It is taken after the install and again before a run uses the layer. A layer that is not as it was, or whose install did not end, is removed and installed again, and the row of the first cell it is for says so.
- **A copy for each attempt.** Every attempt gets the bytes copied into its own folder, never a link to the layer and never a hard link. A link the installer made is made again to the same place in the cell, so a workspace package is that cell's own source. A link out of the project is refused.
- **Read again afterwards.** After the build and the check the cell's packages are held to the layer. New files are counted, since real tools write caches there. A file that was changed or is gone makes the cell "indeterminate".
- **A changed manifest.** The cells that have it get a layer of their own. A lockfile or manifest that changed and that the recipe does not list is said in the row.
- **Artifacts.** After a build that exits 0 and before the check, each is copied to `artifacts/<file or folder>/<sha256>/content`, once. A place that is there already is read again, and one that is not what its name says is refused and never written over. The table prints each digest, shortened, and says when the check changed what was built. A folder with a link in it, or a path that is a link or goes through one, is not kept: the check does not run.

### Where cells are made

Node looks for a package in the `node_modules` of every folder above the file that asks, and takes a file's `type` and `imports` from the nearest `package.json` above it. npm works in the nearest folder with either. A cell made below a checkout could run on that checkout's packages or its `package.json`, though it never declared them, and nothing would record it. So each run has a work folder, where its cells are made and its installs run. It is the first of these with no `node_modules` and no `package.json` in it or in any folder above it:

1. the store folder, `<data>/compare-2/<key>/`
2. `centimanus-work-2/<key>/` in the system's temporary folder

With the data folder where it is by default, `data/` in the main checkout, the checkout's `package.json` is above the store, so cells are made in the temporary folder. When neither is clean the store is used, and the table warns of each such folder and file above. `CENTIMANUS_WORK`, or `--work <dir>` on `run`, names the place outright: `<dir>/<key>-2/` is used as given, with the same warning when something is above it, and `<dir>/holds/<key>-2/` beside it has [its lock](#what-it-does). A store is named by its key alone, so a work folder is never one, whatever `<dir>` is; only the folder this run's own store is in, `<data>/compare-2/`, means the store itself. One inside the compared worktree or its git folders is refused, and so is one inside the `cells/` or `installing/` of the store or of the temporary place, which a run empties, one in `<data>/compare/`, where the [older stores](#stores-of-older-code) are, and one in the temporary folder of older code. No link in these places is gone through. A `<dir>/<key>-2/` that is one is refused, and the temporary one is passed over. A work folder whose `cells/` or `installing/` is one is refused before anything is made. `run.json` has the folder as `work`, and every `node_modules` folder and `package.json` file in it and above it as `above`; the table says where the cells were made when it is not the store.

At its end a run removes its work folder's `cells/` and `installing/` when they are empty, and the folder itself when it is not the store and holds nothing; never the folder above it, nor `holds/` beside it, whose few empty files stay for good. It does the same, as it starts, for a place other than the store that it has removed leftovers from and does not use.

A run removes what an earlier one left in `cells/` and `installing/` of these places, for this worktree, and says so. It does that only once it has the store: a run that gives up waiting has removed nothing. It removes nothing else, but the folders that leaves empty. Two data folders can hold stores of one worktree, a watch's and your own, and then share the temporary place: a run that needs it while a run of the other store is in it is refused.

To see it on this repository's own interface, run `node scripts/probes/compare-web-build.mjs`: the real `npm ci`, the real build and a check on the bundle, in a throwaway copy of what is committed. It downloads nothing, so it needs a warm npm cache.

### Stores of older code

Until 12-23-26 compare kept its stores under `<data>/compare/` and its temporary work folders under `centimanus-work/`, with locks that two commands could both come to hold. That code knows nothing of the locks there are now, so the two never work in one place: new stores are under `<data>/compare-2/`, and what is under `<data>/compare/` is only ever read.

- A worktree that has an older store and no start in a new one: `show` and `chain` read the older one and say so. They write nothing in it, no lock either. So `show` does not say whether the worktree has moved on since, and `chain` says of a capture whose units were never written down that they are not known. `now` and `run` refuse and ask you to `pin` again. `pin` makes the new store, and from then on only that is used. The older one stays as it is, and the older code can still read it.
- Where a lock of older code stands in its store, a folder named `lock` or `running` (or either with more after it, one moved aside), `show` and `chain` refuse and name it. That code may be at work, or it was killed, and compare does not guess which. When no older command is running, delete it.
- `centimanus-work/` in the temporary folder is never swept, nor is `<dir>/<key>/` in a folder you named with `CENTIMANUS_WORK`: that was its work folder there, and `<dir>/<key>-2/` is the one now. When no older command is running you can delete either by hand.

### What ran, written down

`executions.jsonl` in the store folder has one JSON object per line and is only ever appended to. Each install and each attempt has a line as it starts (`install-start`, `attempt-start`) and one as it ends (`install`, `attempt`) with the same `id`. A start with no end was interrupted. The line of an attempt has its tree, the recipe and the pinned files by digest, the toolchain, the layer and what became of the cell's copy of it, the build, the artifacts, the check and the outcome. `run.json` has the same object under each cell. A few of its fields say more than their names:

| field | holds |
| --- | --- |
| `pinnedSeen` | `{"beforeCheck": "same" or "changed", "afterCheck": "same", "changed" or null, "first": <path> or null}`: whether the cell held what is pinned. `afterCheck` is null when no check ran, `first` is the first path that differed, and the whole field is null when the attempt did not come to the point before the check |
| `layer` | `{"key", "install", "packages", "copyMs", "after"}`, null only for a recipe with no `install`. `install` is the id of the install line. A failed install has `packages`, `copyMs` and `after` null. A copy into the cell that could not be made has the digests in `packages`, `copyMs` and `after` null, and `refused`, `"unsupported link <path>"`, which is there only then |
| `keyInputs` | on an `install` line: what the key is the SHA-256 of, as JSON. `["centimanus-layer", 2, <command>, <installer and version>, <manifests, each with its blob>, <packages>, <names in env>, <Node's version>, <platform>, <architecture>, <run id, or null for a layer any run can use>, <SHA-256 of what npm says it is configured with, or null>]`. Format 1 had no last entry; its layers are not found again |
| `artifacts` | each `{"path", "kind", "sha256", "files", "bytes", "kept", "afterCheck"}`, `kind` one of `file`, `folder`, `link` and `missing`. A folder with a link in it has `sha256`, `kept` and `afterCheck` null, its files and bytes counted, and `refused`, `"unsupported link <path>"`. A path that is a link, or goes through one, is of kind `link`, with `files` and `bytes` 0 and `refused` naming the link. No other artifact has `refused` |

In a line the cells are `neither`, `a`, `b` and `both`. Paths are from the store folder. The recipe as it was read is kept in `recipes/<sha256>.json`. No value of an environment variable is in any of it, only names.

The digest of a file is the SHA-256 of its bytes. That of a folder is the SHA-256 of `JSON.stringify(rows)`, one row for each entry at any depth, sorted by path as UTF-8 bytes, paths from that folder with `/`:

| row | for |
| --- | --- |
| `[path, "file", <digest>]` | a file |
| `[path, "link", "root:<target>"]` | a link, which is never followed. The target is from the top of the project, so a copy in another folder has the same row |
| `[path, "dir"]` | a folder with nothing in it. Any other has no row of its own |

No mode and no time is in it.

## Outcomes

| outcome | means |
| --- | --- |
| pass | the check exited 0 and said pass |
| fail | the check exited 1 and said fail: the only failed check |
| does not build | the recipe's build exited with anything but 0 |
| timed out | the build or the check outlasted `timeoutMs` |
| crashed | the check gave no verdict, its exit code and verdict disagree, it exited with another number or was ended, or a command could not start |
| does not install | the install failed, timed out, was not started (npm and a version with no `package.json`), did not make a folder of `packages`, or made a link that cannot be copied. The row says where its output is. Tried once in a run, and nothing of the cell runs |
| no artifact | the build exited 0 and one of `artifacts` is not there, holds a link, is one or is reached through one. The check does not run |
| indeterminate | what is on record is not what ran: the build or the check changed or removed a file of the packages it ran on, or what is pinned was not in the cell what the tree holds, just before the check or right after it. The row names the first path. Where something ran to an outcome of its own, the row says that too |
| differs between runs | under `--twice`, the two attempts at one cell came to different outcomes, gave different summaries, or built different artifacts: the build is then not reproducible, and the row says so. Both outputs are kept |
| cannot be built | these units cannot be laid on the start without the others: a file would stand where a folder must, or two names would differ only by letter case; or a required edit is missing, or the edits could not be replayed exactly. Not run, and the row says which |
| not available | the recipe has no `install`, and a manifest or lockfile in this cell is not as it was at the start: no cell has other installed packages; not run, under `--twice` either, and the last lines say how many cells were |

## What it does

- **Store.** A private bare git repository per worktree, under `<data>/compare-2/<key>/`, where `<data>` is `CENTIMANUS_DATA`, else `data/` in the main checkout. Every git command names the store as its git folder but one: `git ls-files` in the worktree, to learn what it tracks, which only reads. No hook of yours runs. A data folder inside the compared worktree, or inside its repository's git folder, is refused. `pin` makes it, or a watch. It is made aside with a `layout.json` in it that says how it is laid out, and renamed into place. One laid out another way is refused, and so is a folder in its place with no `layout.json`, an empty one too: the refusal says what to do. A command killed as it makes a store can leave a small folder beside it, `<key>-<process>-<random>/`. No command uses it, and when none is running you can delete it.
- **Capture.** Everything the worktree's repository tracks that is on disk, even when an ignore rule now names it, and everything untracked that the ignore rules let through. The bytes are the bytes on disk: nothing in any `.gitattributes` converts them, and no filter runs. Paths are spelled as the folders spell them; two that differ only by letter case are refused. Left out, and said each time: a repository inside the worktree, a link, a folder that cannot be listed, a file that cannot be looked at (with the error), a file git may not open (with git's reason; a file another program holds shut is one, and if it is let go between the two looks, the next try takes it), and a file whose name git will not take (`nul`, `aux.ts`). Anything else git fails to read ends the capture with git's words. A capture that would hold nothing where there are files is refused. Every look reads every file: size and time never decide that one is unchanged. A capture is two looks that match; after three tries it is "files still changing" and nothing is kept. The newest capture is read once, before the looks, and the store's ref moves only from it: if something else wrote to the store meanwhile, what it put there stays and the capture fails with git's words. A ref git cannot read ends the capture before any look. A program that takes captures itself calls `keepWatch` before its first capture in a store, which writes `watch.json` there with the patterns it leaves out. It can pass `capture` an observer, told of the head, each look and the ref update as they happen, and `keepState` then writes what `pin` and `now` would have, so the commands open its store. The [watch probe](../scripts/probes/README.md#compare-watchmjs) does all three. A watch's store cannot be pinned by hand: the chain has one set of patterns, and after a `pin` that left out other things, files nobody touched would show as deleted and added. `now`, `chain` and `run` work on it, `run` with a recipe whose `capture.exclude` holds exactly the watch's patterns. A watch is refused a store that already has a start of its own.
- **Two locks.** `lock` in the store folder is the store's: one command at a time. A second is refused and names the first: its command, process and start. `running` is a run's: one run at a time in a store, and a second is refused at once. A run holds both while it removes [what an earlier run left](#where-cells-are-made), reads, chooses, refuses and builds the tree of every version. A capture has the store for a moment only, so a run that starts in one waits for it, up to a minute, as at its end. Then it lets the store go, so a watch's captures, `pin`, `now`, `chain` and `show` all work while its installs and cells run. At its end it writes `run.json`, takes the store's lock again, waiting up to a minute for a capture to end, and becomes the last run. A finish or a pin that came meanwhile stays, and the run still names the finish it was asked for. If the store cannot be had in that time, the command says where the run is kept. With only `running` held a run writes `runs/`, `layers/`, `artifacts/`, `recipes/`, `executions.jsonl` and its work folder; no capture writes any of those. Both lie in the data folder, and no session in the worktree meets them.
- **A lock is a hold the system lets go of** when its process dies, however it dies: an open transaction of Node's own SQLite on a file of its own, `lock.hold` or `running.hold`. So no command ever judges that another is dead, and none takes a lock over: after a killed command the next simply gets it. Nothing is written in that file, and nothing removes or replaces it, for a hold on a file that is gone holds nothing. Do not delete it while a command runs. Who holds the lock is written beside it, `lock.json`, for messages only; a killed command leaves its name there, and `lock.shown`, held while the name is true, is how a look tells. The `running` of a work folder that is not the store is in `holds/` beside it, in a folder of the same name, since a run removes the work folder when it is empty. Any trouble with `lock.hold` or `running.hold` but "another has it" is refused at once, with the file and the system's words. Trouble with the name stops nothing: the command goes on without one, and whoever meets it is told that it has not said its name.
- **Chain.** The captures since the pin, each on the one before. Two in a row that hold the same are one point. Units are found between each two that differ, never from the start to the finish at once, so 1 to 2 to 3 is two units, and A to B and back to A is two as well.
- **Units.** One per zero-context hunk. An added, deleted or binary file is one unit whole, and so is a file whose mode changed, mode and content. One file deleted and one added with the same content are one unit, "moved". Empty files never are, and with more than one of either each is a unit of its own.
- **Ranges are written down.** The first time two captures are compared, what git says of them is kept in `edges/<tree>-<tree>.json` beside the store, and a digest of that record in one listing, `edges.json`, before any unit of it is shown. From then on the record is read. Git can line two equal lines up either way, and which way it was decides what a later change stands on, so a record that is gone or not byte for byte as it was listed is refused, and never made again. So is everything when the listing itself is gone or damaged. Each record is also held to its two trees: the paths, modes and contents that changed, and each unit's name. This finds damage. It does not stop someone who rewrites both files to agree, or deletes both.
- **What a unit requires.** Every line that ever was is told apart from every other, whatever its text. A unit requires the units that wrote the lines it takes away. One that only puts lines in requires those that wrote its two neighbours, and those that took out what lay between them. A last line without its newline requires whatever made it the last. A file taken whole (deleted, moved, binary, a mode) requires all that made it as it was, and what is edited in it afterwards requires that. The rule is Codex's; its reference and verifier are in [test/ref](test/ref/lineage-ref.mjs), and the code here is held to them.
- **A cell.** The chosen units are laid on the start capture by capture, each where it was made: by the lines themselves, never by looking for their text. A unit that does not find its lines makes no version, never part of one. The files are placed in a scratch index, giving a tree. It is checked out, through an index of its own, into a new folder of the [work folder](#where-cells-are-made) for each attempt, `cells/<run id>/<cell>-<attempt>/`, built and checked, and the folder removed. Every link in it is taken off first, by itself, so nothing a link points at is removed with it. Output and traces stay under `runs/`. Trouble that is no outcome, such as a full disk, stops the run with its reason, and the cells before it are kept.
- **All units give the finish.** For each file on each edge, its units together give the later capture's bytes, or the command stops. So does a run whose units all together do not give the finish tree, or whose start with none of them is not the start's tree.

## Proofs

The tests are in `compare/test/`, one or more for each rule: nothing in the worktree or its repository changes, byte for byte; a capture is the working bytes; a save between the two looks gives another try, one of the same length and time included; "B alone" holds B's edit and not A's; every choice of units gives the expected bytes, with lines inserted, deleted, repeated or lacking a last newline; every choice of units along a chain gives the bytes of an independent model or is refused; every place a unit is said to have is every place there is, by a second model that tries them all, and a choice with no marked unit holds the same bytes at each; the commands a refusal prints are run as printed; each outcome is told apart; a save made while cells run survives and the table still names its own finish; captures taken while cells run land, each of them, and a run writes nothing they do. The locks are held to real processes: the two schedules in which older code let two commands in; a holder that is killed and three callers at one instant, over and over; a caller killed at each step of a take; a program that outlives its holder; a thread that is ended. A store that older code made is read with no byte, name or time in it changed. `compare/src` imports only Node's modules and itself. For installed packages, with a small script as the installer and no network: each field of each line is what the test works out by itself; a cell's links to a folder outside leave it byte for byte as it was, even with a remover that follows links; a layer that was changed is installed again; a build that changes its packages is "indeterminate" and the layer is as it was; a build that writes another judge over a pinned one leaves its check unrun; an artifact the capture already holds is refused; a package above the data folder is not found by a cell or an install; what a killed run left is removed and nothing beside it. One test starts the real npm, offline, and holds a second run to the first one's install.

`node --disable-warning=ExperimentalWarning scripts/probes/compare-lineage-history.mjs` runs the rule on three files of this repository's history, each commit a capture: 364 units, every capture back byte for byte, 97.2, 98.1 and 99.9 percent of the pairs of units free to be switched apart, and 20 units that could sit elsewhere.

## Limits

- It proves things about code, on one check, with everything else held as it was. It says nothing about what an agent would have written without the other.
- A capture is what was on disk and still for a moment. It can be a half-made change.
- With no `install` in the recipe a cell's folder has no installed packages.
- A run is not sealed off from the machine. It looks for a `node_modules` or a `package.json` above its cells and goes elsewhere when there is one, but where every place has one above it, or you name such a place, a cell can run on what it does not hold. The table warns of each and `run.json` lists them as `above`. A layer installed in such a place is its run's alone, so every such run installs again.
- Running a cell runs the project's own code as you, with no sandbox. Recipes are yours. An install runs the package manager, and whatever its scripts run, the same way.
- What an install reads from outside the project (the registry, the package manager's cache) is in no key, npm's configuration aside. npm leaves tokens, passwords and addresses that hold one out of what it lists, so a change to those alone makes no new layer. Nor does a change in a file that the install's own command names, as with `--userconfig`, unless it is one of the manifests. The digest says what bytes came of it, not that they would come again.
- An install that writes its own full path into its packages leaves one that is gone: it runs in one folder, and what it made is used in others.
- Every attempt copies all its packages, which is slow for a large `node_modules`. The time is in its line.
- A recipe that gives its install any environment variable installs once per run, but for npm and the three it finds its folders by.
- npm is asked what it is configured with once in a run. An `.npmrc` changed between that and a later install of the same run gives a layer under the older digest.
- The locks are as good as the file system's own. The data folder and a named work folder belong on a local disk: SQLite's locks are not to be relied on over a network.
- A look at who holds a lock that is frozen at the wrong moment holds the command that takes it up for as long as five seconds. That command then goes on without a name, as one does that cannot write it, and `show` can miss that a run is on and call what it has under way interrupted.
- On Linux and macOS something that clears old files out of the temporary folder could remove `centimanus-work-2/holds/<key>/running.hold` while a run holds it: it is never written, so it looks old. The next run of another store of that worktree would then not be kept out of the shared work folder.
- What is pinned is looked at before and after the check, not during it. Code that changes a pinned file and puts its bytes back before it is looked at is not caught.
- Windows may not let you make a link to a single file. One in the packages is then "unsupported link" and the cell "does not install".
- An artifact that holds a link, or is one, is not kept: outside its project the link would point nowhere.
- A build that is not reproducible gives two digests for one tree. That is said under `--twice`, and not known without it.
- What an install or a build prints is kept as it was printed. If it prints a value of your environment, or a path of your machine (npm names its log, under your cache folder), that is in its output.
- A program a check starts and leaves behind is not ended. If it holds the cell's folder, the folder stays and its row names it.
- 4 MB of a check's standard output and 4 MB of its standard error are kept, the end of each, and a row says when more was cut. A verdict line longer than that is lost.
- Units are the differ's hunks: two edits on neighbouring lines between two captures are one unit. Two changes to one line are told apart only when a capture was taken between them. What was saved and saved over between two captures is not known at all.
- "Requires" is about lines, not about meaning. A call can be on without the function it calls: that version is built, and its check says what comes of it.
- It does not say who wrote a change. Nothing here reads a session of either vendor.
- A mark says another place was found by moving one unit with the others of its edge where they are. A file lined up in quite another way, several units at once, is not looked for.
- It does not look for the failing pair. You name A and B.
- The repository's `.git/info/exclude` and your own global ignore file apply. A `core.excludesFile` set in the repository's own config does not.
- No line of a file over 1 MB that came, went or moved is shown beside its unit. A changed file over 64 MB is one unit whole, "too large to split".
- The data folder keeps every store, run, layer, kept artifact and recipe, and the scratch folder of a command that was killed. They hold copies of the worktree's files, untracked ones included. Nothing removes them but you. What a killed run left among its cells and installs, in the temporary folder too, the next run of that worktree removes. What [older code](#stores-of-older-code) left there it does not.
- With a split index in the compared repository, listing what it tracks sets the time of one file in its git folder, `sharedindex.*`. No byte changes. A partial clone that lacks a folder's listing is never fetched into. Where git then cannot list what it tracks, the command is refused with git's words. Where git lists the rest, compare says nothing of it, and a tracked file in that folder is in the capture only if the ignore rules let it through.
- On Windows the disk has no executable bit, so a capture there holds every file as not executable.

Needs Node 24 and git. No dependencies.
