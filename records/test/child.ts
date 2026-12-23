// A small program the writers test starts several copies of, so the records file is used by real
// processes at the same moment. Not a test itself.
//
//   child.ts add <db> <who> <count>   appends <count> entries to one list, one write each
//   child.ts hold <db> <who> <count>  says it is ready, waits for the word to start, then appends the
//                                     same way with each write held open 45 ms, as a slow disk would
//   child.ts open <db>                opens the file (making it when it is new) and prints what it finds

import { open } from '../src/db.ts'
import { add, transaction } from '../src/records.ts'

const [mode, file, who, count] = process.argv.slice(2)
if (!file) throw new Error('no file')
const db = open(file)
const HOLD_MS = 45

function line(i: number): void {
  const w = add(db, { project: 'lab', kind: 'ledger', name: 'runs', body: `${who} line ${i}`, meta: { who }, now: Date.now() })
  if (!w.ok) throw new Error(w.refused)
}

if (mode === 'add') {
  for (let i = 0; i < Number(count); i++) line(i)
} else if (mode === 'hold') {
  // All start together, or one writer could be done before the next had begun.
  await new Promise((go) => {
    process.once('message', go)
    process.send?.('ready')
  })
  for (let i = 0; i < Number(count); i++) {
    transaction(db, 10_000, () => {
      line(i)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, HOLD_MS)
    })
  }
  process.disconnect?.()
} else {
  const tables = (db.prepare("select name from sqlite_master where type in ('table', 'trigger', 'index') order by name").all() as { name: string }[]).map((r) => r.name)
  const version = (db.prepare('pragma user_version').get() as { user_version: number }).user_version
  process.stdout.write(JSON.stringify({ version, tables }))
}
db.close()
