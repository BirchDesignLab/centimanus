// Runs one case in a process of its own, so a test can see whether that process ends by itself
// and how. Its one argument is the case, as JSON. It prints what it came to as JSON lines, each a
// part of the answer.

import path from 'node:path'
import { run } from '../../src/runtime.ts'
import { fakeSeat } from '../../src/seats/fake.ts'
import { killTree, runProcess } from '../../src/seats/proc.ts'
import { catchStrays } from '../../src/strays.ts'
import { guard } from '../helpers.ts'

type Case =
  | { mode: 'run'; runId: string; script: string; args: unknown; runDir: string; cwd: string; data: string }
  | { mode: 'orphan'; outFile: string }
  | { mode: 'kill-without-taskkill' }

const c = JSON.parse(process.argv[2] as string) as Case
const say = (v: Record<string, unknown>): void => console.log(JSON.stringify(v))

if (c.mode === 'run') {
  // As main.ts does: one run in this process, so one catch for a promise nothing waited for, for
  // the run's length.
  const strays = catchStrays()
  try {
    const end = await run({
      runId: c.runId, script: c.script, args: c.args, argsFile: null, seats: { claude: fakeSeat('claude', () => ({ output: 'ok', afterMs: 5 })) },
      seatMap: {}, cap: 5, runDir: c.runDir, cwd: c.cwd, extraDirs: [], timeoutMs: 5000, say: () => {}, guard: guard(c.data),
      strays: strays.strays,
    })
    say({ how: end.how, error: 'error' in end ? end.error : undefined })
  } catch (e) {
    say({ rejected: String(e) })
  } finally {
    strays.done()
  }
} else if (c.mode === 'orphan') {
  // A seat's process the engine ends and cannot: its grandchild keeps the pipe. It is ended once
  // the grandchild is known and the process itself has exited, so the tree is not reached.
  const stopper = new AbortController()
  let pid = 0
  let head = ''
  const exited = (): boolean => {
    try {
      process.kill(pid, 0)
      return false
    } catch {
      return true
    }
  }
  const r = await runProcess(process.execPath, [path.join(import.meta.dirname, 'orphan.mjs')], {
    cwd: import.meta.dirname, env: process.env, input: '', timeoutMs: 600_000, outFile: c.outFile, signal: stopper.signal, endWaitMs: 300,
    onStart: (p) => (pid = p),
    onStdout: (d) => {
      if (head.includes('\n')) return
      head += d
      const g = /grandchild (\d+)\n/.exec(head)
      if (!g) return
      say({ grandchild: Number(g[1]) })
      const wait = setInterval(() => {
        if (!exited()) return
        clearInterval(wait)
        stopper.abort()
      }, 20)
    },
  })
  say({ aborted: r.aborted, unended: r.unended })
} else {
  // With no taskkill to be found, ending a process must not throw or end this one.
  process.env.PATH = ''
  process.env.Path = ''
  killTree(999_999)
  await new Promise((done) => setTimeout(done, 500))
  say({ survived: true })
}
