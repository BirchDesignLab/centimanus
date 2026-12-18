// A finished run's folder, kept in the data folder (#120). A run's folder lives in the worked repo
// (preflight.ts, runFolder), and a worktree removed after its pull request merged takes the folder
// with it. So when a run ends, the engine copies the folder's files to `<data>/engine-runs/<run id>/`,
// beside the run's registration, and every reader looks there once the run folder is gone. `clear`
// makes the same copy of a run that died, whose end never ran. The registration keeps naming the
// run folder: the copy is found by the run id, never by a path read from a file.
//
// The copy only reads the run folder and only writes under the data folder. It never follows a link
// or junction: a run folder that is one is not copied, and one inside it is left out and named. A
// file is opened and then checked to be the file that was looked at, so one swapped for a link in
// between is left out too. A copy that fails loses only itself: what it made is removed, and the
// caller says so and goes on. A per-run file of signals (a later change) is written beside it, under
// `<data>/feedback/`, from the same place a run's end is seen: runtime.ts, keepAtEnd.

import fs from 'node:fs'
import path from 'node:path'
import { JOURNAL_FILE, readJournal } from './journal.ts'
import { keptDir, runsDir } from './paths.ts'
import { CLAIM_FILE } from './preflight.ts'

// What the copy says of itself: which run, from where, when, what it kept and what it left out.
export const KEPT_FILE = 'kept.json'

// The most one file, and the whole copy, may hold. A real run folder is well under a megabyte
// (12-18-26: two kit runs, 0.8 MB together, the largest file a seat's events at 0.3 MB). The
// journal is kept whatever its size. A test may lower them.
export const keepLimits = { fileBytes: 32 * 1024 * 1024, totalBytes: 128 * 1024 * 1024 }

// How the bytes of one open file reach the copy. A test may replace it to make a copy fail.
export const keepOps = {
  copy: (fd: number, to: string): void => fs.writeFileSync(to, fs.readFileSync(fd)),
}

const RUN_ID = /^[A-Za-z0-9_-]{1,80}$/

export type Skipped = { path: string; why: string }
// `kept`: where the copy is. `not`: there is nothing of this run's to keep, and why. `failed`: the
// copy could not be made, and nothing of it is left.
export type Kept = { kept: string; files: string[]; skipped: Skipped[] } | { not: string } | { failed: string }

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const isLink = (s: fs.Stats): boolean => s.isSymbolicLink()

// The folder a run's records are read from now: its own folder while its journal is there, else the
// kept copy when that has a journal, else its own folder (which then reads as gone, as before).
export function runFolderNow(data: string, runId: string, runDir: string): string {
  if (fs.existsSync(path.join(runDir, JOURNAL_FILE))) return runDir
  if (!RUN_ID.test(runId)) return runDir
  const kept = keptDir(data, runId)
  return fs.existsSync(path.join(kept, JOURNAL_FILE)) ? kept : runDir
}

// Not records: a launch's claim, and a file half written.
const scratch = (rel: string): boolean => rel === CLAIM_FILE || rel.endsWith('.tmp')

// Copies one file into `to`, if it is a plain file within the limits. What was left out, or null.
function copyOne(from: string, to: string, rel: string, room: { left: number }, always: boolean): Skipped | null {
  const seen = fs.lstatSync(from)
  if (isLink(seen)) return { path: rel, why: 'a link or junction: not followed' }
  if (!seen.isFile()) return { path: rel, why: 'not a file' }
  if (!always && seen.size > keepLimits.fileBytes) return { path: rel, why: `${seen.size} bytes, over ${keepLimits.fileBytes}` }
  if (!always && seen.size > room.left) return { path: rel, why: `${seen.size} bytes, past what the copy may hold (${keepLimits.totalBytes})` }
  const fd = fs.openSync(from, 'r')
  try {
    const now = fs.fstatSync(fd)
    // Opened, it must still be the file looked at: one swapped for a link meanwhile is not read.
    if (!now.isFile() || now.ino !== seen.ino || now.dev !== seen.dev) return { path: rel, why: 'changed while it was copied: not followed' }
    keepOps.copy(fd, to)
    room.left -= now.size
    return null
  } finally {
    fs.closeSync(fd)
  }
}

