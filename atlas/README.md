[Centimanus](../README.md) / [Reference](../docs/README.md)

# Atlas

One piece of work, followed from the whole project down to a single result and back. The atlas reads what the other parts know. It starts nothing and writes nothing.

## Names

`src/ids.ts` is what every part calls a thing by: a project, an area, a change, a change at a revision, a run, a result. A revision is the full id of a commit, never a branch. An area is not part of a change's name, so a change keeps its name when it is shown under another area.

In a key an id is written by `encodeId`: as `encodeURIComponent` does, and the apostrophe as `%27`, as a browser writes it in a query.

## Programs

```
npm run atlas -- programs [--project <p>] [--db <file>] [--json]
```

Every current program in the records: its project, name, repo, how many steps it has and when its current version was written. One that cannot be read, or has two current versions, is listed with `trouble`: what it is (`unreadable` or `split`) and why. A dropped one is left out. It reads the records as `work` does (below) and starts no process. A records file that is missing or of another version is not known, with the reason and exit code 2, never an empty list.

## Work state

```
npm run atlas -- work <program> [--project <p>] [--db <file>] [--json]
```

`conduct status` sees pull requests and engine runs. A session working outside the engine is neither, so its step stays `ready` and the command to start it is printed again. This view reads the same facts and the assignments beside them, and withholds that second start.

It keeps seven things apart for each step, because none of them stands in for another:

| field (`--json`) | what it says | from |
| --- | --- | --- |
| `change` | the project and `<program>/<step>` | the program |
| `revision` | the full commit id of the newest head known, or why there is none | the branch's pull request (`headRefOid`). Of a step done by a merge it is the head that was merged, not the commit the merge made |
| `eligibility` | the conductor's own state for the step | `conductor/src/state.ts`, not worked out again |
| `ownership` | who was offered it, who says they hold it, and what does not add up | assignments. It is what somebody said, not proof that anything runs |
| `evidence` | the pull requests of its branch and the engine runs of its folder, and those of every branch and worktree a statement names. What a run came to is its own report, not a check that was run | `gh pr list`, the engine's run folders |
| `freshness` | when each source was read and each statement recorded. One older than 24 hours is marked old and counts all the same | the clock |
| `process` | an engine run seen live, seen ended, no process seen, or not known | runs registered for those folders. Work outside the engine never shows here, so "no process seen" does not mean that nobody works on it |

Each step also carries what the program says of it, for what draws the steps and the threads between them: `what` (or null), `needs` (each a `kind` of `merged`, `done` or `ruled` and a `name`), and `on` and `cap` (or null). `launch` is the start it would have, in the form below, whatever is against it now, and null for a `you` step. It is there for what asks ahead who would be paid. It never says that the step may start: `dispatch` alone does, and nothing is started from `launch`. `unsettled` is there for a step in review: what its runs left open beside the pull request, a review that did not approve or did not finish or a run that did not come to complete, and null where nothing is known to be. `unsure` says that this is not known of one of them.

Beside the steps, `version` is the id of the program's record, so another one is another version of the program. `base` is the branch that the steps' pull requests are to be merged into, and `into` the one that the engine opens them into: origin's default branch, as the clone has it, or null where that is not known. `room` is how many of the ready steps the conductor would start now, and `free` is how many places of `atOnce` nothing takes, ready steps or none.

From them comes one answer, `dispatch`. It is `clear` only when the step is ready, nobody is offered it or holds it, and everything that says so is known. Otherwise it is `withheld`, with every reason and its source, and no command. A clear one has the command as text (`command`) and as what a program starts with no shell between (`launch`): the engine's arguments as a list, what the step leaves for the developer to say (`missing`), its `then`, and the folder it is worked in (`place`: repo, branch, base, at). Two people who read `clear` at the same moment can both start, since it takes no claim: write the assignment first, then start. A withheld one has `again` (the run, and the `launch` the step would have) when all that is against it is that its newest run died, and that run was no review and every earlier one is known not to be complete: finished work is not paid for twice. What that run left is looked at before anybody starts it.

### Mended and reviewed

