[Centimanus](../README.md) / [Reference](../docs/README.md)

# Atlas

One piece of work, followed from the whole project down to a single result and back. The atlas reads what the other parts know. It starts nothing and writes nothing.

## Names

`src/ids.ts` is what every part calls a thing by: a project, an area, a change, a change at a revision, a run, a result. A revision is the full id of a commit, never a branch. An area is not part of a change's name, so a change keeps its name when it is shown under another area.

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

From them comes one answer, `dispatch`. It is `clear` only when the step is ready, nobody is offered it or holds it, and everything that says so is known. Otherwise it is `withheld`, with every reason and its source, and no command. Two people who read `clear` at the same moment can both start, since it takes no claim: write the assignment first, then start.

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

`listingOf` in `src/work/view.ts` gives the keys of every ref the view can show, every head in its evidence among them, and the head of each change. No run is in it: the engine's registration carries no commit, so a run's revision is not known.

Proved in `atlas/test/work/`.
