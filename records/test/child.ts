// A small program the writers test starts several copies of, so the records file is used by real
// processes at the same moment. Not a test itself.
//
//   child.ts add <db> <who> <count>   appends <count> entries to one list, one write each
//   child.ts open <db>                opens the file (making it when it is new) and prints what it finds

import { open } from '../src/db.ts'
import { add } from '../src/records.ts'

const [mode, file, who, count] = process.argv.slice(2)
if (!file) throw new Error('no file')
const db = open(file)

if (mode === 'add') {
  for (let i = 0; i < Number(count); i++) {
    const w = add(db, { project: 'lab', kind: 'ledger', name: 'runs', body: `${who} line ${i}`, meta: { who }, now: Date.now() })
    if (!w.ok) throw new Error(w.refused)
  }
} else {
  const tables = (db.prepare("select name from sqlite_master where type in ('table', 'trigger', 'index') order by name").all() as { name: string }[]).map((r) => r.name)
  const version = (db.prepare('pragma user_version').get() as { user_version: number }).user_version
  process.stdout.write(JSON.stringify({ version, tables }))
}
db.close()
