// Runs a workflow script over the command-line agents installed on this machine.
//
//   npm run engine -- run <script.js> --cap <n> [--args <file>] [--seats <file>] [--fallback] [--builds claude|codex|codex-only]
//                         [--cwd <dir>] [--run-dir <dir>] [--add-dir <dir>]... [--timeout-min <n>] [--at-once <n>]
//                         [--permission-mode <mode>] [--default-context]
//   npm run engine -- seats <script.js> --cap <n> [the same options]
//   npm run engine -- clear <run id> [--cwd <dir>] [--release]
//   npm run engine -- clear --cwd <dir> [--release]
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
//   --fallback: with the kit's default, Codex's seats go to Claude Opus high for the whole run when
//     Codex has no room. Without it such a run stops at precondition. Name it only when the
//     paid-run ask did.
//   --builds: who takes the kit's default seats. claude (the default): Claude builds, Codex
//     reviews. codex: the build and fix seats go to Codex too. codex-only: every seat is Codex.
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
//   --default-context: let the Claude seat load everything an interactive session would. The
//     default is lean, which also means the seat sends the inbox nothing of its own.
//   Before anything is paid for the run is checked: the checkout free and clean, on the branch and
//   HEAD the args name, each seat's program found, Codex with room. Ctrl-C ends the seats it
//   started and then the run. Both seat maps the run may settle on are printed first, with each
//   seat's permissions and the cap.
//
// seats
//   Prints those maps for a launch and exits: for a kit script, every role the kit will dispatch,
//   under each label, with the model and effort it resolves and the seat each map gives it. It
//   checks nothing, pays for nothing and runs nothing of the script: it is what the paid-run ask
//   shows.
//
// clear
//   Lists what a run that is not running left: the calls its journal says were started and never
//   ended. It ends nothing. With --release it gives the checkout back, on the developer's word,
//   unless a process still holds the checkout: a live run, stalled or not, is never released.
//   The run is found by its lock under the data folder, or with --cwd by the checkout's own
//   records: a run whose lock file is gone, or under another data folder, or a record that cannot
//   be read, for which no run id is needed.

import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { clearReport, journalSays, liveness, releaseIfGone } from './checkout.ts'
import { kitDispatch, kitName, stampedProfile } from './kit.ts'
import { USAGE, describeSeats, launchArgs, parseRun, readsOutside, seatsFor, worktreeGitDir } from './launch.ts'
import type { RunOptions } from './launch.ts'
import { dataDir } from './paths.ts'
import { pathsOf } from './preflight.ts'
import { lookNow } from './post.ts'
import { run } from './runtime.ts'
import type { SeatMap } from './runtime.ts'
import { claudeSeat } from './seats/claude.ts'
import { codexSeat } from './seats/codex.ts'
import { which } from './seats/proc.ts'
import { readCodexLimits } from './seats/room.ts'
import type { Seat } from './seats/types.ts'
import { catchStrays } from './strays.ts'

// A run id sorts by when it was made.
const newRunId = () => `en_${Date.now().toString(36)}${randomBytes(4).toString('hex')}`
const say = (line: string) => console.log(line)

// What a launch names: its script, args and seat map, as read, and which of the kit's workflows
// the script is, known from where it is installed. The script is read as text, never run. A
// relative repoDir is made absolute here, once. Nothing is written.
function launchOf(o: RunOptions) {
  const script = path.resolve(o.script as string)
  const argsFile = o.args ? path.resolve(o.args) : null
  const given: unknown = argsFile ? JSON.parse(fs.readFileSync(argsFile, 'utf8')) : {}
  const { args, cwd } = launchArgs(given, o.cwd)
  const file: SeatMap | null = o.seats ? JSON.parse(fs.readFileSync(path.resolve(o.seats), 'utf8')) : null
  const name = kitName(script)
  const seats = seatsFor(name, file, o.fallback, o.builds)
  return { script, argsFile, args, cwd, ...seats, dispatched: kitDispatch(name, script, args) }
}

function seatsCommand(argv: string[]): number {
  const o = parseRun(argv)
  const l = launchOf(o)
  for (const line of describeSeats(l.map, { cap: o.cap as number, lean: o.lean, permissionMode: o.permissionMode, from: l.from, dispatched: l.dispatched })) say(line)
  return 0
}

