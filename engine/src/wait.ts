// `wait`: returns when a run ends (#111). A session or a person that launched a run waits on it here
// instead of polling or tailing its journal (a `tail -f` Monitor on Windows never saw the end line,
// 12-18-26). It reads only: the run's journal, and the checkout's pipe that its owner holds. It
// starts nothing, ends nothing and pays for nothing.
//
// Exit codes:
//   0  the run ended complete
//   3  it ended needing the developer: stopped, parked, capped, ended by the engine or the developer,
//      a call that failed, a script that threw, or stopped at precondition
//   4  it died: no end in its journal and no process holds its checkout
//   5  it was still running when --timeout-min passed
//   2  wrong usage, or no such run

import fs from 'node:fs'
import path from 'node:path'
import { briefOutcome, finishLines } from './brief.ts'
import { readPrior } from './continue.ts'
import { JOURNAL_FILE, readJournal } from './journal.ts'
import { runFolderNow } from './keep.ts'
import { runsDir } from './paths.ts'
import { isBriefScript } from './seatcommit.ts'
import { whatNow } from './wave.ts'

export const WAIT_USAGE = 'usage: npm run engine -- wait <run id> [--timeout-min <n>]'

export type WaitOptions = { runId: string; timeoutMin: number | null }

export function parseWait(argv: string[]): WaitOptions {
  let runId: string | null = null
  let timeoutMin: number | null = null
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    if (a === '--timeout-min') {
      const v = argv[++i]
      const n = v === undefined || v.trim() === '' ? Number.NaN : Number(v)
      if (!(n > 0)) throw new Error(`--timeout-min must be minutes above 0, not "${v ?? ''}"`)
      timeoutMin = n
    } else if (a.startsWith('--')) throw new Error(`unknown option ${a}`)
    else if (runId === null) runId = a
    else throw new Error(`unexpected argument ${a}`)
  }
  if (runId === null) throw new Error(WAIT_USAGE)
  return { runId, timeoutMin }
}

// Where a run's journal stands: ended, not ended yet, or not to be read (no such run, no journal).
// `missing`: the run folder whose journal is not there, when it is not.
export type Seen = { is: 'ended' } | { is: 'open'; missing?: string } | { is: 'refused'; why: string }

export function seenOf(data: string, runId: string): Seen {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(runId)) return { is: 'refused', why: `"${runId}" is not a run id` }
  let reg: unknown
  try {
    reg = JSON.parse(fs.readFileSync(path.join(runsDir(data), `${runId}.json`), 'utf8'))
  } catch {
    return { is: 'refused', why: `no run ${runId} is registered under ${runsDir(data)}` }
  }
  const runDir = reg !== null && typeof reg === 'object' ? (reg as Record<string, unknown>).runDir : undefined
  if (typeof runDir !== 'string') return { is: 'refused', why: `run ${runId}'s registration names no run folder` }
  let text: string
  try {
    // Its own folder, or the copy kept in the data folder once that folder is gone (keep.ts).
    text = fs.readFileSync(path.join(runFolderNow(data, runId, runDir), JOURNAL_FILE), 'utf8')
  } catch {
    // Registered, and its journal not there yet: a run that is starting, or one whose folder is gone.
    // Its owner decides which.
    return { is: 'open', missing: runDir }
  }
  return readJournal(text).some((l) => l.type === 'run_end') ? { is: 'ended' } : { is: 'open' }
}

// What an ended run came to, as the engine's own commands say it, and the code. Reads only.
export function endedSays(data: string, runId: string): { code: number; lines: string[] } {
  const p = readPrior(data, runId)
  // readPrior refuses a run that stopped at precondition: it never began, and its refusal says so.
  if ('refused' in p) return { code: 3, lines: [`run ${runId} ended: ${p.refused}`] }
  const lines = [`run ${runId} ended ${p.how}`]
  const brief = isBriefScript(p.script)
  if (brief) lines.push(...finishLines(p.finish, false, p.cwd))
  lines.push(...whatNow(p))
  const complete = brief
    ? briefOutcome(p.how, p.failed, p.finish, p.outcome?.what === 'stopped').complete
    : p.how === 'returned' && p.failed === 0 && !p.unread && (p.outcome === null || p.outcome.what === 'complete')
  return { code: complete ? 0 : 3, lines }
}

// Whether the run's owner still holds its checkout: 'running' when it says it is this run, or holds
// it and does not answer in time (it may be stalled; it is alive); 'gone' when nothing holds it, or
// another run does.
export type Owner = 'running' | 'gone'

export type WaitDeps = {
  seen: (runId: string) => Seen
  owner: (runId: string) => Promise<Owner>
  ended: (runId: string) => { code: number; lines: string[] }
  sleep: (ms: number) => Promise<void>
  now: () => number
  say: (line: string) => void
}

export const POLL_MS = 3000

// Waits on the run, and says what it came to. Every poll reads the journal first: a run that wrote
// its end and then let go of its checkout is ended, never died. One that is not ended and whose owner
// is gone is read once more before it is said to have died.
export async function waitFor(o: WaitOptions, d: WaitDeps): Promise<number> {
  const until = o.timeoutMin === null ? null : d.now() + o.timeoutMin * 60_000
  let said = false
  for (;;) {
    const s = d.seen(o.runId)
    if (s.is === 'refused') {
      d.say(s.why)
      return 2
    }
    if (s.is === 'ended') {
      const e = d.ended(o.runId)
      for (const l of e.lines) d.say(l)
      return e.code
    }
    if ((await d.owner(o.runId)) === 'gone') {
      const again = d.seen(o.runId)
      if (again.is === 'ended') continue
      // A folder removed with its worktree takes the journal with it: that is said, not taken for a death.
      if (again.is === 'open' && again.missing) d.say(`run ${o.runId}: its journal is not in ${again.missing} and no process holds its checkout: its folder was removed, or it never began`)
      else d.say(`run ${o.runId} died: its journal has no end and no process holds its checkout`)
      d.say(`see what it left: npm run engine -- clear ${o.runId}`)
      return 4
    }
    if (!said) {
      d.say(`run ${o.runId} is running; waiting for it to end${until === null ? '' : ` (at most ${o.timeoutMin} min)`}`)
      said = true
    }
    if (until !== null && d.now() >= until) {
      d.say(`run ${o.runId} is still running after ${o.timeoutMin} min`)
      return 5
    }
    await d.sleep(until === null ? POLL_MS : Math.max(0, Math.min(POLL_MS, until - d.now())))
  }
}
