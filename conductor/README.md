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
| A step's brief, as it was asked | records of kind `brief`, named `<program>/<step>` |
| The brief that mends a step's pull request | records of kind `brief`, named `<program>/<step>/fix`, and a file under `briefs/` in the data folder, named by the version and a part of the words' digest, and never written over |
| A plan, as it was when the program was made from it | records of kind `plan`, named after the program |
| Pull requests | one `gh pr list` call, and one more for the checks of those that are open. `gh` is the only process it starts |
| Runs | the engine's registrations and journals under the data folder, read only |
| The code | `conductor/src/` |
| The tests | `conductor/test/` |

The conductor may import `records/`. It never imports `engine/` or `server/`; the few engine rules it needs are copied, each marked where it is copied from.

## Commands

`put`, `add`, `plan`, `status`, `dry`, `done`, `rule` and `fix` read and write the records file (`--db <file>`, else the machine's). A program is found by its name; `--project <p>` says which when two projects keep one of that name. `add`, `plan`, `done`, `rule` and `fix` take `--who <text>`.

```
npm run conduct -- check <file>
```
Checks a program file. Prints every problem and exits 2, or prints the order of the steps and the longest chain.

```
npm run conduct -- put <file>
```
Checks, then writes the program to the records over its current version. The project is the repository the program's `repo` is in.

```
npm run conduct -- add <program> <brief file> --id <step> --branch <branch>
    [--needs merged:A,done:B,ruled:x] [--what <text>] [--on claude|codex] [--cap <n>]
    [<the session's engine options, by the flags they print as>]
    [--new --repo <dir> [--base <branch>] [--at-once <n>]] [--project <p>] [--who <text>] [--show]
```
Makes a brief file a `session` step at the end of a program, without writing JSON by hand.

- The brief must be there, be UTF-8 with no NUL and not be empty. The step's `brief` is its full path with forward slashes, since the printed command may be run from another folder. A path given to `add` is read from the folder `add` runs in.
- The words are kept too, as a record of kind `brief` named `<program>/<step>`, so what was asked for can be read after the file has changed or gone. The brief is written first. If the program is then refused, it says that the brief was kept and the program was not changed.
- The whole new program is held to `check`. Every problem is printed at once, and then nothing is written.
- A name, path or option value the printed command could not say is refused (see Printed commands below). A branch is held to the letters git and a shell both take.
- It writes over the version it read. If somebody wrote meanwhile, both land, the program is split and it exits 3. A program that is split already is refused, with the commands that settle it.
- `--new` makes the program with this as its first step (`base` is `main` unless named) and is refused when the program is kept already. Its name is letters, digits, dots, dashes and underscores.
- `--show` does all of it but the writes.

It prints the step, the version written, the engine command, the worktree to make first if it is missing, and the `status` command. It starts nothing, asks GitHub nothing and pays for nothing.

```
npm run conduct -- plan <program> <plan.md> [--repo <dir>] [--base <branch>] [--at-once <n>]
    [--project <p>] [--who <text>] [--show | --draft] [--json] [--expect <digest>]
```
Makes the program from an approved plan, or brings it up to the plan. See [A plan becomes a program](#a-plan-becomes-a-program).

### A plan becomes a program

The plan says its steps in one table under a heading `Steps`, at any level. A whole plan:

```markdown
# Bookmarks

## Steps

| Step | Kind | Tasks | Needs | Cap | Branch | What |
|---|---|---|---|---|---|---|
| * | | | | 22 | | |
| store | | 1, 2 | | | bookmarks-store | the file and its reader |
| list | | 3 | store | 12 | bookmarks-list | the screen |
| look | you | | list | | | try it on a phone |

## Task 1: The file

...

## Task 2: The reader

...

## Task 3: The screen

...
```

```
npm run conduct -- plan bookmarks docs/bookmarks.md --repo . --show
npm run conduct -- plan bookmarks docs/bookmarks.md --repo .
```

The first says what it would write. The second keeps the plan's words, writes the program, and prints the `status` and `dry` commands that come next.

**The table.** Each row is a step. The heads are a step's fields, in any case and any order: `Step` (the id), `Kind`, `Tasks`, `Needs`, `Cap`, `Branch`, `What`, `On`, `Brief`, and every [engine option](#the-model) by its field or its flag without the dashes (`readOnly` or `read-only`).

- `Kind` is `wave`, `session` or `you`; empty is `wave`.
- `Needs` are words with commas. A step said alone, `store`, is `merged:store`, or `done:store` for a `you` step. `merged:`, `done:` and `ruled:` are taken as they are.
- A row whose step is `*` holds for every row of a kind that takes the field and leaves it empty. It cannot say `Step`, `Tasks`, `Needs`, `Branch`, `Brief` or `What`, and there is one at most. A value there that no row's kind takes is a problem.
- A flag is `yes`, `no`, `true` or `false`. Code marks are taken off a cell, and `\|` is a bar in one.
- A `Brief` is read from the repository and written as its full path.
- The table is read as GitHub reads one. A table or a heading in a code fence or an HTML comment is not read, and a `Steps` heading under a task's heading is that task's own. `engine wave` does read a task's heading in a comment, so a row that names such a task is a problem. So is a line that starts with inline code in three backticks: the engine's kit takes it for a fence.

**Nothing is guessed.** An unknown head, a task with no heading in the plan or two, a task in two rows, a row that a blank line has cut off the table (any line of the section with a bar between words, unless written `\|`) and whatever `check` refuses are problems, each with its line in the plan, all at once, and then nothing is written. A task's heading is the one `engine wave --task` finds: `## Task <name>: <title>`. A task that no step names is only said.

**A program that is there** is changed, not made anew. Its `repo`, `base` and `atOnce` hold unless given. A row takes the place of the step with its id, whole. A step no row names is kept, after the plan's steps, and said: `add` may have brought it. No step is ever dropped, so a step renamed in the table leaves the old one to take out by hand, and it is said when both name a task.

**What it says.** New steps, changed ones field by field (`changed list: cap 12 -> 22`), kept ones, notes and the program as JSON. A step whose branch, tasks, kind or brief changed gets a note, since the conductor knows a step's work by its branch: it is not asked here whether the step has run. So does a `you` step with another `What`: a `done` said for it still counts. The versions of the plan's record that are written over are named. No change at all writes nothing. `--show` writes nothing either way.

**A draft.** `--draft` needs no `Steps` section. It prints one to put into the plan: a row for each task, the branch made of the program's name and the task's, `Cap` left empty. A task's needs are read from a line of its own section that starts with `Depends on` or `Needs` and names tasks (`Depends on tasks 1, 2 and 4.`), else it is the task before. It says which is which, what it did not understand of such a line (`1 to 3`), and which tasks it left out because a comment hides them. This is the one place where something is supposed, so look at it.

**For a program that asks.** `--json` gives the answer as one object on standard output, with the same exit codes. Wrong usage is still said on standard error.

| asked | the object |
| --- | --- |
| `--show --json` | `ok: true`, `name`, `project`, `repo`, `base`, `atOnce`, `plan`, `writes` (`program` and `plan`: which of the two records would get a new version), `steps` (`id`, `kind`, `is`, `needs`, `branch`, `on`, `cap`, `then`, and `what` for a `you` step; `is` is `new`, `changed`, `same`, or `kept` for one no row names), `changes` and `notes` (the lines of `--show`, the versions of the plan's kept words that are written over among them), `digest` |
| `--json` | `ok: true`, `name`, `project`, `wrote` (the new version of `program` and of `plan`, null for one that was not written), `split` |
| either, with a problem | `ok: false`, `problems`, `draft`: null, or for a plan with no table under `Steps` the one `--draft` makes, as `text` to copy and `says`, what to look at in it |

`--expect <digest>` writes what was looked at and nothing else. The digest covers the plan's bytes, the versions of the program and of the plan's kept words that are written over, the options (`--who` too) and the whole new program. It is worked out again while the write lock of the records is held. If it is another one the command says which of these differ, exits 2 and writes nothing; and the plan's words and the program are then written both or neither. Give it the same options as the look.

### Printed commands

A step's engine command is a list of arguments first (`engineArgs` in `src/main.ts`: from `brief` or `wave` on, with what the step does not name listed beside it), and the printed line is made from that list. A program that starts a step with no shell takes the list.

The line means the same in PowerShell and in Bash. A word is left bare when no shell touches it, else put in double quotes when nothing in it is special there, else in single quotes. Some words have no such form: one with a double quote, a line break or another control character, one with a `'` beside `$`, `!`, `\` or a backtick, `--%`, one with a space that ends in `\`, and on Windows one that starts with a single slash or has one after `=`, since Git Bash rewrites it. The line then has `<write --name by hand>`, naming the field, and is not one to paste as it is. `scripts/probes/conduct-quoting.mjs` shows what each shell gives a program.

```
npm run conduct -- status <name> [--project <p>]
```
Prints each step's state and why, what waits on the developer (with the command to answer it), and what may start now (with the exact engine command, and the worktree to make first if it is missing). In the list of steps, words from a run or a program stay on their own line: a line break is printed as a space and other control characters are left out. The `--project` and `--db` it was given are in the `fix`, `done` and `rule` commands it prints, so that a copied one finds the same program.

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

```
npm run conduct -- fix <name> <step> [--on claude|codex] [--project <p>] [--who <text>]
```
Makes the brief that mends a pull request that cannot be merged, and prints the engine's command for it. See [A pull request that cannot be merged](#a-pull-request-that-cannot-be-merged).

```
npm run conduct -- whatif <program.json> --facts <facts.json> --change <change.json> [--json]
```
What a decision would unlock, from three files and nothing else. See [What if](#what-if).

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
| `review` | `--review` | wave | `claude`, `codex` or `none` |
| `reviewCap` | `--review-cap` | wave | a whole number, 1 or more |

A wave with `then: pr` is reviewed as a whole branch before its pull request is opened, by the vendor that did not build unless `review` says otherwise, with a cap of its own ([the engine's rule](../engine/README.md#the-review-before-a-pull-request)). While that review runs the step is `running`; where it stops or does not approve, the step is `stopped`. Where it never began, the step waits for its pull request, and the words say that the branch was not reviewed, with the command that reviews it. `dry` counts its calls once for each such wave, up to `reviewCap`, and has no figure for its minutes or its window points.

The names say what an option does, never which vendor: `on` alone names the vendor, and the engine maps each option to that vendor's seat. `check` holds each value to its shape only. Which options go together (`then` with `readOnly`, say) is the engine's to rule when the command runs, so that rule lives in one place. The table is `ENGINE_OPTIONS` in `src/program.ts`; a new engine option is one row there.

A need is `merged:<step>` (a wave or session step with a merged pull request), `done:<step>` (any step) or `ruled:<name>` (a ruling record, not a step). A step id and a branch are each used once, and so is a step's folder: `a/b` and `a-b`, or two branches that differ only in case, are refused together. Needs may not form a circle.

States:

| state | meaning |
| --- | --- |
| `done` | a pull request merged into `base`, or the developer said a `you` step done |
| `running` | the newest run is live |
| `in review` | a pull request into `base` is open |
| `stopped` | the newest run ended without finishing, or died; it may ask questions. After a review that died, or a run that died over finished work, `status` prints no start |
| `ready` | every need holds and nothing has started it (owned by the conductor, or by the developer for a `you` step) |
| `waits` | a need does not hold, or a finished run has no pull request yet; each blocker is named |
| `not known` | a fact it leans on could not be read |

For a wave or session step the first rule that applies wins: pull request list not known, then a merge into `base` (done whatever the runs say), then a list cut at its limit when the branch was not asked for by name (whatever the list holds for it), then the newest run not known, then a live run (running), then an open pull request (in review), then a run that did not finish (stopped), then the needs. A run that ended at `precondition` never began and is ignored.

A branch review that is not approved (the engine's next is `fresh-review` or `adjudicate`) is stopped, and its reason is shown as why, not as a question. One called complete by an engine from before 12-23-26 is not known: that engine could not tell an approval whose artifact was not written. Such a run has surely ended, so its step is still `in review` while it has an open pull request. With none open the run is in the queue to be looked at, and the step holds no slot.

Where a pull request is to be merged or opened, the state and the queue say beside it what the step's newest review came to, whatever runs came after it: that it is not approved and why, that it did not finish (it stopped at a question, was capped, was ended by hand or died), or that it is not known whether it approved. They also say that a run came after it, even when it approved. When the newest run is no review and what it came to is not known, that is said too. Where a run is complete after a wave that is not, by the newest run of the wave, the step still waits, and it says that not all of its work may be on the branch, and which run to see to, in place of asking for the pull request.

Facts it reads, each of which may be not known:

| fact | from |
| --- | --- |
| pull requests | `gh pr list --state all --limit 300`, and when the list is cut at the limit one `--head <branch>` call per step branch that shows no merge into `base` in it |
| checks and conflicts | `gh pr list --state open --base <base> --limit 100`, only when a step has a pull request open into `base` |
| rulings | records of kind `ruling` in the project |
| dones | records of kind `done`, named `<program>/<step>` |
| runs | `engine-runs/*.json` registrations whose repo is the step's folder, each run's `journal.jsonl` and `result.json` (from the copy the engine keeps under `engine-runs/<run id>/` once the run folder is gone), and whether its owner process is alive |

All the `gh` calls of one look have 75 seconds together, also those for single branches and for the checks. Each is given what is left. With nothing left none is made, and what it would have said is not known, with "GitHub was slow". The server ends a look at 90 seconds, so a slow GitHub costs the page some facts and not the whole build.

A step's folder is a worktree beside the repository, named `<repo folder>-<branch>` with `/` in the branch written as `-`. A relative `repo` is taken from the folder the conductor runs in.

```mermaid
flowchart TD
  P["program (records, kind program)"] --> S
  GH["gh pr list"] --> F["facts"]
  R["rulings and dones (records)"] --> F
  E["engine run folders"] --> F
  F --> S["state per step, derived each time"]
  S --> Q["waiting on you: mend, merge, answer, open a pull request, you step, ruling"]
  S --> M["may start: ready steps up to atOnce less running"]
  S --> D["dry: forecast with costs table"]
  M --> C["prints the engine command; starts nothing"]
```

A step that is not known only through a need does not hold a slot. A step not known through its own pull requests or runs may be running, so it does, unless its newest run surely ended and only what it came to is not known.

## A pull request that cannot be merged

For the steps with a pull request open into `base`, one more `gh pr list` asks what its checks came to, for the commit it stands at now, and whether it has conflicts. The step stays `in review`, and what other steps wait for is still the merge. What waits on you changes:

| GitHub says | on your queue |
| --- | --- |
| a check failed, also while others still run, or there are conflicts | `red`, in place of the merge, with what failed |
| the checks still run | nothing yet: the step says that they run |
| all passed | the merge |
| there are no checks, one waits for a person on GitHub, one failed in one run and passed in another, or it could not be read | the merge, and its words say which |

A check counts by its newest. A workflow that runs for both `push` and `pull_request` gives two runs with checks of one name, and `gh` does not say which run is which: where the newest is good and one of the same name in another run failed (not only cancelled), it is not known, and the check is named. `WAITING` is a check that a person on GitHub has to let go on: it is named beside the merge once no other check runs. `SUCCESS`, `NEUTRAL` and `SKIPPED` are good, every other end is a failure, and a word that is not in the table (`src/checks.ts`) is not known, never passed, also where a newer run of the same name is good. So are the checks of a pull request with 100 or more of them and none failed, since `gh` lists no more than that. Whether there are conflicts is not known while GitHub works it out: that is said and holds nothing back. The list and the checks are two questions: where they name another head for one pull request, it moved while it was read, and neither its checks nor its conflicts are known. The same goes where either answer has no whole commit id.

Under a red one stands the way on, the free one first:

```
gh run rerun <run> --failed --repo <owner/repo>
npm run conduct -- fix <program> <step>
```

A check can fail by chance, so run it again first. For conflicts there is only the second. A failed check whose address names no run of this repository cannot be run again from here and has no log for the brief: its address is printed (`# see <address>`), and `fix` says when it has no log at all. When the step's newest run stopped or died, the red one names it: see to that run before you start another beside it. While a run of the step is live, the step is `running` and nothing is offered.

`fix` writes the brief and starts nothing. The brief says which pull request, branch and base, what failed, and what to do: find the cause, mend it on this branch, and change nothing when the cause is not in it. For conflicts: merge the base in, never rebase. A seat that cannot tell which side is meant takes the merge back before it asks, since the engine commits what a seat leaves, with the conflict markers in it. The end of each failed job's log goes with it (`gh run view --job <id> --log-failed`), up to 8 of them, 12,000 characters each and 40,000 in all. What was cut, or could not be read, is said. A log is somebody else's text: it stands in a fence that it cannot close, marked as data, and no part of it goes into a command. Characters that are not seen and hide or turn the text around them are taken out of it and of the checks' names, so the person who says yes reads what the seat reads.

With `--json` it prints one object and no text: the record and its `version`, the brief's `file`, its words and their sha-256 (`digest`), the engine's arguments as a list (`args`), which logs are in it (`logs`, each with what was cut or why it is not there, and `noLog`), the `standing` it was made from, and `against`, what stands against a start now with the free command that settles each. That holds one thing more than the text, which leaves it to you: whether the step's folder is at the very commit of the pull request. It is read from git's own files (`src/tip.ts`, no git is started), and where they do not say it, that is against it too. A refusal is `{ "ok": false, "problems": [...] }` with exit 2. The inbox page is what asks for it.

The command is that of a session step with this brief: one call, `--then push`, in the step's folder, on the vendor that the step's `on` or `builds` names. Where it names none, say `--on`. **Conflicts go to Claude alone**: git keeps a merge under way in its own folder, where a Codex seat cannot write from a worktree, so for a step that Codex built say `--on claude`. For who has only Codex, the refusal also prints the three `git` commands that do it by hand. Before the command stands what you do first: make the folder if it is gone, switch it to the branch if it is on another, bring it to where the pull request stands, with nothing uncommitted, and where it is ahead (a fix that was committed and not pushed) push that instead of paying again.

## What if

Several things wait on you. `whatif` says what one decision would open, now and further on, and what would still not open. It reads a program, a file of facts and a file with the change, works everything out as given and again as supposed, and prints the difference. It opens no records, runs no `gh`, looks in no run folder and reads no clock, so the same three files always give the same bytes.

It is a projection. It gives no permission, prints no command and starts nothing. `status` and the [atlas](../atlas/README.md) say what is so now.

With this program, where the review needs both the merge and a ruling:

```json
{ "version": 1, "name": "lantern", "repo": ".", "base": "main", "atOnce": 2, "steps": [
  { "id": "signal", "kind": "wave", "tasks": "1,2", "branch": "lantern-signal", "cap": 20 },
  { "id": "review-signal", "kind": "session", "branch": "lantern-review", "needs": ["merged:signal", "ruled:evidence-format"] },
  { "id": "lens", "kind": "session", "branch": "lantern-lens" },
  { "id": "docs", "kind": "wave", "tasks": "3", "branch": "lantern-docs", "cap": 10 }
] }
```

these facts, where `lens` is worked on outside the engine:

```json
{ "version": 1, "rulings": [], "done": [], "runs": [], "holds": [{ "step": "lens", "who": "lane two" }],
  "pullRequests": [{ "number": 41, "state": "OPEN", "headRefName": "lantern-signal", "baseRefName": "main", "mergedAt": null, "url": "https://example.com/lantern/pull/41" }] }
```

and this change:

```json
{ "version": 1, "changes": [{ "ruled": "evidence-format" }] }
```

nothing becomes ready, and it says why:

```
Still waits
  review-signal: ruled:evidence-format would hold, and that alone does not free it. Left
      merged:signal (a person): signal has pull request #41 open, not yet merged into main
```

With the merge supposed as well:

```json
{ "version": 1, "changes": [{ "ruled": "evidence-format" }, { "merged": "signal" }] }
```

the review opens, and takes the one place left:

```
Would become ready
  review-signal  (waits before); a place would be free

Places
  as given: 2 at once; taken by lens (held by lane two)
  supposed: 2 at once; taken by lens (held by lane two)
  review-signal: a place would be free. As given it was not ready
  docs: crowded out by lens (held by lane two), review-signal (ahead of it in the order). There was a place for it before

Further on, each line assuming the ones before it
  1. if review-signal were merged: docs would have a place
  2. if all that, and docs were merged: nothing more
```

### The facts file

`version` (1), and five facts. Each is a list, or `{ "notKnown": "<why>" }`. One that is left out is not known. Only an empty list says that there is none. Unknown keys are refused, and every problem of all three files is reported at once with exit 2. Each file is UTF-8. A key given twice in one object is refused, and so is a line break or another control character in a name; a question, a `what` and a `notKnown` may have them, and are printed on one line.

| key | holds |
| --- | --- |
| `pullRequests` | what `gh pr list --state all --json number,state,headRefName,baseRefName,mergedAt,url` gives (`headRefOid` and `isCrossRepository` may be there). For a list that was cut: `{ "list": [...], "truncated": true, "complete": [<branches asked for by name>] }`. A plain list of 300 or more is taken as cut. A shorter one is taken as whole, and `gh` gives 30 unless it is told a limit |
| `rulings` | names of the rulings made |
| `done` | ids of the `you` steps said done |
| `runs` | per step id a list of runs, newest first: `runId`, `ended`, `how`, `what`, `asks`, `ownerAlive`, `next`, `stopPoint`, each but the id a value or `{ "notKnown": "<why>" }`. `{ "runId": "r1", "ended": false, "ownerAlive": true }` is a run at work. With `next` `fresh-review` or `adjudicate` (a review that is not approved) the run is stopped whatever `what` says, and `why`, a string that may be left out, is its reason. Only those two say that a run is a review. A step left out is not known; `[]` in place of the object says that no step has a run |
| `holds` | who holds a step outside the engine: `step`, `who`, and `from` for where that was said |

### The change

All the changes in the list are applied together, and their order makes no difference.

| change | supposes |
| --- | --- |
| `{ "ruled": "<ruling>" }` | the ruling is made |
| `{ "done": "<you step>" }` | the developer said it is done |
| `{ "merged": "<step>" }` | its pull request is merged into `base`. It says whether one is open now: with none open it supposes the work and the review as well. A run of the step stops counting, as for any merge |
| `{ "order": [<every step id>] }` | the steps stand in this order in the program |
| `{ "atOnce": <n> }` | that many run at once |
| `{ "held": "<step>", "who": "<who>" }` | somebody takes it. If somebody else holds it already both are named, and the step still has one place |
| `{ "released": "<step>" }` | whoever holds it gives it back |

Refused: a step or a ruling the program does not name, a wave said done, a step merged already, a step released that nobody holds, an order that is not every step once, and the same thing twice. A change that is so already is allowed, and is said to alter nothing. Where that is not known, `altered` is `"not known"`.

The conductor does not follow the file's order as it stands. Of the steps whose needs are all placed it takes the one earliest in the file, again and again, so no step goes before one it needs. `order` moves the steps in the file, and the order followed is printed on both sides. Only who gets a place, and the order of your queue, hang on it.

### What it says

- **Ready and room are two things.** Ready is the state, as `status` has it. Room is `atOnce` less what runs and what is held. A held step takes a place in every state but done and is never an opening itself, as in the atlas. Who is crowded out is named, with everything that has a place or is ahead for one.
- **Not known stays not known.** A step that is not known neither opens nor closes, and is listed with what keeps it so. Where a step that may be running, may be held, or may be ready and is ahead in the order could take the last place, whether there is a place is not known. `status` passes over a step that is not known, so it can offer a start where this holds back.
- **As given** may be not known too. `placeBefore` says what place a step had, and `before` whether an item was on your queue; each says `not known` where that is so, never no.
- **Further on** supposes what opened done, layer by layer, each layer assuming the ones before it. It says who would become ready, who would get a place or lose it, and who would still have none. Opened is what became ready or got a place. A step with no place is not supposed done until it has one. A held step is named with who holds it: it is no opening, and is supposed done by its holder. What had a place as given and kept it is not supposed done. "Nothing more" means that no state and no place would move.
- **Would wait on you** is the queue of `status`, named and not ordered: there is nothing to do yet.
- **The forecast** is the one of `dry`, on both sides, with the costs table. A difference is never one range taken from the other: it is the forecast of just the steps whose work is no longer counted. If one of those has no figure, or may be done already, or a side has no figure, the difference is not known. Two finishes are compared only when the longest chain is the same one and every step in it is known. `atOnce`, the order, holds and the wait for a ruling are not in the forecast, so a change to those moves no figure, which does not say that nothing gets faster.

A pull request from the step's branch into another base is not looked at, as in `status`. The atlas withholds a start for one.

## Guarantees

- A fact that cannot be read is not known, never done and never not done, and a step that leans on it is not known. Proved in `conductor/test/state.test.ts`.
- The state is pure: the same program and facts give the same states, and the inputs are not changed. Proved in `conductor/test/state.test.ts`.
- A merged pull request into `base` makes a step done whatever the runs say; one merged elsewhere, or closed, does not. Proved in `conductor/test/state.test.ts`.
- A pull request list cut at its limit never makes a step look ready or in review when another pull request of its branch may be cut away; a targeted call per branch settles it, and a failed call leaves only that step not known. Proved in `conductor/test/state.test.ts`, `conductor/test/facts.test.ts` and `conductor/test/main.test.ts`.
- Nothing starts when the pull request list is not known, and no more than `atOnce` start. Proved in `conductor/test/state.test.ts`.
- A program that fails its check is refused with every problem, as a value and never a throw: bad JSON, unknown keys, wrong types, wrong fields for a kind, duplicate ids, branches or folders, bad task names, needs on missing steps, and cycles (exactly the steps in the circle are named). Proved in `conductor/test/program.test.ts`.
- Reading runs writes nothing, and a run that cannot be read is never taken for no run. Proved in `conductor/test/runs.test.ts`.
- `gh` is the only process started, and by `facts.ts` alone; the conductor imports `records/` and never `engine/` or `server/`. Proved in `conductor/test/main.test.ts`.
- A check's word that is not known never makes a pull request look good, what could not be read is never "none", and a run's or a job's number is taken only from an address of the pull request's own repository. Proved in `conductor/test/checks.test.ts`.
- A log in a brief cannot close its fence, and nothing of it is in a printed command. Proved in `conductor/test/fix.test.ts`.
- `status` prints the engine command with only the flags the step names, a plan path resolved against the repo, and a continue command that matches what the engine accepts. Proved in `conductor/test/main.test.ts`.
- A printed engine command read back by PowerShell and by Git Bash gives the arguments of `engineArgs`, and every word with a form arrives whole. Proved in `conductor/test/command.test.ts`, where each shell is there.
- Every forecast figure carries its source, and a costs table with a figure that has none is refused. Proved in `conductor/test/forecast.test.ts`.
- What `whatif` says would open opens in every world its facts allow, and what it says is shut is shut in every one. Made-up programs with holes in their facts are held to every way of filling the holes, further on as well. Proved in `conductor/test/whatif-worlds.test.ts`.
- `whatif` prints no command, changes nothing it is given, and does its work in a process that may not write, start a process or read the records. Proved in `conductor/test/whatif.test.ts` and `conductor/test/whatif-command.test.ts`.
- `add` writes nothing when anything is wrong, keeps the brief's bytes before it writes the program, writes over the version it read, and prints only a command that reads back as it says. Proved in `conductor/test/add.test.ts`.
- `plan` writes nothing when anything is wrong and says each problem with its line, never drops a step, keeps the plan's words before it writes the program, and writes over the version it read. With `--expect` it writes only what was looked at, whole or not at all. Proved in `conductor/test/plan.test.ts`; how the table and the tasks are read, in `conductor/test/planfile.test.ts`.
- `done` and `rule` write through the records' own `put`, so who, when and where are kept; saying done twice writes once. Proved in `conductor/test/main.test.ts`.

## Execution boundary

The conductor records programs, plans, briefs, completions and rulings through records, and writes the brief of a `fix` to a file in the data folder. It reads GitHub and the run folders to calculate status. A person or authorized session chooses whether to execute a printed command. The inbox shows programs, and a paired browser can start a step from its page; the conductor itself starts nothing. Forecasts are estimates, and automatic launch remains [future work](../docs/roadmap.md).

## Code map

| file | what it does |
| --- | --- |
| `conductor/src/main.ts` | The command line, the text of `status` and `dry`, the engine commands printed for a step, and the writes of a program, a done and a ruling (through the records). |
| `conductor/src/add.ts` | `conduct add`: reads a brief and the kept program, holds the whole new one to the check, and writes the brief and the program through the records. |
| `conductor/src/plan.ts` | `conduct plan`: makes the whole new program from the plan's table and the kept one, says what changes, and writes the plan's words and the program through the records. |
| `conductor/src/planfile.ts` | Reads a plan as text: its task headings, the table under Steps, the steps the rows say, and a draft of the table. Pure. |
| `conductor/src/make.ts` | What `add` and `plan` share: their arguments, the checks of a printed command's words, and reads of the records. |
| `conductor/src/checks.ts` | What the checks of an open pull request came to and whether it has conflicts, from what `gh` gave; the run and the job in a check's address. Pure. |
| `conductor/src/fix.ts` | `conduct fix`: the failed jobs' logs, the brief that mends a pull request, and its command, as text or as one object. |
| `conductor/src/tip.ts` | The commit a branch stands at, and whether a review read all of it, from git's own files. |
| `conductor/src/program.ts` | Reads and checks a program as text; puts steps in an order that respects needs and finds the longest chain. Pure. |
| `conductor/src/state.ts` | The reducer: each step's state, the queue of what waits on the developer, and which steps may start. Pure. |
| `conductor/src/facts.ts` | Reads pull requests and their checks through `gh`, and rulings and dones from the records. Read only. |
| `conductor/src/runs.ts` | Reads the engine's registrations and journals for one folder, and whether a run's owner is alive. Read only. |
| `conductor/src/known.ts` | The `Known<T>` value: a fact, or why it is not known. |
| `conductor/src/forecast.ts` | The forecast: calls, minutes, window points, sittings, earliest finish. Pure. |
| `conductor/src/costs.ts` | The costs table, each figure with its source, and the check that refuses one without. |
| `conductor/src/given.ts` | Reads and checks the facts file and the change file of `whatif`, as text. Pure. |
| `conductor/src/whatif.ts` | The comparison: the facts as given and with a change supposed, places with holds counted, and the difference. Pure. |
| `conductor/src/whatif-text.ts` | The comparison as text. Pure. |