Two things can be next for a step that began, and each has an answer of its own beside `dispatch` (`src/work/rest.ts`). Null where there is nothing of the kind to do, else `clear` or `withheld` with every reason.

| field | is there where | withheld while |
| --- | --- | --- |
| `mend` | its pull request is red and no run of it is out. Clear, it has the pull request, its `standing`, the step's newest `run`, the `place`, and `on`: Claude with conflicts, else the vendor that built it, or null where that is not said | somebody holds the step or was offered it, a ruling it needs is not made or not known to be, its newest run stopped or died (settle that first), its newest review left findings or a question or did not finish, whatever came after it (`unsettled` above), what its runs came to is not known, the pull request is from another repository (a fork with a branch of that name) or `gh` did not say whether it is, GitHub did not say the head, or the branch is at another commit than the pull request: `commands` are then the two free ones, for a branch that is behind and for one that is ahead (a push that failed) |
| `review` | a wave ran and its step has no pull request or a red one, or one from another repository. Clear, it has the `command`, its `launch`, `head` (the commit that would be reviewed), `pull` (the red one, with the same commit), `on` (who reviews, where the step names one) and `builds` (who the step says builds it) | somebody holds it, a ruling it needs is missing in the same way, the open pull request is from another repository or that is not known, the newest run of the wave is not complete (a brief after it does not make it so), a later run is not settled, the branch's commit is not known or not the pull request's, or the newest review had that very commit (below). One that died is made again |

A commit that the newest review approved is not reviewed again. The free commands that push it and open its pull request are there only where the review's kept `result.json` says so too, of this very commit, and it read the whole branch: what the engine itself asks before it pushes (`conductor/test/approval.test.ts` holds the two to each other). That the engine held the review to the whole branch as it began counts only while origin's branch has only been added to since, by its own log in this clone: after any other move of it (it was set back, or a push that does not say which it was), or with no log that goes back that far, it is not known. A review that read a part of it leaves the branch to be reviewed. Where the result is gone or says another thing, or where git's files do not show which of the two it was, that is said, with `engine wait <run id>` to see it, and neither is offered. What a review left is settled before the same commit is read again, and before it is pushed: neither answer names the free push of a commit that the newest review had and did not approve, or of which that is not known, also where a red pull request is behind it. The run to see to is named (`engine wait <run id>`) unless what waits names it. With a new commit since, the branch is reviewed as any other, and that review settles the one before.

A need `ruled:<name>` counts to the end of the step, also one that was written into the program after the step began: a ruling says what the work is to be, so nothing more is paid for before it is made. The other needs, a merge or a step of the developer's own, say when a step may begin. They hold neither of the two back: the branch is there, and its own merge is still the developer's.

The commit of a branch is read from git's own files in the program's `repo`. Both are paid runs that somebody starts: nothing here does.

### What waits on the developer

`waiting` is the conductor's own queue (`queue` in `conductor/src/state.ts`), in its order. The text form ends with it, as `conduct status` has it.

| field of an item | what it holds |
| --- | --- |
| `kind` | `red` (a pull request that cannot be merged: a check failed, or it has conflicts), `merge`, `answer`, `look`, `pull-request`, `you` or `ruling` |
| `step`, `ruling` | the step, or null for a ruling; the ruling's name, or null |
| `text` | the line `conduct status` prints |
| `asks` | a stopped run's questions, else empty |
| `runId`, `pull` | the run, and the pull request to merge or to mend (number and url), or null |
| `commands` | the lines `conduct status --project <p>` prints under it. A command of the conductor's names the project, and the records file (`--db`) when it is not the one a terminal finds by itself with none of our variables set |

`items` is what is known to wait and `unsure` is why more may: what is wrong with the program as a whole, and each step that is not known and so is in no queue. Only with both empty does nothing wait.

The commands are the conductor's, which does not see assignments: the line for a stopped step that somebody holds is there too. Read that step's `dispatch` before running it.

These withhold as well, and this is the way out of each:

