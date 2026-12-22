// A small program the claim test starts several copies of: each is one hand, and all claim at the
// same moment. Not a test itself.
//
//   claimer.ts <db> <data> <n> <what>...   opens the file, says it is ready, waits for <data>/go,
//                                          claims: one thing, or the set of them

import fs from 'node:fs'
import path from 'node:path'
import { open } from '../../records/src/db.ts'
import { claim } from '../src/wire.ts'

const [file, data, n, ...things] = process.argv.slice(2)
if (!file || !data || !n || !things.length) throw new Error('claimer <db> <data> <n> <what>...')

const db = open(file)
const hand = `claude:hand${n}`
fs.mkdirSync(data, { recursive: true })
fs.writeFileSync(path.join(data, `ready-${n}`), '')
const giveUp = Date.now() + 20_000
while (!fs.existsSync(path.join(data, 'go'))) {
  if (Date.now() > giveUp) throw new Error('nobody said go')
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1)
}
const r = claim({ db, data, home: data, now: Date.now(), caller: { hand, vendor: 'claude', session: `hand${n}`, pid: process.pid, cwd: data } }, things.length === 1 ? { what: things[0] as string } : { things })
process.stdout.write(JSON.stringify({ hand, did: r.did, refused: r.did === 'refused' ? r.refused : null, holder: r.did === 'held' ? r.holder.hand : null }))
db.close()
