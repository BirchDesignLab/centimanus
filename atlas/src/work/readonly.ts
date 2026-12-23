// Reads the records file and leaves no trace: no byte of it changes and, but for the gap below, no
// file is made beside it. The records' own `open` cannot be used: it may make the schema, and it sets
// the journal mode.
//
// What SQLite does with a WAL file, seen on Windows with Node 24.22 (12-23-26):
//
//   nobody has it open (no -wal, no -shm)   a read-only connection makes both on its first read and
//                                           leaves them there. So the file is opened as `immutable`,
//                                           which makes nothing and takes no lock.
//   a writer has it open, or was killed     both are there. A read-only connection makes nothing, sees
//                                           what is still in the -wal, and marks its place in the
//                                           -shm, which is SQLite's own. `immutable` would miss what
//                                           is in the -wal, so it is not used here.
//   a writer is just opening or closing     one of the two is there without the other for a moment. A
//                                           read-only connection would make the other, so it waits for
//                                           the moment to pass. One that stays so is not read.
//
// An immutable read takes no lock, so a writer that comes and goes under it is looked for after: if
// the file has changed or a -wal has come, what was read is thrown away and read again.
//
// When the last writer closes while this reads, it leaves its -wal and -shm behind, because it was not
// the last one there and a read-only connection cannot fold them in. Nothing is lost: the next read
// sees what is in the -wal, and the next records command folds it in and takes both away. The one gap:
// a last writer that closes between the look for its -wal and the open takes both away, and the read
// then makes a new pair with nothing in it.

import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { known, message, notKnown } from '../../../conductor/src/known.ts'
import type { Known } from '../../../conductor/src/known.ts'
import { BUSY_MS, SCHEMA_VERSION } from '../../../records/src/db.ts'

// A sleep lasts whole ticks of the clock on Windows, so ten of these are about a third of a second.
const TRIES = 10
const PAUSE_MS = 20

class Again extends Error {}

const stamp = (file: string): string => {
  const s = fs.statSync(file, { bigint: true })
  return `${s.size} ${s.mtimeNs} ${s.ino}`
}

function once<T>(file: string, read: (db: DatabaseSync) => T): Known<T> {
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return notKnown(`there is no records file at ${file}`)
  const wal = fs.existsSync(`${file}-wal`)
  if (wal !== fs.existsSync(`${file}-shm`)) throw new Again(`a ${wal ? '-wal and no -shm' : '-shm and no -wal'} stays beside it, and a read would make the other; any records command sets that right`)
  if ((fs.statSync(`${file}-journal`, { throwIfNoEntry: false })?.size ?? 0) > 0) throw new Again('an unfinished write (-journal) stays beside it; any records command sets that right')

  const before = stamp(file)
  const url = pathToFileURL(file)
  url.searchParams.set('immutable', '1')
  const db = new DatabaseSync(wal ? file : url, { readOnly: true, timeout: BUSY_MS })
  let got: Known<T>
  try {
    const version = Number((db.prepare('pragma user_version').get() as { user_version: number } | undefined)?.user_version ?? 0)
    if (version !== SCHEMA_VERSION) got = notKnown(`${file} is of version ${version}, and this reader knows ${SCHEMA_VERSION}`)
    else {
      // One transaction, so all that is read is of one moment.
      db.exec('begin')
      got = known(read(db))
      db.exec('commit')
    }
  } finally {
    db.close()
  }
  if (!wal && (fs.existsSync(`${file}-wal`) || stamp(file) !== before)) throw new Again('it was written each time it was read')
  return got
}

/** What `read` gives of the records file, or why it is not known. `read` must return plain values: the file is closed after it. */
export function readRecords<T>(file: string, read: (db: DatabaseSync) => T): Known<T> {
  let failed = ''
  for (let n = 0; n < TRIES; n++) {
    if (n > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, PAUSE_MS)
    try {
      return once(file, read)
    } catch (e) {
      failed = message(e)
      // Another failure may be a writer passing under an immutable read. Twice is enough for it.
      if (!(e instanceof Again) && n > 0) break
    }
  }
  return notKnown(`the records file ${file} could not be read: ${failed}`)
}