| withheld because | way out |
| --- | --- |
| as many steps run, may be running or are held as the program runs at once (`atOnce`). A held step takes its place in every state but done, with its pull request open too, and so does a run live or not known in a worktree a statement names. An offer takes none | one of them is done or is released, and its run has ended |
| a pull request from the step's branch is open or merged into another base, or is merged with no time of it. A closed one is evidence only | if it is not this step's work, give the step another branch in the program (`conduct put`) |
| a branch a statement names has a pull request open or merged, or a worktree it names (a relative one starts at the program's `repo`) has an engine run live or not known, or its newest one died. This holds after a release too, since what was given back may still be there | finish it, or point the step at that branch in the program. If it is not this step's work, void the statements that name it |
| an open assignment on another step names this step's branch or folder | release it, or void it if it names the wrong one |
| the pull request list is cut at its limit and a branch could not be asked for by name | read again |
| the program has two current versions, or changed during the reading | `conduct put` the right one; read again |
| it is a `you` step | none: it is the developer's own |

### Assignments

A list of records of kind `assignment`, named `<program>/<step>`, written with the records' own `add`. `--project` is the project the program is kept under, which `work` prints; without it the records take the folder the command is run in.

```
npm run records -- add assignment docs-site/A --project docs-site --who "lead" --text "offer A-1; to: lane two; branch: docs-a"
npm run records -- add assignment docs-site/A --project docs-site --who "lane two" --text "accept A-1; worktree: ../docs-site-a"
npm run records -- add assignment docs-site/A --project docs-site --who "lane two" --text "release A-1"
```

| said | by | means |
| --- | --- | --- |
| `offer <request>; to: <who>` | anybody | it is offered. Nobody holds it yet |
| `accept <request>` | the one it was offered to | they have it |
| `release <request>` | the one who accepted | they give it back |
| `void <record id>` | the one who wrote that record, or anybody if it cannot be read | it was a mistake. The file is append only, so this is the way out of one |

The first three take `branch`, `worktree` and `revision` (a full commit id) as well, each after a `;`. The first line of the body is the statement, and the lines after it are free words; give a body of several lines with `--file`. That file must be UTF-8. Windows PowerShell 5.1 writes UTF-16 with `>`, and such a statement cannot be read: use `Set-Content -Encoding utf8`.

The answer is a function of the set of statements and their record ids: the order they are given in, and giving one twice, change nothing. A request id is one hand-over, so taking work again needs a new one.

What does not add up withholds, and is said:

| case | what is made of it | way out |
| --- | --- | --- |
| offered, not accepted | nobody holds it | it is accepted and later released, or who offered voids the offer |
| accepted by somebody it was not offered to | they are the holder by their word, and the offer stays open | they release it, and who offered voids the offer |
| accepted with no offer | they are the holder, and the missing offer is said | they release it |
| released by somebody who never accepted | it frees nothing | they void that release |
| accepted again after its own release | they hold it, under an id that is over | they release it again, and accept under a new id |
| two who hold it | both are named | one releases |
| one request id for two offers, branches, worktrees, or steps not yet done | withheld even after a release, since which of the two was released is not known | who wrote the wrong one voids it |
| a statement that cannot be read | withheld | anybody voids it |
| a name that was ever written with `put` | withheld even after a drop: nothing can be added under it again, so a release could not be either | give the step another id in the program |
| filed under a name that is no step of a program kept in the project (`docs-site/a`, `docs-site`) | every step is withheld, since any may be meant | release or void it under that name, or drop it if it was put |
| filed under another project that keeps no program of this name | it counts as if it were filed here, and the reason names the project | release or void it with that `--project` |
| said of another revision than the head known now | it accepts nothing about this head; its sayer still holds the work | as for any holder |
| the step is done and the assignment was never released | done; the assignment is shown and blocks nothing | none needed |

A holder that is gone cannot release. Whoever knows that writes the release in the holder's name, and says so on the next line.

### Reading never writes

The view does not use the records' `open`, which can make the schema and sets the journal mode. What a read-only connection to a WAL file does was seen on Windows with Node 24:

- Nobody has the file open: it makes a `-wal` and a `-shm` beside it and leaves them. So such a file is opened as `immutable`, and read again if a writer came meanwhile.
- A writer has it open, or was killed: both files are there and are used, and SQLite marks its place in the `-shm`.
- One of the two is there without the other: a writer is just opening or closing, so the read waits for about a third of a second. If it stays so, the file is not known, and any records command sets that right.
- The last writer closes while the view reads: its `-wal` and `-shm` stay behind with what it wrote. Nothing is lost. The next read sees it, and the next records command folds it in and takes both away.

One small gap is left: a last writer that closes in the instant between the look and the open takes both files away, and the read then makes a new pair with nothing in it.

A missing file, or another schema version, is not known. The records are read before `gh` is asked and again after it has answered, and the second reading is what is decided on.

The only process started is `gh pr list`. Exit codes: 0 it was read, 2 refused, wrong usage, or no program could be read.

`listingOf` in `src/work/view.ts` gives the keys of every ref the view can show, every head in its evidence among them, and the head of each change. It is what navigation reads as a `Listing`. It is never `complete`: it is of one program, no area and no earlier head is in it, and no run is, since the engine's registration carries no commit. So navigation says `there` or `unknown` from it, and whether the head moved, and never `missing`.

Proved in `atlas/test/work/`.

## Evidence

```
npm run atlas -- evidence <owner/repo> --project <p> --change <c> --revision <full sha> [--run <id> [--attempt <n>] [--job <id>]] [--recorded <file>] [--json]
```

What GitHub Actions has about one commit: its workflow runs, each at its newest attempt, and their jobs. You run it on purpose, since it asks GitHub; `work` never does. `--run` reads one run, `--attempt` an older attempt of it, `--job` one job of that attempt. `--json` prints an `Evidence` (`src/evidence/shape.ts`).

The repository, the commit, the run, the attempt and the job are five things and stay five. In a ref the run is `actions-<run>-<attempt>` and the result is the job's id, so another attempt is another run, and two jobs of one name are two results.

| it says | and not |
| --- | --- |
| which commit GitHub files a run under. One filed under another commit is set apart and gets no ref | which commit the jobs checked out: GitHub does not say, for a push either. A pull request run works by default on a merge made for it |
| the change, by your word | that GitHub ties the run to that change |
| a job's outcome and a run's, in GitHub's own words. A cancelled run can hold a failed job | that anything was approved, or may be merged |
| whether a job ran in this attempt. When some jobs are run again, GitHub lists the others in the new attempt too, under new ids and with their old outcome | that it did, where the runner, the steps and the times do not agree: then it is not known |
| a pull request's head now, and the commit its merge made | the trial merge GitHub names while it is open |
| `complete`, only if every page was read, no id came twice and as many came as GitHub counts, and for jobs only once the run has ended: GitHub makes a job that needs others when those have ended. Otherwise `why` | that something missing from a list that is not complete is not there |

For a commit that does not exist GitHub lists no runs, as for one that has none. So no run is `complete` only if the pull requests of the commit could be read, which GitHub refuses for a commit it does not know.

In the text, whatever somebody else chose (names, branches, what `gh` said) stands in quotes after what the atlas says, with its blanks made one and cut when it is long. `--json` has it as it came.

What could not be read is "not known", with the reason, and the exit code is still 0. A 404 is GitHub's answer for what is not there and for what this account may not see, so it proves neither.

It starts nothing but `gh api --method GET`, at most 30 times: up to 3 pages of 30 runs, one page of pull requests, and up to 6 pages of 50 jobs for each run. It reads no logs and no artifacts. Exit codes: 0 it was read, 2 refused or wrong usage.

`--recorded <file>` reads a recording instead of GitHub, through the same code. The output says it is not live and when the recording was begun, which no answer in it is older than. A path it does not hold is not known. Its form:

```json
{ "v": 1, "source": "github actions", "begun": "2026-12-10T12:00:00Z",
  "answers": {
    "repos/example/lab/actions/runs/700": { "ok": true, "body": {} },
    "repos/example/lab/actions/runs/701": { "ok": false, "why": "gh exited 1: gh: Not Found (HTTP 404)" } } }
```

`body` is what `gh api --method GET <path>` printed, and `begun` is from before the first of them.

Known limits:

- A job that ran for less time than its clock was behind GitHub's (seconds) can read as carried over from an earlier attempt.
- If a list loses an entry and gains one between two pages, so that the count stays the same and no id repeats, the lost one is not noticed and the list reads as complete.
- `not started` for a skipped or waiting job rests on GitHub's documents. No real one was compared.

Proved in `atlas/test/evidence/`.

## Navigation

`src/nav/` is where a person is looking, with no view: a page or a command holds the state, calls a move, and draws what it gets. It is pure and plain JSON, and it has no clock and no storage. Import it from `src/nav/index.ts`.

A **place** is a ref, the area come through to it, a selection, a viewport and a time. The state (`Nav`) is a history of places, the position in it, and the place left for the overview, if any.

```js
import { go, here, latest, load, look, openLink, linkOf, overview, resume, save, standing, start } from './src/nav/index.ts'

const project = 'lab'
const revision = '1'.repeat(40)
const result = { kind: 'result', project, change: 'writers', revision, run: 'slow', result: 'w2' }

let nav = start({ kind: 'project', project })
nav = go(nav, { kind: 'area', project, area: 'storage' })
nav = go(nav, { kind: 'change', project, change: 'writers', revision })
nav = go(nav, result)
nav = look(nav, { viewport: { x: 10, y: 20, zoom: 4 }, time: 1700 })
const left = here(nav)

// Something else is waiting: out to the project, into it, and back in one action.
nav = overview(nav)
nav = go(nav, { kind: 'change', project, change: 'readers' })
nav = load(save(nav)).value // a restart in between; check `ok` first
nav = resume(nav)
assert.deepEqual(here(nav), left)

// A listing says what is still there. It moves nobody.
const listing = latest(null, { at: 1, complete: true, keys: ['p/lab', 'p/lab/a/storage'], heads: { 'p/lab/c/writers': '2'.repeat(40) } })
const { focus } = standing(here(nav), listing)
assert.equal(focus.is, 'missing')
assert.deepEqual(focus.nearest, { kind: 'area', project, area: 'storage' })
assert.deepEqual(focus.head, { now: '2'.repeat(40), moved: true })

assert.deepEqual(here(openLink(start({ kind: 'project', project }), linkOf(left)).value), left)
```

Moves:

- `go` adds a place and drops what was ahead. `look` moves the view, selects or sets the time on the place one is on, and adds none. A move that changes nothing gives back the very state it got.
- Going to the ref one is on, through the same area, adds nothing, however the view was moved since. With another view, selection or time given, it is a new place.
- A new place has a new view and no selection. It keeps the time, the overview too: a time somebody set does not turn into now unseen. Give `time: null` to drop it.
- The area is the one stood in, and it is carried while one stays in that change. Going to a change from anywhere else has none. A list or a search opened over an area must say so with `area`, or the change counts as come to through the area under it.
- `parent` goes result, run, change at that revision, area come through (else project), project. It is a new place and never another revision.
- A ref, a zoom or a time that is not one is the caller's mistake: `go`, `look`, `start` and `placeOf` throw a `TypeError`, so no state ever holds it.

Overview and return:

- `overview` goes to the project and remembers the place left (`nav.left`), exactly as it was last seen: what is changed on it after stepping back onto it is kept. From the project it does nothing.
- A second `overview` in the detour keeps the first place left. The place it leaves is in the history like any other.
- `resume` is the return. It adds the place left as a new place, so `back` leads into the detour, and then forgets it. It works after the history dropped that place. On that very place it only ends the detour.
- Stepping `back` onto the place left and going on from there ends the detour: its person is back already. `settle` ends it by hand, for somebody who stays; until one of these, the first place left goes on waiting, so a screen should show it.

Links and restarts:

- A link holds the whole place: `<key>?area=<id>&sel=<key>&view=<x>,<y>,<zoom>&at=<ms>&v=1`, with `area`, `sel` and `at` only when there is one. One place has one link and no other text is read. `v=1` comes last, so a link cut short is refused and not read as a shorter name.
- `openLink` adds one place and nothing for what is above it. `save` and `load` do the whole state, with a version. Every reader gives `{ ok: true, value }` or `{ ok: false, why }`, and never throws. An edit that leaves a state that could be real cannot be told from one.

What is still there:

- `standing` reads a place against a `Listing`, for the ref in focus and for the selection: `there`, `missing` or `unknown`, and apart from that the change's `head` now and whether it `moved` from the revision looked at. Only a complete listing says `missing`, and only of something in a project it lists.
- `nearest` is the deepest thing above a missing one that is listed, by the same steps as `parent`, so never on another revision.
- `latest` picks which listing to hold: the later `at`. Of two with one `at`, a complete one wins over an incomplete one, and otherwise the one held stays: two different listings of one moment are not told apart.
- A text among `keys` that is not a key is passed over: a key is written one way, so it cannot be the thing looked for. A head that is not a full commit id is not known. What is not shaped as a listing at all is not heard.

## Canvas

`src/canvas/` is a design that takes shape while an answer arrives, and that a person can change meanwhile. It is pure, for a page as well as a command: it calls no model, keeps no file and has no clock. Import it from `src/canvas/index.ts`.

- **What may be said to it** is `events.ts`: one numbered stream for each turn, and proposals as plain data. A piece is a heading, a text, a result, its evidence or an action, with plain text in it and a place on a frame of 24 by 16 cells. An event with anything else in it is refused whole. `turns.ts` puts the events in order.
- **A design has three layers:** the pieces that are kept, what the answers since then offer, and what the person changed by hand. What is seen is the offer, or under Before the kept pieces, with the hand on top.
- **No answer writes over a hand edit.** Where one wants a field the person set to be something else, theirs stays in sight and the other is an open choice, mine or theirs, that can be undone.
- **A follow-up builds on what is in sight,** kept or not. `keep` makes one revision of all of it, and `discard` goes back to the kept one. No event ever changes what is kept.
- **Undo** goes through the person's own acts and never loses what arrived.
- `save` and `load` do the whole design, with a version. A text that is not wholly valid, or is another project's, is refused with why. An answer that was still arriving comes back as one whose connection was lost. A saved text is at most 3,000,000 characters: what does not fit is left behind, the oldest undo steps first. `leftOut` says how many steps that would be, and `cut` in a design how many it was.
- `brief` is what an adapter may tell a model of the design: the pieces as they are seen, what the person set or pinned, and the open choices.

## Since

```
npm run atlas -- since --before <file> --after <file> [--nav <file>] [--json]
```

What changed while somebody was away, and the way back to the place they left. It sets two observations side by side. It reads the files it is given and nothing else: no source is asked, nothing is started, claimed or written, and nobody is moved because they looked.

An **observation** is one JSON text, made of what the two readers print:

```
{ "v": 1, "at": <ms>, "work": <what `atlas work --json` prints>, "evidence": [<what `atlas evidence --json` prints>, ...] }
```

`at` is when it was finished, so nothing in it was read later. What is in it may have been read much earlier, each part at its own time. So each change has when its two readings were made, and the next moves, the decisions and what is clear have when the work was read. Most of the unknowns have no time beside them. Where the work could not be read, `work` is `{ "known": false, "why": "..." }`. `evidence` may be empty, and may hold several commits and several readings of one. Nothing keeps observations: whoever wants to come back to one keeps the file. With both outputs in files (`npm run --silent`, since npm writes a line of its own):

```
node -e "const r = (f) => JSON.parse(fs.readFileSync(f, 'utf8')); console.log(JSON.stringify({ v: 1, at: Date.now(), work: r('work.json'), evidence: [r('evidence.json')] }))" > before.json
```

`--nav` is the text `save` gives (Navigation, above).

An observation is refused, with the path to what is wrong, when a field that is used is missing or of another kind, when it is of two projects, when a run or a job is under the name of another commit, run or job, when a time in it has no zone, or when its work calls a step clear against the view's own rules (one that is held, done or waiting, or that something is seen at), or says of what runs for a step what its engine runs do not say. Two are refused when they are of two projects or programs, in the wrong order, of one moment and different, or when the later one holds an older reading of the work. Exit codes: 0 they were compared, 2 refused or wrong usage.

It keeps five things apart. Every entry says in words what it is about, and has the keys, record ids or links it comes from where there are any. A source that was not read has none, and neither has a change of how many steps the program runs at once:

| field (`--json`) | what it holds |
| --- | --- |
| `changes` | what both sides could have shown and only one does: a statement, a head, a pull request, an engine run, a run, an attempt, a job, a conclusion. `between` is when the two readings were made |
| `decisions` | what the work shows to wait on a person: a ruling not made, a step of the developer's own, a question a stopped run asks, a finished run with no pull request, a review of the engine's that did not approve (`review to rule on` when findings are left, `fresh review` when it asks for another). `before` says whether it waited before |
| `next` | for each step that is not done, whose move it is by the assignments (`move`, `who`), or that it cannot be told. `read` is when the work was read, by the oldest of its sources |
| `independent` | the steps the work view says are `clear`, and how many it had room for when the work was `read`. One that an open or merged pull request read elsewhere stands against is not here but among the unknowns. Nothing is ever added to what the view has. It is an observation and no permission, so no command is given: read `atlas work` again before a start |
| `unknowns` | what was not read, what was read in part, what was known before and is not now |

What it does not say:

- GitHub's reviews are not read, so nothing says who reviews a pull request or whether anybody approved it there. A review of the engine's own is another thing: one that did not approve waits on a decision, with a pull request open or not, until a later run in the step's folder, and the conductor's words of it stand in the next move under its name. Nobody is named to answer it, and an approval of the engine's is never called GitHub's. So an open one is no decision of the developer's, and whose move is next cannot be told, even when somebody holds the step. A green run is no approval. An acceptance that names another commit than the head is no word about this head.
- The head of a change is that of the pull request the work view has for it, as it was last read, by the work or by the runs' source. The older reading is said. Where two that differ cannot be put in order, of one moment or one of them from a recording, the head is not known. Nor is it when the work's pull request was read later as closed without a merge, or when an open one of that change was read later that the work does not have.
- Where the readings of the earlier observation could not be put in order, a later state or head that is none of theirs is a change, told with all of them. One of theirs is no change, and the unknowns say what they were.
- A thing in the later observation that the earlier one could not have shown is `first seen`, and not new. A run is new when the earlier reading had every run of that commit in that repository, or when it began after the earlier observation by the source's own clock.
- A thing that is not in the later observation is `not seen`, and never gone.
- While a run goes on its list of jobs is open: one that needs others is made only when those end.
- Two observations that differ only in their times are `quiet`. `extent` says what was read anew on both sides, which is as far as that goes: a source that failed on one side, or a reading that asked for less, is not in it, and what changed and changed back in between is not seen.
- A reading from a recording is said to be one. No answer in it is older than when it was begun, and how much later they are is not said. An older reading inside a later observation is no news.
- What somebody else wrote stands in quotes: names of people, jobs and workflows, reasons a source gave, and whatever is taken over from the work view.
- An engine run whose two words for how it ended and what it came to change places is not told as a change of that run.

**The way back** (`back`, with `--nav`) is the place left for the overview, or the one stood on: its link, with the same revision, run, attempt, job, selection, view and time. What is newer is offered beside it and never in its stead: a later attempt of that run, or a run of the same workflow on the same change that was made or that began later. Each says when it began, where the source does, and when it was read, whether it covers the same revision or another, whether that is the head as last read, and what cannot be told, such as which commit its jobs worked on. No source ties a job of one run to a job of another, so they are matched by name, and that is said. No job is offered when either observation has the name twice on either side, or when it did not start in that attempt. `ran` says whether it was run again there or only listed again. A job read before its run was read again says so.

`atlas/src/since/` but for `command.ts` is pure: no file, no clock, none of Node's modules, down to the last file it loads (`atlas/test/boundary.test.ts`). `compare` takes two observations and does not know where they come from.

`node atlas/test/since/demo.ts [--json]` shows a made-up afternoon from files, with no network.

Proved in `atlas/test/since/`.
