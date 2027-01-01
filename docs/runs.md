[Centimanus](../README.md) / [Guides](README.md)

# Give an agent a job and a stopping point

A brief is one task. A workflow can dispatch many agents. Both use the same journal, checkout ownership and usage checks. The [engine reference](../engine/README.md#commands) lists every flag.

## Check before spending

From the Centimanus root, run

```sh
npm run engine -- room
```

This can query accounts and read local usage records. It makes no model call. Check the vendor, source, age, five-hour and weekly windows (a Codex account may have the weekly one alone), outstanding calls and refusal reason. A recorded figure may predate use outside Centimanus.

| Control | What it actually bounds |
| --- | --- |
| `--cap 2` | At most two reserved seat attempts for that launch, including a retry. Token counts and charges vary. |
| Window limit | A known reading above the configured threshold blocks a new call. The default is 90% for both windows. |
| Reserve | The headroom to allow for the next call and calls already out. Actual consumption can differ. |
| Claude freshness | A launch with Claude can make a separate paid Haiku call if figures are missing or old. The default age threshold is 60 minutes. `room --refresh` requests a paid ping now. |

**Example.** Codex is at 65% with one call out. A 20-point reserve for each of two calls would bring the total to 105%. The next call waits even though 65 is below 90. Raising the limit won't solve that hold.

`--wait` lets a launch start when a full Codex or Claude window resets within the maximum hold. The vendor keeps its seats, and the first call on it waits. `--fallback` can instead move the work of the one without room to the other, either way round, for the rest of the run. That changes the model, permissions and account used, and the preview names each seat it would go to. Check the [current differences](roadmap.md#vendor-coverage).

## Choose what you allow

**The examples below can spend money.** Review the brief, repo, model, effort, permission mode, possible fallback and cap before launching. The CLI prints its configuration and can proceed without another prompt. Use a clean Git checkout on the intended branch. Leave it alone while the engine owns it.

For a first inspection, substitute your own checkout for `../example-app`. In PowerShell, pipe a single request to a Codex read-only seat.

```powershell
"Trace a failed login from request to response. Cite the files and tests." | npm run engine -- brief - --on codex --repo ../example-app --read-only --cap 1
```

Codex uses its read-only sandbox. Claude gets Read, Glob and Grep alone: no Bash, so no command, no `git` and no test. What it could not do is in its `LEFT:` line. Neither mode asks the engine to commit.

To see exactly what a launch would be before it starts, add `--show` to `brief`, `wave` or `continue`. It is free: it prints every seat's model, effort and permission mode, the cap, the branch and commit, and what would refuse the launch, as one JSON object. The same command with `--expect` and the digest it printed starts that very launch, or none if anything has changed since. [What it prints and what the digest covers](../engine/README.md#look-first-then-start-that-very-launch---show---expect---run-id-file). From a paired browser, the inbox takes the same two steps for [a step of a build](../server/README.md#start-from-the-page).

For a writable example, read [the sample brief](examples/notes.md) first. This command targets the current checkout. Use a disposable branch because the engine can create a commit.

```sh
npm run engine -- brief docs/examples/notes.md --on codex --repo . --cap 2
```

Inspect `git status --short` and `git log -1 --stat`. To get a separate opinion, a second paid brief can ask Claude to check that draft against the commits. The reviewer can see the working tree. This is an ordinary sequential review.

```powershell
"Check RELEASE-DRAFT.md against the five commits preceding the draft. Cite any mismatch. Leave files alone." | npm run engine -- brief - --on claude --repo . --read-only --cap 1
```

Add `--web` to a brief only when external research is intended. A reader seat reads the web first (WebFetch and WebSearch for Claude, live search for Codex), with no shell and no write access; a writer without the web then does the work from its findings. The cap must be 2 or more. Omit `--then push` and `--then pr` unless you authorize that external action. The engine's post-run options do not restrict every command a writable agent can execute.

## Let one vendor check what the other builds

A `pair` takes one contract. Both vendors read it, each alone, and you are asked where they differ. One then writes checks while nothing is built, the other builds in a second folder, and the engine runs the checks and puts mistakes in to see whether they are caught. It is paid, usually 6 calls.

```sh
npm run engine -- pair contract.md --repo ../example-app --check "node --test --test-reporter=junit {files}" --build "npm run build" --cap 9 --show
```

**The engine runs those two commands itself, with your rights and no sandbox, on code that the seats wrote.** Look with `--show` first. The account at the end says what was shown and what is only trusted: that no access to the checks was seen is not that there was none. [What each ending means](../engine/README.md#pair-paid).

## Where a wave's kit comes from

A [wave](../engine/README.md#wave-paid) runs a plan's tasks through a kit of workflow scripts that is not in this repository. It is the folder `tare/sdd` of [BirchDesignLab/tare](https://github.com/BirchDesignLab/tare). Clone that, and name the folder with `--kit <dir>` or in `CENTIMANUS_KIT`. Every wave needs it, also where the kit is already installed in the repo, since the kit's own builder makes the wave's arguments. For a wave started from the page, set `CENTIMANUS_KIT` where you start the server. A brief needs no kit.

## The review before a wave's pull request

A wave started with `--then pr` does not open its pull request at once. When the wave is complete, the whole branch is reviewed by the vendor that did not build it, as a second paid run with a cap of its own (8 unless you say `--review-cap`). Only when the review approves is the approved commit pushed and the pull request opened. The look (`--show`) names the reviewer, the seats and both caps, so your yes covers both.

When the review does not approve, or stops, nothing is pushed and the command exits 3. It prints what was left and the command that goes on. An approved commit that could not be pushed is not reviewed again: the free `git push` and `gh pr create` are printed first. `--review none` opens the pull request with no review. A [paired browser](../web/README.md#builds) has **Review the branch** on the step of a build. To review a branch by itself:

```powershell
npm run engine -- review --repo . --plan PLAN.md --cap 8 --show
```

The [engine's README](../engine/README.md#the-review-before-a-pull-request) has the rules.

## What goes out is looked through first

With `--then` the engine pushes by itself, and what is pushed to a public repository cannot be taken back. Put the names that must not be in it on your list, a client's or a private project's. Before each push every commit is looked through for them and for the paths of this machine. With one found nothing is pushed, and the command says where it is and exits 3. What is on the branch already is looked through as you launch: with a name in it `--then` is refused before anything is paid for, and a start without `--then` goes.

```powershell
npm run engine -- outgoing --add "big fish"
npm run engine -- outgoing --repo .
```

Write a name with its spaces: `bigfish` does not find `Big Fish`. The second looks through the branch as it is now, for nothing. The list stays in your data folder. Where the path of the checkout itself may be public, say so for that repository: `--folder-ok owner/repo`. The path of your home folder has no such exception.

It reads text only: no picture and no packed file. A name is found where a comment or a quote is wrapped inside it, but not written another way: `Big+Fish`, `Big&nbsp;Fish`, `**Big** Fish`, `big.fish`, one with an invisible character between its words (a zero width space, a soft hyphen), or one right after a colour code (`\x1b[1m`).

Right before a push the engine asks origin what it has, so a branch that was deleted there, or an address that changed, counts for nothing. The second command asks nobody and goes by your last fetch. What origin's own server adds is not known. The look never says a name where that is kept, only its number. A name in a branch's, a file's or the checkout's folder's own name is where those always were: in the launch's look, in what a run keeps and in what a start prints. The [engine's README](../engine/README.md#outgoing) has the rules.

## Answer a stop

A brief can end its reply with `STOP: <question>`. The engine records the question, may already have committed work and exits 3. Read the actual reason first. Other failures also use 3.

A brief also ends its reply with `LEFT: <what>` or `LEFT: nothing`. When something was left, the run ends stopped at `LEFT` and exits 3, with its work committed and nothing pushed: continue it with an answer, or open the pull request for what is done.

A [paired browser](../web/README.md#builds) settles a run on its own sheet and on its build: an answer, a decision on each finding a ruler left, going on after a cap or an early end, a new wave, a fresh review. It shows the launch before it starts it. Or copy the printed continuation command. For example, replace `RUN_ID` with the run that asked the question.

```sh
npm run engine -- continue RUN_ID --answer "Keep the existing draft and report the differences here." --cap 1
```

When a ruler left findings, decide on every one: `--decide "spec:S1=stands:the plan asks for it"`, once for each, with `fix`, `stands` or `verified`. Your reasons are kept in the run's own folder, in its args and its result, and go to the agents that come after as part of their prompt.

This is a **new paid launch**. Matching successful calls replay from the journal. Failed calls need another attempt. Once a call differs, subsequent calls run again. An omitted cap uses the remaining allowance. A new cap grants a new allowance. `--then` does not carry over: name it again for a wave or a review whose branch should still be pushed.

## Stop a run

Press Ctrl+C in its terminal, or, for a run that has none, `npm run engine -- stop RUN_ID`. A [paired browser](../web/README.md#builds) has **Stop** too. The calls that are out are ended, and `continue` goes on from there. A session does this only when you say so.

## Try one call another way

A finished brief, or a script whose args name no checkout, can be run again from one of its calls with that call changed. The calls before it cost nothing. List them, then ask.

```sh
npm run engine -- branch RUN_ID
npm run engine -- branch RUN_ID --at 1 --on claude --cap 2
```

Both commands are free. The second says what would be paid for, on which seat, from which commit, and where. The same command with `--go` is a **paid launch**: it makes a new worktree under `sandbox/engine/branches/` on a new branch, leaves your checkout as it is (unless the repository's own `post-checkout` hook, which runs then, writes there), and leaves the worktree for you to compare and remove. Later calls keep the first run's seats. An edited prompt is kept in the new run's folder. The kit's runs cannot be branched yet. The [engine reference](../engine/README.md#branch-paid-with---go) has the options, refusals and limits.

## Change a limit deliberately

The live Room controls and `room --set` write shared settings, including for linked worktrees. A run's seat map overrides them. To change just one workflow, copy its existing seat map, edit the relevant vendor's `weeklyMax`, and inspect the map with `seats` before using the same `--seats` file with `run`. Preserve all routing rules.

For a persistent change, first record the old value **and its source**. These commands illustrate setting a weekly limit and removing the override. If a custom value existed, restore that number instead of `default`.

```sh
npm run engine -- room --set codex.weekly=85
npm run engine -- room --set codex.weekly=default
```

## Recover a checkout

Start with `npm run engine -- clear RUN_ID`. It lists unfinished calls and ends nothing. Inspect the processes, working tree and [run folder](../engine/README.md#files-a-run-leaves) before taking ownership back. Only use `--release` after confirming the run and its agents are gone. A live owner cannot be released.

[Engine reference](../engine/README.md) · [Program lab](programs.md) · [How the safeguards are tested](engineering.md)
