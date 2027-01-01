[Centimanus](../README.md) / [Guides](README.md)

# Rehearse a release

A release needs three different kinds of evidence. Somebody chose the scope. Somebody decided who the notes are for. The notes actually merged. Centimanus keeps those facts separate so writing a draft can't accidentally mark a release done.

This lab uses PowerShell from the repository root with Node 24. It writes to new SQLite files under the ignored `sandbox/` directory. It starts no agents.

## Validate the order

Read [release.json](examples/release.json) and [the brief it points to](examples/notes.md). Then check the graph.

```powershell
npm run conduct -- check docs/examples/release.json
```

Expect three steps in order, `scope`, `notes` and `publish`. The audience is a ruling, so it doesn't count as a fourth step.

```mermaid
flowchart TD
  A["You choose scope"] -->|done:scope| C["Draft release notes"]
  B["You name the audience"] -->|ruled:audience| C
  C -->|merged:notes| D["You publish"]
```

## Record the decisions

Use a fresh database each time. Keep the same terminal for this section.

```powershell
New-Item -ItemType Directory -Force sandbox | Out-Null
$db = "sandbox/release-$([guid]::NewGuid()).db"
npm run conduct -- put docs/examples/release.json --db $db
npm run conduct -- done release scope --text "Last five commits" --db $db
npm run conduct -- rule release audience --text "Developers" --db $db
```

The database now holds the program, a completion and a ruling. The `repo` value is `.`, so stay at the checkout root. These next reads use the GitHub CLI for pull request facts. They can contact GitHub and start no engine work.

```powershell
npm run conduct -- status release --db $db
npm run conduct -- dry release --db $db
```

Look for the reason next to each step. The notes can become eligible once both decisions and the repository facts allow it. Unavailable facts stay unknown. Publishing still requires a merge of `docs/release-notes` into `main`. A forecast is an estimate with sources. **Stop here** to finish the exercise without launching a paid command.

The inbox [draws the same states](../web/README.md#builds) for the programs in the machine's own records. It does not read this lab's `--db` file.

## Let a build run until it needs you

A step can be started from [the build's sheet](../web/README.md#builds) one at a time, or several with one yes. Open **Run until it needs me**, choose the steps, say how many paid calls all of them may make and for how many hours, and look first. The look names who would be paid for each step and makes nothing. After **Go ahead** each step is started when it becomes clear. You merge each pull request, and the next steps go on after it. At anything else that is yours to decide it stops and says why. A pull request may show two minutes late before it does.

It is **paid**, and there is no click for each start. It goes on only while the inbox runs, and a new start of the inbox ends it. There is one at a time, also for two inboxes over one data folder. A step with no `then`, or with `then: push`, opens no pull request, so it stops there. For a step with no `then` you can tick the box that opens one. [What stops it](../server/README.md#run-until-it-needs-me).

## Turn a plan into a program

A plan that you approved can say its own steps, in one table under a heading `Steps` ([the form](../conductor/README.md#a-plan-becomes-a-program)). In the inbox, open **Add a plan** under Builds, paste the full path of the plan's file, name the program, and for a new one unfold the rest and give the repository. **Look first** shows the steps and keeps nothing. **Keep** makes the program and opens it. It needs a [paired browser](../web/README.md#the-wire), and it starts nothing. In a terminal the same is `npm run conduct -- plan <program> <plan.md> --repo <dir>`, with `--show` for the look.

## Add a step from a brief

A brief is already a file, so it can become a step without editing JSON. This makes a new program with one step, then shows a second one without writing it. Run it from the repository root.

```powershell
New-Item -ItemType Directory -Force sandbox | Out-Null
$db = "sandbox/add-$([guid]::NewGuid()).db"
npm run conduct -- add notes docs/examples/notes.md --id draft --branch docs/release-notes --new --repo . --on claude --cap 2 --db $db
npm run conduct -- add notes docs/examples/notes.md --id check --branch docs/release-check --needs merged:draft --read-only --show --db $db
```

The first prints the step, the version written, the `engine brief` command and the worktree to make before running it. The words of the brief are kept as the record `notes/draft`. The second names no vendor and no cap, so it says the command has a gap to fill in, and it writes nothing. Neither starts anything or asks GitHub.

## When a pull request cannot be merged

Checks fail and branches drift. `status` then does not ask for the merge. It says that the pull request cannot be merged, names what failed, and prints two commands: one that runs the failed checks again, for nothing, and one that makes a brief.

```powershell
npm run conduct -- fix <program> <step>
```

That reads the end of each failed job's log, keeps a brief that says what went wrong and what to do, and prints the paid `engine brief` command with what to do first. It starts nothing. For conflicts, name Claude: `--on claude`. A [paired browser](../web/README.md#builds) has **Mend it** on the step: it shows that brief and its cost before it starts it. [What it reads and what goes into the brief](../conductor/README.md#a-pull-request-that-cannot-be-merged).

## Let two writers disagree

Two sessions read the same note. One remembers migrations and one remembers rollback. Use a second empty file so the example IDs start at 1.

```powershell
New-Item -ItemType Directory -Force sandbox | Out-Null
$lab = "sandbox/split-$([guid]::NewGuid()).db"
npm run records -- put note review --project lab --db $lab --text "Check the release"
npm run records -- put note review --project lab --db $lab --over 1 --text "Check migrations"
npm run records -- put note review --project lab --db $lab --over 1 --text "Check rollback"
```

The last command deliberately exits **3**. Both edits landed. Read the two heads, then write a version that explicitly covers both.

```powershell
npm run records -- get note review --project lab --db $lab --id 2
npm run records -- get note review --project lab --db $lab --id 3
npm run records -- put note review --project lab --db $lab --over "2,3" --text "Check migrations and rollback"
npm run records -- history note review --project lab --db $lab
```

The history should show 2 and 3 over 1, then 4 over 2 and 3. In a real database use the IDs returned by the CLI. For an ongoing log where every entry stands alone, use `add` with a different name.

[Records reference](../records/README.md) · [Program format](../conductor/README.md#the-model) · [Launch controls](runs.md)
