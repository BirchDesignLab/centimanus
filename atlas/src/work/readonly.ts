// Reads the records file and leaves no trace: no byte of it changes and no file is made beside it.
// The records' own `open` cannot be used: it may make the schema, and it sets the journal mode.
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
//   one of the two without the other        a read-only connection would make the other: not read.
//
// An immutable read takes no lock, so a writer that comes and goes under it is looked for after: if
// the file has changed or a -wal has come, what was read is thrown away and read again. One gap is
// left: a last writer that closes between the look for its -wal and the open takes both files away,
// and the read then leaves new ones, empty of records.

import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { known, message, notKnown } from '../../../conductor/src/known.ts'
import type { Known } from '../../../conductor/src/known.ts'
import { BUSY_MS, SCHEMA_VERSION } from '../../../records/src/db.ts'

const TRIES = 3

const stamp = (file: string): string => {
  const s = fs.statSync(file, { bigint: true })
  return `${s.size} ${s.mtimeNs} ${s.ino}`
}

function once<T>(file: string, read: (db: DatabaseSync) => T): Known<T> | 'changed' {
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return notKnown(`there is no records file at ${file}`)
  const wal = fs.existsSync(`${file}-wal`)
  if (wal !== fs.existsSync(`${file}-shm`)) return notKnown(`${file} has a ${wal ? '-wal and no -shm' : '-shm and no -wal'} beside it, so it cannot be read without making the other; any records command sets that right`)
  if (fs.existsSync(`${file}-journal`)) return notKnown(`${file} has an unfinished write beside it (-journal)`)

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
  return !wal && (fs.existsSync(`${file}-wal`) || stamp(file) !== before) ? 'changed' : got
}

/** What `read` gives of the records file, or why it is not known. `read` must return plain values: the file is closed after it. */
export function readRecords<T>(file: string, read: (db: DatabaseSync) => T): Known<T> {
  let failed: string | null = null
  for (let n = 0; n < TRIES; n++) {
    try {
      const got = once(file, read)
      if (got !== 'changed') return got
      failed = 'it was written while it was read'
    } catch (e) {
      failed = message(e)
    }
  }
  return notKnown(`the records file ${file} could not be read: ${failed}`)
}
