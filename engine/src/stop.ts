// `stop <run id>`: asks a live run to end as Ctrl+C in its terminal would, for a run that has none. It
// asks through a file beside the run's registration, which the run looks for every second (runtime.ts)
// and takes away. No process is ended from here. Whatever is not running is left as it is.
//
// Exit codes: 0 the run has taken the request and is ending, or what its launch does after it is, 1 it was over or its process is gone, 2 wrong
// usage or no such run, 5 it is running and has not taken the request yet.

import fs from 'node:fs'
import { readPrior } from './continue.ts'
import { stopFile } from './paths.ts'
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
  const over = async (): Promise<number> => {
    // Its launch may have more to do, a review and a push: that is stopped by the same request, which the
    // launch looks for once the run is over (wholeLaunch in main.ts).
    const p = readPrior(data, runId)
    if (!('refused' in p) && p.launch?.goesOn === true) {
      fs.writeFileSync(file, '')
      for (let n = 0; n < LOOKS && fs.existsSync(file); n++) await d.sleep(LOOK_MS)
      if (!fs.existsSync(file)) {
        d.say(`run ${runId} is over, and what its launch had still to do is stopped: nothing more is started, and nothing is pushed`)
        return 0
      }
      fs.rmSync(file, { force: true })
    }
    d.say(`run ${runId} is over. Nothing was changed. What it came to: npm run engine -- wait ${runId}`)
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
      // Taken, or removed as the run came to an end of its own.
      const p = readPrior(data, runId)
      if (!('refused' in p) && p.how !== 'interrupted') return over()
      d.say(`run ${runId} has taken the request: the calls that are out are ended first. When it is over: npm run engine -- wait ${runId}. To go on from it: npm run engine -- continue ${runId}`)
      return 0
    }
    if (seenOf(data, runId).is === 'ended') {
      fs.rmSync(file, { force: true })
      return over()
    }
  }
  d.say(`run ${runId} has not taken the request yet: it may be stalled, or run by an engine from before stop. It stays, and the run ends when it looks`)
  return 5
}
