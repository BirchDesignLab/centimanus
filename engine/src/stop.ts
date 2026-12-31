// `stop <run id>`: asks a live run to end as Ctrl+C in its terminal would, for a run that has none. It
// asks through a file beside the run's registration, which the run looks for every second (runtime.ts)
// and takes away. No process is ended from here. Whatever is not running is left as it is.
//
// Exit codes: 0 the run has taken the request and is ending, or what its launch does after it is or will be, 1 it was
// over or its process is gone, or its launch was past stopping or did not answer, 2 wrong usage or no such run,
// 5 it is running and has not taken the request yet.

import fs from 'node:fs'
import { readPrior } from './continue.ts'
import { pushFile, stopFile } from './paths.ts'
import { seenOf } from './wait.ts'
import type { Owner } from './wait.ts'

export const STOP_USAGE = 'usage: npm run engine -- stop <run id>'

export function parseStop(argv: string[]): string {
  const [runId, ...more] = argv
  if (runId === undefined || runId.startsWith('--') || more.length) throw new Error(STOP_USAGE)
  return runId
}

const LOOK_MS = 250
const LOOKS = 24 // six seconds: the run looks every second, and may be busy for one

export async function stopRun(runId: string, data: string, d: { owner: (runId: string) => Promise<Owner>; sleep: (ms: number) => Promise<void>; say: (line: string) => void }): Promise<number> {
  const file = stopFile(data, runId)
  const pushing = (): string | null => {
    try {
      return fs.readFileSync(pushFile(data, runId), 'utf8')
    } catch {
      return null
    }
  }
  // Its launch may have more to do, a review and a push: that is stopped by the same request, which the launch
  // looks for once the run is over (wholeLaunch in main.ts). `asked`: the request was made while it still ran.
  const over = async (asked = false): Promise<number> => {
    const p = readPrior(data, runId)
    if ('refused' in p || p.launch?.goesOn !== true) {
      fs.rmSync(file, { force: true })
      d.say(`run ${runId} is over. Nothing was changed. What it came to: npm run engine -- wait ${runId}`)
      return 1
    }
    if (!asked) fs.writeFileSync(file, '')
    for (let n = 0; n < LOOKS && fs.existsSync(file) && !['push', 'done'].includes(pushing() ?? ''); n++) await d.sleep(LOOK_MS)
    let at = pushing()
    let taken = !fs.existsSync(file)
    // At the push, and while it looks through what would go out, it hears nothing, and looks for the request before
    // anything that follows: it is left there.
    if (!taken && at !== 'push' && at !== 'look') {
      try {
        fs.unlinkSync(file)
      } catch {
        taken = true // just now
      }
    }
    if (taken) at = pushing()
    if (!taken && at === 'look') {
      d.say(`run ${runId} is over, and its launch was looking through what would go out, and hears nothing meanwhile. The request stays: if it still goes on, it hears it before anything is pushed or started`)
      return 0
    }
    if (taken ? at && at !== 'look' : at === 'push') {
      d.say(`run ${runId} is over, and its launch was at the push: the branch may be pushed already, and no pull request follows`)
      return 0
    }
    if (taken) {
      d.say(`run ${runId} is over, and what its launch had still to do is stopped: nothing more is started, and nothing is pushed`)
      return 0
    }
    d.say(
      at === 'pr' ? `run ${runId} is over, and the request came too late: its launch has pushed the branch and is opening the pull request`
        : at === 'done' ? `run ${runId} is over, and so is its launch, which had come to the push. Nothing was changed`
        : `run ${runId} is over, and its launch did not take the request in time: it is over too, or it is busy and may still push. The request is taken back: ask again while it goes on. What the run came to: npm run engine -- wait ${runId}`,
    )
    return 1
  }
  const seen = seenOf(data, runId)
  if (seen.is === 'refused') {
    d.say(seen.why)
    return 2
  }
  if (seen.is === 'ended') return over()
  if ((await d.owner(runId)) === 'gone') {
    // It may have ended between the two looks.
    if (seenOf(data, runId).is === 'ended') return over()
    d.say(`run ${runId} is not running: its journal has no end and no process holds its checkout. Nothing was changed. See what it left: npm run engine -- clear ${runId}`)
    return 1
  }
  // One that is there already is the same request.
  fs.writeFileSync(file, '')
  for (let n = 0; n < LOOKS; n++) {
    await d.sleep(LOOK_MS)
    if (!fs.existsSync(file)) {
      // Taken, by the run or by its launch, or removed as the run came to an end of its own.
      const p = readPrior(data, runId)
      if (!('refused' in p) && p.how !== 'interrupted') return over(true)
      d.say(`run ${runId} has taken the request: the calls that are out are ended first. When it is over: npm run engine -- wait ${runId}. To go on from it: npm run engine -- continue ${runId}`)
      return 0
    }
    if (seenOf(data, runId).is === 'ended') return over(true)
  }
  d.say(`run ${runId} has not taken the request yet: it may be stalled, or run by an engine from before stop. It stays, and the run ends when it looks`)
  return 5
}
