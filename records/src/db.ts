// Opens the one SQLite file that holds the records, and makes it whole the first time.
//
// One file for the whole machine, one `records` table for every project beside a `projects`
// table: a table per project would make a new project a schema change, and would hide a search
// across projects. Nothing in `records` or `overs` is ever updated or deleted: the triggers
// below refuse it, so a bug in a writer cannot lose what another writer put there.
//
// Several processes open this file at once (six lanes and a manager), so the file is in WAL mode,
// waits ten seconds for a lock before it gives up, and is created inside one `begin immediate`
// that looks at the version again once it holds the lock: the process that arrives second finds
// the schema made and does nothing.

import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const SCHEMA_VERSION = 1
export const BUSY_MS = 10_000

const SCHEMA = `
create table if not exists projects (
  id integer primary key,
  name text not null unique,
  root text,
  first_at integer not null
);
create table if not exists records (
  id integer primary key,
  at integer not null,
  project_id integer not null references projects(id),
  kind text not null,
  name text not null,
  how text not null check (how in ('put', 'add', 'drop')),
  body text not null,
  sha text not null,
  meta text not null default '{}'
);
create index if not exists records_name on records (project_id, kind, name, id);
create table if not exists overs (
  record_id integer not null references records(id),
  over_id integer not null references records(id),
  primary key (record_id, over_id)
) without rowid;
create index if not exists overs_over on overs (over_id);
create virtual table if not exists records_text using fts5 (name, body, content='records', content_rowid='id');
create trigger if not exists records_to_text after insert on records begin
  insert into records_text (rowid, name, body) values (new.id, new.name, new.body);
end;
create trigger if not exists records_no_update before update on records begin
  select raise(abort, 'records are append only');
end;
create trigger if not exists records_no_delete before delete on records begin
  select raise(abort, 'records are append only');
end;
create trigger if not exists overs_no_update before update on overs begin
  select raise(abort, 'records are append only');
end;
create trigger if not exists overs_no_delete before delete on overs begin
  select raise(abort, 'records are append only');
end;
`

function versionOf(db: DatabaseSync): number {
  const row = db.prepare('pragma user_version').get() as { user_version: number } | undefined
  return row?.user_version ?? 0
}

// Waits a few milliseconds without spinning. Used only to retry the one statement SQLite does not
// retry by itself (see `inWal`).
function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

// Turning WAL on takes a lock that SQLite's busy wait does not always cover when two processes
// meet on a brand-new file, so a busy answer here is tried again for as long as the wait is.
function inWal(db: DatabaseSync): void {
  const giveUp = Date.now() + BUSY_MS
  for (;;) {
    try {
      db.exec('pragma journal_mode = wal')
      return
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      if (!/locked|busy/i.test(message) || Date.now() > giveUp) throw e
      pause(15)
    }
  }
}

export function open(file: string): DatabaseSync {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true })
  const db = new DatabaseSync(file, { timeout: BUSY_MS })
  inWal(db)
  db.exec('pragma foreign_keys = on')
  if (versionOf(db) === 0) {
    db.exec('begin immediate')
    try {
      if (versionOf(db) === 0) {
        db.exec(SCHEMA)
        db.exec(`pragma user_version = ${SCHEMA_VERSION}`)
      }
      db.exec('commit')
    } catch (e) {
      try {
        db.exec('rollback')
      } catch {
        // the transaction was already ended by the error
      }
      throw e
    }
  }
  return db
}
