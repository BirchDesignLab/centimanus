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
| `revision` | the full commit id of the newest head known, or why there is none | the branch's pull request (`headRefOid`). Of a merged one it is the head that was reviewed, not the commit the merge made |
| `eligibility` | the conductor's own state for the step | `conductor/src/state.ts`, not worked out again |
| `ownership` | who was offered it, who says they hold it, and what does not add up | assignments. It is what somebody said, not proof that anything runs |
| `evidence` | its pull requests and engine runs. What a run came to is its own report, not a check that was run | `gh pr list`, the engine's run folders |
| `freshness` | when each source was read and each statement recorded. One older than 24 hours is marked old and counts all the same | the clock |
| `process` | an engine run seen live, seen ended, no process seen, or not known | runs registered for the step's folder. Work outside the engine never shows here, so "no process seen" does not mean that nobody works on it |

From them comes one answer, `dispatch`. It is `clear` only when the step is ready, nobody is offered it or holds it, and everything that says so is known. Otherwise it is `withheld`, with every reason and its source, and no command. A step is also withheld when the program has no room for another run, when its branch has a pull request open into another base, when the program has two current versions, and always when it is a `you` step.

It takes no claim: two people who read `clear` at the same moment can both start. Write the assignment first, then start.

### Assignments

A list of records of kind `assignment`, named `<program>/<step>`, written with the records' own `add`. Run it in the repository the program is kept under, or name it with `--project`.

```
npm run records -- add assignment docs-site/A --who "lead" --text "offer A-1; to: lane two; branch: docs-a"
npm run records -- add assignment docs-site/A --who "lane two" --text "accept A-1; worktree: ../docs-site-a"
npm run records -- add assignment docs-site/A --who "lane two" --text "release A-1"
```

| said | by | means |
| --- | --- | --- |
| `offer <request>; to: <who>` | anybody | it is offered. Nobody holds it yet |
| `accept <request>` | the one it was offered to | they have it |
| `release <request>` | the one who accepted | they give it back |
| `void <record id>` | the one who wrote that record, or anybody if it cannot be read | it was a mistake. The file is append only, so this is the way out of one |

The first three take `branch`, `worktree` and `revision` (a full commit id) as well, each after a `;`. Further lines of the body are free words (from a shell, give a body of several lines with `--file`). A program that writes with `add()` puts the same in the record's meta, as `assignment: { says, request, to, branch, worktree, revision }`, and the body is all words.

The answer is a function of the set of statements: their order, and saying one twice, change nothing. So a request id is one hand-over. Once released it is over, and an `accept` of it written later counts for nothing: to take the work again, use a new id.

What does not add up withholds, and is said:

| case | what is made of it |
| --- | --- |
| offered, not accepted | nobody holds it; withheld until it is accepted and released, or the offer is voided |
| accepted by somebody it was not offered to | they are the holder by their word, and the offer stays open |
| accepted with no offer | they are the holder, and the missing offer is said |
| released by somebody who never accepted | it frees nothing |
| two who hold it | both are named |
| one request id for two offers, branches, worktrees, or steps not yet done | withheld even after a release, since which of the two was released is not known; void the wrong one |
| a statement that cannot be read, or was written with `put` | withheld; void it (or drop what was put) |
| an open assignment to a step the program does not have | every step is withheld, since any may be meant |
| said of another revision than the head known now | it accepts nothing about this head; its sayer still holds the work |
| the step is done and the assignment was never released | done; the assignment is shown and blocks nothing |

A holder that is gone cannot release. Whoever knows that writes the release in the holder's name, and says so on the next line.

### Reading never writes

The view does not use the records' `open`, which can make the schema and sets the journal mode. On Windows with Node 24 a read-only connection to a WAL file that nobody has open makes a `-wal` and a `-shm` beside it and leaves them, so such a file is opened as `immutable`, and read again if a writer came meanwhile. When a writer has it open both files are there: they are used, and SQLite marks its place in the `-shm`. One without the other, a missing file, or another schema version is not known. One small gap is left: a last writer that closes in the instant between the look and the open takes both files away, and the read then makes empty ones.

The only process started is `gh pr list`. Exit codes: 0 it was read, 2 refused, wrong usage, or no program could be read.

`listingOf` in `src/work/view.ts` gives the keys of every ref the view can show and the head of each change. No run is in it: the engine's registration carries no commit, so a run's revision is not known.

Proved in `atlas/test/work/`.
