// Runs a workflow script over the command-line agents installed on this machine.
//
//   npm run engine -- run <script.js> --cap <n> [--args <file>] [--seats <file>] [--fallback] [--builds claude|codex|codex-only]
//                         [--cwd <dir>] [--run-dir <dir>] [--add-dir <dir>]... [--timeout-min <n>] [--at-once <n>]
//                         [--permission-mode <mode>] [--default-context]
//                         [--hold-max-min <n>] [--wait]
//   npm run engine -- continue <run id> [--answer <text>]... [--decide <item>=<fix|stands|verified>:<reason>]... [--args <file>] [--cap <n>]
//                         [--then push|pr] [--review claude|codex|none] [--review-cap <n>] [--plan <plan.md>] [run's options]
//   npm run engine -- wave --plan <plan.md> --task <n[,m...]> --repo <dir> --cap <n> [--name <wave>]
//                         [--budget <b>] [--carries <text|@file>] [--commit <mode>] [--kit <dir>]
//                         [--retries <n>] [--then push|pr] [--review claude|codex|none] [--review-cap <n>] [run's options]
//   npm run engine -- review --repo <dir> --plan <plan.md> --cap <n> [--on claude|codex] [--then push|pr] [run's options]
//   npm run engine -- brief <file | -> --on claude|codex --repo <dir> --cap <n> [--model <m>] [--effort <e>]
//                         [--name <text>] [--read-only] [--web] [--then push|pr] [--fallback] [run's options]
//   npm run engine -- branch <run id> [--at <n | label> [--show-prompt]]
//   npm run engine -- branch <run id> --at <n | label> --cap <n> [--on claude|codex] [--model <m>] [--effort <e>]
//                         [--prompt <file>] [--args <file>] [--from-commit <sha>] [--repo <dir>] [--go]
//                         [--timeout-min <n>] [--at-once <n>] [--permission-mode <mode>] [--hold-max-min <n>] [--wait]
//   npm run engine -- seats <script.js> --cap <n> [the same options]
//   npm run engine -- pair <contract.md | -> --repo <dir> --check <command> --build <command | none> --cap <n>
//                         [--builds claude|codex] [--check-min <n>] [--name <text>]
//   npm run engine -- room [--json] [--set <claude|codex>.<five-hour|weekly|reserve|weekly-reserve>=<n | default>]
//   npm run engine -- room --hold <codex|claude>
//   npm run engine -- clear <run id> [--cwd <dir>] [--release]
//   npm run engine -- clear --cwd <dir> [--release]
//   npm run engine -- wait <run id> [--timeout-min <n>]
//   npm run engine -- stop <run id>
//   npm run engine -- folder --repo <dir> --branch <b> --base <b> --at <folder>
//   npm run engine -- outgoing [--add <text> [--except owner/repo]... | --drop <text> | --private owner/repo
//                         | --not-private owner/repo | --folder-ok owner/repo | --not-folder-ok owner/repo | --repo <dir>]
//   wave, review, brief, pair and continue also take [--show | --expect <digest>] [--run-id-file <file>]
//
// run
//   --cap: the most paid attempts the run may make. There is no default: every paid run is asked
//     for with its cap.
//   --seats: a JSON file { "default": { "seat": "claude" }, "rules": { "<label or prefix*>":
//     { "seat": "codex", "model": "...", "effort": "..." } }, "codex": { "fiveHourMax": 90,
//     "weeklyMax": 90, "maxAgeHours": 6, "fallback": { "seat": "claude", ... } } }
//     Without it, a kit script (sdd-task, sdd-wave, branch-review, known by where it is installed:
//     kit.ts) runs on the kit's default seat map (seats/defaults.ts), and any other script on
//     Claude alone.
//   --fallback: with the kit's default, a vendor's seats go to the other for the rest of the run when it has
//     no room, at the start, at a call or when it refuses one for usage: Codex's to Claude Opus high, Claude's
//     to Codex's, each by its role (seats/tiers.ts, CODEX_FALLBACK). Once: they never come back, and where the
//     other has no room either the run waits, ends or is refused as without it. Without it such a run stops
//     at precondition. Name it only when the paid-run ask did.
//   --builds: who takes the kit's default seats. claude (the default): Claude builds, Codex
//     reviews. claude-only: every seat is Claude, on the kit's own models. codex: the build and
//     fix seats go to Codex too. codex-only: every seat is Codex.
//     The models are in seats/tiers.ts. With codex, build and review are one vendor.
//   --run-dir: where the journal, the kept launch, the result and each agent's raw output go. By
//     default sandbox/engine/<run id> in the worked repo. It must be inside the worked repo and
//     ignored by git, and is checked before anything is written to it or it is made. A folder that
//     holds a run is refused: a run is not resumed. One whose launch was refused is not: what that
//     launch left is set aside.
//   --cwd: the worked repo. It must be the args' repoDir when they name one. A relative repoDir is
//     made absolute from the folder the engine is started in, and passed on so.
//   --timeout-min: how long one seat may run, in minutes above 0 and at most 35791 (the longest
//     one timer waits). Thirty by default.
//   --default-context: let every seat load everything an interactive session would. The default
//     is lean: a Claude seat sends the inbox nothing of its own, and a Codex seat reads no
//     ~/.codex/config.toml and runs without plugins, apps, subagents, computer use or the browser.
//   Before anything is paid for the run is checked: the checkout free and clean, on the branch and
//   HEAD the args name, each seat's program found and signed in, Codex with room. Ctrl-C ends the seats it
//   started and then the run. Both seat maps the run may settle on are printed first, with each
//   seat's permissions and the cap.
//   It exits 0 when the script returned, but 3 when a reader knew the script (the kit's task, wave
//   and review, or a brief) and it came out stopped or parked, or a review's result cannot be read.
//
//   --hold-max-min: when a vendor refuses a call for usage and no fallback is named for it, the longest the
//     call waits for the window to reset before it is made again. 330 by default; 0 never waits. With a
//     fallback named, the vendor's seats go to it for the rest of the run instead.
//   --wait: a launch Codex's or Claude's window has no room for, whose reset is within --hold-max-min,
//     starts anyway: the vendor keeps its seats, a fallback named or not, and the first call on that vendor
//     waits for the reset. Without it such a launch is refused, and the refusal names --wait and the reset.
//
// continue
//   Goes on from a run that ended without finishing: one that stopped, was capped or ended, or
//   whose script threw. It is a new run, in its own folder, that names the one it follows. It is
//   given that run's script, args, seat map and options, and what is left of its cap, unless
//   named again here. Calls that run made are answered from its journal and not paid for, up to
//   the first call that differs; from there every call runs. The tree is taken as that run left
//   it, clean or not.
//   --answer: the answer to the stop, added to the kept args as the kit takes it. More than one
//     may be given. A stop at a fixer round, the first one too, takes a ruling instead: write it into
//     the args.
//   --decide: one finding settled, as fix, stands or verified with the reason, where a ruler escalated
//     (ruler-concerns and ruler-review of the kit's task and wave) and nowhere else. Once for each item
//     the stop left, all of them, beside an --answer or without.
//   --args: other args, whole, in place of the kept ones.
//   A wave that left a task parked, or whose child threw, goes on as a new wave of the tasks not
//   done, from the checkout's HEAD, with the carried lines it returned: the parked task is the
//   controller's to rule on, and nothing is replayed.
//   A branch review that wants a fresh one is run again with the same args and none of the answers:
//   nothing is replayed, and the checkout must be clean and at the head the args name. One that left
//   findings after its fix pass is ruled on, not gone on from: name the new head with --args.
//   --then: as a wave takes it, for a wave or a branch review alone, and given anew: a go-ahead is never
//     carried over. A review is pushed only when it read the whole branch. --review, --review-cap: a wave's
//     alone. --plan: the plan of a wave from before it was kept.
//   It exits as the run it starts would: 0 when it returned, but 3 when a reader knew the script and
//   it came out stopped or parked (a kit task or wave, or a brief by the brief's own rules).
//
// branch
//   A run that ended, paid for again from one of its calls with that one call changed: another
//   vendor, model, effort or prompt. The calls before it are answered from its journal and cost
//   nothing; that call and every call after it are paid for. It works in a new git worktree under
//   sandbox/engine/branches/ of the first run's checkout, on a new branch centimanus/<run id>, at the
//   commit that call found. The first checkout's HEAD, branch and tree are not touched, and the engine
//   removes neither the worktree nor the branch.
//   Without --at it lists the calls, with their seats and commits; --show-prompt prints one call's
//   prompt. Both are free. Without --go it prints what is free, what is changed and paid for, the cap
//   and the commit, and makes nothing: with --go it starts.
//   --cap: the branch's own, never taken from the run before.
//   --on, --model, --effort: this call's seat; what is not named stays as it ran. --prompt: the whole
//   prompt sent for this call. --args: other args, whole, which may change this call and what follows.
//   --from-commit: the commit to start from, only where the journal does not know it (a run made
//   before each call's tree was kept). --repo: a checkout that holds the commit, when the first run's
//   is gone.
//   Refused: a run whose args name its checkout or have a branch or repoDir key, which is every kit
//   script's, and a call that began while an earlier one was unfinished. It exits as the script's
//   other commands do.
//
// wave
//   One command for a wave of a plan's tasks in a repo or a worktree of one. The kit is installed
//   there if it is not (from --kit or CENTIMANUS_KIT, the kit's own folder), the wave's args are built
//   by the kit's own builder in sandbox/sdd/<plan>-<name> of the repo, and the wave is run as run
//   would run it. It is paid like any run.
//   --retries: when calls failed in it (a seat that broke, timed out or was refused), the run is
//     gone on from by itself, this many times: only the failed calls are made again, so nothing is
//     decided by it. One by default; 0 never. A stop that asks something is never gone on from
//     without its answer: the questions and the command that answers them are printed.
//   --then: what to do with a wave that came out complete, said now so nobody is asked later.
//     push: its branch is pushed. pr: the whole branch is reviewed first, by the vendor that did not
//     build, and only the commit that is approved is pushed and a pull request opened, or the one that is
//     open updated. Never a merge. An approved commit that did not get out is not paid for again: the two
//     commands that push and open it by hand are printed.
//   --review, --review-cap: who makes that review, or none, and its own cap (review.ts).
//   It exits 0 when the wave is complete and what --then says is done, 3 when it ended needing an
//   answer or a ruling, or its branch was not approved.
//
// review
//   That same review by itself, of the branch as it is checked out. --on: who reviews; without it the
//   vendor that did not build, when the runs that made the branch's commits tell it.
//
// brief
//   One free-form brief (a file, or - for stdin) run as one call on either vendor, through the same
//   path as run: the checks before anything is paid for, the room guard, the journal, the post to the
//   inbox, continue and clear all hold. Its args and seat map are built from the flags and kept in the
//   run's own folder, so "continue <run id>" needs nothing more.
//   --on: the vendor. claude is Sonnet high and codex is the Codex model and effort of seats/tiers.ts,
//     unless --model and --effort name others.
//   --name: the run's name in the inbox. By default the brief's first heading, else its first line.
//   --read-only: the seat is not writable (Codex: sandbox read-only; Claude: Read, Glob and Grep alone, so it
//     runs no command, no git and no test). Nothing is committed, and a dirty tree after it is reported.
//   --web: a reader seat reads the web first, and never writes (#113): Claude is given WebFetch, WebSearch,
//     Read, Glob and Grep, and no Bash, Edit or Write; Codex live web search in a read-only sandbox. A
//     writable brief's writer then gets the brief and the reader's findings, without the web, so the cap
//     must be 2 or more. Without --web a Codex seat's web search is disabled, whatever ~/.codex/config.toml
//     says. Kept in the args, so continue carries it.
//   A writable brief's seat is told not to commit; the engine commits what it left when it returns, for
//   either vendor and in any folder, and says each commit, or that nothing was changed.
//   --fallback: when the brief's vendor has no room the other takes the call: Claude Opus high for Codex, and
//     Codex's own default for a brief for Claude. Without it such a run stops at precondition.
//   --then: what to do with a brief that came out complete and left a commit, said now so nobody is
//     asked later. push: its branch is pushed. pr: and a pull request is opened. Never a merge.
//   The seat may stop to ask: the last line of its answer is `STOP: <question>` (the brief workflow
//     tells it how). The run ends stopped at STOP, its work committed as above, and the question is
//     said, kept in the run's end and shown in the inbox. continue <run id> --answer "<text>" goes on
//     in the same checkout: the first call is answered from the journal, and one new call is made with
//     the brief, what the seat said and the answer.
//   It exits 0 when the brief is complete, 3 when the seat stopped to ask, a call failed, or a commit
//   could not be made.
//
// pair
//   One contract (a file, or - for stdin) that both vendors read, each alone. One then writes checks for it
//   while nothing is built, the other builds it in a second folder beside the repository, and the engine runs
//   the checks. Then faults are put into the build, one at a time, to see whether the checks see them
//   (engine/README.md, "A pair").
//   --check: the command that runs test files and writes a JUnit report, with {files} where they go. --build:
//     the command that ends with 0 when the build builds and loads, or none. The engine runs both by itself, on
//     this machine, with no sandbox: the yes to the launch is the yes to them.
//   --builds: who builds, claude by default. The other writes the checks. --check-min: how long one run of a
//     command may take, 5 minutes by default.
//   It exits 0 when it is complete, and 3 when it stopped to ask or ended parked.
//
// room
//   Each vendor's sign-in, usage windows, paid calls out across every run and whether one more
//   call may start. It checks the CLIs and reads what the engine and Codex have written, and pays
//   for nothing. Every paid call of every run is held to the same check before it starts: a call
//   that may not start waits for calls to come back, or for the window to reset; when the reset is
//   past the longest wait (--hold-max-min), the vendor's seats go to the fallback, or the run is ended
//   to be gone on from. A seat map's `claude` and `codex` may set fiveHourMax, weeklyMax, reserve
//   and weeklyReserve.
//   Window limits: no call starts while a window is over its limit, 90 percent by default. The
//   limits are a setting: `room --set claude.weekly=95` writes limits.json in the data folder
//   (every key optional, each a whole number from 1 to 100; --set <vendor>.<window>=default takes
//   one away, and the other keys are kept). The order is the default, then limits.json, then the
//   run's own seat map, which is for a one-off run. `room` shows each limit and where it came from;
//   every refusal for a full window and every pre-run seat line says which limit is in force and
//   the command that changes it. A file that cannot be read is the defaults, and is said.
//   --json prints the same facts as one JSON object (per vendor: the sign-in state and its plain step,
//   the windows and how old the figures are, the limits and reserves with their sources, the calls out,
//   and whether one more call may start, with the refusal when not; the data folder and limits file)
//   for the inbox page. The text form is unchanged. It holds no token and no text a CLI printed.
//   Reserves: the points of a window one call is allowed, 20 and 3 for Codex and 3 and 1 for
//   Claude by default. They are set the same way: `room --set codex.reserve=10` (five-hour) or
//   `room --set codex.weekly-reserve=2` writes the keys reserve and weeklyReserve, each a whole
//   number from 0 to 100 (0 holds no points back for a call). `room` shows each reserve and where
//   it came from, and a wait or refusal a reserve causes names the largest figure that lets the
//   call past.
//
// seats
//   Prints those maps for a launch and exits: for a kit script, every role the kit will dispatch,
//   under each label, with the model and effort it resolves and the seat each map gives it. It
//   checks nothing, pays for nothing and runs nothing of the script: it is what the paid-run ask
//   shows.
//
// clear
//   Lists what a run that is not running left: the calls its journal says were started and never
//   ended. It ends nothing. A run whose journal is its own and whose checkout no process holds has
//   its folder kept in the data folder, as a run's own end keeps it (keep.ts). With --release it gives the checkout back, on the developer's word,
//   unless a process still holds the checkout: a live run, stalled or not, is never released.
//   The run is found by its lock under the data folder, or with --cwd by the checkout's own
//   records: a run whose lock file is gone, or under another data folder, or a record that cannot
//   be read, for which no run id is needed.
//
// wait
//   Returns when a run ends, and says what it came to as the run's own command would (#111). It reads
//   the run's journal and asks the pipe its owner holds whether it lives; it starts, ends and pays for
//   nothing. Exits 0 when the run ended complete, 3 when it ended needing the developer, 4 when it
//   died (no end, no owner), 5 when it was still running at --timeout-min (wait.ts).
//
// stop
//   Asks a live run to end as Ctrl-C in its terminal does, for one that has none: its calls are ended, its
//   journal is closed, and continue goes on from it. It ends no process itself (stop.ts). On the
//   developer's word only. What the run's launch would do after it is stopped too, but for a push that is
//   under way: then no pull request follows.
//
// folder
//   Makes the worktree a step is worked in, beside its repository, or says that it is there (folder.ts).
//   What the project says goes along is copied or linked in (bring.ts).
//
// outgoing
//   The person's list of names that may not be pushed (outgoing.ts), which is looked for, with the paths of the
//   home folder and of the main checkout, before each push of --then. --repo looks through the branch that is
//   checked out there now, as its push would: exit 0 when it is clean, 3 when something was found, 2 when it
//   cannot be told.
//
// --show, --expect, --run-id-file (wave, brief, continue; show.ts)
//   --show works the launch out and checks it as a start would, prints it as one JSON object and starts
//   nothing: no seat, no ping, no run folder, no lock, no post. --expect <digest> starts that very launch,
//   or refuses it before anything is paid for and names the fields that differ. --run-id-file writes the
//   run's id to a new file as soon as the run is registered. --show --seats-only (wave, brief) says only who
//   would be paid and the cap, whatever is checked out: for a step that cannot start yet.

