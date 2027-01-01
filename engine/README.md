[Centimanus](../README.md) / [Reference](../docs/README.md)

# Workflow engine

Run a single brief or a workflow with roles assigned to Claude Code and Codex. The engine claims the checkout, reserves attempts, records outcomes and can reuse a matching sequence of successful calls when you continue.

[First brief](../docs/runs.md) · [Commands](#commands) · [Seats](#seats) · [Run folder](#files-a-run-leaves) · [Proofs](#guarantees)

> **Before launch**
>
> A seat uses your vendor login. A cap counts reserved attempts, including retries. A Claude launch may also make a paid Haiku freshness call outside that cap and journal. Inspect the target branch and permissions before starting. A writable brief can create a commit.

## At a glance

| What | Where in code |
| --- | --- |
| Command line, one entry for every command | `engine/src/main.ts` |
| Reserve, call, journal, commit and finish | `engine/src/runtime.ts` |
| Checks before anything is paid for | `engine/src/preflight.ts` |
| Usage windows and the limit on them ("room") | `engine/src/seats/room.ts`, `engine/src/budget.ts` |
| Claude and Codex seats, and the fake seat for tests | `engine/src/seats/` |
| One checkout, one owner | `engine/src/checkout.ts` |
| The journal, one file per run | `engine/src/journal.ts` |
| Going on from a run that ended | `engine/src/continue.ts` |
| A run paid for again from one of its calls | `engine/src/branch.ts` |
| One brief on either vendor | `engine/src/brief.ts`, `engine/workflows/brief.js` |
| A pair: one vendor builds, the other writes the checks | `engine/src/pair.ts`, `engine/src/pairsteps.ts`, `engine/workflows/pair.js` |
| A wave of a plan's tasks | `engine/src/wave.ts`, `engine/src/kit.ts` |
| A launch looked at first, and held to what was seen | `engine/src/show.ts` |
| What a push would take, looked through first | `engine/src/outgoing.ts` |
| Commits made for a seat | `engine/src/seatcommit.ts` |
| Telling the inbox to look | `engine/src/post.ts` |
| Where the engine keeps its files | `engine/src/paths.ts` |

## Commands

Run from the repo root as `npm run engine -- <command> ...`. Paid commands are marked. Ask before running one, and name the cap.

### seats

```
npm run engine -- seats <script.js> --cap <n> [run's options]
```

Prints who runs each seat, on which model and effort, with each seat's permissions and the cap. It checks nothing, runs nothing of the script and pays for nothing. It is what a paid-run ask shows.

### run (paid)

```
npm run engine -- run <script.js> --cap <n> [--args <file>] [--seats <file>] [--fallback]
                      [--builds claude|claude-only|codex|codex-only]
                      [--cwd <dir>] [--run-dir <dir>] [--add-dir <dir>]...
                      [--timeout-min <n>] [--at-once <n>] [--permission-mode <mode>]
                      [--default-context] [--hold-max-min <n>] [--wait]
```

Runs a workflow script. `--cap` is the most paid attempts the run may make, and there is no default. `--seats` is a JSON seat map. Without it, a kit script (`sdd-task`, `sdd-wave`, `branch-review`) runs on the kit's default seat map and any other script runs on Claude alone. `--fallback` sends the seats of a vendor that has no room, Codex or Claude, to the other for the rest of the run ([what goes where](#seats)). At the start they go at once. Later in the run, on either vendor, a call first waits where the window resets within `--hold-max-min`, and the seats go past that, or when the vendor refuses a call for usage. Without it such a run stops at precondition. `--builds` picks who takes the kit's build seats. `--timeout-min` is thirty by default, and `--at-once` is four. `--hold-max-min` is how long a call waits for a vendor's window to reset (330 by default, 0 never waits). `--wait` starts a run that Codex's or Claude's window has no room for when the reset is within `--hold-max-min`: the vendor keeps its seats, a fallback named or not, and the first call on it waits for the reset. Without it, such a launch is refused, and the refusal names the limit and the command that changes it, `--wait` and the reset time. Claude's room is read after the freshness ping, and nothing known of its windows lets the launch start.

### wave (paid)

```
npm run engine -- wave --plan <plan.md> --task <n[,m...]> --repo <dir> --cap <n>
                       [--name <wave>] [--budget <b>] [--carries <text|@file>] [--commit <mode>]
                       [--kit <dir>] [--retries <n>] [--then push|pr]
                       [--review claude|codex|none] [--review-cap <n>] [run's options]
```

One command for a wave of a plan's tasks. It needs the kit's folder each time, from `--kit` or `CENTIMANUS_KIT` ([where it comes from](../docs/runs.md#where-a-waves-kit-comes-from)). It installs the kit in the repo if it is not there or is older, builds the wave's args with the kit's own builder, runs the wave, and goes on by itself from calls that failed, `--retries` times (one by default). A stop that asks something is never gone on from without its answer: the questions and the command that answers them are printed. `--then push|pr` is a go-ahead given at launch for a wave that came out complete: `push` pushes its branch, and `pr` has the whole branch reviewed first and opens a pull request only when that approves. It never merges, and [what goes out is looked through first](#outgoing). Exit 0 means complete, and with `--then` that it was pushed; 3 means it needs an answer or a ruling, or was not approved.

#### The review before a pull request

- **Who.** The vendor that did not build, read from the seat map of the wave: who has the implementer's and the fixers' labels. When both build, the one that does not take the implementer. `--review claude|codex` names it, and a review by the vendor that built says that it is not independent. The review's own fixes are the builder's. With `--fallback` the builder's seats may go to the reviewer in the middle of the wave. Where that vendor then built every commit of the branch, the two change places: the one that was to build reviews, and the other fixes. The look names both before the start, and where the builder has no room as it is made, it says first who reviews then. Where both built, or not every commit's builder is known, the reviewer stays and the review says that it is not independent, before it is paid for and at its end. An attempt that was refused for usage and left nothing behind is nobody's work. A run that goes on from another and finds its work in the tree, not committed, commits what was built there: who built in that run built these commits too, as far back as it goes. Where a run on the way cannot be read, who built is not known. `--review none` opens the pull request with no review, and the look says so.
- **What.** The kit's `branch-review` on every commit from the merge base with origin's default branch to the commit the wave ended at, held to the wave's plan. The reviewer is told which of the plan's tasks the wave ran, and that what the others ask for is no missing work. It reads the plan as it was when the wave was launched: a copy is kept in the wave's run folder (`review-plan.md`), so an edit meanwhile changes nothing, and a launch that cannot keep it is refused. The kit writes its reports in a folder beside the wave's; no review file goes into the repo.
- **One yes.** `--show` names the reviewer and why, each role's seat, and one `cap` that is both together; `--review-cap` is the review's own (8 when it is not named). Whatever would stop the review later is a problem of the look, so a wave is not paid for whose branch could not be reviewed. The digest covers the review's script, plan, seats, the rows of their vendors (so their models), cap, options and the branch the pull request goes into. A vendor that the wave does not need, or can do without by its fallback, is asked for the review: signed out it is a problem, and with no room now a note: the review is held to the room there is once the wave is complete, and with `--wait` it waits.
- **A run of its own.** It has its own id, journal, inbox row, room check and kept result, and starts once the wave gave its checkout back. Calls that failed are made again as often as the wave's (`--retries`), inside its cap. `--run-id-file` holds the wave's id.
- **What is pushed.** Only the commit the review approved, by its sha, never by force. A commit made since, a tree that is not clean (by the same rule as before a run), another branch to go into than the look named, or a result that is gone, cannot be read or does not add up: nothing is pushed, it exits 3, and the command that goes on is printed. Minor findings stop nothing, and how many there are is said. A pull request that is open already from the branch into the same base is updated by the push, and its address is said. Where an approved commit did not get out, or has no pull request, the free commands that push and open it are printed before the one that pays for the review again.
- **One stop ends all of it**: Ctrl-C, or `stop` of either run, also in the moment between the two. It is asked for a last time once HEAD and the tree are read and what goes out is looked through, right before the push. A push that is under way is let finish, and no pull request follows it.
- **When no review came of it** (no room by then, or a stop between the two), the wave is complete and its branch not reviewed: `conduct status` says so with the command that reviews it, which is kept in the wave's `run_start`.

`--review` and `--review-cap` do nothing on a wave without `--then pr`.

### review (paid)

```
npm run engine -- review --repo <dir> --plan <plan.md> --cap <n> [--on claude|codex] [--then push|pr]
                         [--show | --expect <digest>] [--run-id-file <file>] [run's options]
```

The same review by itself, of the branch as it is checked out: after a wave whose review did not approve, or for a branch made by hand. The kit must be installed in the repo. Without `--on` the reviewer is the vendor that did not build, told from the runs that made the branch's commits. When they do not cover every commit, or both vendors built, it asks for `--on`. Its reviewer is told that the branch may be one part of the plan. Exit 0 means approved, and with `--then` that it was pushed; 3 means not approved. Without `--then` an approval prints the free commands that push the commit and open its pull request.

### brief (paid)

```
npm run engine -- brief <file | -> --on claude|codex --repo <dir> --cap <n>
                        [--model <m> | --tier <probe|small|build|top>] [--effort <e>]
                        [--name <text>] [--read-only] [--web]
                        [--then push|pr] [--fallback] [--show --seats-only] [run's options]
```

Runs one free-form brief (a file, or `-` for stdin) as one call on either vendor, through the same path as `run`. A writable brief's seat is told not to commit, and the engine commits what it left, for either vendor and in any folder. `--read-only` commits nothing: Codex reads in its read-only sandbox, and Claude gets Read, Glob and Grep and nothing else, so it runs no command, no `git` and no test. Its prompt says so, and what it could not do for want of one goes in its `LEFT:` line. The tree is looked at after the call all the same, and a dirty one is reported. `--fallback` is for a brief on either vendor: with no room there it goes to the other's own default for a brief (Codex `gpt-6.3-astra` high), or from Codex to Claude Opus high. `--tier` takes the vendor's model for a [model tier](#seats) in place of `--model`; both are refused. Its effort is `--effort`, else the tier's own, else the brief's default (high).

`--web` splits a brief into a reader and a writer, so the seat that reads untrusted pages never holds a shell or a pen (#113). The reader goes first: on Claude it gets WebFetch, WebSearch, Read, Glob and Grep, with no Bash, Edit or Write; on Codex, live web search in a read-only sandbox. It hands back each page it used, with the words quoted, and what it did not find. A writable brief's writer then gets the brief and those findings, with no web, and does the work; the engine commits only the writer's. A read-only brief's answer is the reader's. A writable web brief makes two calls, so its cap must be 2 or more. A continuation inherits the web setting and answers the reader from the journal. No seat is ever sent the web and write access at once: both adapters refuse it.

The seat may stop to ask. The brief workflow tells it to make the last line of its answer `STOP: <question>`. The run then ends stopped at `STOP`, its work committed as above, and the question is printed, kept in the run's end and shown in the inbox. `continue <run id> --answer "<text>"` goes on in the same checkout: the first call is answered from the journal, unpaid, and one new call is made with the brief, what the seat said and the answer. Exit 0 means complete, 3 means the seat stopped to ask, a call failed, or a commit could not be made.

The seat also ends its answer with `LEFT: <what it did not do, and why>`, or `LEFT: nothing` (#110). A run whose seat says it left part of the brief ends stopped at `LEFT`, not finished: its work is committed, nothing is pushed, it exits 3, and it says what was left and both ways on: `continue <run id> --answer "go on with what is left"`, or open the pull request for what is done. The inbox heads it "Returned with part of the brief not done", and the conductor shows the step stopped with what was left. `LEFT: nothing` reads as complete; a seat that says neither is only "returned", as before. The engine takes the seat's word; nothing judges the work.

### pair (paid)

```
npm run engine -- pair <contract.md | -> --repo <dir> --check <command> --build <command | none> --cap <n>
                       [--builds claude|codex] [--check-min <n>] [--name <text>] [run's options]
```

A pair is meant to be blind: who builds does not know the checks, and who writes the checks does not know the build. What is **shown** is that the checks were written and sealed before anything was built, that none was ever in the builder's folder or in git while it worked, and whether what its calls opened has anything of them. What is **only trusted** is that it did not read them in a way its events do not show: nothing on the machine would stop it. So the words at the end are "no access was seen", and no more.

1. Both vendors read the contract, each alone. Whatever only one of them took from it, whatever the two cannot both be right about, and each demand that they give other examples for, or that a line gives none for, is a question to you. The engine compares the lines and the examples by itself, so the seat that sorts them cannot leave a difference out, and a line that it names twice counts once.
2. One writes checks, one or more for each demand, while nothing is built. The engine seals them and runs them: each must fail at its own assertion, or be true already. It has one repair. A check that the seat put into git by itself ends the pair for good, also where its call failed or was stopped: who builds could find it there.
3. The other builds in a second folder, `<repo>-build-<id>` beside the repository, on a branch `centimanus/build-<id>`. The engine commits what it built, takes the step's branch along, runs `--build` and then the checks there, and takes them out again. Where `--build` changes a file that git tracks the checks are not run, since they would run on other bytes than the commit has: that is the builder's to put right. A builder is told what `--build` printed at its end where that did not pass, or the id and the message of each check that did not, and nothing else of it. It has two rounds of fixing.
4. The builder's vendor names one fault for each demand, a mistake to be put in on purpose. The engine puts each in, one at a time, runs `--build` and the checks, and takes it out. A fault counts as caught only when it built, a check of its demand failed at its own assertion, and the line it changed is known to have run. One that only broke the file as it loads is no catch: where no check passes and each says what it said before the build, or where no function of its file ran any more, or of all that was built where none of that file ever did. The account prints what each check said, so that you can tell a wrong result from an error.
5. The checks are committed over the build, with the project's own commit hooks. Where one of those rewrote them they are run once more as they were committed, and the account says so; not all passing parks the pair. Then what the builder's calls opened is searched, and the account is written: `account.md` in the run's folder.

`--check` runs test files and writes a JUnit report, with `{files}` where they go, for example `"node --test --test-reporter=junit {files}"`. `--build` ends with 0 when the build builds and loads; with `none` no fault can count, and the pair is never complete. **The engine runs both itself, on your machine, with your rights and no sandbox, on code that two seats wrote:** the yes to the launch is the yes to them. They get your environment without what looks like a key or a token by its name and without any address that has a password in it. The look names what was left out. A secret under another name, or in a file, is not known for one. Of the runners only `node --test` was tried whole. pytest and vitest were not.

Both run in two folders, the step's and the second one, and git brings no packages into a new worktree. The look says when `node_modules` or `.venv` will be missing in the second: name it in `worktree.symlinkDirectories`, or install there. Where the build changed a file that names packages (`package.json`, a lock file, `requirements.txt`, `pyproject.toml`) and does not pass, the pair stops once for that commit, so that you can install in the step's folder. Going on judges the same commit again.

It usually makes 6 paid calls and at most 9 without you, so a cap below 6 is refused. A pair takes no `--then`, `--seats`, `--fallback` or `--add-dir`: who does what is fixed, and a fallback would put one vendor on both sides. It pushes nothing.

It ends:

- **complete** (exit 0): every check passes, a fault against each demand was caught, none was missed, and no access was seen. A `review` after it is made by the vendor that wrote the checks, and says so.
- **parked** (exit 3): the build is on the branch and its checks pass, and something of that could not be shown. The account says what. Nothing goes on from there: take it as it is, or start a new pair.
- **stopped** (exit 3) at `readings`, `checks` or `build`, with its questions. `continue <run id> --answer "<text>"` goes on. At `readings` one answer goes to all the questions and into every later call, and a line `leave out D3` in it takes a demand out. At `checks` it is one more call to who writes them, at `build` one more round for the builder. What was paid for is answered from the journal.

A run goes on only when both folders are on the branch and at the commit that the run before left, with nothing uncommitted, and the sealed checks are the same bytes. A build that waits for its commit may lie in the second folder, and only as the run wrote it down at its end. The args and seats are held to the first run's launch, and a run whose journal, or one before it, has a gap is not gone on from. Leave the step's folder alone while a pair runs: with a change of yours in it the pair stops before the checks are laid there, names the files, and goes on once they are gone. What you change there just while the checks are written or run is moved into the run's folder, and the log says where. While a pair runs no other run can take either of its folders.

The second folder and its branch are never removed by the engine: the end prints the commands. It does not where a link in that folder leads out of it, since git can empty what is behind one: it names the links, and they come off first. One that the engine made itself is let through only while it is that very link.

### continue (paid)

```
npm run engine -- continue <run id> [--answer <text>]... [--decide <item>=<fix|stands|verified>:<reason>]...
                           [--args <file>] [--cap <n>]
                           [--then push|pr] [--review claude|codex|none] [--review-cap <n>] [--plan <plan.md>]
                           [run's options]
```

Goes on from a run that stopped, was capped, was ended, or whose script threw. It is a new run in its own folder that names the one it follows. It takes that run's script, args, seat map and options, and what is left of its cap, unless named again. Calls that run made are answered from its journal and not paid for, up to the first call that differs. `--answer` goes to a kit task's or wave's stop, or to a brief whose seat stopped on `STOP:`. `--decide` settles what a ruler escalated (`ruler-concerns`, `ruler-review`) in a kit task or wave, once for each item and all of them at once; anything else is refused before anything is paid for. A round of fixes (`fixer-r<n>`) takes its ruling in `--args`: the kit's result does not tell what is open in it from what was parked before. The run's journal has each item with the word of its decision; the reason is in the run's args and result, which stay in its folder. A brief's run is judged by the brief's rules. `--then` is not carried over, because a continue is a new launch: name it again for a wave or a branch review. A wave that comes out complete is then reviewed as above, with `--review` and `--review-cap` given anew, and a review that approves goes straight to the push, if it read the branch from where it parts from the one the pull request goes into, or from before, and every changed file is in one of its `slices` when its args have any: a review of a part is refused with `--then`, and no free command is printed for it. `--review` and `--review-cap` are refused for a review, which is one itself (`review --on` names another vendor). The plan is kept with a wave's launch; for a wave from before that was so, `--plan` names it, and one that is not there or is no file is a problem of the look. A brief takes none of the four. `run` and `continue` exit 0 when the script returned, but 3 when a reader knew it (a kit task, wave or review, or a brief) and it came out stopped or parked, or when a review's result cannot be read.

A branch review that returned goes on by what it came to:

- **It wants a fresh review**: it stopped at `minorsOnly`, its result cannot be read, or it says approve and its evidence is missing, malformed or against it (its artifact is configured and reported not written, a stray artifact, a field that is not there), or it approves another commit than the one checked out when the run ended. `continue` runs it again with the same args and without their answers. Nothing is answered from the journal, and the checkout must be clean and at the head the args name, as for a first launch. If the branch has moved, `--args` names the new head. A fresh review is paid for again and can end the same way: if it does, look at how the review is set up.
- **It left findings** (next `adjudicate`): it is not approved. Rule on each finding from its `result.json`. `continue` alone is refused, unless a call failed and no fix was committed. `--args` with another head is a new review. `--args` with the same head replays what still matches, so it can carry decisions, and its approval is held to the commit checked out as any is.
- **It is approved**: `continue` is refused, with the free commands that push its commit, and `--args` starts a new review with nothing replayed.

What is said of the artifact is what the result reports. The engine opens no file, so it cannot say that an artifact is there. The commit checked out is read by the engine itself.

A fallback the run before was started with holds here too. In a run made before [#102](https://github.com/BirchDesignLab/centimanus/issues/102), one for Claude in its seat map, and the rules inside one for Codex, were never gone by, so they are left out, and that is said; `--fallback` given to `continue` takes them up. Given to a run that already goes by its fallbacks the flag changes nothing. Where the map has none for a vendor with a seat it is refused, since a run that goes on keeps the map it was made with: a new wave or brief takes the flag.

### Look first, then start that very launch: --show, --expect, --run-id-file

```
npm run -s engine -- brief|wave|review|continue <its options> --show
npm run -s engine -- brief|wave|review|continue <the same options> --expect <digest> [--run-id-file <file>]
```

For a person or a program that wants to see a launch before it is paid for. `-s` keeps npm's own lines off standard output; a program starts `node engine/src/main.ts`.

**`--show` is free.** It goes the launch's own way up to where the run would start, and stops there. It starts no seat, makes no ping, takes no lock, makes no run folder and posts nothing. It asks what a launch asks for nothing: each vendor's sign-in and Codex's account limits. For a wave it installs the kit when it is not there and builds the args, as the launch does. It prints one JSON object on standard output, and everything said on the way goes to standard error:

| Field | What it is |
| --- | --- |
| `digest` | What `--expect` takes, whole. |
| `title` | The run's name: a brief's, `wave <name>: task 1, 2`, or the script's file. |
| `name` | What the start passes as `--name`. A wave's name has the time in it when none is given, so without it the start is another launch. Null for `continue`. |
| `repo`, `branch`, `head` | Where it would work. |
| `cap`, `then`, `wait` | As given; `then` is null when nothing is pushed. For a wave whose branch is reviewed, `cap` is the wave's and the review's together, and a line of `seats` says how it is made up. |
| `follows` | `{ run, answered }`: the run it goes on from, and at most how many of its calls are answered for nothing (up to the first that differs). Null for a first launch. |
| `seats` | The lines a launch prints: every seat's vendor, model, effort and permission mode, the limits and the cap. |
| `problems` | All that is known to refuse the launch: a tree that is not clean, a checkout somebody holds, a vendor signed out or with no room by the figures there are. Empty when nothing is. |
| `notes` | What is said and refuses nothing: seats that go to the fallback, a first call that waits for a reset, how a run is gone on from. |
| `notChecked` | What only the start does: Claude's figures when they are old, or will be within the ten minutes a look is good for, since a look makes no ping. **The start then makes, or may make, a paid one first**, also when the seats only come to Claude by the fallback. Seats that go to Codex because that ping showed Claude full are said then. A look that said nothing of one gets none: a start with `--expect` that would have to make it is refused, however long after the look it comes. A wave's own next try after a failed call makes none when the wave was held to a look: it goes by the figures there are. |
| `room` | For each vendor with a seat, in the run or in the review after it: `ok`, why not, and when its window resets (`until`, null where that is not known). It is the check of a launch, whatever `--wait` says, and the reserve of one call is left too: with less than that a launch goes, and its first call waits. With a fallback it is a yes where the seats go to the other vendor and that one has room. The review after a wave has no fallback. |

It exits 0 when it could say what the launch would be, problems or not. A launch that cannot be made out (an option missing, a run that is complete, args of a wave that were built otherwise under the same name) prints no object, says why on standard error and exits 2.

**`--show --seats-only`**, of a `wave` or a `brief`, says only who would be paid, for a step that cannot start yet: its branch is not there, or something before it is not done. It prints `{ seats, cap, small, problems }`, with the `seats` and the `cap` that `--show` gives, by the same code. `small` is the most small paid calls (the ping for Claude's figures) that a start held to its look, the runs that go on from it by themselves and its review can make beside the cap: 0 where no Claude seat and no fallback on Claude is in any of them. It has no digest, so it holds no start. It does not mind which branch is checked out or whether the tree is clean, asks nothing of a vendor, and writes nothing: no kit, no args, no folder. The kit installed in the repo is what says who a wave asks. Where it is not installed, or a start would replace it, `seats` says that instead of a guess, `cap` and `small` are null, and `problems` has the command that installs it.

**`--expect <digest>` starts that launch or none.** The digest is worked out again right before anything is paid for, the ping included, and once more when the run has its checkout. Another one refuses the launch as any other check does, and says which fields differ, never what is in them. The first 64 characters are the sha-256 of one form of: the content of the script (and of a wave's task script), the args, the content of each file the args name for the agents, the seat map with the roles the kit will call, the cap, the repo, the branch, HEAD, the run it follows, `--then`, every other option and the review of a wave's branch. What follows the dot is four characters of each field's own, so that a refusal can name it; it decides nothing. The time, the run's id, the usage windows and their limits are not in it. A wave goes on by itself from calls that failed (`--retries`): that is part of what was looked at, and is not asked again.

**`--run-id-file <file>`** writes the run's id and a line end to a new file as soon as the run is registered, before its first call. A file that is there is never written over, and the launch is refused for it. A launch that is refused writes none.

### branch (paid with --go)

```
npm run engine -- branch <run id>
npm run engine -- branch <run id> --at <n | label> --show-prompt
npm run engine -- branch <run id> --at <n | label> --cap <n> [--on claude|codex] [--model <m>] [--effort <e>] [--prompt <file>] [--args <file>] [--from-commit <sha>] [--repo <dir>] [--go] [--timeout-min <n>] [--at-once <n>] [--permission-mode <mode>] [--hold-max-min <n>] [--wait]
```

Takes a run that ended and pays for it again from one of its calls, with that one call changed: another vendor, model, effort or prompt. The calls before it are answered from the run's journal and cost nothing. That call and every call after it are paid for, on a cap of the branch's own. It works in a new git worktree at the commit the changed call found, so the first checkout's HEAD, branch and tree stay as they are. It is a command of its own because `continue` means this tree, from where the run stopped, on what is left of its cap.

- **Without `--at`** it lists the calls: number, label, seat, how each ended, and the commit it found or why that is not known. Free.
- **`--at`** takes a call's number, as in `agents/03-review`, or a label only one call has. A call the run only replayed is branched from the run that made it.
- **`--show-prompt`** prints the prompt of that call, to edit and give back with `--prompt`. Free. To write it to a file use `npm run -s engine -- ...`, which leaves npm's own lines out, and keep the file UTF-8 (Windows PowerShell 5 writes UTF-16 with `>`, which is refused).
- **Without `--go`** it prints what is free, what is changed and paid for, the cap and the commit, makes nothing and exits 0. With `--go` it says the same and starts.
- **`--on`, `--model`, `--effort`** change this call's seat. What is not named stays as the call really ran, except that `--on` another vendor without `--model` takes that vendor's brief default (`seats/tiers.ts`), and its effort too when the call had none. **`--prompt`** is the whole prompt for this call; the engine's own notes are still added. **`--args`** are other args, whole: they may change this call and what follows, never a call before it. Every other call keeps the first run's seat map.
- **`--add-dir` folders** the first run had are given to the seats again, except one in the first checkout or holding it. The ask lists both.

**Refused, before anything is made or paid for:** a run `continue` would not take, or one with no kept args or seats; no `--cap`; `--then`, `--seats`, `--cwd`, `--answer`, `--run-dir`, `--add-dir`, `--fallback`, `--builds`; a change equal to what ran (the same call is not paid for again as a control, and `--args` that leave this call's prompt as it was need a change of seat or prompt with them); args in which a string or key names the first checkout (either slash, any case on Windows, at a path boundary), or that have a `branch` or `repoDir` key at any depth, or a `workDir` or `scratchRoot` that is relative or outside the first checkout; a prompt for this call that names the first checkout; a call that began while an earlier one was unfinished, which is named; a replay that does not arrive at the call; `--args` with which the script no longer asks for a call that came before it, which is named; a commit the journal cannot vouch for; a place for the worktree that is outside the checkout where it lands, or not ignored by git.

**Where it works.** The worktree is `<checkout>/sandbox/engine/branches/<run id>`, on a new branch `centimanus/<run id>`, and the run works in the same folder of it as the first run did of its own. The commit is the one the call found, from `tree` in the journal: taken when nothing was changed, refused when something was. A run made before trees were kept has its commit worked out only when it is certain: it follows no other run, and every call reserved before this one ended with a commit the engine made or with nothing changed. When it is not known, `--from-commit <sha>` names it, and the ask and the journal say so; it never overrides what the journal knows. `--repo <dir>` names a checkout that holds the commit, when the first run's is gone. The engine removes neither the worktree nor the branch, even when a check then stops the run; its last lines give both results, the `git diff` between the two trees and the two commands that remove them.

It exits as the other commands do on the same script: 0 complete, 3 when a reader of the script (a brief's, or the kit's) says it came out stopped or parked, or a brief's call failed, and 1 when the run did not return.

### room

```
npm run engine -- room [--json] [--refresh] | --set <claude|codex>.<five-hour|weekly|reserve|weekly-reserve>=<n | default> | --set claude.ping-after=<minutes | default>
npm run engine -- room --hold <codex|claude>
```

Plain `room` makes **no model call**. It reports sign-in state, data folder, window usage and age, settings and sources, outstanding calls, and the reason another attempt may have to wait.

| Option or source | Behavior |
| --- | --- |
| Codex | Queries `codex app-server` for account limits. Falls back to local session files if the live read fails. During a run, a Codex call's own rollout gives its windows, and the live read is made after a call only when it gave none. |
| Claude | Uses the last engine reading. When missing or old, an otherwise eligible Claude launch can make a paid Haiku ping. `claude.ping-after` defaults to 60 minutes. Set it to 0 to disable automatic pings. |
| `--refresh` | Requests a **paid** Claude ping now, regardless of age. |
| `--set` | Writes one override to `limits.json`. Limits range from 1 to 100. Reserves range from 0 to 100. `=default` removes one key. |
| Seat map | Takes precedence over file settings for that run. |

**A Codex account may have no five-hour window.** When Codex's figures name a weekly window and no shorter one, `room`, a launch and a hold go by the weekly window alone, under its limit and reserve. The five-hour limit and reserve are kept and do nothing, `room` and the inbox's Room say "no five-hour window", and in `--json` that window's `usedPercent` and `resetsAt` are null. Figures that name a short window and no weekly one are no room, as are no figures at all.

See [the worked example](../docs/runs.md#check-before-spending) for why a call can wait below its limit.

`--json` prints the same facts as one JSON object, for the inbox page, and the text form is unchanged. Per vendor (`vendors.claude`, `vendors.codex`): `signIn` (`state`: `signed in`, `signed in with user token`, `signed out`, `failed` or `timed out`; and `step`, the plain step it needs, or null), `windows` (`fiveHour` and `weekly`, each `usedPercent` and `resetsAt` in ms, null when not known), `figuresAt` and `ageMinutes`, `limits` and `reserves` (each `fiveHour` and `weekly` as `{ value, source }`, the source being `default`, `limits.json` or `seat map`), `callsOut`, `mayStart` (`ok`, and `refusal`, the one sentence that says why not, or null), and `conversations`. That is null for Codex. For Claude it is what the canvas's conversations showed, kept apart from the runs': `windows`, `figuresAt` and `ageMinutes` as above, and what `--hold claude` would say now, as `old` and `mayStart`. The `windows` and `mayStart` beside it are the runs' alone. Beside the vendors: `at`, `problems` (what was said of `limits.json`), `dataFolder` (`dir`, `why`) and `limitsFile` (`path`, `exists`). It holds no token and no text a CLI printed. It cannot be given with `--set`.

`--hold <codex|claude>` lets one paid call through for a program that is not a run, and counts it. It makes no model call. The canvas's conversations start it before each message ([Talk](../talk/README.md#before-a-message-goes-out)). It reads that vendor's windows as `room` does and holds them to the launch rule and then to the rule for one more call, with every call that is out. It prints one JSON line:

- `{ "ok": true, "vendor", "fiveHour", "weekly", "out" }`, and it stays, with the call marked as out in `engine-room/<vendor>/`, until its standard input closes. Killed, its mark counts for nobody.
- `{ "ok": false, "why", "plain", "fix", "until" }`, and it ends with exit 1. `fix` names the setting that would change it, or is empty. `until` is when the window in the way resets, in ms, or null. Codex figures that are not there, or name no weekly window, are a no.

**Claude's figures are only as new as the last call to it, and a hold never pings**, since that costs about what the message does. So its yes also has `ageMinutes` (null when nothing is known) and `old`: a sentence for the person when the figures are older than `claude.ping-after` or not there, else null. Such figures do not stop the call. A window that was full and has not reset does, however old that is. With `claude.ping-after` at 0 the default of 60 minutes is the age. The rule is one function, `oldFigures` in `src/seats/room.ts`.

**Claude has two sets of figures.** The conversations have a sign-in of their own, which may be of another account than your runs'. After a yes for Claude, a line of JSON on its input that is a `rate_limit_event` of that call is kept in `engine-room/claude-talk-limits.json`. Any other line is dropped, and so is one over 64 KB; of what comes at once only the last is written. Runs, `room` and the ping read and write `engine-room/claude-limits.json` alone. A hold holds the call to both, each alone (`claudeHold` in `src/seats/room.ts`): a no of either is a no, and one by the runs' figures says so. The figures, the age and `old` in a yes are the conversations' own.

In both files a window that a newer line does not have is carried on until it resets, with the time it was heard at, since it can only have filled since. A window that cannot be (used below zero or without end, a reset before 1970 or further ahead than the window is long and a day) is not known, and neither are figures from more than five minutes ahead of the clock.

Two of these at the same moment take turns, so one reserve of room is given once. A run takes no such turn: it counts and then marks. So the hold marks first, waits a quarter of a second and counts again, which sees a run that was between the two. What is left is a run halted for longer than that exactly there.

Before reserving a call, preflight checks each vendor in the settled seat map once. If the CLI reports signed out, run `claude auth login` or `codex login` as indicated. A failed or timed-out check also stops the launch and appears as “sign-in not known” in `room`. When the environment includes `CLAUDE_CODE_OAUTH_TOKEN`, Claude counts as signed in without a status check.

On Windows a Claude run needs no terminal of its own. The desktop app leaves that variable out of what a session starts, so when the environment has no token and the CLI says it is signed out, the engine looks whether `CLAUDE_CODE_OAUTH_TOKEN` is set for your user (`HKCU\Environment`). If it is, Claude is `signed in with user token`: the launch goes on, and `room` says "signed in with the token set for your user". The CLI's own login is never overridden by it, since that could be another account. The check asks whether the name is there, then reads the value once, to see that a call could use it, and keeps nothing of it. An empty or unreadable one is no sign-in, so the launch is refused and nothing is paid for. Elsewhere than on Windows nothing is looked up.

The value is read again right before each Claude call, the ping included, and is given to that one process: never to Codex, `claude auth status` or git. If it is gone, empty or unreadable by then, the call is not started and the run ends there, saying so. Set it again and `continue` the run.

The check is made once, at launch, and holds for the whole run. A login you make later counts from the next run. A Claude seat that comes to a run by Codex's fallback is checked as its first call is made: a signed-in answer is kept, and on any other the call is not started and the next one asks again. Codex getting its first seats by Claude's fallback is checked at the launch, where a problem is only said, and again as it gets them: one that cannot be called ends the run with nothing paid there, to be gone on from.

The engine keeps the token out of what it writes itself (journal, messages, posts) and takes it out of what a seat prints. It does not look through what a seat writes: a seat that could see the token could still write it into a file, which is then kept in a diff or committed as it is. Claude Code 2.1.331 on Windows gave its shell no `CLAUDE_CODE_OAUTH_TOKEN` when that was looked at ([the probe](../scripts/probes/README.md#claude-env-scrubmjs-108-12-30-26)). We found no document that promises that, its hooks and tool servers were not looked at, and a seat's commands run as you, so they can read what is set for your user.

### clear

```
npm run engine -- clear <run id> [--release]
npm run engine -- clear --cwd <dir> [--release]
```

Free. Lists what a run that is no longer running left: the calls its journal says were started and never ended. It ends nothing. A run that died never reached its own end, so `clear` keeps a copy of its folder in the data folder, as a run's end would (see [Files a run leaves](#files-a-run-leaves)). `--release` gives the checkout back, on the developer's word only, and never while a process still holds it. A pair holds two folders: `clear` names both, and gives both back or says which it did not.

### wait

```
npm run engine -- wait <run id> [--timeout-min <n>]
```

Free. Returns when a run ends, and says what it came to as the command that launched it would (#111). It reads the run's journal, and asks the pipe its owner holds whether it still lives; it starts, ends and pays for nothing. Exit codes: 0 the run ended complete; 3 it ended needing the developer (stopped, parked, capped, a failed call, a precondition stop); 4 it died, with no end in its journal and no process holding its checkout, or its folder is gone and no copy of it is kept; 5 it was still running at `--timeout-min`. A session that launched a run in the background waits on it with this instead of polling.

### stop

```
npm run engine -- stop <run id>
```

Free. Asks a live run to end as Ctrl+C in its terminal does, for a run that has none: the calls that are out are ended, the journal is closed, the checkout is given back, and `continue` goes on from it. **A session uses it only on the developer's word.** It asks through a file beside the run's registration (`engine-runs/<run id>.stop`), which the run looks for every second and takes away; it never ends a process itself. Exit codes: 0 the run has taken the request, 1 it was over or its process is gone (nothing is changed), 2 no such run, 5 it is running and has not taken the request within six seconds. The request then stays for a run that is stalled. One that an older engine runs never looks. For a run that is over and whose launch goes on (a review, a push, also of a brief with `--then`), the launch takes the request: 0, and nothing more is started. While it looks through what would go out it hears nothing: the request then stays, is taken before anything is pushed or started, and that is 0 too. At the push it can only be said that the branch may be pushed already and that no pull request follows, 0 too. A request that comes once the pull request is being opened, or that no launch takes, is 1. How far a push came lies in `engine-runs/<run id>.push`, which says `look` while what would go out is looked through.

### folder

```
npm run -s engine -- folder --repo <dir> --branch <b> --base <b> --at <folder>
```

Free. Makes the worktree a step is worked in, and prints `{ folder, made, branch, head, from, brought }`. `--at` must be beside the repository: in the folder its own checkout is in, and not inside another repository.

- **The folder is there.** It must be a worktree of that repository on that branch. Then it is left as it is, with `made: false` and `from: null`. Anything else there is refused with what it is.
- **It is not there.** The base is fetched from `origin`, with a limit of a minute and with nothing that could ask a question. The folder is made on a new branch from `origin/<base>` that tracks nothing. A local branch of that name is used as it is. One that is only on `origin` is refused, with the command that brings it. A fetch that fails refuses, since an old base may lack what the step needs. A repository with no remote starts from its local base, and that is said on standard error.

It never removes, resets, moves or cleans anything. The fetch moves the remembered `origin/<base>`, never a branch of yours. The repository's own `post-checkout` hook runs when the worktree is made.

**What goes along.** Git brings only what it tracks. A project names the rest in Claude Code's own two places, read in the main checkout, and it holds for Codex and Claude alike:

- **Copied:** the files that `.worktreeinclude` names, in `.gitignore` syntax, and that git ignores. A tracked file is never copied. Over 2,000 files or 200 MB nothing is copied, and it says to link the folder.
- **Linked:** the folders in `worktree.symlinkDirectories`, in `.claude/settings.json` and `.claude/settings.local.json`. The folder must be in the main checkout and ignored by git. The link is a symlink, on Windows too, so `git worktree remove` leaves what is behind it ([seen](../scripts/probes/README.md#worktree-linksmjs-12-31-26)). Windows needs Developer Mode or an administrator for that; else nothing is linked.

It brings what is missing and writes over nothing. It follows no link, and never brings git's own folder or another worktree. The tree stays clean: a link gets a line in git's shared `info/exclude` where no rule matches it, and a copied file that would show is taken away again. What could not be brought is only a note. A `CLAUDE.md`, `AGENTS.md` or `.claude/CLAUDE.md` that is not in the folder, because git ignores it or it is behind a link, is said first, since the agent then works without it. `brought` is `{ copied, linked, left, leftLinks, notes }`: `left` is the files that were there already, `leftLinks` the folders to be linked that were. More than 5 files of a folder that `.worktreeinclude` names as a whole are one line, `cache/ (60 files)`. A list of files is never cut; the others hold 50 at most.

- **A copied file can be read by the agent, and may be sent to its vendor.** Think of that before you name a `.env`.
- **What an agent writes through a link lands in the main checkout.** Where it may add packages, install `node_modules` in the folder and do not link it.
- **A junction made by hand is not safe.** `git worktree remove` deletes what is behind one. It is left, and said; take it off before you remove the folder.

### outgoing

```
npm run engine -- outgoing [--add <text> [--except owner/repo]... | --drop <text>
                            | --private owner/repo | --not-private owner/repo
                            | --folder-ok owner/repo | --not-folder-ok owner/repo | --repo <dir>]
```

What `--then` pushes, nobody has read. So right before each push the engine looks through all that would go out for the names you put on a list and for the paths of this machine, and with one found it pushes nothing, opens no pull request and exits 3. It pays for nothing.

- **What is looked through.** Each commit by itself: its message, the lines it adds and the names of the files it adds, changes or renames, and the branch's name. For `--then push` the commits that origin does not have, for a pull request each one that is not in its base. Right before a push origin is asked: a branch that is known here counts only where origin has it at that very commit, one that has only moved on there is fetched first, and nothing here is pruned or written over. With no answer more is looked through, and what a pull request holds is not known. A commit that takes a name out again does not help: the one before it goes out too. The push then takes that very commit, no tag and no submodule.
- **What is looked for.** The names of your list, and with or without one the path of your home folder and of the checkout's main folder, however their slashes are written, and as Claude Code names the folder it keeps for a project (`C--Users-me-site`). A name is found whatever its case and with a space, a dash, an underscore, `%20` or nothing between its words, also where a line ends there and the next one begins with a comment or quote mark, but not inside a longer word: `big fish` is in `BigFish` and `my_big-fish`, `art` is not in `start`. A name you list as one word is found as one word alone, so write it with its spaces.
- **The list** is `outgoing.json` in the data folder: `{ "names": [{ "text": "big fish", "except": ["owner/repo"] }], "private": ["owner/repo"], "folder": ["owner/repo"] }`. `--add` and `--drop` change the names, and `--except` names a repository where that one may be. Nothing is looked for in what goes to a `--private` one, and in a `--folder-ok` one the checkout's own folder may be named. The home folder's path may be named in none but a private one. Which repository it is comes from the address origin is pushed to; with two of them, or one that is no https or ssh address, nothing is excepted. The list is not written where a commit could take it in: a data folder inside a checkout must be ignored there.
- **`--repo <dir>`** looks through the branch that is checked out there now, as its pull request would be, or its push where the base is not known here. It asks nobody, so it goes by the last fetch. Exit 0 when it is clean, 3 when something was found, 2 when it cannot be told. With no option the command prints what is looked for.
- **When something is found** it says each place, at most 20, and what to do: rewrite the commits, or push them by hand, or except the name. The run stays complete, with its work committed. What was said is kept nowhere; `--repo` looks through the branch once more, by what is known here of origin, so it may say other than this. A start of the page's says "name 3 of your list" and not the name, since the inbox keeps what it prints for 14 days. Where the repository's name, the checkout's folder or the base has a listed name in it, the lines from the look on have `<this repository>`, `<the checkout>` or `<the base>` there, with the command that tells which. A name in a branch's, a file's or the checkout's folder's own name is still where those always were: in the launch's look, in the run's args and journal, and in what a start prints.
- **When it cannot be told** it is not clean: git fails or its answer is not whole, the list is damaged, or a text is over 20 MB. Where nothing is known here of what origin has, as before a first push, the whole history is looked through.
- **At the launch** what is on the branch already is looked through once where `--then` is given, before anything is paid for, and by `--show` too. What is found there or cannot be told refuses the start, since nothing could be pushed once the run was paid for. A start without `--then` goes. It goes by what is known here of origin. Whether a branch is known here to open a pull request into, and is not the very one checked out, is asked for itself, also for a private repository and for one that is pushed elsewhere than it is read from, and once more before the push. So `--then pr` never pushes the branch it would go into; `--then push` does, where that is the one checked out.
- **What it does not see:** pictures, packed files, files kept by git LFS (how many files were not read is said, and in a terminal the first five of them), who made a commit, and a name written another way: `Big+Fish`, `Big&nbsp;Fish`, `**Big** Fish`, `big.fish`, one with an invisible character between its words (a zero width space, a soft hyphen), or one right after a colour code (`\x1b[1m`). Nor does it know what origin's own server adds to a pull request.

## How a run goes

[Follow a launch from the engine to the inbox](../docs/architecture.md#what-happens-when-you-launch-work).

1. **Launch.** `main.ts` reads the script, args and seat map. It prints both seat maps the run may settle on, with each seat's permissions and the cap, before anything is paid for.
2. **Run folder.** Before anything is written, the folder is checked: it must be inside the worked repo, ignored by git, and not named by a lock or marker. A launch claims it with a file only one launch can make (`launch.claim`). A folder that holds a run is refused. A launch refused for its folder is recorded under the data folder in `engine-refused/` so the inbox still lists it.
3. **Preflight.** Reports the reasons a launch was refused together. A Claude freshness ping can cost money once the other checks pass. It checks the cap, the seat map, each seat's program on PATH, Codex's room, Claude's room (after the ping, on the figures it left), that the checkout is a clean git checkout on the branch and HEAD the args name, that the checkout is free, and that every output the run writes lands inside the worked repo. A failure ends the run at precondition with nothing reserved.
4. **Own the checkout.** The run listens on a pipe named from the checkout's top folder. Only one process can, so only one run works a checkout at a time. A lock file in the data folder is touched every ten seconds, and a marker lives in the checkout's git folder. A run that died leaves both, and they are not taken over until `clear --release`.
5. **Room check.** Before every paid call the engine reads the vendor's windows and the calls out on that vendor across all runs. A call that may not start waits for calls to come back or for the window to reset. If the reset is past `--hold-max-min`, the vendor's seats go to the fallback the map names, or the run is ended so it can be continued after the reset. Seats move once: they never go back in that run, and when the other has no room either, the call waits there or the run is ended as with no fallback. The end then says when each of the two windows opens, as far as that is known, and to go on after the earlier one: a run gone on from begins again with the seats its map names.
6. **Reserve, then call.** `agent_reserved` is written to the journal before the seat starts, and a call that cannot be written is not started. The cap counts reservations. At the cap the run ends as capped and the script is told nothing.
7. **Seat call.** One headless process per call, started without a shell, with its raw output kept in the run folder. Every seat is told to leave out and report anything a check refuses. Replay matches the script's original prompt before the engine adds instructions. While it runs, the terminal gets a heartbeat every minute: the label, elapsed time, tools used so far and the last one's name (`implementer  6m  31 tools  last: WebFetch`). It is counted from the vendor's own events (Claude's `tool_use` blocks, Codex's tool items), never a tool's input or output, and the journal never sees it.
8. **Commit.** The engine commits a writable brief's changes in any checkout. For kit tasks, the implementer or fixer commits by default. In `controller` mode they leave their changes for the committer (`committer`, `committer-pre` or `committer-r<n>`). In `none` mode nothing is committed. When the kit assigns a commit to Codex in a linked worktree, the sandbox prevents Codex from committing. The seat writes `commit-message.txt`, then the engine stages the changes, commits them and journals `seat_commit`.
9. **End.** The result is kept whole in `result.json`, the checkout is given back, and `run_end` is the last line. Then the run folder is copied to the data folder, `engine-runs/<run id>/`, so removing the worktree loses nothing of the run's record. A copy that fails is said and fails nothing.
10. **Post.** Each journal line asks the inbox to look. A burst is one post, and the end is posted at once. The post carries the run id and nothing else, and the engine never reads the answer. The inbox reads the run's own journal.

## Seats

A seat is one vendor's command-line agent, run headless for one call. The seat for a call is picked by the script's label for it: an exact label first, then the longest `prefix*` rule, then the seat map's default (Claude). A rule may replace the model or effort the script asked for. In place of a model it may name a model tier, below.

**Claude** (`engine/src/seats/claude.ts`) runs `claude -p` with these settings:

- `--model` (Sonnet if none is given) and `--effort`, except Haiku, which takes none.
- `--output-format stream-json --verbose`, and `--json-schema` when the call has a schema.
- Lean by default: `--setting-sources project`, `--strict-mcp-config`, `--disable-slash-commands`, `--exclude-dynamic-system-prompt-sections`. A lean seat sends the inbox no hook events of its own. `--default-context` turns this off, for both vendors.
- `--tools` is `Bash,Read,Edit,Write,Glob,Grep` for a writable call and `Read,Glob,Grep` for a read-only one: with no Bash there is nothing it could change a file with, and it gets `--strict-mcp-config` with `--default-context` too, so none of your own MCP servers ([#103](https://github.com/BirchDesignLab/centimanus/issues/103)).
- `--permission-mode` is `auto` unless `--permission-mode` is given.
- `--add-dir` for each extra folder, and a `--session-id` the engine picks, so it is known before the process starts.
- The environment keeps `CLAUDE_CODE_OAUTH_TOKEN`, or is given [the one set for your user](#room) when nothing else signs Claude in, and drops every other `CLAUDE*`, `ANTHROPIC*`, `OPENAI*` and `CODEX*` variable. No API key is passed on: a seat uses the CLI's own login.

**Codex** (`engine/src/seats/codex.ts`) runs `codex exec` with these settings:

- `-m` for the model, and `-c model_reasoning_effort=...` for the effort (`max` is sent as `xhigh`).
- `-c approval_policy="never"`. Without it the seat takes its approval setting from the developer's Codex config, and a setting that asks has nobody to ask, so the call fails with no word. The sandbox is the limit.
- `-c web_search="disabled"`, or `"live"` for a brief's `--web` reader, sent lean or not: a lean seat reads no config, so the pin decides.
- Lean by default, as Claude's: `--ignore-user-config` (no `$CODEX_HOME/config.toml`, so none of its plugins, MCP servers, `notify` program, model or web search) and `--disable` for `plugins`, `apps`, `multi_agent`, `computer_use` and `browser_use`. The sign-in still comes from `CODEX_HOME`, and `-C`, `--add-dir` and the `-c` settings are the command line's, so they stay. The one setting it carries over from the config is `[windows] sandbox`, sent as `-c windows.sandbox=...`: without it Codex on Windows rejects every command. `--default-context` turns lean off for both vendors. Measured 12-18-26 (`scripts/probes/codex-lean.mjs`): about 23 percent fewer first-turn input tokens, and the repo's AGENTS.md still loads.
- `--sandbox workspace-write` for a writable call, `--sandbox read-only` otherwise, with `-C <cwd>`, `--skip-git-repo-check` and `--add-dir` for extra folders.
- `--json` for events, `--output-schema` when the call has a schema (made strict: optional properties become nullable, and the nulls are dropped from the answer), and `-o last.json` for the last message. The prompt comes on stdin.
- The environment keeps `CODEX_HOME` and drops the other agent variables, as above.
- After the call the seat reads its own rollout (#100): `<CODEX_HOME or ~/.codex>/sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl`, found by the thread id in the day folders from the day before the call started to the day after it ended, local and UTC both. From its `token_count` lines it reports what a Claude seat's stream gives: the context peak (the largest `last_token_usage.input_tokens` of any reply, which already holds the cached part, and `model_context_window`), so the runtime's "near too big for one seat" warning works for both vendors; the account's windows from the last line, so the call's points need no live read after it; and each reply's time and usage, appended to `token-count.jsonl` beside its output, which the inbox draws over time. A rollout that is missing or cannot be read is nothing known: no context, and the windows are read live as before. Shape from `scripts/probes/codex-token-count.mjs`, CLI 0.177.4.

**Model tiers** (`engine/src/seats/tiers.ts`) are the one place a default model is spelled. Each vendor says which of its models fills each of four jobs:

| Model tier | For | Claude | Codex |
| --- | --- | --- | --- |
| `probe` | head checks, pings | Haiku | `gpt-6-luna`, low |
| `small` | gates, checkers, the committer | Haiku | `gpt-6-luna`, low |
| `build` | implement, fix, look again | Sonnet | `gpt-6.3-astra` |
| `top` | review, rule | Opus | `gpt-6.3-astra`, high |

`gpt-6-luna` ran one read-only brief in the engine on 12-31-26; no kit role has run on it yet. An effort beside a model is the tier's own: it is sent only where neither the rule nor the call names one. A model tier is not the kit's risk tier (`tier` in a task's args, `tiers` in a profile), which says how much care a task gets.

What the kit asks for a call comes to a model tier in one place (`modelTierOf`, `kit.ts`): Haiku is `probe`, Sonnet at low is `small`, any other Sonnet is `build`, Opus is `top`. A model that is not known, or none, is `build`, so a call never becomes cheaper because nobody knew it. A kit that names a tier itself is taken at its word.

A rule in a seat map names a `model`, or a `tier`: one of the four, or `role` for the one the call's own ask comes to. Never both: such a launch is refused before anything is paid for.

```json
{ "default": { "seat": "codex", "tier": "role" }, "rules": { "review": { "seat": "codex", "tier": "top", "effort": "high" } } }
```

In the kit's default map a Codex seat goes by the role's tier, at the effort the kit asks for it (implementer, fixer and re-review medium and ruler and gate low on the lean preset, raised by the kit's risk tiers). Two are pinned on Codex: the reviewers (top, high), and the implementer and every fixer round (build, at the kit's effort), as Claude's build and fix seats are to Sonnet. Every other role takes the tier it is asked at, a re-review and a ruler too, so one that a profile or the args ask at a small model gets the small model. Claude's seats keep the kit's own model and effort, but for the build and fix seats, which are Sonnet. From Codex the fallback is Claude Opus high. From Claude it goes by role: build and fix seats to Codex's build seat, the reviewer to its review seat, and every other to the role's tier. What is shown before a run names the model each role gets, and where the roles are not known, every model a call may get. The models are in the launch's digest, so a table that changed since a look refuses the start. A run made before goes on with the models its kept seat map names. A free-form `brief` has no kit role, so it keeps its own defaults: Codex high, Claude Sonnet high. A `--seats` file names its own.

`--builds` picks who takes the kit's seats (`engine/src/seats/defaults.ts`). The default, `claude`, has Claude build and Codex review. `claude-only` puts every seat on Claude. `codex` also gives Codex the build and fix seats. `codex-only` gives Codex every seat, including the committer. The launch skips Claude's window check and freshness ping unless an explicit `--fallback` moves seats to Claude.

A seat map names a fallback under the vendor it is for, as one rule or with rules by label inside it:

```json
{ "claude": { "fallback": { "seat": "codex", "tier": "role", "rules": { "implementer*": { "seat": "codex", "tier": "build" } } } } }
```

`--fallback` writes one for each vendor that has a seat. A hand-written `claude.fallback`, and `rules` inside a `codex.fallback`, are gone by from now on: an older engine took them and ignored them, so look through a seat file that has one before you use it again. A look that an older engine made at such a map starts nothing now: look again.

**Fake seat** (`engine/src/seats/fake.ts`) starts nothing. A test tells it what each call comes to: an answer after a time, a failure, refused commands, a file written, a call that never returns, or a process the engine cannot end. Tests use it in place of a vendor.

## Guarantees

Each is held by tests in `engine/test/`. The sensitive paths these fall under (S1 money, S2 where runs write, S4 a run's record) are listed in `scripts/ci/sensitive.json`.

- **The cap bounds reserved seat attempts.** A cap met inside `parallel` starts nothing past it, and a call waiting for a slot is not reserved. Proved by `runtime.test.ts`, `guarded.test.ts` and `continue.test.ts` (a call answered from a journal does not count against the cap).
- **A seat attempt is written down before it starts.** A call whose reservation cannot be written is not started. Proved by `runtime.test.ts` and `lifecycle.test.ts`.
- **Each call's tree is on record.** Each reservation of a checked run says where HEAD stood and how many paths were changed as that attempt began. A read that fails or takes too long is `tree: null` and ends nothing. Proved by `runtime.test.ts`, `seatcommit.test.ts` and `continue.test.ts`.
- **The replay of a branch stops before the changed call.** It holds only the calls whose first line comes before that call's. An earlier call that had failed and ended by then is null, which is what the script was given, and is not paid for. Proved by `branch.test.ts`.
- **No branch is made at a call that began while an earlier one was unfinished.** An earlier call is unfinished when any line of it in the journal comes after this call's first: still out, or held at a usage window, sent to the fallback or not started at first, and made again. Its answer and its commit may not be what this call started from, so the branch is refused and each such call named; the list says so too. Proved by `branch.test.ts`.
- **A free walk finds the changed call before anything is paid for.** The script runs to the first call the replay does not answer, with no seat, no reservation, no registration and a temporary folder that is removed. It must be the call named; with `--args`, the same trail and label, with every earlier call answered. A script that returns before it is refused here: the runtime alone would end such a run `returned` with nothing paid. A walk takes no guard. Proved by `branch.test.ts` and `runtime.test.ts`.
- **The paid run of a branch is held to the walk.** A first unanswered call with another key, or a seat map that names no seat for it, ends the run before anything is reserved. Proved by `runtime.test.ts`.
- **A branch changes one call, and the change is kept.** It is in the seat map's `calls`, by the call's key, so `seats.json` has it and a continue of the branch still sends that call to the new seat. An edited prompt is kept there and in the journal's first lines. `continue --args` on a branch, and a plain `continue` of one whose script was edited since, walk the script first, free: when the new args or the edit reword or leave out the changed call, or change a call before it, the change no longer applies and the continue is refused. A branch of that branch whose `--args` reword the call drops the edited prompt, and the ask says so and prints the new words. Proved by `runtime.test.ts`, `continue.test.ts` and `branch.test.ts`.
- **The changed call never falls back.** Its answer comes from the vendor asked for. A launch with that call on Codex and no Codex room is refused, a fallback named or not, even when a continue would answer the call from the journal. Refused for usage and not to be made again (the reset past the longest wait or not known, or refused three times), it ends the run on either vendor before any later call is reserved. Proved by `preflight.test.ts` and `continue.test.ts`.
- **Checks and the ask see the changed seat.** Sign-in, a named model and room count it, and the ask prints it on a line of its own. Proved by `preflight.test.ts`, `runtime.test.ts` and `launch.test.ts`.
- **The ask of a branch pays for nothing and makes nothing.** Without `--go`: no seat call, no ping, no worktree, no branch, no registration. Proved by `branch.test.ts`.
- **The ask lists each later call on the seat it will be sent to.** That is the kept map's, with the seat it had when that was another. One that failed there is said to be asked again and paid for. Proved by `branch.test.ts`.
- **A branch's commit is the journal's, certain, or refused.** It is read from the call's first attempt. Proved by `branch.test.ts`.
- **A branch starts exactly at its commit.** Its HEAD must be that commit and its tree clean, though it follows a run; a continue still only notes both. Proved by `preflight.test.ts` and `continue.test.ts`.
- **A branch works only in its own worktree.** The place is checked before it is made, and args or a prompt that name the first checkout are refused. Proved by `branch.test.ts`.
- **A branch's record says what it is.** Its first line names the run it follows and, in `branch`, the call, the commit and how it was known, and the seat before and after. Proved by `runtime.test.ts`, `continue.test.ts` and `branch.test.ts`.
- **A known reading above its limit blocks a seat call.** The default is 90 percent of either window, and it is a setting. Proved by `budget.test.ts`, `room.test.ts` and `guarded.test.ts`.
- **A call let through for a program that is not a run is counted like any other.** It is marked as out before the last count, for as long as `room --hold` lives, and of two at once only as many pass as there is room for. A mark that cannot be written, or figures that are not known, let nothing through. Proved by `hold.test.ts`.
- **A refusal names the knob that changes it.** It says the window, the limit, where the limit came from (default, `limits.json` or the run's seat map) and the command that changes it. A refusal a per-call reserve causes does the same for the reserve, with the largest figure that lets the call past. Proved by `budget.test.ts` and `room.test.ts`.
- **Launch checks precede the optional paid ping.** The tree must be clean, on the branch and HEAD the args name, with each seat's program found and Codex and Claude with room, or `--wait` and a reset within the longest hold. A continued run takes the tree as the run before left it. Proved by `preflight.test.ts` and `continue.test.ts`.
- **A look pays for nothing and writes nothing.** With `--show` the sign-in check is the only process of a vendor's that is started: no seat, no ping, no post, and not a byte changes in the checkout, its git folder or the data folder. Proved by `show.test.ts`.
- **A start is the launch that was looked at, or it is refused before anything is paid for.** Each field of the digest, changed between the look and the start, refuses it and is named; so is a commit made while the start is being checked. An option added to a parser fails a test until it has a place. Proved by `expect.test.ts`.
- **Whoever starts a run can know which it became.** Its id is written before its first call, never over a file, and a run whose id cannot be written makes no call. Proved by `expect.test.ts`.
- **`stop` ends a live run as Ctrl+C does, and changes nothing else.** Proved by `stop.test.ts`.
- **`folder` never touches what is there.** Proved by `folder.test.ts`, on real git with a bare `origin`.
- **What goes along into a step's folder comes from the main checkout alone, through no link, and leaves the tree clean.** No link is a junction, so removing the folder leaves what is behind it. Proved by `bring.test.ts`, on real git with real links.
- **Run folders and declared checkout outputs are checked for containment.** The run folder and every output must land inside the worked repo and be ignored by git, through links and junctions, and a refused launch writes nothing in the folder. Proved by `runfolder.test.ts`, `shortpath.test.ts`, `preflight.test.ts` and `guarded.test.ts`.
- **One checkout has one owner.** A second run on a checkout is refused while the first runs. A run that died leaves its record until `clear --release`, and a live run is never released. A pair holds its second folder in the same way. Proved by `guarded.test.ts`, `lifecycle.test.ts`, `checkout.test.ts` and `pairclaims.test.ts`.
- **The journal is append only and survives a torn write.** Lines are numbered from 1 with no gaps, and a write cut short is mended on open. Proved by `journal.test.ts`.
- **Matching successful calls replay until the first difference.** A continued run answers a call from the journal when its label, prompt and place match, and from the first call that differs every call runs. A failed call is made again. Proved by `continue.test.ts`.
- **The engine's own failure ends the run, not the script.** A journal that will not take a line ends the run as broke, the seats are ended, and the checkout is given back or left held with a reason. Proved by `lifecycle.test.ts`.
- **Codex never waits on an approval nobody can give.** Proved by `seats.test.ts`, which also proves a seat's environment holds none of the launching session's agent variables, and that Claude keeps `CLAUDE_CODE_OAUTH_TOKEN` and nothing else of them.
- **The engine gives the token set for your user to a Claude call and to nothing else.** With a seat that prints all its environment, every file of the checkout and the data folder, all that was said and what was posted are searched for it. What a seat itself writes into a file is not covered. Proved by `usertoken.test.ts`, on stand-ins for the registry and both CLIs.
- **A usage refusal is handled, not failed.** With a fallback named, the vendor's seats go to it for the rest of the run, and the call is made there once that vendor has room; with none, or when the other refuses too, the call is held until the window resets, within `--hold-max-min`. Where the map names a fallback, a reset that a refusal named is kept for the whole run: no other call is made at that vendor before it, whatever its figures say. It waits, or the run is ended, as at a full window. From Codex it is known by its words. From Claude, by a `rate_limit_event` whose status is `rejected` (the shape is from Claude Code's documentation; no refusal has been captured), which names the reset; one that has passed by the time it is read is not waited for, and with no fallback the call is made again at once, one more paid attempt, once for a call. A rejection that asks for usage credits is not held. Proved by `bothways.test.ts`, `bothkept.test.ts`, `continue.test.ts`, `room.test.ts` and `seats.test.ts`.
- **A finished run's record outlives its worktree.** Its folder is copied to `<data>/engine-runs/<run id>/` when the run ends, or by `clear` when it died, and the inbox, `wait`, `continue` and `conduct status` read the copy once the run folder is gone. The copy never follows a link or junction, and one that fails fails nothing. Proved by `runfolder.test.ts`, `wait.test.ts`, `continue.test.ts`, `server/test/http-engine.test.ts` and `conductor/test/runs.test.ts`.
- **The post to the inbox carries a run id and nothing else.** A lost post breaks nothing. Proved by `guarded.test.ts`.
- **The checks of a pair are in no folder of its builder's and in no git object while it works, and no prompt of its says where they are.** Proved by `pair.test.ts` and `pairrounds.test.ts`, on real git with real test runs.
- **A fault put into a pair's build counts as caught only on all three grounds and where it did not only break the file as it loads, and is out again however the run ends.** A run that is killed outright cannot do that: `clear` says what it left. Proved by `pairfaults.test.ts` and `pairshown.test.ts`.
- **What the builder's calls opened is searched for the checks: each line, name and path of theirs, and any path into the folder they are run in.** Lines that only import are not looked for, and the path of that folder alone is told and is no access. Proved by `seen.test.ts`, `pairshown.test.ts` and `pairheld.test.ts`.
- **A pair is complete only with its account beside it, saying what its result says.** Which run is a pair is known by the engine's own script, never by the name. `wait`, the inbox and the conductor say the same of each of its ends. Proved by `pairgoeson.test.ts` and `pairreaders.test.ts`.
- **A pair goes on only from both folders and the sealed checks as it left them, as it was launched, and over journals with no gap.** Anything else is refused before anything is paid for, and a commit of somebody else's on the step's branch ends a run, as another branch checked out there does. Proved by `pairgoeson.test.ts`, `pairbytes.test.ts`, `pairclaims.test.ts` and `pairheld.test.ts`.
- **What a pair tested is what it commits.** A `--build` that changes a tracked file is never followed by the checks, and a fault goes in and out without a byte going through a link. Proved by `pairbytes.test.ts`.
- **A pair cleans its own folders and nothing else.** The step's folder is cleaned only while who writes the checks, or one of the two commands, is at work in it. A change that anybody makes there at another time stays, and no check is run or committed beside it. A link is taken off alone, and what it leads to is not touched. A build that is paid for is left where it is until the engine has committed it. Whatever is moved is said in the log, with where it is. Proved by `pairkept.test.ts`, and the line that removes the second folder by `wave.test.ts`.
- **The engine runs a project's own command for a pair alone, as it was named in that launch.** `run` and `branch` refuse a pair, and another command is another digest. Proved by `paircommand.test.ts` and `pairgoeson.test.ts`.
- **A brief's commits are the engine's.** A read-only brief commits nothing, and what it left changed is kept as `left.diff` and reported. Proved by `seatcommit.test.ts` and `brief.test.ts`.

## Files a run leaves

The run folder is `sandbox/engine/<run id>` in the worked repo, unless `--run-dir` names another inside it.

If Git does not already ignore the folder, the engine adds `/sandbox/engine/` or the specific `--run-dir` to the repo's local `info/exclude` and reports the entry. Linked worktrees share that file. The engine checks again before writing to the folder. You still need to ignore work folders and any `--add-dir` folders inside the checkout.

```
<run folder>/
  launch.claim            held while the launch is made, then dropped
  args.json               the args the run was given, as given
  seats.json              the seat map the run was given
  review-plan.md          the plan as it was at the launch, for a wave whose branch is reviewed after it
  journal.jsonl           one JSON object per line, append only
  result.json             what the script returned (or { "error": ... })
  account.md              a pair's: what was asked, caught, missed and not known, and whether an access was seen
  sealed-<n>/             a pair's checks as they were sealed
  planted.json            the fault that is in the second folder just now
  draft-<n>/, left-<n>/   what a pair's seat or command left in a folder, moved out of it
  agents/
    01-<label>/           one folder per call, numbered in order
      argv.json           the exact command line the seat was started with
      events.jsonl        the vendor's stream, written as it arrives
      stderr.txt
      last.json           Codex's last message
      schema.json         Codex's strict output schema
      token-count.jsonl   Codex's replies from its rollout: each one's time and usage, nothing else
      permission-denials.json   Claude's refused commands, when there were any
      commit-message.txt        the message a seat left for the engine's commit
      left.diff           what a failed or read-only call left changed in the tree
```

Journal lines include `run_start`, `preflight_ok`, `workflow_start`, `phase`, `log`, `agent_reserved`, `agent_start`, `agent_session`, `agent_end`, `agent_replayed`, a pair's own free steps (`step_start`, `step_process`, `step_end`, `step_replayed`), `seat_commit`, `capped`, `files_added`, `workflow_end` and `run_end`. When a reader knew the script, `run_end` has its `outcome` and `next` (`nothing`, `answer`, `rule`, `new-wave`, `fresh-review` or `adjudicate`). A review's `outcome` may add `residual` (findings left), `residualBlocking` (how many are critical or important, when every severity could be read), `strayArtifact` (the path) and `checkedOut` (the commit checked out when the run ended, when the review approves another). A run that is continued names the one it follows in `run_start`. A branch's `run_start` also has `branch`: `{ n, label, key, commit, how, was, now, prompt }`, `how` being `journal` or `named` and `prompt` whether the call's prompt was changed.

In a checked run, every `agent_reserved` carries `tree`: `{ head, changed }`, HEAD's sha and the count of changed or untracked paths in the run's working folder, read just before the reservation with `git --no-optional-locks`. It is `null` when git cannot say within three seconds, which is said once per run and stops nothing. A later attempt of the same call carries its own, since an attempt made after a hold may find another tree. A call answered from a journal (`agent_replayed`) carries none. `branch` reads a call's first attempt: `changed` 0 gives the commit the call found, more than 0 means no commit holds what it saw, and `null` is not known.

Under the data folder the engine keeps what the inbox and other runs share. The folder is `CENTIMANUS_DATA` when that is set, else `data/` in the main checkout. A linked worktree (how lanes run) finds its main checkout by reading its `.git` file and the `commondir` it points to, with no process started, so every worktree of a repo shares one folder. If that cannot be read, the checkout's own `data/` is used. `room` prints which folder it is using and why on one line. The server and the records package follow the same rule.

```
<data>/
  engine-runs/<run id>.json     makes a run known to the inbox: its folder and repo
  engine-runs/<run id>/         the run folder's files, kept when the run ended (or at clear of one that died)
  engine-runs/<run id>.stop     a request that the run end, until the run takes it away
  engine-locks/<key>.json       one lock per checkout a run owns
  engine-refused/<run id>/      a launch refused for its run folder, with its journal
  engine-room/                  Claude's last-known windows, one file per paid call out, and the lock of `room --hold`
  limits.json                   the window limits and reserves set with `room --set`
  outgoing.json                 the names that may not be pushed, set with `outgoing`
  feedback/<YYYY-MM>/centimanus-engine-<run id>.jsonl   the run's feedback signals (see below)
```

A finished run's folder is kept in the data folder (#120). A worktree removed after its pull request merges takes its run folder with it, so when a run ends, however it ends, the engine copies the folder's files to `engine-runs/<run id>/`, beside the run's registration, which still names the run folder. Every reader (the inbox, `wait`, `continue`, `conduct status`) reads the run folder while its journal is there, and the copy once it is not. What is kept: every plain file of the folder (the journal first, whatever its size; `args.json`, `seats.json`, `result.json`, and each call's folder under `agents/`), up to 32 MB a file and 128 MB in all. Left out: `launch.claim`, half-written `.tmp` files, anything over those limits, and any link or junction, which is never followed. `kept.json` in the copy says where it came from, when, what it kept and what it left out. A copy that fails is removed, said on the terminal, and the run ends as it would have. `clear` makes the same copy of a run that died, whose own end never ran.

A checkout's marker, `centimanus-checkout.json`, lives in the checkout's own git folder, outside the tree, so the tree stays clean. A run that died before the rename left it as `onetool-checkout.json`: both names are read, the new one first, a launch is refused while either is there, and `clear --release` removes whichever it finds.

## Feedback signals

A checked run writes what went wrong as signal records, in the shared [feedback format](https://github.com/BirchDesignLab/tare/blob/master/docs/feedback-format.md) (v1), for tare's digest to group, count and propose as issues. Neither tool imports the other: that page is the contract. The file is `<data>/feedback/<YYYY-MM>/centimanus-engine-<run id>.jsonl`, the month being the UTC month the file was opened. The engine process is its only writer, and appends each record as the journal takes the line it comes from, so a run that dies leaves what it had. `clear` of a run that died, whose process is gone and whose journal has no end, adds `run:died` once. A run with no data folder writes none, and a write that fails loses only itself and is said once.

| Signature | From |
| --- | --- |
| `seat:failed` | A call that failed. `detail.code`: `exit`, `timeout`, `unread` or `refused-start`, from the seat's own kind of failure, never from its words. A call the engine ended is not one. |
| `usage:wall` | A call the vendor refused for usage (`vendor` set); not also `seat:failed`. |
| `seat:refused-tool` | Tool uses Claude refused a call (`count`). Codex does not report them. |
| `context:peak` | A call that filled 80 percent of its context window or more (`detail.pct`), the line the terminal warns at. |
| `room:held` | A call that waited on the window check (`detail.minutes`), or a launch or call the check refused (`detail.refused`, and the minutes to the reset when known). |
| `gate:red` | The kit's gate (`gate-0`, `gate-r<n>`) answered not ok or flagged gate weakening (`detail.round`, `problems`, `guardHits`), or its review failed (`detail.gate`: `review`). `tool`: `kit`. |
| `review:fix-rounds` | A kit task whose fixers ran more than one round, when the task ends (`detail.rounds`). `tool`: `kit`. |
| `task:retry` | A run `wave --retries` went on with by itself (`detail.attempt`). |
| `run:stopped` | The run ended for the developer: `detail.why` is `stopped`, `parked`, `precondition`, `capped`, `threw`, `unkept`, `broke` or `interrupted` (by the engine; one the developer ended is not signalled), and `detail.at` a coarse stop point for a script that stopped. |
| `run:died` | Written by `clear`, as above. |

`carry:<slug>` is not written: the kit's carried lines are free text with no stable slug.

Privacy: `text` is one of the engine's own sentences with numbers put in, and `detail` holds numbers, booleans and words from the engine's own lists. No prompt, output, error text, label, path, branch or repo name from the run is written there. `project` is the worked repo's origin `owner/name` (else its folder name), written raw for the digest to alias; `ref` (`<run id>:<journal line>`) stays on this machine. `version` is the package version and the short commit of the checkout the engine runs from.

## Current boundaries

`--fallback` works both ways ([#102](https://github.com/BirchDesignLab/centimanus/issues/102)), and it changes the model, the permissions and the account used. The Claude usage refusal is read from the documented event shape, not from a capture, and no run with real seats has gone from Claude to Codex yet. See [vendor coverage](../docs/roadmap.md#vendor-coverage) before assuming two configurations are interchangeable.

**What a pair does not show.**

- That two readers who read the contract wrong in the same way did so. Only you can see that.
- That the builder's seat did not find the checks unseen, that who wrote the checks had not seen an earlier try, and what the code under test does to the report: both run with your rights in one process tree.
- Whether a fault that no check caught is a hole in the checks or makes no difference.
- Whether a check would come out otherwise with other line endings. Where git puts those right as it commits, a file that `--build` wrote with others counts as unchanged.
- That a check is steady. One that fails now and then can fail just while a fault is in, and then looks like a catch.
- Whether a line ran, for anything but Node's own JavaScript and TypeScript. A fault counts there only when another check of the same file, red before the build, still passes with it in.
- It has not been run with real seats yet: its tests are stand-ins for both vendors, with real git and real `node --test`.

**What a branch cannot do.**

- The kit's runs (`sdd-task`, `sdd-wave`, `branch-review`) are refused. The kit writes the checkout's path, branch and work folder into its prompts, which differ in another worktree, and its reviewers read report files no commit holds.
- It does not start inside a call: a call is one vendor session.
- It does not start on work that was never committed, such as after a call that failed with changes left, or between the kit's builder and committer.
- Files git ignores are absent, or are the present's. The worktree sits inside the checkout, so Node finds the checkout's installed packages as they are now, and services, databases and web pages are as they are now.
- A seat may also be given the outer checkout's instruction files (`CLAUDE.md`), since its worktree is inside it. This has not been checked for a lean headless seat.
- One branch is one sample. Two answers from one model differ on their own: it shows what happened, not which vendor is better. The calls after the changed one are new, so their number and cost can be compared afterwards, not promised before.
- A call held at a usage window when its run ended counts as failed when a branch replays it.
- A `continue` of a branch cannot always tell that the changed call is still asked for. When the free walk stops at a call the run made before it, the continue goes on, and a change the script no longer asks for is lost without a word. A child workflow edited on its own is not walked for at all.
- A call with no label is never matched, so no branch goes past one. A script reworded since cannot reach its old calls; a first call, too, must be asked in the same words unless `--args` changes it.
- A call that is paid for again though it came before the changed one (the ask names it) may find its first work already in the tree: what it had committed by then is in the commit the branch starts from.
- Later calls keep the first run's seat map, as it was before any fallback: only the one call is changed. An edited prompt is kept as text in the run's `seats.json` and its journal.
- The check for the first checkout's path does not see a relative path out of the worktree, a path with `.` or `..` parts, a UNC or short (8.3) name, or a junction that leads there.
- The repository's own `post-checkout` hook runs when the worktree is made, and may write anywhere, the first checkout included.
- "The script has changed" is said of the run's own script only, not of a child workflow it calls.
- Of calls side by side, only one that began with every earlier call finished can be branched at. Those asked for after it are paid for again, even if they did not depend on it.
- A replayed answer may mention the first checkout's paths. The changed call's prompt is checked for them; later prompts are not.

## Code map

`engine/src/`

| File | What it does |
| --- | --- |
| `main.ts` | The command line: `run`, `continue`, `branch`, `wave`, `brief`, `pair`, `seats`, `room`, `clear`, `wait`, `stop`, `folder`. Launches a run and says what it came to. |
| `launch.ts` | Parses a launch's options, picks the seat map, and describes the seats before anything is paid for. |
| `preflight.ts` | The free checks before the first paid call, and the run folder's claim and checks. |
| `runtime.ts` | Runs a script: `agent`, `parallel`, `pipeline`, `phase`, `log`, `workflow`. Reserves, calls, journals, caps, ends. |
| `journal.ts` | The append-only journal, its reader, and the keys that identify a call. |
| `checkout.ts` | One owner per checkout: the pipe, the lock, the marker, and `clear`. |
| `wait.ts` | `wait`: polls a run's journal and its owner until it ends, then says what it came to. |
| `show.ts` | `--show`, `--expect` and `--run-id-file`: what a look prints, and the digest that holds a start to it. |
| `stop.ts` | `stop`: leaves the request beside the run's registration and says what became of it. |
| `folder.ts` | `folder`: the worktree a step is worked in. |
| `bring.ts` | What goes along into it besides what git tracks. |
| `continue.ts` | Works out how to go on from a run that ended, from what it left. |
| `branch.ts` | A run paid for again from one of its calls: the journal's calls, the replay, the commit, the refusals, the ask, the free walk and the worktree. |
| `keep.ts` | Keeps a finished run's folder in the data folder, and says where a run's records are read from now. |
| `signals.ts` | A run's feedback signals: the mapper from journal lines, and the writer of its file under `feedback/`. |
| `budget.ts` | Claude's windows as last heard, and the calls out on each vendor across all runs. |
| `hold.ts` | `room --hold`: one paid call let through and marked as out for a program that is not a run. |
| `brief.ts` | The `brief` command's options, seat map and args, and what a brief came to. |
| `pair.ts` | The `pair` command's options, seat map and look, and its arithmetic: the two readings laid together, the list of checks, what a fault comes to. |
| `pairsteps.ts` | What the engine does in a pair: the second folder, the seal, the two commands, the commits, the faults, the search. And whether a run left all that as it says. |
| `pairaccount.ts` | The account of a pair, and the word it comes to. |
| `judge.ts`, `junit.ts` | Runs a pair's check command and reads its report: each check by itself, and a crash is never a failed check. |
| `seal.ts`, `seen.ts`, `ran.ts` | The sealed checks; the search of the builder's events for them; whether a changed line ran. |
| `wave.ts` | The `wave` command: installs the kit, builds the args, and says what to do next. |
| `kit.ts` | What the kit's scripts are and which roles they dispatch, known from data, never by running them. |
| `seatcommit.ts` | Commits made by the engine for a seat, and what a brief's calls left in the tree. |
| `reader.ts` | Reads a kit script's result into an outcome. A script with no reader only "returned". A review's approval is complete only when every field it stands on is there and agrees, and a pair only with its account. |
| `post.ts` | Tells the inbox to look at a run now, with the run id and nothing else. |
| `paths.ts` | The data folder (and why it is that one), its subfolders, and path and git helpers. |
| `env.ts` | Reads a `CENTIMANUS_*` variable, or its old `ONETOOL_*` name with a notice. |
| `load.ts` | Loads a workflow script as a module without changing its text. |
| `strays.ts` | One catch for a promise a script left failing, for the run's length. |
| `seats/claude.ts` | The Claude seat. |
| `seats/codex.ts` | The Codex seat. |
| `seats/heartbeat.ts` | A running seat's tool count and last tool, read from its stream, for the heartbeat line. |
| `seats/proc.ts` | Starts a seat's process, ends its tree, builds its environment, finds a program on PATH. |
| `seats/room.ts` | Codex's windows from its own files, the limits and where they come from, the room checks for both vendors, and when a usage refusal can be tried again. |
| `seats/codexlive.ts` | The account query for Codex limits. |
| `seats/claudeping.ts` | The separate paid Claude freshness call. |
| `points.ts` | Window readings around attempts. |
| `seats/defaults.ts` | The kit's default seat maps. |
| `seats/tiers.ts` | Which model fills each model tier, for each vendor, and the few pinned efforts. |
| `seats/effort.ts` | The effort each seat's adapter really sends. |
| `seats/fake.ts` | A seat that starts nothing, for tests. |
| `seats/types.ts` | The seat, request and result types. |
