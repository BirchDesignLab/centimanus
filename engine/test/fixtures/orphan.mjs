// A seat's process that starts a grandchild holding its standard output, then exits. The
// grandchild breaks away, so ending this process by its tree does not reach it, and the pipe stays
// open: the engine has to give up on it. The grandchild ends itself after a while in any case.
import { spawn } from 'node:child_process'
import path from 'node:path'
const g = spawn(process.execPath, [path.join(import.meta.dirname, 'orphan-grandchild.mjs')], { stdio: ['ignore', 'inherit', 'inherit'], detached: true })
g.unref()
process.stdout.write(`grandchild ${g.pid}\n`)
setTimeout(() => process.exit(0), 100)
