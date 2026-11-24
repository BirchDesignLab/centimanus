// Takes a checkout in a process of its own, so a test can have another process own it, kill that
// owner hard, or stall its loop. Its one argument is the case, as JSON. It prints one JSON line
// once it holds the checkout or was refused, then does what the case says:
//
// `hold`: keeps the checkout until it is killed. `stall`: blocks its own loop, holding the
// checkout and answering nothing, until it is killed. `end`: gives the checkout back and exits.
// `leave`: does nothing more, its listener left open, and so must end by itself.

import { release, take } from '../../src/checkout.ts'

type Case = { data: string; repo: string; runId: string; then: 'hold' | 'stall' | 'end' | 'leave' }

const c = JSON.parse(process.argv[2] as string) as Case
const now = new Date().toISOString()
const got = await take(c.data, { runId: c.runId, repo: c.repo, runDir: c.repo, pid: process.pid, startedAt: now, touchedAt: now })
if ('refused' in got) {
  console.log(JSON.stringify({ took: false, refused: got.refused }))
} else {
  console.log(JSON.stringify({ took: true, pid: process.pid }))
  if (c.then === 'end') {
    const r = await release(got)
    console.log(JSON.stringify({ released: r.how }))
  } else if (c.then !== 'leave') {
    // The pipe never keeps a process alive by itself: this does, until the test kills it.
    setInterval(() => {}, 1000)
    // Blocked for good once its line is out: the test kills it.
    if (c.then === 'stall') setTimeout(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120_000), 100)
  }
}
