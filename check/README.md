[Centimanus](../README.md) / [Reference](../docs/README.md)

# The check

You and your agents edit one folder. You want to know whether one named check passes on what is there now, and later whether that answer still holds. This command captures the folder, runs the check on exactly that version somewhere else, looks at the folder again and gives you one receipt.

It is one command in the foreground, started by you. When it ends nothing is left that could start anything. It only reads the folder.

[Set it up](#set-it-up) · [Approve a check](#approve-a-check) · [Run it](#run-it) · [Read a receipt](#read-a-receipt) · [When it was interrupted](#when-it-was-interrupted) · [What it does not do](#what-it-does-not-do) · [What it writes](#what-it-writes)

## Set it up

The folder that is checked must not be able to change what checks it. So the command runs from a clean checkout of its own, outside that folder. A detached worktree at a merged commit will do:

```
git -C C:\code\centimanus fetch origin
git -C C:\code\centimanus worktree add --detach C:\code\centimanus-check origin/main
```

To move it on later: `git -C C:\code\centimanus-check checkout --detach origin/main`. Not while a check runs or waits: the copy is looked at again before each look at the folder, and one that has moved on gives no look.

Its data folder is `CENTIMANUS_DATA`, else `data/` in the main checkout of that copy. It must be outside the folder you check. For this repository itself that means setting it, in PowerShell:

```
$env:CENTIMANUS_DATA = 'C:\code\centimanus-check-data'
```

Start it with Node and the full path, never through `npm run`: npm would run the project's own `precheck` first. There is no npm script for it. In PowerShell you can give it a short name for the session:

```
function check { node --disable-warning=ExperimentalWarning C:\code\centimanus-check\check\src\main.ts @args }
```

Every command looks at its copy first and refuses one that has an edit or an untracked file, or that is inside the checked folder or holds it. It refuses when `NODE_OPTIONS` is set.

## Approve a check

A check is a [recipe](../compare/README.md#a-recipe) in the folder. This version takes one form: `node`, then a script that is under `pinned`. Before the script only `--disable-warning=<name>` is allowed. `timeoutMs` is 60,000 at most. There is no install, no build, no packages and no artifacts.

```
check register inbox-permission --root C:\code\centimanus --recipe compare/recipes/inbox-permission.json
```

That writes nothing. It prints the recipe, each pinned file with its SHA-256, what is left out, the limits, the exact command and a digest of all that. Read it, then run the same command with `--approve <digest>`. It looks again and refuses if anything is different.

- `--leave <path>`, once for each, allows a thing no capture can hold: a link, a repository inside this one, a file that cannot be opened. Without it such a thing ends a run before the check starts. What the ignore rules leave out, and what the recipe's `capture.exclude` leaves out, is not looked at and not named.
- Any change to the recipe, a pinned file, what is left out, the limits or the Node program needs your approval again. A run on something else is refused.

## Run it

```
check run inbox-permission --root C:\code\centimanus
```

`--root` is the nearest folder at or above the current one with a `.git`, when you leave it out. The id is printed on standard error as soon as it is on the disk. You can give your own with `--id`.

1. It is admitted, with 15 minutes for all of it.
2. The folder is captured: two looks that agree, in 30 seconds. From here on it is bound to those bytes, whatever is saved next.
3. If another check of this folder is running it waits for it. One runs at a time.
4. The version is written to a new folder and the check runs there, with only the environment the recipe names.
5. The folder is captured again, and the receipt is printed.

The same id is the same check: run it again and you get its one receipt. Nothing is looked at and nothing runs. While it is still at work the second command waits for it.

Ctrl+C before the check starts ends the run. While the check runs it ends the check and what it had started, as far as that can be found: see [below](#when-it-was-interrupted).

## Read a receipt

What is for you goes to standard error. Standard output has one line, a JSON object. `check status <id>` prints the receipt again, worked out anew from what is stored. `check status` lists what is registered, what is unfinished, what keeps new checks from starting and the last ten receipts, the newest first. A status only reads: it never looks at the folder.

| Exit | Means |
|---|---|
| 0 | Pass, and the folder had the same bytes when it was last looked at. |
| 1 | Fail. A fail stays a fail when the folder has moved on. |
| 2 | Refused, stopped or out of time before the check started. |
| 3 | No verdict: the folder could not be captured, the check crashed, timed out or was interrupted, something it is judged by changed, or what is stored is damaged. It says nothing about your code. |
| 4 | Still waiting or running. |
| 5 | Pass, but the folder has changed since, or could not be looked at again. |

Each of these comes with its line. An exit with no line on standard output, a 1 too, is no answer of this command: it was killed from outside, or could not start.

| `freshness` | Means |
|---|---|
| `matches` | The newest look after the check had the same bytes. |
| `matches-again` | So did it, and a look in between had others. |
| `changed` | The newest look had other bytes, or you approved the check anew since. |
| `unknown` | There was no look since, the newest one failed, or a later line of another check cannot be read and may have been one. |

Any later run of the same folder with the same things left out counts as a look, so an old receipt can go from 0 to 5 and back. No receipt knows of a save nobody looked at: it says when the folder was last looked at, and the folder can change a moment later.

`evidence` is `unavailable` when a journal line, the kept recipe, the trace, the output or any file of the version is gone or is not what its digest says. That finds damage. It does not stop someone who rewrites the whole store.

`launcher.merged` says whether the copy's commit is in its `origin/main`. `caller` is always a terminal, unverified: the command cannot tell your hands from an agent's in the same account.

## When it was interrupted

A run that was killed is found by the next command and written down as interrupted. It is never started again by itself.

If the kill came while the check may have been running, a process of it can be left. A check can also leave one behind, whether it ended by itself, by its time or by Ctrl+C. Two things show that: something still has what the check prints to, or, on Windows, its folder cannot be moved, because a process works in it or has a file in it open. In each of these cases no new check starts for this folder, and the version the check ran on is kept. A check that had ended by itself keeps its pass or fail. A process that has let go of what the check prints to and has left its folder cannot be found. One started in the last moment can be missed too, on a machine so busy that it takes longer than a quarter of a second to have its folder. The refusal names the id and the process its check had. Look for that one and for what it may have started, end them, and say so:

```
check resolve <id> --gone
```

That is your word and nothing more: it ends no process and looks for none. The receipt keeps its exit.

## What it does not do

- Installs, builds, packages, artifacts, a choice of tests, questions, the inbox, notes, hooks, the wire, a worker. A recipe that needs one of the first four is refused.
- Sessions do not start it. That is a rule, not a lock. They may read a receipt by its id.
- It is no sandbox. The check runs with your permissions and can write anywhere you can.
- It does not see ignored files, and neither does the check: they are not in the version it runs on.
- It does not know a save that came and went between two looks.

## What it writes

Everything is under `<data>/check-1/<key of the folder>/`: `journal.jsonl` (only ever added to), a private git repository with the captures, `recipes/`, `runs/<key of the id>/` with what the check printed, `jobs/` with a hold for each id, and `cells/` while a check runs. When a `node_modules` or a `package.json` is above that, the version is made under `centimanus-check-1/` in the system's temporary folder. When one is above that too, the run is refused.

No value of an environment variable is written. What the check prints is kept as it printed it.

The code is [`journal.ts`](src/journal.ts) and [`receipt.ts`](src/receipt.ts) (pure: lines in, a receipt out), [`kept.ts`](src/kept.ts) (is what is stored still what it says), [`run.ts`](src/run.ts), [`stage.ts`](src/stage.ts), [`look.ts`](src/look.ts) (a capture in a process of its own), [`store.ts`](src/store.ts) (who may write), [`register.ts`](src/register.ts) and [`launcher.ts`](src/launcher.ts). It reuses compare's captures, cells and locks, and never touches compare's stores.
