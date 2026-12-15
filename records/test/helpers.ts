// Shared by the tests: a temp folder, a fresh records file, and a clock that only moves when told.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { after } from 'node:test'
import { open } from '../src/db.ts'

const made: string[] = []
const opened: DatabaseSync[] = []

/** A new empty folder, removed when the test file ends. */
export function tmp(label = 'records'): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `${label}-`)))
  made.push(dir)
  return dir
}

after(() => {
  // An open file cannot be removed on Windows.
  for (const db of opened) {
    try {
      db.close()
    } catch {
      // closed by the test
    }
  }
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true })
})

/** A records file in a new folder. */
export function fresh(): { db: DatabaseSync; file: string; dir: string } {
  const dir = tmp()
  const file = path.join(dir, 'records.db')
  const db = open(file)
  opened.push(db)
  return { db, file, dir }
}

/** A clock that gives a later millisecond each time it is asked. */
export function clock(start = Date.parse('2026-12-14T12:00:00Z')): () => number {
  let t = start
  return () => t++
}

export function mk(...parts: string[]): string {
  const dir = path.join(...parts)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