async function runCommand(argv: string[]): Promise<number> {
  const o = parseRun(argv)
  const { script, argsFile, args, cwd, map: seatMap, from, dispatched } = launchOf(o)
  const a = (args !== null && typeof args === 'object' ? args : {}) as Record<string, unknown>
  const runId = newRunId()
  // Checked before anything is written to it or it is made, inside the run. The launch is kept
  // there once it passes.
  const runDir = path.resolve(o.runDir ?? path.join(cwd, 'sandbox', 'engine', runId))

  // The folders a workflow's agents write to, when its args name them. The check before the run
  // refuses any that is outside the repo or not ignored, and makes them.
  const extraDirs = [...new Set([...o.addDirs, a.workDir, a.scratchRoot].filter((d): d is string => typeof d === 'string' && d.length > 0).map((d) => path.resolve(d)))]
  // A linked worktree commits into the main checkout's .git, outside the worktree: the seats are
  // given that folder, or every commit is refused for want of index.lock.
  const gitDir = worktreeGitDir(cwd)
  if (gitDir && !extraDirs.includes(gitDir)) extraDirs.push(gitDir)
  const outside = readsOutside(cwd, pathsOf(args, stampedProfile(script), kitName(script)).inputs, extraDirs)

  const seats: Record<string, Seat> = { claude: claudeSeat({ lean: o.lean, permissionMode: o.permissionMode }), codex: codexSeat() }
  const found = (seat: string): string | null => {
    try {
      return which(seat)
    } catch {
      return null
    }
  }
  const stopper = new AbortController()
  const onInt = () => stopper.abort()
  process.on('SIGINT', onInt)

  // This process runs one run, so it has one catch for a promise the script left failing with
  // nothing waiting for it, for the run's length: the run notes it and goes on. One that fails
  // after the run is over is said on stderr by Node itself.
  const strays = catchStrays()

  say(`run ${runId}`)
  say(`run folder: ${runDir}`)
  say(`repo: ${cwd}`)
  if (gitDir) say(`a linked worktree: the seats may write to ${gitDir}, where its commits go; a Codex build seat cannot commit there, so the engine commits for it when it returns`)
  for (const d of outside) say(`the run reads files in ${d}, outside the worked repo: add --add-dir "${d}" if a seat cannot read them`)
  for (const line of describeSeats(seatMap, { cap: o.cap as number, lean: o.lean, permissionMode: o.permissionMode, from, dispatched })) say(line)
  let end: Awaited<ReturnType<typeof run>>
  try {
    end = await run({
      runId, script, args, argsFile, keep: true, seats, seatMap, cap: o.cap as number, runDir, cwd, extraDirs, seatCommits: Boolean(gitDir), timeoutMs: o.timeoutMin * 60_000, say,
      maxAtOnce: o.atOnce,
      signal: stopper.signal,
      strays: strays.strays,
      guard: { data: dataDir(), cli: found, codexLimits: () => readCodexLimits(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex')), post: lookNow(dataDir()) ?? undefined },
    })
  } finally {
    strays.done()
    process.off('SIGINT', onInt)
  }

  say('')
  if (end.how === 'returned') {
    // Returned is not passed: the journal's last line says what a reader made of it, if one knew it.
    say(`the script returned: ${(JSON.stringify(end.result) ?? 'undefined').slice(0, 400)}`)
    say(`full result: ${path.join(runDir, 'result.json')}`)
    return 0
  }
  if (end.how === 'threw') console.error(`the script threw:\n${end.error}`)
  else if (end.how === 'unkept') console.error(`the script returned, but what it returned cannot be kept:\n${end.error}`)
  else if (end.how === 'broke') console.error(`the engine itself failed; what the script did is in the journal:\n${end.error}`)
  else if (end.how === 'capped') console.error(`the run ended at its cap of ${o.cap} paid attempt(s)`)
  else if (end.how === 'interrupted') console.error(end.reason ? `the engine ended the run: ${end.reason}` : 'the run was ended')
  else console.error(`stopped at precondition:\n${end.reasons.map((r) => `- ${r}`).join('\n')}`)
  return 1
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
  for (const f of r.damaged) say(`a record that cannot be read: ${f}. --release removes it, once no process holds the checkout`)
  if (r.ended) say('its journal has an end')
  const js = journalSays(r)
  if (js) say(js)
  for (const c of r.open) {
    say(c.pid === null
      ? `- ${c.label} [${c.seat}] attempt ${c.attempt}: reserved, no start recorded. It may have run.`
      : `- ${c.label} [${c.seat}] attempt ${c.attempt}: started as process ${c.pid}${c.session ? `, session ${c.session}` : ''}${c.unended ? '. The engine tried to end it and could not' : ''}. It, or a command it started, may still be running.`)
  }
  say('Nothing was ended. Look for those processes yourself before going again.')
  const again = [runId, ...(cwd ? ['--cwd', `"${cwd}"`] : [])].filter((x) => x !== null).join(' ')
  if (!doRelease) {
    say(`To give the checkout back: npm run engine -- clear ${again} --release`)
    return 0
  }
  // Whether its owner lives, and what its records say, is looked at again inside the release
  // itself: the look above can be out of date by now. What is said is what the release did.
  const done = await releaseIfGone(data, runId, cwd)
  if (done.how === 'released') {
    say('Released. Going again is a new run from the checkout as it stands.')
    return 0
  }
  if (done.how === 'alive') say(`Not released: the checkout is owned by ${done.says}. A live run is not released; it ends when its process ends or is killed.`)
  else if (done.how === 'not held') say(`Not released: ${done.why}. It was released already, or changed by hand.`)
  else say(`Not released: ${done.error}. The lock is left as it was; try again.`)
  return 1
}

try {
  const [command, ...rest] = process.argv.slice(2)
  if (command === 'run') process.exitCode = await runCommand(rest)
  else if (command === 'seats') process.exitCode = seatsCommand(rest)
  else if (command === 'clear') process.exitCode = await clearCommand(rest)
  else throw new Error(USAGE)
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e))
  process.exitCode = 2
}