import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BRIEF_SCRIPT, BRIEF_USAGE, briefArgs, briefOutcome, briefSeatMap, finishLines, parseBrief, runOptions } from './brief.ts'
import type { BriefIO } from './brief.ts'
import { argsReason, arrives, askLines, branchName, branchesDir, callsOf, changeLost, changedRule, commitAt, commitIn, findCall, folderIn, laterSeat, listLines, makeWorktree, namesCheckout, parseBranch, placeReasons, promptOf, replayUpTo, samePrompt, sameSeat, seatName, unfinishedAt, walk } from './branch.ts'
import type { AskCall, Call } from './branch.ts'
import { callsOut, readClaudeLimits } from './budget.ts'
import { clearReport, journalSays, liveness, releaseIfGone } from './checkout.ts'
import type { Released } from './checkout.ts'
import { decisionIn, planOf, readPrior } from './continue.ts'
import type { Decision, Prior } from './continue.ts'
import { JOURNAL_FILE, hashOf, readJournal } from './journal.ts'
import type { Line } from './journal.ts'
import { KEPT_FILE, keepRun } from './keep.ts'
import { declaredDispatch, kitDispatch, kitName, stampedProfile } from './kit.ts'
import { USAGE, describeSeats, launchArgs, parseRun, readsOutside, seatsFor, worktreeGitDir } from './launch.ts'
import type { RunOptions, SeatsFrom } from './launch.ts'
import { NOT_TAKEN, PAIR_SCRIPT, PAIR_USAGE, READS, isPairScript, pairArgs, pairSays, pairSeatMap, parsePair } from './pair.ts'
import type { PairArgs } from './pair.ts'
import { foldersOfPair, leftOfPair, notAsLeft, pairSteps } from './pairsteps.ts'
import { dataDir, dataFolder, git, pushFile, realOf, stopFile, within } from './paths.ts'
import { atLaunch, heldBack, hushed, lookThrough, noBase, noteOf, outgoingCommand, readList, seenLine, whatThen } from './outgoing.ts'
import type { Git } from './outgoing.ts'
import { fallbackOf, onceIgnored, pathsOf, roomForCall, treeOf, vendorsIn, withoutIgnored } from './preflight.ts'
import { lookNow } from './post.ts'
import { HOLD_MAX_MS, look, ruleFor, run } from './runtime.ts'
import type { Branch, RunEnd, RunSpec, SeatMap, SeatRule } from './runtime.ts'
import { commitModeOf, isBriefScript, readOnlyBrief, webBrief } from './seatcommit.ts'
import type { Finish } from './seatcommit.ts'
import { claudeSeat } from './seats/claude.ts'
import { codexSeat } from './seats/codex.ts'
import { which } from './seats/proc.ts'
import type { runProcess } from './seats/proc.ts'
import { LIVE_TIMEOUT_MS, codexLimitsNow, readCodexLiveAsync } from './seats/codexlive.ts'
import { pingClaude, pingLine, pingName, wantsPing } from './seats/claudeping.ts'
import type { Ping } from './seats/claudeping.ts'
import { folderCommand } from './folder.ts'
import { heard, holdOne } from './hold.ts'
import { ageOf, figuresText, inForce, isSignedIn, limitsFile, pingText, readLimits, reservesText, roomLine, setLimit, signIn, vendorRoom } from './seats/room.ts'
import type { Limits, RoomReport, SignIn, SignInOptions } from './seats/room.ts'
import type { Seat } from './seats/types.ts'
import { DEFAULT_BUILDS } from './seats/defaults.ts'
import { DEFAULT_VENDOR, VENDORS, VENDOR_NAMES, isLive, isVendor, rowOf } from './seats/vendors.ts'
import type { Vendor } from './seats/vendors.ts'
import { writeDied } from './signals.ts'
import { differs, factsNow, LOOK_GOOD_MS, launchDigest, noGate, optionsOf, pingNote, saidPing, takeGate, withPing } from './show.ts'
import type { Facts, Gate, Look, SeatsOnly } from './show.ts'
import { parseStop, stopRun } from './stop.ts'
import { catchStrays } from './strays.ts'
import { BRIEF_LEFT, REVIEW } from './reader.ts'
import { REVIEW_RETRIES, REVIEW_USAGE, approvedBy, builderTold, buildersOf, byHand, elsewhere, freeLines, goesOut, isFile, noPlan, nothingAsked, otherThan, ownChecks, ownWork, parseReview, partOf, placeOf, planOfReview, planReview, pushApproved, reviewArgs, reviewLine, reviewSeats, runIn, scriptIn, takeReview, thenNamed } from './review.ts'
import type { Asked, Held, Place, Planned, Runs, Steps, Who } from './review.ts'
import { FLAGS_ALONE, WAVE_USAGE, afterWave, buildWave, dryWave, ensureKit, installedKit, parseWave, whatNow } from './wave.ts'
import type { Then } from './wave.ts'
import { endedSays, parseWait, seenOf, waitFor } from './wait.ts'
import type { Owner } from './wait.ts'

// A run id sorts by when it was made.
const newRunId = () => `en_${Date.now().toString(36)}${randomBytes(4).toString('hex')}`

// What a test puts in place of the machine: the seats (fakes), where a program is found, Codex's
// windows, where a brief is read from, and where what is said goes. Empty when the engine is run.
// `proc`: how the real seats' processes are run, for a test that has no seats of its own. `push`: what runs
// `git push` and `gh` once a wave or a review is complete. `git`: what the look before a push asks of git.
export const seams: { push?: Runs; git?: (cwd: string) => Git; ping?: () => Promise<Ping>; proc?: typeof runProcess; seats?: Record<string, Seat>; cli?: (seat: string) => string | null; signIn?: SignInOptions; codexLimits?: () => Limits | null; codexLive?: () => Promise<Limits | null>; io?: BriefIO; say?: (line: string) => void; err?: (line: string) => void } = {}
// Node's own, taken as this file loads: a look puts console.log aside, and its object goes here all the same.
const stdoutLine = console.log
const print = (line: string) => (seams.say ?? stdoutLine)(line)
const err = (line: string) => (seams.err ?? console.error)(line)
// While a launch is looked at, what is said on the way goes to standard error.
let aside = false
const say = (line: string) => (aside ? err : print)(line)

// A look (--show), from the command's first step on. The object it prints is alone on standard output, so
// the kit's own modules are kept off it too. No git it starts, the kit's builder's included, takes the
// index's lock to write its times anew: a seat may be committing in the checkout as it is looked at.
async function looking(work: () => Promise<number>): Promise<number> {
  const [log, locks] = [console.log, process.env.GIT_OPTIONAL_LOCKS]
  aside = true
  console.log = (...a: unknown[]) => console.error(...a)
  process.env.GIT_OPTIONAL_LOCKS = '0'
  try {
    return await work()
  } finally {
    aside = false
    console.log = log
    if (locks === undefined) delete process.env.GIT_OPTIONAL_LOCKS
    else process.env.GIT_OPTIONAL_LOCKS = locks
  }
}

function found(seat: string): string | null {
  try {
    return (seams.cli ?? which)(seat)
  } catch {
    return null
  }
}

// What a launch names: its script, args and seat map, as read, and which of the kit's workflows
// the script is, known from where it is installed. The script is read as text, never run. A
// relative repoDir is made absolute here, once. Nothing is written.
// `kept`: the args and seat map of the run this one goes on from, used where the launch names none.
// `built`: the args and seat map a command made itself (brief) and hands over as objects, in place of
// the --args and --seats files; the run keeps them in its own folder as it keeps any launch's.
type Kept = { args: unknown; seatMap: SeatMap | null }
type Built = { args?: unknown; seatMap?: SeatMap }
async function launchOf(o: RunOptions, kept?: Kept, built: Built = {}) {
  const script = path.resolve(o.script as string)
  if (built.args !== undefined && o.args) throw new Error('the args are given twice: as an object and with --args')
  if (built.seatMap && o.seats) throw new Error('the seat map is given twice: as an object and with --seats')
  const argsFile = o.args ? path.resolve(o.args) : null
  const given: unknown = argsFile ? JSON.parse(fs.readFileSync(argsFile, 'utf8')) : built.args !== undefined ? built.args : kept ? kept.args : {}
  const { args, cwd } = launchArgs(given, o.cwd)
  const file: SeatMap | null = o.seats ? JSON.parse(fs.readFileSync(path.resolve(o.seats), 'utf8')) : built.seatMap ?? kept?.seatMap ?? null
  const name = kitName(script)
  const got = seatsFor(name, file, o.fallback, o.builds)
  // A brief's map is the brief's own, and a pair's the pair's, whether it was just built or kept by the run this one goes on from.
  const from: SeatsFrom | null = !file || o.seats ? null : script === BRIEF_SCRIPT ? 'brief' : isPairScript(script) ? 'pair' : null
  const seats = from ? { ...got, from } : got
  // What the kit says of itself, when it does; else what is written here of the versions known.
  return { script, argsFile, args, cwd, ...seats, dispatched: (await declaredDispatch(name, script, args)) ?? kitDispatch(name, script, args) }
}

async function seatsCommand(argv: string[]): Promise<number> {
  const o = parseRun(argv)
  const l = await launchOf(o)
  const limits = readLimits(limitsFile(dataDir()))
  for (const problem of limits.problems) say(problem)
  for (const line of describeSeats(l.map, { cap: o.cap as number, lean: o.lean, permissionMode: o.permissionMode, from: l.from, dispatched: l.dispatched, limits })) say(line)
  return 0
}

// What a run that goes on from another is given beyond a launch's own.
// `retry`: the wave went on from the run before by itself, this many times so far (its --retries).
// `branch`: the run is a branch of it (branchCommand), from one call, in another worktree.
type Follows = { runId: string; kept: Kept; replay: Map<string, unknown> | null; says: string[]; fresh?: boolean; retry?: number; branch?: Branch }

// A run as it was launched and as it ended. `runId` is null when nothing was started.
// `planned`: the review its launch says comes after it.
type Launched = { code: number; runId: string; end: RunEnd; planned: Planned | null; run: RunOptions }

async function runCommand(argv: string[]): Promise<number> {
  const o = parseRun(argv)
  if (isPairScript(o.script as string)) throw new Error(`a pair is not started with run, which says nothing of the two commands the engine then runs by itself\n${PAIR_USAGE}`)
  return readerCode(await launch(o))
}

// One contract, read by both vendors, built by one and checked by the other (pair.ts).
async function pairCommand(argv: string[]): Promise<number> {
  if (!argv.length) throw new Error(PAIR_USAGE)
  const b = parsePair(argv, seams.io ?? { readFile: (f) => fs.readFileSync(path.resolve(f), 'utf8'), readStdin: () => fs.readFileSync(0, 'utf8') })
  const o = parseRun([PAIR_SCRIPT, '--cwd', b.repo, '--cap', String(b.cap), ...b.rest])
  const args = pairArgs(b)
  const built: Built = { args, seatMap: pairSeatMap(b.builds) }
  const own: Own = { gate: b.gate, pass: b.name, name: b.name, pair: true, says: pairSays(args, false, b.repo) }
  if (b.gate.show) return looking(() => show(o, undefined, built, own))
  return readerCode(await launch(o, undefined, built, own))
}