// Every file under `dir`, relative to the run folder, folders after files, sorted, links not entered.
function copyTree(dir: string, into: string, rel: string, room: { left: number }, files: string[], skipped: Skipped[]): void {
  const names = fs.readdirSync(dir).sort()
  const later: string[] = []
  for (const name of names) {
    const r = rel ? `${rel}/${name}` : name
    if (!rel && name === JOURNAL_FILE) continue
    if (scratch(r)) continue
    const from = path.join(dir, name)
    const s = fs.lstatSync(from)
    if (isLink(s)) {
      skipped.push({ path: r, why: 'a link or junction: not followed' })
      continue
    }
    if (s.isDirectory()) {
      later.push(name)
      continue
    }
    const left = copyOne(from, path.join(into, name), r, room, false)
    if (left) skipped.push(left)
    else files.push(r)
  }
  for (const name of later) {
    const r = rel ? `${rel}/${name}` : name
    fs.mkdirSync(path.join(into, name))
    copyTree(path.join(dir, name), path.join(into, name), r, room, files, skipped)
  }
}

// Keeps a copy of a run's folder under the data folder, in place of any copy made before. Only the
// run's own folder is copied: its journal's first line names the run. Never throws.
export function keepRun(data: string, runId: string, runDir: string): Kept {
  if (!RUN_ID.test(runId)) return { not: `"${runId}" is not a run id` }
  let top: fs.Stats
  try {
    top = fs.lstatSync(runDir)
  } catch {
    return { not: `its run folder is not there: ${runDir}` }
  }
  if (isLink(top)) return { not: `its run folder is a link or junction, which is not followed: ${runDir}` }
  if (!top.isDirectory()) return { not: `its run folder is not a folder: ${runDir}` }
  let owner: unknown
  try {
    owner = readJournal(fs.readFileSync(path.join(runDir, JOURNAL_FILE), 'utf8')).find((l) => l.type === 'run_start')?.runId
  } catch {
    return { not: `its run folder holds no journal: ${runDir}` }
  }
  if (owner !== runId) return { not: typeof owner === 'string' ? `the journal in its folder is run ${owner}'s` : 'the journal in its folder names no run' }

  const kept = keptDir(data, runId)
  // Beside the copy, named so no reader takes it for a registration (those end in .json).
  const part = `${kept}.part-${process.pid}`
  const old = `${kept}.old-${process.pid}`
  try {
    fs.mkdirSync(runsDir(data), { recursive: true })
    fs.rmSync(part, { recursive: true, force: true })
    fs.mkdirSync(part)
    const files: string[] = []
    const skipped: Skipped[] = []
    const room = { left: keepLimits.totalBytes }
    // The journal first, whatever its size: it is the run's record.
    const j = copyOne(path.join(runDir, JOURNAL_FILE), path.join(part, JOURNAL_FILE), JOURNAL_FILE, room, true)
    if (j) throw new Error(`its journal could not be copied: ${j.why}`)
    files.push(JOURNAL_FILE)
    copyTree(runDir, part, '', room, files, skipped)
    fs.writeFileSync(path.join(part, KEPT_FILE), JSON.stringify({ runId, from: runDir, at: new Date().toISOString(), files, skipped }, null, 2))
    // Into place. A copy made before (a clear, then the run's own end) is moved aside first and
    // removed once the new one is there.
    let aside = false
    if (fs.existsSync(kept)) {
      fs.rmSync(old, { recursive: true, force: true })
      fs.renameSync(kept, old)
      aside = true
    }
    fs.renameSync(part, kept)
    if (aside) fs.rmSync(old, { recursive: true, force: true })
    return { kept, files, skipped }
  } catch (e) {
    try {
      fs.rmSync(part, { recursive: true, force: true })
      if (!fs.existsSync(kept) && fs.existsSync(old)) fs.renameSync(old, kept)
    } catch {
      // What is left is named .part- or .old-: no reader takes it for a run.
    }
    return { failed: message(e) }
  }
}
