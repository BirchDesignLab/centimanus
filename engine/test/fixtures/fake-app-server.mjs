// A stand-in for `codex app-server`: answers initialize, then account/rateLimits/read with the
// captured reply (fixtures/codex/rate-limits-read.json). With "silent" it never answers the read.
import fs from 'node:fs'
import path from 'node:path'
const reply = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'codex', 'rate-limits-read.json'), 'utf8'))
const silent = process.argv.includes('silent')
let buf = ''
process.stdin.on('data', (d) => {
  buf += d.toString('utf8')
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const m = JSON.parse(buf.slice(0, i))
    buf = buf.slice(i + 1)
    if (m.method === 'initialize') process.stdout.write(`${JSON.stringify({ id: m.id, result: { userAgent: 'fake' } })}\n`)
    else if (m.method === 'account/rateLimits/read' && !silent) process.stdout.write(`${JSON.stringify({ id: m.id, result: reply })}\n`)
  }
})