// A run that returned exits 0, unless a reader knew its script and read it as not complete (a kit
// task or wave that stopped or parked, a brief whose seat stopped to ask): then 3, as wave and brief
// say. A script no reader knows only returned, and exits 0 as before. Seen 12-17 (#39): a continue
// of a wave that ended with a task parked exited 0. A review whose result cannot be read exits 3 too:
// 0 would be taken for its approval. One that approves is pushed by nobody here: the free way out is said.
function readerCode(got: Launched): number {
  if (got.code !== 0 || got.end.how !== 'returned') return got.code
  const p = readPrior(dataDir(), got.runId)
  for (const line of freeOf(p)) say(line)
  return !('refused' in p) && (p.unread || (p.outcome && p.outcome.what !== 'complete')) ? 3 : 0
}

// What is free to do with the commit a review approved, when nothing but its run is known. None for a review
// that does not approve, or that read a part of its branch only.
function freeOf(p: Prior | { refused: string }): string[] {
  const ok = approvedBy(p)
  if ('not' in ok || 'refused' in p) return []
  const place = placeOf(p.cwd)
  const { branch } = (p.args ?? {}) as Record<string, unknown>
  if ('problem' in place || typeof branch !== 'string' || partOf(p.cwd, place.onto, p.args, ok.sha)) return []
  return freeLines({ repo: p.cwd, sha: ok.sha, branch, onto: place.onto, then: null, pushed: false })
}

async function waveCommand(argv: string[]): Promise<number> {
  if (!argv.length) throw new Error(WAVE_USAGE)
  const w = parseWave(argv)
  // The same steps for a look and for a start: the kit is installed and the args are built by both.
  const made = async (): Promise<RunOptions> => {
    const script = await ensureKit(w, say)
    const argsFile = await buildWave(w, say)
    return parseRun([script, '--args', argsFile, '--cwd', w.repo, ...w.rest])
  }
  // Every option of its own is in the digest, also one the kit's builder does not know and drops. Those of
  // the review are in it with the review, where there is one.
  const { gate, then, review, repo: _repo, rest: _rest, ...options } = w
  const own: Own = { gate, then, options, pass: w.name, plan: w.plan, review }
  if (w.gate.seatsOnly) return looking(() => seatsOnly(async () => {
    const { script, args } = await dryWave(w)
    return { o: parseRun([script, '--cwd', w.repo, ...w.rest]), built: { args } }
  }, own, w.retries))
  if (w.gate.show) return looking(async () => show(await made(), undefined, undefined, own))
  return wholeLaunch(then, async (whole) => {
    const o = await made()
    const first = await launch(o, undefined, undefined, { ...own, whole })
    return afterRun(await goneOn(first, w.retries, { plan: w.plan, whole, toReview: first.planned?.review?.again, noPing: w.gate.expect !== undefined }), { then, planned: first.planned, run: o, retries: w.retries, whole, quiet: isQuiet(gate) })
  })
}

// Goes on by itself from a run whose calls failed: those are made again, and only those, since the rest is
// answered from the run before. A review that is over is not: going on from it is a review anew.
async function goneOn(first: Launched, retries: number, own: Own): Promise<Launched> {
  let got = first
  for (let tries = 0; tries < retries; tries++) {
    const p = readPrior(dataDir(), got.runId)
    if ('refused' in p || p.failed === 0 || p.how === 'capped' || p.how === 'interrupted' || (p.how === 'returned' && p.next === 'nothing')) break
    if (p.root === REVIEW && ((p.how === 'returned' && p.next !== 'answer') || p.paid >= p.cap)) break
    if (await own.whole?.stopped()) break
    say('')
    say(`${p.failed} call(s) failed in run ${got.runId}: going on from it, try ${tries + 1} of ${retries}`)
    got = await goOn(got.runId, [], [], tries + 1, own)
  }
  return got
}

// ---------- what comes after a run, named at its launch (--then) ----------
// One launch of several runs: a wave, those that go on from it, the review of its branch, and the push. One
// stop ends all of it, at any moment: Ctrl-C, or `stop` of the run that is live, or of one that is over
// while this still goes on (stop.ts). `over`: a run of it that has ended, for which a request is now looked
// for here. `stopped` lets a request that came meanwhile in first.
//
// The push is one `git push`, and this process hears nothing while it waits for it. So that `stop` can say what
// it came to, how far the launch is lies beside each of its runs (pushFile) from before the push on: `push`,
// `pr` once a pull request may be opened, `done`. A request made while it says `push` is taken before the pull
// request; once that is being opened none is taken any more. Nor does it hear anything while git is waited for before
// that, most of all in the look through what goes out (heldIn): from `looking` on the file says `look`, until it is
// asked for a stop again, so what is asked meanwhile is taken then.
type Whole = Steps & { signal: AbortSignal; over: (runId: string) => void; looking: () => void }
async function wholeLaunch(then: Then | null, work: (whole: Whole | undefined) => Promise<number>): Promise<number> {
  if (!then) return work(undefined)
  const c = new AbortController()
  const over = new Set<string>()
  const onInt = (): void => c.abort()
  let [deaf, pushing, opening] = [false, false, false]
  const look = (): void => {
    if (opening) return
    for (const file of [...over].map((id) => stopFile(dataDir(), id)).filter((f) => fs.existsSync(f))) {
      try {
        fs.unlinkSync(file)
        c.abort()
      } catch {
        // Whoever asked took it back.
      }
    }
  }
  const at = (where: 'look' | 'push' | 'pr' | 'done'): void => {
    for (const id of over) fs.writeFileSync(pushFile(dataDir(), id), where)
  }
  // Looked once more when the file no longer says `look`: until then a request is left there for this.
  const hears = (): void => {
    look()
    if (!deaf) return
    deaf = false
    for (const id of over) fs.rmSync(pushFile(dataDir(), id), { force: true })
    look()
  }
  const stopped = async (): Promise<boolean> => {
    await new Promise((done) => setTimeout(done, 1))
    hears()
    return c.signal.aborted
  }
  process.on('SIGINT', onInt)
  const timer = setInterval(look, 200)
  try {
    return await work({
      signal: c.signal,
      over: (id) => over.add(id),
      stopped,
      looking: () => {
        deaf = true
        at('look')
      },
      pushing: () => {
        pushing = true
        at('push')
      },
      // Said before the last look: who asks and still reads `push` is heard by it.
      opening: async () => {
        at('pr')
        opening = !(await stopped())
        return opening
      },
    })
  } finally {
    clearInterval(timer)
    hears()
    if (pushing) at('done')
    process.off('SIGINT', onInt)
  }
}

// `quiet`: a start of the page's, whose output is kept in a file, so no name of the person's list is said in it.
type After = { then: Then | null; planned: Planned | null; run: RunOptions; retries: number; whole: Whole | undefined; quiet: boolean }
const isQuiet = (g: Gate | undefined): boolean => g?.runIdFile !== undefined
const nothingPushed = (why: string, ...more: string[]): number => {
  for (const line of [`nothing was pushed: ${why}`, ...more]) say(line)
  return 3
}
// What is said from the look on: to the page with no repository, folder or base that has a listed name (outgoing.ts).
const toldOf = (repo: string, quiet: boolean): { text: (s: string) => string; lines: (all: string[]) => string[] } =>
  quiet ? hushed(repo, dataDir()) : { text: (s) => s, lines: (all) => all }
