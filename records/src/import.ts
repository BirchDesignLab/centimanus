// Reads a folder of loose files into the records, so what already lives in a checkout (plans,
// notes) moves into the one file. It only reads the folder it is given: it never writes, moves or
// deletes a file there, and with `dry` it writes nothing to the records either.
//
// Each file becomes a versioned record named by its path inside the folder, extension off. Run
// again, a file that did not change writes nothing and a file that did becomes one new version
// over the version this run read. A record that is split, dropped or a list is not touched: what
// to do with it is for a person, so it is reported.

import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import crypto from 'node:crypto'
import { MAX_BODY_BYTES, checkKind, cleanName, get, put } from './records.ts'
import type { Meta } from './records.ts'

export type ImportArgs = {
  db: DatabaseSync
  folder: string
  project: string
  root?: string | null
  kind: string
  exts?: string[]
  dry?: boolean
  meta?: Meta
  now: number
  /** For tests: runs just before each write, after the current version was read. */
  beforeWrite?: (name: string) => void
}

export type ImportResult = {
  files: number
  added: number
  changed: number
  same: number
  skipped: { name: string; reason: string }[]
  /** Names whose write landed beside another writer's version, so the record is now split. */
  split: string[]
}

const SKIP_DIRS = new Set(['node_modules', '.git'])

// Every file under a folder, in a stable order, leaving out node_modules and dot-folders. A link
// is not followed: it is neither a file nor a folder to this walk.
function walk(dir: string, out: string[] = []): string[] {
  let found: fs.Dirent[]
  try {
    found = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  found.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  for (const e of found) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(path.join(dir, e.name), out)
    } else if (e.isFile()) out.push(path.join(dir, e.name))
  }
  return out
}

/** The text of a file, or why it is not text this package keeps. */
function readText(file: string): { text: string; mtime: number } | { reason: string } {
  let stat: fs.Stats
  try {
    stat = fs.statSync(file)
  } catch {
    return { reason: 'cannot be read' }
  }
  if (stat.size > MAX_BODY_BYTES) return { reason: 'larger than 5 MB' }
  let bytes: Buffer
  try {
    bytes = fs.readFileSync(file)
  } catch {
    return { reason: 'cannot be read' }
  }
  if (bytes.includes(0)) return { reason: 'binary (it holds a NUL byte)' }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), mtime: Math.floor(stat.mtimeMs) }
  } catch {
    return { reason: 'not UTF-8' }
  }
}

export function importFolder(a: ImportArgs): ImportResult {
  const exts = (a.exts ?? ['.md', '.txt']).map((e) => e.toLowerCase())
  const folder = path.resolve(a.folder)
  const result: ImportResult = { files: 0, added: 0, changed: 0, same: 0, skipped: [], split: [] }
  const badKind = checkKind(a.kind)
  if (badKind) throw new Error(badKind)

  for (const file of walk(folder)) {
    const ext = path.extname(file)
    if (!exts.includes(ext.toLowerCase())) continue
    const rel = path.relative(folder, file).split(path.sep).join('/')
    const named = cleanName(rel.slice(0, rel.length - ext.length))
    const label = rel.slice(0, rel.length - ext.length)
    if (!named.ok) {
      result.skipped.push({ name: label, reason: named.refused })
      continue
    }
    const name = named.name
    const read = readText(file)
    if ('reason' in read) {
      result.skipped.push({ name, reason: read.reason })
      continue
    }
    result.files += 1
    const meta: Meta = { ...a.meta, source: file, mtime: read.mtime, import: true }
    const sha = crypto.createHash('sha256').update(read.text).digest('hex')

    const have = get(a.db, { project: a.project, kind: a.kind, name })
    if (have?.form === 'list') {
      result.skipped.push({ name, reason: 'is a list, not a versioned record' })
      continue
    }
    if (have && have.heads.length > 1) {
      result.skipped.push({ name, reason: `is split: current versions ${have.heads.map((h) => h.id).sort((x, y) => x - y).join(', ')}` })
      continue
    }
    const head = have?.heads[0]
    if (head?.how === 'drop') {
      result.skipped.push({ name, reason: `was dropped at ${head.id}` })
      continue
    }
    if (head && head.sha === sha) {
      result.same += 1
      continue
    }
    if (a.dry) {
      if (head) result.changed += 1
      else result.added += 1
      continue
    }
    a.beforeWrite?.(name)
    const w = put(a.db, { project: a.project, root: a.root, kind: a.kind, name, body: read.text, ...(head ? { over: [head.id] } : {}), meta, now: a.now })
    if (!w.ok) result.skipped.push({ name, reason: w.refused })
    else if (w.unchanged) result.same += 1
    else if (head) result.changed += 1
    else result.added += 1
    if (w.ok && w.split) result.split.push(name)
    if (w.ok && w.split) result.skipped.push({ name, reason: `landed, and is now split: current versions ${w.split.join(', ')}` })
  }
  return result
}
