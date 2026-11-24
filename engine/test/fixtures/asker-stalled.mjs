// Connects to the pipe named by its one argument, says so, and then blocks its own loop, so it
// never reads what it is sent. The test kills it.

import fs from 'node:fs'
import net from 'node:net'

const c = net.connect(process.argv[2], () => {
  fs.writeSync(1, 'connected\n')
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000)
})
c.on('error', (e) => {
  fs.writeSync(1, `error ${e.code}\n`)
  process.exit(1)
})