const endOf = (repo: string, quiet: boolean) => (...all: [string, ...string[]]): number => nothingPushed(...(toldOf(repo, quiet).lines(all) as [string, ...string[]]))
// What a push of --then is asked right before it goes, whichever command came to it (outgoing.ts).
// Whoever has it asked says `looking` before, and asks for a stop after.
const heldIn = (repo: string, then: Then, quiet: boolean, onto?: string): Held => (sha, branch) => {
  const asks = seams.git?.(repo)
  const none = then === 'pr' ? noBase(repo, branch, onto, asks) : null
  const l = lookThrough({ repo, sha, branch, then: none ? null : then, onto, data: dataDir(), ask: true, ...(asks ? { git: asks } : {}) })
  const held = heldBack(l, quiet)
  if (none || held) return { why: [none?.why, held?.why].filter(Boolean).join('. And '), lines: [...(held?.lines ?? []), ...whatThen(l, quiet, (b) => byHand({ sha, branch: none?.own ? '<the branch>' : b, onto, then, pushed: false }), none !== null)] }
  say(toldOf(repo, quiet).text(seenLine(l, quiet)))
  return null
}
// The push of what nobody reviewed, as an exit code. Its pull request goes into origin's default branch.
async function goesOutNow(repo: string, then: Then, quiet: boolean, more: { whole: Whole | undefined; what?: string }): Promise<number> {
  more.whole?.looking()
  const said = git(repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
  const onto = then === 'pr' && said.ok ? said.out.replace(/^origin\//, '') : undefined
  const told = toldOf(repo, quiet)
  const left = await afterWave({ then, say: (l) => say(told.text(l)), run: seams.push ?? runIn(repo), held: heldIn(repo, then, quiet, onto), onto, steps: more.whole, ...(more.what ? { what: more.what } : {}) })
  if (!left) return 0
  const { why, lines = [] } = left
  if (!left.failed && !left.pushed) return endOf(repo, quiet)(why, ...lines)
  const all = told.lines([why, ...lines])
  if (left.failed) throw new Error(all.join('\n'))
  for (const line of all) say(line)
  return 3
}
const AGAIN = '--then is not carried over: name it again in the command that goes on, to have the branch pushed once it is approved'

// A wave's last run, and what its launch says comes next: with --then pr the review of the whole branch, and
// the pull request only when that approves. The commit reviewed is the one the wave ended at.
async function afterRun(got: Launched, o: After): Promise<number> {
  const p = readPrior(dataDir(), got.runId)
  if ('refused' in p || p.how !== 'returned' || p.outcome?.what !== 'complete') {
    if (o.then && !('refused' in p)) say(`nothing was pushed: the wave is not complete. ${AGAIN}`)
    return got.code === 0 ? 3 : got.code
  }
  if (!o.then || !o.whole) return 0
  if (await o.whole.stopped()) return nothingPushed('the launch was stopped')
  o.whole.looking()
  const planned = o.planned?.review
  if (!planned) return goesOutNow(p.cwd, o.then, o.quiet, { whole: o.whole })
  let [review, line]: [Omit<typeof planned, 'instead' | 'again'>, string] = [planned, planned.again]
  const ends = endOf(p.cwd, o.quiet)
  const no = (why: string): number => ends(why, `to review the branch as it is: ${line}`)
  if (o.planned?.changed()) return no("the kit's review script is not the one it was as the wave was launched")
  const place = placeOf(p.cwd)
  const moved = elsewhere(place, review.onto)
  if ('problem' in place || moved) return no(String(moved))
  const head = lastHead(readJournal(fs.readFileSync(path.join(p.runDir, JOURNAL_FILE), 'utf8')))
  if (!head) return no('the commit the wave ended at is not known')
  if (head === place.base) return no(`${place.branch} has no commit that ${place.onto} has not`)
  // Who built is what the runs left, and no longer what was planned: seats may have gone to the fallback.
  const made = buildersOf(dataDir(), p.cwd, place.base, head)
  const told = builderTold(made)
  if (planned.instead && 'builder' in told && told.builder === planned.by) review = { ...planned, ...planned.instead }
  line = review.line
  const why = made.by.has(review.by) && review.by !== review.builder ? `${VENDORS[review.by].name} reviews, and it built here too (run ${made.by.get(review.by)?.join(', ')}), so the review is not independent`
    // One that was named though it was to build, and whose seats all went to the other before they built anything.
    : review.by === review.builder && 'builder' in told && told.builder !== review.by ? `${VENDORS[review.by].name} reviews, as --review says, and ${VENDORS[told.builder].name} built all of it in its place` : review.why
  const a = p.args as Record<string, unknown>
  const branch = String(a.branch ?? place.branch)
  // Asked here too, since a commit that is rewritten is reviewed anew: the first review would be paid for nothing.
  const held = heldIn(p.cwd, o.then, o.quiet, place.onto)(head, branch)
  if (held) return ends(held.why, ...held.lines, `once that is settled, to have the branch reviewed and opened, which is paid for: ${line}`)
  if (await o.whole.stopped()) return no('the launch was stopped')
  say('')
  say(`the wave is complete. Before its pull request, the whole branch is reviewed: ${why}`)
  const args = reviewArgs({ ...place, branch, repo: p.cwd, plan: review.copy, head, folder: String(a.workDir), like: a })
  const own: Own = { name: `review of ${branch}`, whole: o.whole, plan: review.plan }
  const first = await launch(reviewRun(o.run, review.script, review.cap), undefined, { args, seatMap: review.seatMap }, own)
  return afterReview(await goneOn(first, o.retries, own), { then: o.then, place: { ...place, branch }, repo: p.cwd, head, who: review, whole: o.whole, line, quiet: o.quiet })
}

// The wave's options, for the run of its review: every one but those of its own script, args, seats, cap and folder.
const reviewRun = (o: RunOptions, script: string, cap: number): RunOptions => {
  const { args: _args, seats: _seats, runDir: _runDir, ...rest } = o
  return { ...rest, script, cap, fallback: false, builds: DEFAULT_BUILDS }
}

// A review's last run: the branch is pushed only when it approves, and only the commit it approves.
// `head`: the commit it was given, for who built up to there. `line`: the command that reviews anew. `place`: as
// the launch was looked at. Whether the review is of the whole branch, and the branch it goes into still that
// one, is asked here once more, whichever command came this way.
async function afterReview(got: Launched, o: { then: Then | null; place: Place; repo: string; head: string; who: Pick<Who, 'by' | 'builder'> | null; whole: Whole | undefined; line: string; quiet: boolean }): Promise<number> {
  const p = readPrior(dataDir(), got.runId)
  const made = buildersOf(dataDir(), o.repo, o.place.base, o.head)
  const own = o.who && (ownWork(made, o.who.by) ?? (o.who.by === o.who.builder && !('builder' in builderTold(made)) ? `${VENDORS[o.who.by].name} built this branch and reviewed it: the review is not independent` : null))
  for (const line of [own, o.who && ownChecks(made, o.who.by)]) if (line) say(line)
  const ok = approvedBy(p)
  const paid = `to review the branch again, which is paid for: ${o.line}`
  const [told, ends] = [toldOf(o.repo, o.quiet), endOf(o.repo, o.quiet)]
  const stopped = await o.whole?.stopped()
  o.whole?.looking()
  if ('not' in ok) {
    // Complete by its journal alone: `continue` has nothing to go on with.
    if (!('refused' in p) && p.next === 'nothing') return ends(ok.not, paid)
    if (!o.then) return got.code || 3
    if (!('refused' in p)) return ends(ok.not, AGAIN)
    return stopped ? ends('the launch was stopped', `to review the branch as it is: ${o.line}`) : ends(ok.not, `once that is mended: ${o.line}`)
  }
  const free = (pushed: boolean): string[] => freeLines({ repo: o.repo, sha: ok.sha, branch: o.place.branch, onto: o.place.onto, then: o.then, pushed })
  if (!o.then) {
    for (const line of told.lines(free(false))) say(line)
    return 0
  }
  const part = partOf(o.repo, o.place.onto, (p as Prior).args, ok.sha)
  if (part) return ends(part, paid)
  const no = stopped ? 'the launch was stopped' : elsewhere(placeOf(o.repo), o.place.onto)
  if (no) return ends(no, ...free(false), paid)
  const top = git(o.repo, ['rev-parse', '--show-toplevel']).out || o.repo
  const left = await pushApproved({ then: o.then, branch: o.place.branch, onto: o.place.onto, sha: ok.sha, say: (l) => say(told.text(l)), run: seams.push ?? runIn(o.repo), tree: () => treeOf(top, (p as Prior).script), held: heldIn(o.repo, o.then, o.quiet, o.place.onto), steps: o.whole })
  if (left) {
    const more = left.pushed ? free(true) : [...(left.lines ?? free(false)), paid]
    if (!left.failed && !left.pushed) return ends(left.why, ...more)
    const all = told.lines([left.why, ...more])
    if (left.failed) throw new Error(all.join('\n'))
    for (const line of all) say(line)
    return 3
  }
  const minor = 'refused' in p ? 0 : Number(p.outcome?.residual ?? 0)
  if (minor > 0) say(`${minor} minor finding(s) were left, which stop nothing: they are in the review's result`)
  return 0
}

// `review`: the same review by itself, of the branch as it is checked out now.
async function reviewCommand(argv: string[]): Promise<number> {
  if (!argv.length) throw new Error(REVIEW_USAGE)
  const r = parseReview(argv, FLAGS_ALONE)
  if (!isFile(r.plan)) throw new Error(`the plan does not exist, or is no file: ${r.plan}`)
  const { script, problem } = scriptIn(installedKit(r.repo))
  if (problem) throw new Error(`${problem}: a wave installs the kit, from the folder named with --kit`)
  const place = placeOf(r.repo)
  if ('problem' in place) throw new Error(place.problem)
  const head = git(r.repo, ['rev-parse', 'HEAD']).out
  if (head === place.base) throw new Error(`${place.branch} has no commit that ${place.onto} has not: there is nothing to review`)
  const made = buildersOf(dataDir(), r.repo, place.base, head)
  const told = r.on ? null : builderTold(made)
  if (told && 'problem' in told) throw new Error(told.problem)
  const by = r.on ?? otherThan((told as { builder: Vendor }).builder)
  const who = { by, builder: otherThan(by) }
  const o = parseRun([script, '--cwd', r.repo, ...r.rest])
  const plan = path.basename(r.plan, path.extname(r.plan))
  const built: Built = { args: reviewArgs({ ...place, repo: r.repo, plan: r.plan, head, folder: path.join(r.repo, 'sandbox', 'sdd', plan) }), seatMap: reviewSeats(who.by, who.builder) }
  const says = [`${VENDORS[by].name} reviews ${place.branch}, from ${place.base.slice(0, 12)} to ${head.slice(0, 12)}${told ? `: ${(told as { says: string }).says}` : ', as --on says'}`, ownWork(made, by), ownChecks(made, by), r.then && goesOut(r.then, place)].filter((x) => x !== null)
  const own: Own = { gate: r.gate, then: r.then, options: { onto: place.onto }, name: `review of ${place.branch}`, says, retries: REVIEW_RETRIES }
  if (r.gate.show) return looking(() => show(o, undefined, built, own))
  return wholeLaunch(r.then, async (whole) => {
    const got = await goneOn(await launch(o, undefined, built, { ...own, whole }), REVIEW_RETRIES, { whole })
    return afterReview(got, { then: r.then, place, repo: r.repo, head, who, whole, line: reviewLine({ repo: r.repo, plan: r.plan, on: by, then: r.then }), quiet: isQuiet(r.gate) })
  })
}

async function briefCommand(argv: string[]): Promise<number> {
  if (!argv.length) throw new Error(BRIEF_USAGE)
  const b = parseBrief(argv, seams.io ?? { readFile: (f) => fs.readFileSync(path.resolve(f), 'utf8'), readStdin: () => fs.readFileSync(0, 'utf8') })
  const { rest, fallback } = runOptions(b)
  // The same launch as run's: the script is the engine's own brief workflow, and its args and seat map
  // are handed over as objects, which the run keeps in its own folder for continue to find.
  const o = parseRun([BRIEF_SCRIPT, '--cwd', b.repo, '--cap', String(b.cap), ...rest])
  const built: Built = { args: briefArgs(b, b.text), seatMap: briefSeatMap(b, fallback) }
  // What is named here is in the args, the seat map or a field of its own; an option added later is in the digest.
  const { gate, then, text: _text, on: _on, model: _model, effort: _effort, name: _name, readOnly: _readOnly, web: _web, repo: _repo, cap: _cap, rest: _rest, ...options } = b
  const own: Own = { gate, then, options, pass: b.name }
  if (b.gate.seatsOnly) return looking(() => seatsOnly(async () => ({ o, built }), own))
  if (b.gate.show) return looking(() => show(o, undefined, built, own))
  return wholeLaunch(b.then, async (whole) => {
    const got = await launch(o, undefined, built, { ...own, whole })
    if (got.end.how !== 'returned') return got.code
    const { p, stopped, outcome } = briefVerdict(got)
    if (!outcome.complete) {
      if (b.then && stopped) say(`${!('refused' in p) && p.outcome?.stopPoint === BRIEF_LEFT ? 'the seat left part of the brief not done' : 'the seat stopped to ask'}, so nothing was pushed; --then is not carried to continue`)
      return 3
    }
    if (b.then) {
      if (outcome.pushable) return (await whole?.stopped()) ? nothingPushed('the launch was stopped') : goesOutNow(b.repo, b.then, isQuiet(b.gate), { whole, what: 'the brief' })
      say('nothing was committed, so nothing was pushed')
    }
    return 0
  })
}

// A brief's run that returned, by the brief's own rules (briefOutcome): what brief and a branch of
// a brief are judged by.
function briefVerdict(got: Launched) {
  const p = readPrior(dataDir(), got.runId)
  const stopped = !('refused' in p) && p.outcome?.what === 'stopped'
  const how = got.end.how
  const finish = got.end.how === 'returned' ? got.end.finish : undefined
  return { p, stopped, outcome: briefOutcome(how, 'refused' in p ? 0 : p.failed, finish, stopped) }
}

async function continueCommand(argv: string[]): Promise<number> {
  const answers: string[] = []
  const decisions: Decision[] = []
  const rest: string[] = []
  const gate = noGate()
  const ahead: Ahead = { then: null, asked: nothingAsked(), plan: null }
  let runId: string | null = null
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    const next = (): string => {
      const v = argv[++i]
      if (v === undefined) throw new Error(`${a} needs a value`)
      return v
    }
    if (takeGate(gate, a, next) || takeReview(ahead.asked, a, next)) continue
    if (a === '--then') ahead.then = thenNamed(next())
    else if (a === '--plan') ahead.plan = path.resolve(next())
    else if (a === '--answer') {
      const v = argv[++i]
      if (v === undefined || !v.trim()) throw new Error('--answer needs its text')
      answers.push(v)
    } else if (a === '--decide') decisions.push(decisionIn(next()))
    else if (a.startsWith('--')) {
      rest.push(a)
      // Every other option but these two takes a value, which may itself begin with dashes.
      if (a !== '--default-context' && a !== '--fallback' && a !== '--wait' && i + 1 < argv.length) rest.push(argv[++i] as string)
    } else if (runId === null) runId = a
    else throw new Error(`unexpected argument ${a}`)
  }
  if (runId === null) throw new Error(USAGE)
  const from = runId
  const before = readPrior(dataDir(), runId)
  const own: Own = { gate, ...aheadOf(before, ahead), ...pairGoesOn(before, rest, decisions) }
  if (gate.show) return looking(async () => {
    const next = await onFrom(from, answers, rest, undefined, decisions)
    return show(next.o, next.follows, undefined, own)
  })
  if (ahead.then) return wholeLaunch(ahead.then, async (whole) => goneOnThen(await goOn(from, answers, rest, undefined, { ...own, whole }, decisions), ahead.then, own.onto, whole, isQuiet(gate)))
  const got = await goOn(runId, answers, rest, undefined, own, decisions)
  // A brief's run is judged by the brief's rules (briefOutcome), as briefCommand does: exit 3 when a
  // call failed again, a commit the engine tried failed, a read-only seat committed, or a seat that
  // committed left work behind. What the run before made is carried in: its calls are answered from
  // the journal and not made again, so a commit it failed is not tried again, and still counts.
  // `--then` is not carried over: it is a go-ahead given at launch, and a continue is a new launch.
  if (got.code !== 0 || 'refused' in before || !isBriefScript(before.script) || got.end.how !== 'returned') return readerCode(got)
  const p = readPrior(dataDir(), got.runId)
  const carried = before.finish
  const finish: Finish | undefined = carried || got.end.finish
    ? { commits: [...(carried?.commits ?? []), ...(got.end.finish?.commits ?? [])], left: [...(carried?.left ?? []), ...(got.end.finish?.left ?? [])], ...(carried?.moved || got.end.finish?.moved ? { moved: [...(carried?.moved ?? []), ...(got.end.finish?.moved ?? [])] } : {}) }
    : undefined
  for (const line of finishLines(carried, false, before.cwd)) say(`from run ${runId}: ${line}`)
  return briefOutcome(got.end.how, 'refused' in p ? 0 : p.failed, finish, !('refused' in p) && p.outcome?.what === 'stopped').complete ? 0 : 3
}

// What `continue` is told of what comes after (--then, --review, --review-cap, --plan): a go-ahead given
// anew, never carried over. A wave goes on as one that was launched with it. A review goes straight to the
// push. The plan is kept with a wave's launch, since the kit's args do not name it; an older run has none.
// What a pair's run is gone on from with: its steps again, and both folders held to what it left.
function pairGoesOn(before: Prior | { refused: string }, rest: string[], decisions: Decision[]): Own {
  if ('refused' in before || !isPairScript(before.script)) return {}
  const not = rest.find((a) => Object.hasOwn(NOT_TAKEN, a))
  if (not) throw new Error(`${not} is not taken by a pair: ${NOT_TAKEN[not]}`)
  if (decisions.length) throw new Error('--decide is not taken by a pair: what it asks is answered with --answer')
  const args = before.args as PairArgs
  return { pair: true, name: args.name, says: pairSays(args, true, before.cwd), asLeft: (now, seatMap) => notAsLeft({ args: now as PairArgs, seatMap, cwd: before.cwd, runId: before.runId, runDir: before.runDir, data: dataDir() }) }
}

type Ahead = { then: Then | null; asked: Asked; plan: string | null }
function aheadOf(before: Prior | { refused: string }, o: Ahead): Own {
  if ('refused' in before) return {}
  const [wave, review] = [before.root === 'sdd-wave', before.root === REVIEW]
  if ((o.then || o.asked.by || o.asked.cap || o.plan) && !wave && !review) throw new Error(`--then, --review, --review-cap and --plan go on from a wave or a branch review, and run ${before.runId} is neither`)
  const kept = before.launch?.plan
  const plan = o.plan ?? (typeof kept === 'string' ? kept : null)
  // The look at a review before the pull request says it by itself.
  const reasons = o.plan !== null && !isFile(o.plan) && !(wave && o.then === 'pr' && o.asked.by !== 'none') ? [noPlan(o.plan)] : []
  if (wave) return { then: o.then, plan, review: o.asked, reasons }
  if (o.asked.by || o.asked.cap) throw new Error(`--review and --review-cap are for a wave, and run ${before.runId} is itself a review: its cap is --cap, and another vendor reviews with: ${reviewLine({ repo: before.cwd, plan: planOfReview(before) ?? '<plan.md>', on: `<${VENDOR_NAMES.join('|')}>`, then: o.then })}`)
  const of = { plan: planOfReview(before) }
  if (!o.then) return { ...of, reasons }
  const place = placeOf(before.cwd)
  return { ...of, then: o.then, ...('problem' in place ? { reasons: [...reasons, place.problem] } : { reasons, options: { onto: place.onto }, onto: place.onto, says: [goesOut(o.then, place)] }) }
}

// `onto`: for a review, where its pull request goes, as the launch was looked at.
async function goneOnThen(got: Launched, then: Then | null, onto: string | undefined, whole: Whole | undefined, quiet: boolean): Promise<number> {
  const p = readPrior(dataDir(), got.runId)
  if ('refused' in p) return got.code || 3
  if (p.root !== REVIEW) return afterRun(got, { then, planned: got.planned, run: got.run, retries: REVIEW_RETRIES, whole, quiet })
  const a = p.args as Record<string, unknown>
  const now = placeOf(p.cwd)
  const place = { branch: String(a.branch), onto: String(onto), base: 'problem' in now ? String(a.base) : now.base }
  const by = p.seatMap ? ruleFor(p.seatMap, 'reviewer').seat : null
  const builder = p.seatMap ? ruleFor(p.seatMap, 'fixer').seat : null
  const who = isVendor(by) && isVendor(builder) ? { by, builder } : null
  return afterReview(got, { then, place, repo: p.cwd, head: String(a.head), who, whole, line: reviewLine({ repo: p.cwd, plan: planOfReview(p) ?? '<plan.md>', on: isVendor(by) ? by : null, then }), quiet })
}

// Starts the run that goes on from another. `own.noPing`: it is a wave's own next try, and the wave was held to a
// look, which cannot have said what this one would pay beside the cap: the figures there are stand.
async function goOn(runId: string, answers: string[], rest: string[], retry?: number, own: Own = {}, decisions: Decision[] = []): Promise<Launched> {
  const next = await onFrom(runId, answers, rest, retry, decisions)
  return launch(next.o, next.follows, undefined, own)
}

// A run with the seats that were agreed to, for one that follows it. An engine before #102 kept a fallback of
// Claude's that a seat map named, and the rules inside one of Codex's, and never went by them: they are left out,
// unless --fallback is given again. A run that goes by them says so in its launch (`fallbacks`).
// `again`: --fallback was given. The map is kept as it is, so the flag is taken where it has a fallback for every
// vendor with a seat, and refused where it has none to go by.
function asAgreed(p: Prior, again: boolean): { p: Prior; taken: string | null; says: string[] } {
  const map = p.seatMap
  if (!map) return { p, taken: null, says: [] }
  const none = vendorsIn({ ...map, calls: {} }).filter((v) => !fallbackOf(map, v)).map((v) => `${VENDORS[v].name}'s`)
  if (again) {
    if (none.length) throw new Error(`run ${p.runId}'s seat map names no fallback for ${none.join(' or ')} seats, and a run that goes on keeps the map it was made with, so --fallback is not taken here: start a new wave or brief with it`)
    return { p, taken: '--fallback', says: [] }
  }
  const old = Object.keys(p.launch?.fallbacks === 'all' ? {} : onceIgnored(map))
  if (!old.length) return { p, taken: null, says: [] }
  const what = [map.claude?.fallback && "a fallback for Claude's seats", map.codex?.fallback?.rules && "rules inside the fallback for Codex's seats"].filter(Boolean).join(', and ')
  const [was, is, it] = old.length > 1 || !map.claude?.fallback ? ['none of that was', 'that is', 'that'] : ['none was', 'it is', 'it']
  return { p: { ...p, seatMap: withoutIgnored(map) }, taken: null, says: [`run ${p.runId} names ${what} and was made when ${was} gone by: ${is} left out. To go by ${it}, give ${none.length ? `continue a seat map with --seats that names a fallback for ${none.join(' and ')} seats too` : '--fallback to continue'}`] }
}

// What the run that goes on from another is launched with. `given`: run's own options, named again.
async function onFrom(runId: string, answers: string[], given: string[], retry?: number, decisions: Decision[] = []): Promise<{ o: RunOptions; follows: Follows }> {
  if (given.includes('--cwd')) throw new Error('continue works in the checkout of the run it follows: --cwd is not taken')
  const prior = readPrior(dataDir(), runId)
  if ('refused' in prior) throw new Error(prior.refused)
  const { p, taken, says: left } = asAgreed(prior, given.includes('--fallback') && !given.includes('--seats'))
  const rest = given.filter((a) => a !== taken)

  // The options the run before was started with, then the ones named here, which win.
  const l = p.launch ?? {}
  const before: string[] = ['--cwd', p.cwd]
  for (const d of Array.isArray(l.addDirs) ? l.addDirs : []) before.push('--add-dir', String(d))
  for (const [flag, v] of [['--timeout-min', l.timeoutMin], ['--at-once', l.atOnce], ['--permission-mode', l.permissionMode], ['--hold-max-min', l.holdMaxMin]] as const) {
    if (typeof v === 'number' || typeof v === 'string') before.push(flag, String(v))
  }
  if (l.lean === false) before.push('--default-context')
  const remains = p.cap - p.paid
  if (!rest.includes('--cap')) {
    if (remains < 1) throw new Error(`run ${runId} used all ${p.cap} paid attempt(s) of its cap: name a new one with --cap <n>`)
    before.push('--cap', String(remains))
  }
  const o = parseRun([p.script, ...before, ...rest])

  const head = git(p.cwd, ['rev-parse', 'HEAD'])
  const newArgs = o.args ? (JSON.parse(fs.readFileSync(path.resolve(o.args), 'utf8')) as unknown) : undefined
  const plan = planOf(isBriefScript(p.script) ? 'brief' : isPairScript(p.script) ? 'pair' : kitName(path.resolve(p.script)), p, { answers, decisions, ...(o.args ? { args: newArgs } : {}), head: head.ok && head.out ? head.out : null })
  if ('refused' in plan) throw new Error([plan.refused, ...freeOf(p)].join('\n'))
  const now = fs.existsSync(p.script) ? hashOf(fs.readFileSync(p.script)) : null
  const edited = Boolean(p.scriptHash && now && now !== p.scriptHash)
  // A branch's change is kept by its call's key: other args, or a script edited since, that reword
  // that call would lose it.
  if ((o.args || edited) && p.seatMap?.calls && fs.existsSync(p.script)) {
    const w = await walk({ runId, script: p.script, args: launchArgs(plan.args, p.cwd).args, cwd: p.cwd, seatMap: p.seatMap, replay: p.results })
    const lost = changeLost(w, p.seatMap, readJournal(fs.readFileSync(path.join(p.runDir, JOURNAL_FILE), 'utf8')), Boolean(o.args))
    if (lost) throw new Error(lost)
  }
  delete o.args

  const says = [`continues run ${runId}, which ${endedAs(p)}`, ...plan.says, ...(rest.includes('--seats') ? [] : left)]
  if (plan.replay) says.push(`${p.results.size} call(s) of that run can be answered from it, up to the first call that differs`)
  if (!p.launch) says.push('that run kept no options (it was made before they were kept): --add-dir, --timeout-min and the like are as named here, or the defaults')
  if (!rest.includes('--cap')) says.push(`cap: ${remains} paid attempt(s), what is left of that run's ${p.cap}`)
  if (edited) says.push('the script has changed since that run: a call it now words differently is made again, and every call after it')
  return { o, follows: { runId, kept: { args: plan.args, seatMap: p.seatMap }, replay: plan.replay ? p.results : null, says, ...(plan.fresh ? { fresh: true } : {}), ...(retry ? { retry } : {}) } }
}

// A run as the developer is told it ended.
const endedAs = (p: Prior): string => {
  const how = p.how === 'returned' ? `returned${p.outcome ? ` ${String(p.outcome.what)}${p.outcome.stopPoint ? ` at ${String(p.outcome.stopPoint)}` : ''}` : ''}` : `ended ${p.how}`
  return `${how} after ${p.paid} paid attempt(s)`
}

// The last commit a run left, as its journal says at its end.
const lastHead = (lines: Line[]): string | null => {
  const to = lines.findLast((l) => l.type === 'files_added')?.to
  return typeof to === 'string' ? to : null
}

// The last lines of a branch: both results, the command that compares the two trees, and the two
// that remove what was made. The engine removes neither the worktree nor the branch.
function branchLeft(first: { runId: string; runDir: string; lines: Line[] }, repo: string, dir: string, runId: string, runDir: string): string[] {
  const out = ['']
  for (const [whose, at] of [[`run ${first.runId}`, first.runDir], ['this branch', runDir]] as const) {
    const file = path.join(at, 'result.json')
    out.push(fs.existsSync(file) ? `result of ${whose}: ${file}` : `${whose} left no result.json`)
  }
  const journal = path.join(runDir, JOURNAL_FILE)
  const [from, to] = [lastHead(first.lines), fs.existsSync(journal) ? lastHead(readJournal(fs.readFileSync(journal, 'utf8'))) : null]
  if (from && to) out.push(`what the two trees differ in: git -C "${repo}" diff ${from} ${to}`)
  out.push(
    `the worktree is ${dir}, on branch ${branchName(runId)}. The engine removes neither; when you are done with them:`,
    `  git -C "${repo}" worktree remove "${dir}"`,
    `  git -C "${repo}" branch -D ${branchName(runId)}`,
  )
  return out
}

// `branch`: a finished run paid for again from one of its calls, with that call changed
// (branch.ts). Without --go nothing is made or paid for: all of it reads only.
async function branchCommand(argv: string[]): Promise<number> {
  const b = parseBranch(argv)
  const data = dataDir()
  const prior = readPrior(data, b.runId)
  if ('refused' in prior) throw new Error(prior.refused)
  if (isPairScript(prior.script)) throw new Error('a pair is not branched: its calls stand on two folders and on what the engine did between them. Start a new pair')
  const { p } = asAgreed(prior, false)
  const lines = readJournal(fs.readFileSync(path.join(p.runDir, JOURNAL_FILE), 'utf8'))
  const named = lines.find((l) => l.type === 'run_start')?.name
  const name = typeof named === 'string' && named ? named : null
  const script = `${name ? `"${name}", ` : ''}${path.basename(p.script)}`
  // The first run's checkout, as git named it and as the run's folder spells it, and, when that run
  // was itself a branch, the checkout its worktree is in: a seat sent to any of them is in the wrong
  // tree. `sub`: the folder of it the run worked in.
  const first = String(lines.find((l) => l.type === 'preflight_ok')?.repo)
  const sub = path.relative(realOf(first), realOf(p.cwd))
  const outer = /^(.*)[\\/]sandbox[\\/]engine[\\/]branches[\\/][^\\/]+$/.exec(first)?.[1]
  const tops = [first, sub && !sub.startsWith('..') ? path.resolve(p.cwd, ...sub.split(path.sep).map(() => '..')) : p.cwd, ...(outer ? [outer] : [])]
  const kit = kitName(path.resolve(p.script)) !== null
  const unkept = p.args === undefined || !p.seatMap ? `run ${b.runId} kept no args or no seat map, so it cannot be started again` : null

  if (b.at === null) {
    say(`run ${b.runId} (${script}, ${endedAs(p)})`)
    for (const line of listLines(lines, unkept ?? argsReason(p.args, tops, kit))) say(line)
    say(`to branch at one: npm run engine -- branch ${b.runId} --at <n | label> --cap <n>, with --on, --model, --effort, --prompt or --args; without --go it only says what it would do`)
    return 0
  }

  if (unkept) throw new Error(unkept)
  const call = findCall(callsOf(lines), b.at)
  if ('refused' in call) throw new Error(call.refused)
  if (!fs.existsSync(p.script)) throw new Error(`the script does not exist: ${p.script}`)
  const map = p.seatMap as SeatMap
  const newArgs = b.args !== undefined
  const args: unknown = b.args === undefined ? p.args : JSON.parse(fs.readFileSync(path.resolve(b.args), 'utf8'))
  const replay = replayUpTo(lines, call.key)
  // The free walk, which has to arrive at the call named before anything else is said of it.
  const walked = async () => {
    const w = await walk({ runId: b.runId, script: p.script, args, cwd: p.cwd, seatMap: map, replay })
    const not = arrives(w, call, lines, newArgs)
    if (not) throw new Error(not)
    return { ...w, key: w.at?.key as string, asked: w.at?.prompt as string }
  }
  // The edited prompt a branch sent for this call stands for the script's own words there: once new args
  // change those, it is dropped.
  const keptFor = (key: string): string | undefined => (key === call.key ? map.calls?.[key]?.prompt : undefined)
  if (b.showPrompt) {
    const w = await walked()
    say(keptFor(w.key) ?? w.asked)
    return 0
  }

  if (sub.startsWith('..') || path.isAbsolute(sub)) throw new Error(`the run's folder ${p.cwd} is not inside its checkout ${first}, so it cannot be found in a worktree`)
  let repo: string
  if (b.repo !== undefined) {
    const top = git(path.resolve(b.repo), ['rev-parse', '--show-toplevel'])
    if (!top.ok || !top.out) throw new Error(`--repo is not a git checkout: ${b.repo}`)
    repo = path.resolve(top.out)
  } else if (fs.existsSync(first)) repo = first
  else throw new Error(`the first run's checkout is gone (${first}): name a checkout that holds the commit with --repo <dir>`)
  const inWrong = [...tops, repo]
  const wrongArgs = argsReason(args, inWrong, kit)
  if (wrongArgs) throw new Error(wrongArgs)

  // The commit: the journal's when it knows, the developer's word only when it does not.
  const at = `call ${call.n}`
  const unfinished = unfinishedAt(lines, call.key)
  if (unfinished) throw new Error(`${at} ("${call.label}") ${unfinished}. It cannot be branched at: branch at an earlier call`)
  const found = commitAt(lines, call.key)
  if ('never' in found) throw new Error(found.never)
  const held = (sha: string): string => {
    const full = commitIn(repo, sha)
    if (!full) throw new Error(`${repo} holds no commit ${sha}: give a commit's sha, and with --repo <dir> a checkout that holds it`)
    return full
  }
  let commit: string
  let how: Branch['how']
  if ('commit' in found) {
    commit = held(found.commit)
    how = 'journal'
    if (b.fromCommit !== undefined && commitIn(repo, b.fromCommit) !== commit) throw new Error(`--from-commit ${b.fromCommit} is not where the journal says ${at} found the tree (${commit.slice(0, 12)}): leave it out`)
  } else {
    if (b.fromCommit === undefined) throw new Error(`the commit ${at} found is not known: ${found.unknown}. Name it with --from-commit <sha>`)
    commit = held(b.fromCommit)
    how = 'named'
  }
  const folder = sub.split(path.sep).join('/')
  if (!folderIn(repo, commit, folder)) throw new Error(`the run worked in ${folder}/ of its checkout, and commit ${commit.slice(0, 12)} has no such folder`)

  // The changed call: its seat and its prompt, which must differ from what ran.
  const w = await walked()
  const kept = keptFor(w.key)
  const was = call.was as SeatRule
  const rule = changedRule(was, b)
  if (isVendor(rule.seat) && !VENDORS[rule.seat].scriptModel && !rule.model) throw new Error(`${at} has no model on record: name one with --model`)
  let written: string | undefined
  if (b.prompt !== undefined) {
    const read = promptOf(fs.readFileSync(path.resolve(b.prompt), 'utf8'))
    if ('refused' in read) throw new Error(read.refused)
    written = read.prompt
  }
  if (sameSeat(was, rule) && (written === undefined || samePrompt(written, kept ?? w.asked)) && (!newArgs || w.key === call.key)) {
    throw new Error(`nothing is changed: ${at} would be paid for again as it ran (${seatName(was)}). Change it with --on, --model, --effort, --prompt or --args`)
  }
  if (namesCheckout(written ?? kept ?? w.asked, inWrong) !== null) throw new Error(`the prompt for ${at} names the first checkout, so its seat would work in the wrong tree: edit it with --prompt <file> (--show-prompt prints it)`)
  const prompt = written ?? kept
  const { [call.key]: before, ...others } = map.calls ?? {}
  const seatMap: SeatMap = { ...map, calls: { ...others, [w.key]: { ...rule, ...(prompt === undefined ? {} : { prompt }) } } }

  // The options the run before was started with, then the ones named here, which win. A folder its
  // seats were given in its own checkout, or holding it, is not carried: it is the wrong tree.
  const runId = newRunId()
  const place = placeReasons(repo, runId, data)
  if (place.length) throw new Error(place.join('; '))
  const dir = path.join(branchesDir(repo), runId)
  const l = p.launch ?? {}
  const dirs = Array.isArray(l.addDirs) ? l.addDirs.map(String) : []
  const wrong = (d: string): boolean => inWrong.some((t) => within(realOf(t), realOf(d)) || within(realOf(d), realOf(t)))
  const left = dirs.filter(wrong)
  const given = dirs.filter((d) => !wrong(d))
  const carried = given.flatMap((d) => ['--add-dir', d])
  for (const [flag, v] of [['--timeout-min', l.timeoutMin], ['--at-once', l.atOnce], ['--permission-mode', l.permissionMode], ['--hold-max-min', l.holdMaxMin]] as const) {
    if (typeof v === 'number' || typeof v === 'string') carried.push(flag, String(v))
  }
  if (l.lean === false) carried.push('--default-context')
  const o = parseRun([p.script, '--cwd', path.join(dir, sub), '--cap', String(b.cap), ...carried, ...b.rest])

  // The ask, with the seats as the launch will print them.
  const launched = await launchOf(o, { args, seatMap })
  const isBrief = isBriefScript(launched.script)
  const limits = readLimits(limitsFile(data))
  const calls = callsOf(lines)
  const byKey = new Map(calls.map((c) => [c.key, c]))
  const labels = { ...Object.fromEntries(calls.map((c) => [c.key, c.label])), [w.key]: call.label }
  const shown = { cap: o.cap as number, lean: o.lean, permissionMode: o.permissionMode, from: 'branch' as SeatsFrom, labels, readOnly: readOnlyBrief(args, isBrief), web: webBrief(args, isBrief), limits }
  const changedLine = `  the changed call ${w.key.slice(0, 8)}: `
  const now = describeSeats({ calls: { [w.key]: rule } }, shown).find((x) => x.startsWith(changedLine))?.slice(changedLine.length).replace(/; it never goes to a fallback$/, '') ?? seatName(rule)
  const listed = (key: string, label: string): AskCall => {
    const c = byKey.get(key)
    return { n: c?.n ?? null, label, seat: c?.was ? `${seatName(c.was)}${c.ended === 'failed' ? ' (it failed there, and stays failed)' : ''}` : `replayed there from run ${c?.from}` }
  }
  // A later call is paid for on the seat the kept map gives it, whatever became of it there.
  const again = (c: Call): AskCall => ({ n: c.n, label: c.label, seat: `${c.was ? laterSeat(ruleFor(seatMap, c.label, c.key), c.was) : `replayed there from run ${c.from}`}${c.ended === 'failed' ? ' (it failed there: it is asked again, and paid for)' : ''}` })
  const asked = new Set(w.answered.map((c) => c.key))
  const later = calls.slice(calls.findIndex((c) => c.key === call.key) + 1).map(again)
  for (const line of limits.problems) say(line)
  for (const line of askLines({
    runId: b.runId, named: script, ended: endedAs(p), n: call.n as number, label: call.label,
    free: w.answered.map((c) => listed(c.key, c.label)),
    was: seatName(was), now,
    prompt: written !== undefined
      ? `prompt: the one in ${b.prompt} (${written.length} characters), sent in place of the script's; it is kept in the new run's seats.json and in its journal's first lines`
      : kept !== undefined ? "prompt: the changed one that run sent, as it was; it is kept in the new run's seats.json and in its journal's first lines"
      // Another key: the new args reword what the script asks here.
      : w.key !== call.key ? `prompt: as the script words it with the new args:\n${w.asked.replace(/^/gm, ' '.repeat(21))}` : 'prompt: as it was',
    later,
    unasked: [...replay.keys()].filter((k) => !asked.has(k)).map((k) => byKey.get(k)?.label ?? k),
    scriptChanged: p.scriptHash !== null && hashOf(fs.readFileSync(p.script)) !== p.scriptHash,
    dropped: before?.prompt !== undefined && kept === undefined && written === undefined,
    args: b.args ?? null, cap: o.cap as number, under: branchesDir(repo), commit, how, sub: folder, carried: given, left,
    seats: describeSeats(seatMap, { ...shown, dispatched: launched.dispatched }),
    claude: vendorsIn(seatMap).some((v) => VENDORS[v].models.ping !== null),
  })) say(line)
  if (!b.go) {
    say('nothing has been made or paid for. To start it: the same command with --go')
    return 0
  }

  const made = makeWorktree({ top: repo, runId, commit, data })
  const runDir = path.join(dir, sub, 'sandbox', 'engine', runId)
  const ends = () => branchLeft({ runId: b.runId, runDir: p.runDir, lines }, repo, dir, runId, runDir)
  if ('refused' in made) {
    if (made.made) for (const line of ends()) say(line)
    throw new Error(made.refused)
  }
  const seatOnly = ({ seat, model, effort }: SeatRule): SeatRule => ({ seat, ...(model ? { model } : {}), ...(effort ? { effort } : {}) })
  const branch: Branch = { n: call.n as number, label: call.label, key: w.key, commit, how, was: seatOnly(was), now: seatOnly(rule), prompt: written !== undefined }
  say('')
  let got: Launched
  try {
    got = await launch(o, { runId: b.runId, kept: { args, seatMap }, replay, branch, says: [`branches run ${b.runId} at ${at}, ${call.label}: ${w.answered.length} call(s) answered from its journal`] }, {}, { runId, asked: true, name: `${name ?? path.basename(p.script)}, from ${call.label}` })
  } finally {
    // Said however the run went, a launch that threw included.
    for (const line of ends()) say(line)
  }
  // Judged as the script's other commands judge it: a brief by the brief's rules, any other by its reader.
  if (!isBriefScript(p.script) || got.end.how !== 'returned') return readerCode(got)
  return briefVerdict(got).outcome.complete ? 0 : 3
}

// `own`: the run's id, when the command needed it before the launch (a branch names its worktree by
// it), and the row's name in the inbox, when it is not the brief's. `asked`: the limits and seats were
// just said, by the ask of a branch, and are not said again. `gate`: --show, --expect, --run-id-file.
// `then` and `options`: what the command does beyond the run itself, for the digest. `pass`: what a
// start passes as --name to be the launch that was looked at. `noPing`: goOn says why.
// `review` and `plan`: a wave's, for the review before its pull request (--then pr). `whole`: the launch goes
// on after this run. `says` and `reasons`: what is said of it, and what stops it, before anything is checked.
// `pair`: the two commands of a pair were named in this launch or the one it goes on from, so its script gets the
// steps that run them. `asLeft`: what is not as the run before left it, asked anew each time. `onto`: a review's branch is to be pushed for a pull request into this one, so it is to be read whole.
// `retries`: how many runs a review by itself may go on with, for its look.
// `toReview`: the review that is to follow, for a wave that goes on from the one that was launched with it.
type Own = { runId?: string; name?: string; asked?: boolean; gate?: Gate; then?: string | null; options?: Record<string, unknown>; pass?: string; review?: Asked; plan?: string | null; pair?: true; asLeft?: (args: unknown, seatMap: SeatMap) => string[]; whole?: Whole | undefined; says?: string[]; reasons?: string[]; onto?: string; toReview?: string | undefined; retries?: number; noPing?: boolean }

// A launch worked out, with nothing started, said or written: all that a look shows and a start runs.
async function prepare(o: RunOptions, follows?: Follows, built?: Built, own: Own = {}) {
  const { script, argsFile, args, cwd, map: seatMap, from, dispatched } = await launchOf(o, follows?.kept, built)
  const a = (args !== null && typeof args === 'object' ? args : {}) as Record<string, unknown>
  const isBrief = isBriefScript(script)
  const readOnly = readOnlyBrief(args, isBrief)
  const web = webBrief(args, isBrief)
  // A brief names its row in the inbox.
  const named = script === BRIEF_SCRIPT && typeof a.name === 'string' && a.name.trim() ? a.name.trim() : null
  const rowName = own.name ?? named
  const runId = own.runId ?? newRunId()
  // Checked before anything is written to it or it is made, inside the run. The launch is kept
  // there once it passes.
  const runDir = path.resolve(o.runDir ?? path.join(cwd, 'sandbox', 'engine', runId))

  // The folders a workflow's agents write to, when its args name them. The check before the run
  // refuses any that is outside the repo or not ignored, and makes them.
  const extraDirs = [...new Set([...o.addDirs, a.workDir, a.scratchRoot].filter((d): d is string => typeof d === 'string' && d.length > 0).map((d) => path.resolve(d)))]
  // A linked worktree commits into the main checkout's .git, outside the worktree: the seats are
  // given that folder, or every commit is refused for want of index.lock.
  // None of it is for a pair: the engine commits there.
  const gitDir = own.pair ? null : worktreeGitDir(cwd)
  if (gitDir && !extraDirs.includes(gitDir)) extraDirs.push(gitDir)
  const outside = readsOutside(cwd, pathsOf(args, stampedProfile(script), kitName(script)).inputs, extraDirs)

  // How Claude is signed in for this launch: what the check before it said, which its seat goes by. A
  // launch where Claude had no seat then asked nothing of it. If a seat comes to it later (Codex's
  // fallback), the same check is made as its first call is, and a signed-in answer is kept. On any other
  // that call is not started, and the next one asks again.
  const signedIn: Partial<Record<Vendor, Promise<SignIn>>> = {}
  const claudeSignIn = async (): Promise<SignIn> => {
    const asked = (signedIn.claude ??= signIn('claude', found('claude'), cwd, seams.signIn))
    const state = await asked
    if (!isSignedIn(state) && signedIn.claude === asked) delete signedIn.claude
    return state
  }
  const seatsOf: Record<string, Seat> = seams.seats ?? { claude: claudeSeat({ lean: o.lean, permissionMode: o.permissionMode, ...stoodIn('claude'), signIn: claudeSignIn, machine: seams.signIn }), codex: codexSeat({ lean: o.lean, ...stoodIn('codex') }) }
  const limits = readLimits(limitsFile(dataDir()))
  // The review of a wave's branch before its pull request, worked out with the wave: one yes covers both.
  const planned = own.review && own.then === 'pr' ? await planReview({
    asked: own.review, map: seatMap, script, args, plan: own.plan ?? null, runDir, repo: cwd, options: optionsOf(reviewRun(o, script, 0)),
    signIn: (v) => signIn(v, found(v), cwd, seams.signIn),
    noRoom: (v) => vendorRoom(v, VENDORS[v].name, isLive(v) ? codexNow() : readClaudeLimits(dataDir()), callsOut(dataDir(), v, Date.now()), Date.now(), inForce(limits[v], undefined), 'signed in').mayStart.refusal,
    shown: { lean: o.lean, ...(o.permissionMode ? { permissionMode: o.permissionMode } : {}), limits }, ...(own.gate?.seatsOnly ? { seatsOnly: true } : {}),
  }) : null
  // The facts a digest is made of, as they are at the moment it is asked for.
  const facts = (): Facts => factsNow({
    script, args, map: seatMap, dispatched, cap: o.cap as number, cwd, then: own.then ?? null, options: optionsOf(o, own.options), review: planned?.facts() ?? null,
    follows: follows ? { run: follows.runId, answered: follows.replay?.size ?? 0, fresh: follows.fresh === true } : null,
  })
  // What is on the branch already, looked through once for a launch that is to push it.
  let held: string[] | undefined
  const goesHeld = (): string[] => (own.then ? (held ??= atLaunch(cwd, dataDir(), own.then as Then)) : [])
  const toReview = planned?.review?.again ?? own.toReview
  const { expect, runIdFile } = own.gate ?? {}
  const spec: RunSpec & { guard: NonNullable<RunSpec['guard']> } = {
    runId, script, args, argsFile, keep: true, seats: seatsOf, seatMap, cap: o.cap as number, runDir, cwd, extraDirs, seatCommits: Boolean(gitDir), timeoutMs: o.timeoutMin * 60_000, say, ...(rowName ? { name: rowName } : {}), ...(follows?.branch ? { branch: follows.branch } : {}),
    maxAtOnce: o.atOnce,
    ...(own.pair ? { own: pairSteps({ args: args as PairArgs, cwd, runDir, runId, data: dataDir() }) } : {}),
    ...(o.holdMaxMin === undefined ? {} : { holdMaxMs: o.holdMaxMin * 60_000 }),
    ...(o.wait ? { wait: true } : {}),
    ...(planned?.review ? { plan: planned.review.text } : {}),
    confirm: () => [own.whole?.signal.aborted ? 'the launch was stopped' : null, ...(own.reasons ?? []), ...(own.asLeft?.(args, seatMap) ?? []), ...goesHeld(), own.onto === undefined ? null : partOf(cwd, own.onto, a), ...(planned?.reasons ?? []), expect === undefined ? null : differs(expect, facts())].filter((r) => r !== null),
    ...(expect === undefined ? {} : { pingSaid: saidPing(expect) }),
    ...(runIdFile === undefined ? {} : { registered: { file: runIdFile, write: () => fs.writeFileSync(runIdFile, `${runId}\n`, { flag: 'wx' }) } }),
    launch: { addDirs: o.addDirs.map((d) => path.resolve(d)), timeoutMin: o.timeoutMin, atOnce: o.atOnce, lean: o.lean, ...(o.permissionMode ? { permissionMode: o.permissionMode } : {}), ...(o.holdMaxMin === undefined ? {} : { holdMaxMin: o.holdMaxMin }), ...(follows?.retry ? { retry: follows.retry } : {}), ...(own.plan ? { plan: own.plan } : {}), ...(Object.keys(onceIgnored(seatMap)).length ? { fallbacks: 'all' } : {}), ...(own.whole ? { goesOn: true } : {}), ...(toReview ? { review: toReview } : {}) },
    ...(follows ? { follows: follows.runId, ...(follows.replay ? { replay: follows.replay } : {}), ...(follows.fresh ? { fresh: true } : {}) } : {}),
    guard: { data: dataDir(), cli: seams.cli ?? which, signIn: seams.signIn, onSignIn: (vendor, state) => { signedIn[vendor] = Promise.resolve(state) }, ...(pingNow() && !own.noPing ? { ping: pingNow() } : {}), codexLimits: codexNow, ...(codexAfterNow() ? { codexLive: codexAfterNow() as () => Promise<Limits | null> } : {}), post: lookNow(dataDir()) ?? undefined },
  }
  return {
    spec, facts, limits, args, named, readOnly, web, gitDir, outside, isBrief, name: rowName,
    planned, says: [...(follows?.says ?? []), ...(own.says ?? [])],
    seats: describeSeats(seatMap, { cap: o.cap as number, lean: o.lean, permissionMode: o.permissionMode, from, dispatched, readOnly, web, limits, ...(own.pair ? { reads: READS } : {}) }),
  }
}

// Who would be paid, and at most how often: the run's seats and those of the review that may come after it.
// `fell`: whose seats go to the fallback now, which only a look can tell, and which another yes is asked for.
function paidIn(p: Awaited<ReturnType<typeof prepare>>, own: number, fell: Vendor[] = []): { cap: number; seats: string[] } {
  const more = p.planned?.review?.cap ?? 0
  return { cap: own + more, seats: [...(p.planned?.review ? [`cap: at most ${own + more} paid attempts in all, ${own} of the wave and ${more} of the review after it`] : []), ...fell.map((v) => `${VENDORS[v].name} has no room now: its seats go to the fallback for the whole run`), ...p.seats, ...(p.planned?.lines(fell) ?? [])] }
}

// Whether a run with this map may first ping Claude: it has a seat, or what a vendor may fall back on is one.
const mayPing = (map: SeatMap): boolean => vendorsIn(map).some((v) => VENDORS[v].models.ping !== null) || fallsToPing(map)
const fallsToPing = (map: SeatMap): boolean => vendorsIn(map).some((v) => Boolean(rowOf(fallbackOf(map, v)?.seat ?? '')?.models.ping))

// The most small calls (pings) that a start held to its look makes beside its cap: one before its first run,
// none before those that go on from that by themselves (`noPing`), and one before each run of its review
// (afterRun). Whatever the setting for it is now: it may be another one by then.
const smallCalls = (p: Awaited<ReturnType<typeof prepare>>, retries: number): number =>
  Number(mayPing(p.spec.seatMap)) + (p.planned?.review && mayPing(p.planned.review.seatMap) ? 1 + retries : 0)

// `--show --seats-only`: that alone, of a launch that may not be possible yet. It asks no vendor and not what is
// checked out, and makes nothing. What cannot be told is said in the place of the seats, and never guessed.
async function seatsOnly(made: () => Promise<{ o: RunOptions; built: Built }>, own: Own, retries = 0): Promise<number> {
  let out: SeatsOnly
  try {
    const { o, built } = await made()
    const p = await prepare(o, undefined, built, own)
    out = { ...paidIn(p, o.cap as number), small: smallCalls(p, retries), problems: p.planned?.reasons ?? [] }
  } catch (e) {
    const why = (e as Error).message
    out = { seats: [`who would be paid is not known: ${why}`], cap: null, small: null, problems: [why] }
  }
  print(JSON.stringify(out, null, 2))
  return 0
}

// `--show`: the launch as it would be, as one JSON object. It is worked out as a start works it out and
// checked as a start is checked, up to what costs or writes something.
async function show(o: RunOptions, follows?: Follows, built?: Built, own: Own = {}): Promise<number> {
  const p = await prepare(o, follows, built, own)
  for (const line of [...p.says, ...p.limits.problems]) say(line)
  const facts = p.facts()
  const c = await look(p.spec)
  const now = Date.now()
  const had = readClaudeLimits(p.spec.guard.data)
  const a = (p.args !== null && typeof p.args === 'object' ? p.args : {}) as { wave?: unknown; tasks?: unknown }
  const wave = typeof a.wave === 'string' && Array.isArray(a.tasks) ? `wave ${a.wave}: task ${a.tasks.map((t) => String((t as { task?: unknown } | null)?.task)).join(', ')}` : null
  const review = p.planned?.review
  const after = p.limits.claude.budget.pingAfterMin
  // By the time the start may be made, not only by now: what was not said here is not to be paid there.
  const ping = p.spec.guard.ping && (c.claude || fallsToPing(p.spec.seatMap)) && wantsPing(had, now + LOOK_GOOD_MS, after) ? [pingNote(had && ageOf(had, now), wantsPing(had, now, after), !c.claude)] : []
  const roomIn = (map: SeatMap) => (v: Vendor) => [v, roomForCall(v, (x) => (isLive(x) ? codexNow() : had), map, p.spec.guard.data, now, p.spec.holdMaxMs ?? HOLD_MAX_MS, c.unready)] as const
  const its = vendorsIn(c.seatMap).filter((v) => c[v]).map(roomIn(c.seatMap))
  // A vendor with a seat in both has room only where it has for both: the run may go to a fallback, a review has none.
  // The one who reviews where the builder's seats went counts where they go now.
  const reviews = review ? [review.seatMap, ...(review.instead && c.fell.includes(review.builder) ? [review.instead.seatMap] : [])] : []
  const rooms = new Map([...its, ...reviews.flatMap((map) => vendorsIn(map).map(roomIn(map))).filter(([v, m]) => !m.ok || !its.some(([o]) => o === v))])
  const out: Look = {
    // By this launch's own call alone: what is said of the runs after it is no word on this one.
    digest: withPing(launchDigest(facts), ping.length > 0), title: p.name ?? wave ?? path.basename(p.spec.script), name: own.pass ?? null,
    repo: p.spec.cwd, branch: facts.branch, head: facts.head,
    follows: facts.follows && { run: facts.follows.run, answered: facts.follows.answered }, then: facts.then, wait: o.wait,
    ...paidIn(p, facts.cap, c.fell), problems: c.reasons,
    notes: [...p.says, ...(own.then && !readList(dataDir()).problem ? [noteOf(dataDir(), p.spec.cwd)] : []), ...c.notes, ...(p.planned?.notes ?? []), ...c.fell.map((v) => `${VENDORS[v].name} has no room (${c[v]?.why}): its seats go to the fallback for the whole run`)],
    notChecked: p.spec.guard.ping ? [
      ...ping,
      ...(review && wantsPing(null, now, after) ? [`the review after the wave may first make one small paid ${pingName()} call of its own, and so may each run that goes on by itself from calls that failed: none of them is counted in the cap`] : []),
      ...(own.retries && wantsPing(null, now, after) ? [`each run that goes on by itself from calls that failed may first make one small paid ${pingName()} call of its own: none of them is counted in the cap`] : []),
    ] : [],
    room: [...rooms].sort(([a], [b]) => (a < b ? -1 : 1)).map(([vendor, m]) => ({ vendor, ok: m.ok, why: m.ok ? null : (m.plain ?? m.why), until: m.ok ? null : (m.until ?? null) })),
  }
  print(JSON.stringify(out, null, 2))
  return 0
}

async function launch(o: RunOptions, follows?: Follows, built?: Built, own: Own = {}): Promise<Launched> {
  const idFile = own.gate?.runIdFile
  if (idFile !== undefined) {
    if (fs.existsSync(idFile)) throw new Error(`--run-id-file: ${idFile} is there already, and nothing is written over it: name a new file`)
    if (!fs.existsSync(path.dirname(idFile))) throw new Error(`--run-id-file: there is no folder ${path.dirname(idFile)}`)
  }
  const { spec, args, named, readOnly, web, gitDir, outside, isBrief, limits, seats, says, planned } = await prepare(o, follows, built, own)
  const { runId, runDir, cwd, seatMap } = spec
  const stopper = new AbortController()
  const onInt = () => stopper.abort()
  process.on('SIGINT', onInt)

  // This process runs one run, so it has one catch for a promise the script left failing with
  // nothing waiting for it, for the run's length: the run notes it and goes on. One that fails
  // after the run is over is said on stderr by Node itself.
  const strays = catchStrays()

  say(`run ${runId}`)
  for (const line of says) say(line)
  say(`run folder: ${runDir}`)
  say(`repo: ${cwd}`)
  if (named) say(`brief: ${named}${readOnly ? ' (read-only: nothing is committed)' : ''}`)
  if (web) say(`web: a reader seat reads the web first (${(rowOf(seatMap.default?.seat ?? DEFAULT_VENDOR) ?? VENDORS[DEFAULT_VENDOR]).web}); ${readOnly ? 'its answer is the brief\'s' : 'a writer without the web then gets its findings and does the work'}`)
  if (gitDir) {
    const why = commitModeOf(args, isBrief) === 'engine' ? "the engine commits a brief's work for the seat when it returns, as it does in any folder" : readOnly ? 'this brief is read-only, so nothing is committed' : 'a Codex build seat cannot commit there, so the engine commits for it when it returns'
    say(`a linked worktree: the seats may write to ${gitDir}, where its commits go; ${why}`)
  }
  for (const d of outside) say(`the run reads files in ${d}, outside the worked repo: add --add-dir "${d}" if a seat cannot read them`)
  if (!own.asked) for (const line of [...limits.problems, ...seats, ...(planned?.lines([]) ?? []), ...(planned?.notes ?? [])]) say(line)
  let end: Awaited<ReturnType<typeof run>>
  try {
    end = await run({ ...spec, signal: own.whole ? AbortSignal.any([stopper.signal, own.whole.signal]) : stopper.signal, strays: strays.strays })
  } finally {
    strays.done()
    process.off('SIGINT', onInt)
    own.whole?.over(runId)
  }

  say('')
  // What it came to, and the command that goes on from it, read back from what the run left.
  const now = (): string[] => {
    const p = readPrior(dataDir(), runId)
    if ('refused' in p) return []
    // Why the engine ended it is said right before.
    const { reason: _said, ...rest } = p
    return whatNow(rest)
  }
  if (end.how === 'returned') {
    // Returned is not passed: the journal's last line says what a reader made of it, if one knew it.
    // The page keeps what a start of its own prints (server/src/child.ts), and a result can hold a person's words.
    const account = own.pair && (end.result as { account?: unknown } | null)?.account
    if (idFile === undefined) say(typeof account === 'string' ? `\n${account}` : `the script returned: ${(JSON.stringify(end.result) ?? 'undefined').slice(0, 400)}`)
    say(`full result: ${path.join(runDir, 'result.json')}`)
    // What a brief's calls came to in the tree: each commit, or that nothing was changed.
    for (const line of finishLines(end.finish, readOnly, cwd)) say(line)
    for (const line of now()) say(line)
    return { code: 0, runId, end, planned, run: o }
  }
  if (end.how === 'threw') err(`the script threw:\n${end.error}`)
  else if (end.how === 'unkept') err(`the script returned, but what it returned cannot be kept:\n${end.error}`)
  else if (end.how === 'broke') err(`the engine itself failed; what the script did is in the journal:\n${end.error}`)
  else if (end.how === 'capped') err(`the run ended at its cap of ${o.cap} paid attempt(s)`)
  else if (end.how === 'interrupted') err(end.reason ? `the engine ended the run: ${end.reason}` : 'the run was ended')
  else err(`stopped at precondition:\n${end.reasons.map((r) => `- ${r}`).join('\n')}`)
  for (const line of now()) say(line)
  return { code: 1, runId, end, planned, run: o }
}

// Codex's figures as every check reads them: live first (codexlive.ts), unless a test put its own in place.
const codexNow = (): Limits | null => (seams.codexLimits ? seams.codexLimits() : codexLimitsNow(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex')))

// The live read after each Codex call (#91): the real one, unless a test put its own in place; a
// test's seats never start Codex. A Codex that cannot be found reads nothing.
const codexAfterNow = (): (() => Promise<Limits | null>) | undefined =>
  seams.codexLive ?? (seams.seats ? undefined : async () => {
    let bin: string
    try {
      bin = which('codex')
    } catch {
      return null
    }
    return readCodexLiveAsync(bin)
  })

// The ping a launch and `room --refresh` make: the real one, unless a test put seats or a ping of
// its own in place; a test's seats never make a paid call. It is signed in as the check before it said;
// where that said no, it is made with what this process has, since only `--refresh` asks for it then.
const pingNow = (): ((signedIn: SignIn) => Promise<Ping>) | undefined =>
  seams.ping ?? (seams.seats ? undefined : (signedIn) => pingClaude(dataDir(), claudeSeat({ ...stoodIn('claude'), ...(isSignedIn(signedIn) ? { signIn: () => signedIn } : {}), machine: seams.signIn })))

// A test's process in place of a vendor's program.
const stoodIn = (seat: Vendor) => (seams.proc ? { bin: `/bin/${seat}`, proc: seams.proc } : {})

// `room --hold <codex|claude>`: one paid call let through and counted, for a program that is not a run
// (hold.ts). One JSON line says yes or no. After a yes it stays, with the call marked as out, until its input
// closes; until then it takes what a call to Claude shows of the windows (`heard`). It pays for nothing, and
// for Claude it starts nothing either. Input that closes before the answer ends it with no line and no mark.
async function holdCommand(data: string, vendor: Vendor): Promise<number> {
  const stop = new AbortController()
  const input = process.stdin
  const closed = new Promise<null>((done) => stop.signal.addEventListener('abort', () => done(null)))
  for (const e of ['end', 'close', 'error']) input.once(e, () => stop.abort())
  // Typed by a person it ends the command. A program that started this closes the input instead, when
  // its call is over: a stop typed in its terminal reaches this process too, and is not that.
  process.on('SIGINT', () => { if (input.isTTY) stop.abort() })
  input.resume()
  let release = (): void => {}
  process.on('exit', () => release())
  for (const s of ['SIGTERM', 'SIGHUP'] as const) process.on(s, () => process.exit(1))

  // The figures the last calls left are all there is of Claude's: those of the runs, and those of the conversations.
  const live = isLive(vendor)
  const figures = live ? { limits: await codexForHold(stop.signal, closed) } : { limits: readClaudeLimits(data), own: readClaudeLimits(data, 'conversations') }
  const held = await holdOne({ vendor, data, ...figures, signal: stop.signal })
  if (!held) return 0
  release = held.release
  if (!live && held.answer.ok) input.on('data', heard(data))
  if (!stop.signal.aborted) say(JSON.stringify(held.answer))
  if (!held.answer.ok) {
    input.destroy()
    return 1
  }
  await closed
  release()
  return 0
}

// Codex's windows for a hold, asked of its account now. It ends this process when `closed` comes first.
async function codexForHold(signal: AbortSignal, closed: Promise<null>): Promise<Limits | null> {
  const bin = found('codex')
  const read = seams.codexLive ? seams.codexLive() : bin ? readCodexLiveAsync(bin, LIVE_TIMEOUT_MS) : null
  const live = await Promise.race([read, closed])
  // Nobody listens any more, and the read may still be under way: it is not waited for.
  if (signal.aborted) process.exit(0)
  // With no answer, the figures in Codex's own files, as every check takes them.
  return live ?? codexLimitsNow(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'), () => null)
}

export async function roomCommand(argv: string[]): Promise<number> {
  const data = dataDir()
  const file = limitsFile(data)
  let set: string | null = null
  let asJson = false
  let refresh = false
  if (argv.some((a) => a === '--hold' || a.startsWith('--hold='))) {
    const [flag, vendor] = argv
    if (argv.length !== 2 || flag !== '--hold' || !isVendor(vendor)) throw new Error('--hold is given alone and for one of the two: npm run engine -- room --hold <codex|claude>')
    return holdCommand(data, vendor)
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    if (a === '--json') asJson = true
    else if (a === '--refresh') refresh = true
    else if (a === '--set') {
      const v = argv[++i]
      if (v === undefined) throw new Error('--set needs <claude|codex>.<five-hour|weekly|reserve|weekly-reserve>=<n>, or =default to take one away')
      set = v
    } else if (a.startsWith('--set=')) set = a.slice('--set='.length)
    else throw new Error(`unknown option ${a}; usage: npm run engine -- room [--json] [--refresh] | --set <claude|codex>.<five-hour|weekly|reserve|weekly-reserve>=<n | default> | --set claude.ping-after=<minutes | default> | --hold <codex|claude>`)
  }
  if (asJson && set !== null) throw new Error('--json and --set are not given together: --set changes a limit, --json reads the room')
  if (refresh && set !== null) throw new Error('--refresh and --set are not given together: --set changes a limit, --refresh reads the room')
  // --refresh: one Haiku ping for Claude's figures, whatever their age. Paid, and said. Codex is read live anyway.
  const check = (vendor: Vendor) => signIn(vendor, found(vendor), process.cwd(), seams.signIn)
  let claudeIs: SignIn | null = null
  if (refresh) {
    const ping = pingNow()
    if (ping) {
      const had = readClaudeLimits(data)
      claudeIs = await check('claude')
      const line = pingLine(await ping(claudeIs), had ? Math.max(0, Math.round((Date.now() - had.at) / 60_000)) : null)
      if (!asJson) say(line)
      else err(line)
    }
  }
  if (set !== null) {
    const done = setLimit(file, set)
    if (!done.ok) throw new Error(done.error)
    say(done.line)
    say(`written to ${file}`)
    return 0
  }
  const [claude, codex] = await Promise.all([claudeIs ?? check('claude'), check('codex')])
  const now = Date.now()
  const read = readLimits(file)
  if (asJson) {
    // The same facts as the lines below, as fields, for the inbox page. One object, nothing else printed.
    const folder = dataFolder()
    const vendor = (v: Vendor, limits: Limits | null, status: SignIn, own?: Limits | null) => vendorRoom(v, VENDORS[v].name, limits, callsOut(data, v, now), now, inForce(read[v], undefined), status, own)
    const report: RoomReport = {
      at: now,
      vendors: {
        claude: vendor('claude', readClaudeLimits(data), claude, readClaudeLimits(data, 'conversations')),
        codex: vendor('codex', codexNow(), codex),
      },
      problems: read.problems,
      dataFolder: folder,
      limitsFile: { path: file, exists: read.exists },
    }
    say(JSON.stringify(report, null, 2))
    return 0
  }
  for (const problem of read.problems) say(problem)
  const line = (vendor: Vendor, limits: Limits | null, status: SignIn): void => {
    const f = inForce(read[vendor], undefined)
    say(roomLine(VENDORS[vendor].name, limits, callsOut(data, vendor, now), now, f.budget, { vendor, from: f.from, signIn: status }))
    say(`  limits: ${figuresText(f)}; reserves: ${reservesText(f)}`)
  }
  line('claude', readClaudeLimits(data), claude)
  line('codex', codexNow(), codex)
  say(`Claude ping: ${pingText(inForce(read.claude, undefined))}`)
  const folder = dataFolder()
  say(`data folder: ${folder.dir} (${folder.why === 'CENTIMANUS_DATA' ? 'set by CENTIMANUS_DATA' : folder.why === 'main checkout' ? "the main checkout's, shared by its worktrees" : "this checkout's own"})`)
  say(`limits file: ${file}${read.exists ? '' : ' (not made yet: the defaults are in force)'}`)
  say('to change one: npm run engine -- room --set <claude|codex>.<five-hour|weekly>=<n>   (=default puts the default back; a run\'s seat map still wins for that run)')
  say('to change a reserve (the points of a window one call is allowed): npm run engine -- room --set <claude|codex>.<reserve|weekly-reserve>=<n>   (0 holds no points back; =default puts the default back)')
  return 0
}

async function clearCommand(argv: string[]): Promise<number> {
  let runId: string | null = null
  let cwd: string | null = null
  let doRelease = false
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    if (a === '--release') doRelease = true
    else if (a === '--cwd') {
      const v = argv[++i]
      if (v === undefined) throw new Error('--cwd needs a value')
      cwd = path.resolve(v)
    } else if (a.startsWith('--')) throw new Error(`unknown option ${a}`)
    else if (runId === null) runId = a
    else throw new Error(`unexpected argument ${a}`)
  }
  if (runId === null && cwd === null) throw new Error(USAGE)
  const data = dataDir()
  const r = await clearReport(data, runId, cwd)
  if (r !== null && 'failed' in r) {
    say(`what is held could not be told: ${r.failed}`)
    return 1
  }
  if (!r) {
    say(runId ? `no checkout is held by run ${runId}` : `no run has left records in ${cwd}`)
    return 1
  }
  say(`run ${r.runId ?? '(no record that can be read names it)'} holds ${r.repo}`)
  say(`run folder: ${r.runDir ?? 'not known'}`)
  say(liveness(r))
  if (r.reason) say(`it left the checkout held on purpose: ${r.reason}`)
  // A pair holds two.
  const both = r.runDir === null || r.journal !== null ? [] : foldersOfPair(r.runDir)
  const second: string[] = []
  for (const folder of both.filter((f) => realOf(f) !== realOf(r.repo) && fs.existsSync(f))) {
    const m = await clearReport(data, r.runId, folder, true)
    if (m === null) continue
    second.push(folder)
    say('failed' in m ? `whether it holds ${folder} too could not be told: ${m.failed}` : `it holds ${folder} too${m.reason ? `, on purpose: ${m.reason}` : ''}`)
  }
  for (const f of r.damaged) say(`a record that cannot be read: ${f}. --release removes it, once no process holds the checkout`)
  if (r.ended) say('its journal has an end')
  const js = journalSays(r)
  if (js) say(js)
  for (const c of r.open) {
    say(c.pid === null
      ? `- ${c.label} [${c.seat}] attempt ${c.attempt}: reserved, no start recorded. It may have run.`
      : `- ${c.label} [${c.seat}] attempt ${c.attempt}: started as process ${c.pid}${c.session ? `, session ${c.session}` : ''}${c.unended ? '. The engine tried to end it and could not' : ''}. It, or a command it started, may still be running.`)
  }
  for (const s of r.steps) {
    say(`- the engine's own step "${s.name}", in ${s.cwd}: begun, ${s.unended ? 'and the engine could not end what it started' : 'with no end'}.${s.pid === null ? '' : ` It started process ${s.pid}, which may still be running: ${s.command}.`} What it was at is left there as it stood`)
  }
  for (const line of r.runDir === null ? [] : leftOfPair(r.runDir, both[0] ?? r.repo)) say(line)
  say('Nothing was ended. Look for those processes yourself before going again.')
  // A run that died never reached its own end, where its folder is kept in the data folder
  // (keep.ts): it is kept here, once no process holds its checkout and its journal is its own.
  if (r.owner === null && r.runId !== null && r.runDir !== null && r.journal === null) {
    const k = keepRun(data, r.runId, r.runDir)
    if ('kept' in k) say(`its folder is kept in ${k.kept}${k.skipped.length ? ` (${k.skipped.length} file(s) left out, named in its ${KEPT_FILE})` : ''}`)
    else if ('failed' in k) say(`its folder could not be kept in the data folder: ${k.failed}`)
  }
  // A run that died with no end in its journal: run:died goes into its feedback file, once (signals.ts).
  if (r.owner === null && r.runId !== null && r.journal === null && !r.ended) {
    const d = writeDied(data, r.runId, r.repo)
    if (d === 'written') say('its feedback signals now say it died (run:died)')
    else if (d === 'failed') say('its feedback signals could not be told it died')
  }
  const again = [runId, ...(cwd ? ['--cwd', `"${cwd}"`] : [])].filter((x) => x !== null).join(' ')
  if (!doRelease) {
    say(`To give the checkout back: npm run engine -- clear ${again} --release`)
    return 0
  }
  // Whether its owner lives, and what its records say, is looked at again inside the release
  // itself: the look above can be out of date by now. What is said is what the release did.
  let code = 0
  const said = (of: string, done: Released, released: string): void => {
    if (done.how !== 'released') code = 1
    if (done.how === 'released') say(released)
    else if (done.how === 'alive') say(`Not released${of}: the checkout is owned by ${done.says}. A live run is not released; it ends when its process ends or is killed.`)
    else if (done.how === 'not held') say(`Not released${of}: ${done.why}. It was released already, or changed by hand.`)
    else say(`Not released${of}: ${done.error}. The lock is left as it was; try again.`)
  }
  for (const folder of second) said(` (${folder})`, await releaseIfGone(data, r.runId, folder, true), `Released ${folder}.`)
  said('', await releaseIfGone(data, runId, cwd), 'Released. Going again is a new run from the checkout as it stands.')
  return code
}

// Asks the pipe the run's owner holds whether it is that run. A lock and pipe that cannot be read are
// taken as alive: a run is never said to have died on a guess.
export async function ownerOf(data: string, runId: string): Promise<Owner> {
  const r = await clearReport(data, runId)
  if (r === null) return 'gone'
  if ('failed' in r) return 'running'
  const a = r.owner
  if (a === null) return 'gone'
  if (typeof a === 'object') return a.runId === runId ? 'running' : 'gone'
  return 'running'
}

async function waitCommand(argv: string[]): Promise<number> {
  const o = parseWait(argv)
  const data = dataDir()
  return waitFor(o, {
    seen: (id) => seenOf(data, id),
    owner: (id) => ownerOf(data, id),
    ended: (id) => endedSays(data, id),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    now: () => Date.now(),
    say,
  })
}

async function stopCommand(argv: string[]): Promise<number> {
  const data = dataDir()
  return stopRun(parseStop(argv), data, { owner: (id) => ownerOf(data, id), sleep: (ms) => new Promise((done) => setTimeout(done, ms)), say })
}

// Importing this file (a test does) starts nothing: the commands are run only when it is the program.
export { branchCommand, briefCommand, clearCommand, continueCommand, pairCommand, reviewCommand, runCommand, waveCommand }
async function main(): Promise<void> {
  try {
    const [command, ...rest] = process.argv.slice(2)
    if (command === 'run') process.exitCode = await runCommand(rest)
    else if (command === 'continue') process.exitCode = await continueCommand(rest)
    else if (command === 'wave') process.exitCode = await waveCommand(rest)
    else if (command === 'review') process.exitCode = await reviewCommand(rest)
    else if (command === 'brief') process.exitCode = await briefCommand(rest)
    else if (command === 'pair') process.exitCode = await pairCommand(rest)
    else if (command === 'branch') process.exitCode = await branchCommand(rest)
    else if (command === 'seats') process.exitCode = await seatsCommand(rest)
    else if (command === 'clear') process.exitCode = await clearCommand(rest)
    else if (command === 'room') process.exitCode = await roomCommand(rest)
    else if (command === 'wait') process.exitCode = await waitCommand(rest)
    else if (command === 'stop') process.exitCode = await stopCommand(rest)
    else if (command === 'folder') process.exitCode = folderCommand(rest, { print, err })
    else if (command === 'outgoing') process.exitCode = outgoingCommand(rest, dataDir(), print)
    else throw new Error(`${USAGE}
       ${BRIEF_USAGE.replace('usage: ', '')}
       ${PAIR_USAGE.replace('usage: ', '')}`)
  } catch (e) {
    err(e instanceof Error ? e.message : String(e))
    process.exitCode = 2
  }
}
// Not `import.meta.main`: whether this file is the program is told by comparing argv[1] to this
// file's own path (case-insensitive on Windows), so a test that imports it dispatches nothing.
const isProgram = (): boolean => {
  const entry = process.argv[1]
  if (!entry) return false
  const same = (a: string, b: string): boolean => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)
  return same(path.resolve(entry), fileURLToPath(import.meta.url))
}
if (isProgram()) await main()
