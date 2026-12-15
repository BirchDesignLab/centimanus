// Hands out a scratch folder: a new, empty folder under the data folder that one run can use for
// throwaway files, so scratch stops going to the system temp folder or into a checkout, where
// another lane cannot see it and nobody can find it later.
//
// Each one is recorded as an entry in the list `scratch folders`, so a person can list them and
// see which still exist. This slice only makes folders and lists them. It DELETES NOTHING: the
// sweep finds the old folders that still exist and the command prints them, and removing one is
// left to the person who read the list.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { add, entries } from './records.ts'
import type { Meta } from './records.ts'

export const SCRATCH_KIND = 'scratch'
export const SCRATCH_NAME = 'folders'

export type ScratchFolder = { id: number; at: number; project: string; path: string; exists: boolean }

const safe = (text: string): string => text.replace(/[^A-Za-z0-9._-]/g, '_')

// YYYYMMDD-HHMMSS in UTC, so the folders sort by when they were made wherever the machine is.
function stamp(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
}

export type ScratchFor = {
  db: DatabaseSync
  dataDir: string
  project: string
  root?: string | null
  label?: string
  meta?: Meta
  now: number
  rand?: () => string
}

/** Makes the folder, records it, and returns its absolute path. */
export function scratchFor(a: ScratchFor): string {
  const rand = a.rand ?? (() => crypto.randomBytes(3).toString('hex'))
  const label = a.label ? `-${safe(a.label).slice(0, 40)}` : ''
  const parent = path.resolve(a.dataDir, 'scratch', safe(a.project).replace(/^\.*$/, '_'))
  const folder = path.join(parent, `${stamp(a.now)}-${rand()}${label}`)
  // Not recursive on the last step: two runs that drew the same name must not share a folder.
  fs.mkdirSync(parent, { recursive: true })
  fs.mkdirSync(folder)
  const w = add(a.db, { project: a.project, root: a.root, kind: SCRATCH_KIND, name: SCRATCH_NAME, body: folder, meta: a.meta, now: a.now })
  if (!w.ok) throw new Error(`the scratch folder could not be recorded: ${w.refused}`)
  return folder
}

/** Every scratch folder recorded, oldest first, with whether it is still there. */
export function scratchList(a: { db: DatabaseSync; project?: string }): ScratchFolder[] {
  return entries(a.db, { ...(a.project === undefined ? {} : { project: a.project }), kind: SCRATCH_KIND, name: SCRATCH_NAME }).map((r) => ({ id: r.id, at: r.at, project: r.project, path: r.body, exists: fs.existsSync(r.body) }))
}

/** The folders older than `olderThanMs` that still exist. Removes nothing. */
export function scratchSweep(a: { db: DatabaseSync; olderThanMs: number; now: number; project?: string }): ScratchFolder[] {
  return scratchList(a).filter((f) => f.exists && a.now - f.at > a.olderThanMs)
}
