// A checkout has one owner. A run owns the worked repo's top folder by listening on a pipe named
// from it: only one process can listen on a name at a time, and the system lets the name go when
// that process ends, however it ends. Beside the pipe the owner keeps two records. The lock file,
// under the inbox's data folder, says which run, which process, and the time of its last touch,
// rewritten every ten seconds, which is what the inbox reads. The marker, in the checkout's own
// git folder, says which run and where its lock file is: one place per checkout, whatever data
// folder a launch uses. A record that no process owns is a run that died, or one that left a seat
// that may still be running: it is not taken over. It stays until the developer clears it, and
// going again is a new run from the checkout as it is.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { JOURNAL_FILE, readJournalChecked } from './journal.ts'
import type { Line } from './journal.ts'
import { git, landing, locksDir } from './paths.ts'

export type Lock = {
  runId: string
  repo: string // the worked repo's top folder
  runDir: string
  pid: number
  startedAt: string // when the owning process started
  touchedAt: string // rewritten every TOUCH_MS while the owner lives
  beside?: string // the checkout that the same run holds along with this one (a pair's second folder)
}

// What the owner keeps in the checkout's git folder while it holds the pipe. `reason`: why it was
// left there on purpose, when the run could not give the checkout back.
export type Marker = { runId: string; pid: number; startedAt: string; repo: string; runDir: string; lockFile: string; reason?: string }

export const TOUCH_MS = 10_000
// The marker is written under the product's name. A run that died before the rename (#121) left
// its marker under the old name, so both are read, the new one first, and `clear --release`
// removes whichever it finds. Reading the old name costs one look at a file.
export const MARKER_FILE = 'centimanus-checkout.json'
export const OLD_MARKER_FILE = 'onetool-checkout.json'
// The pipe and socket names below keep the old name on purpose: they are the machine's pipe
// namespace, and a copy of the engine from before the rename must find the same pipe, or two
// engines would both think they own a checkout.

// One deadline for connecting and reading the answer. A test may shorten it.
export const pipeTiming = { answerMs: 1000 }

// A mapped drive and a network path can name the same folder. Use the disk's identity for it,
// keeping all the bits of the file ID. Where there is no ID, keep the exact case and separators
// of the resolved path. On Unix even a backslash can be part of a folder name.
function worktreeId(repo: string): string {
  const resolved = landing(repo)
  try {
    const { dev, ino } = fs.statSync(resolved, { bigint: true })
    if (ino !== 0n) return `${dev}:${ino}`
  } catch {
    // The disk could not give an ID. Use the same fallback as other landings.
  }
  return resolved
}

const keyOf = (repo: string): string => createHash('sha256').update(worktreeId(repo)).digest('hex').slice(0, 20)

export const lockFile = (data: string, repo: string): string => path.join(locksDir(data), `${keyOf(repo)}.json`)

// The marker's place: in the checkout's own git folder, so each worktree has its own, and outside
// the tree, so the tree stays clean.
export function markerFile(repo: string): string | { error: string } {
  const g = git(repo, ['rev-parse', '--absolute-git-dir'])
  if (!g.ok || !g.out) return { error: `the checkout's git folder could not be found: ${g.out || 'git said nothing'}` }
  return path.join(path.resolve(g.out), MARKER_FILE)
}

// Where a marker from before the rename would be: beside the new one.
const oldMarkerOf = (marker: string): string => path.join(path.dirname(marker), OLD_MARKER_FILE)

// On Windows a named pipe, one name for the whole machine. Elsewhere a socket under the data
// folder, or under the system's temporary folder when that path would be too long for a socket.
const pipeOf = (data: string, key: string): string => {
  if (process.platform === 'win32') return `\\\\.\\pipe\\onetool-checkout-${key}`
  const under = path.join(locksDir(data), `${key}.sock`)
  return Buffer.byteLength(under) <= 100 ? under : path.join(os.tmpdir(), `onetool-checkout-${key}.sock`)
}
export const pipeName = (data: string, repo: string): string => pipeOf(data, keyOf(repo))

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

// What a lock file holds. Missing is null; damaged is a lock nobody can vouch for, which still
// holds the checkout. A file that cannot be read is null here: `look` tells the two apart.
export function readLock(file: string): Lock | 'damaged' | null {
  const seen = look(file, parseLock)
  return seen.is === 'found' ? seen.v : seen.is === 'damaged' ? 'damaged' : null
}

function parseLock(text: string): Lock | 'damaged' {
  try {
    const v = JSON.parse(text) as Lock
    if (v !== null && typeof v === 'object' && typeof v.runId === 'string' && typeof v.pid === 'number' && typeof v.touchedAt === 'string') return v
  } catch {
    // falls through
  }
  return 'damaged'
}

function parseMarker(text: string): Marker | 'damaged' {
  try {
    const v = JSON.parse(text) as Marker
    if (v !== null && typeof v === 'object' && typeof v.runId === 'string' && typeof v.pid === 'number' && typeof v.lockFile === 'string' && typeof v.repo === 'string') return v
  } catch {
    // falls through
  }
  return 'damaged'
}

// A record, as found: not there, there and unreadable for a reason the disk gave, there and not
// what it should be, or found.
type Seen<T> = { is: 'missing' } | { is: 'failed'; error: string } | { is: 'damaged' } | { is: 'found'; v: T }
function look<T>(file: string, parse: (text: string) => T | 'damaged'): Seen<T> {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { is: 'missing' } : { is: 'failed', error: message(e) }
  }
  const v = parse(text)
  return v === 'damaged' ? { is: 'damaged' } : { is: 'found', v }
}

// Written whole beside it, then moved into place, so a reader never sees half. Only the pipe's
// holder writes it, so no other process writes it at the same time.
function writeWhole(file: string, value: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2))
    fs.renameSync(tmp, file)
  } catch (e) {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      // left for the next write to write over
    }
    throw e
  }
}

// ---------- the pipe ----------

// What the owner says when asked: its lock, as it last wrote it. `silent`: something holds the
// pipe and said nothing in time, as an owner whose loop is stalled does, or a clear at work.
// Null, from `whoHolds`: no process holds the pipe.
export type Answer = Lock | 'damaged' | 'silent'

// Asks whoever holds the pipe who it is. A refused or missing pipe is nobody; any other failure
// to connect is taken to be a holder, since a holder is never released on a guess.
function ask(pipe: string): Promise<Answer | null> {
  return new Promise((done) => {
    let text = ''
    let over = false
    let c: net.Socket | undefined
    const finish = (v: Answer | null): void => {
      if (over) return
      over = true
      clearTimeout(t)
      c?.destroy()
      done(v)
    }
    const t = setTimeout(() => finish('silent'), pipeTiming.answerMs)
    const failed = (e: NodeJS.ErrnoException) => finish(e.code === 'ENOENT' || e.code === 'ECONNREFUSED' ? null : 'silent')
    if (process.platform === 'win32') {
      // On a busy Windows pipe net.connect can keep the process alive for 30 seconds even
      // after destroy(). Try the local pipe once without waiting for a free instance.
      let fd: number
      try {
        fd = fs.openSync(pipe, 'r+')
      } catch (e) {
        return failed(e as NodeJS.ErrnoException)
      }
      try {
        c = new net.Socket({ fd, readable: true, writable: true })
      } catch {
        fs.closeSync(fd)
        return finish('silent')
      }
    } else {
      c = net.connect(pipe)
    }
    c.setEncoding('utf8')
    c.on('data', (d: string) => (text += d))
    c.once('end', () => finish(text ? parseLock(text) : 'silent'))
    c.once('error', failed)
  })
}

export const whoHolds = (data: string, repo: string): Promise<Answer | null> => ask(pipeName(data, repo))

// A pipe this process listens on. It never keeps the process alive by itself.
type Held = { server: net.Server; sockets: Set<net.Socket> }

function listenOnce(pipe: string, answer: () => string): Promise<Held | 'held' | { error: string }> {
  const sockets = new Set<net.Socket>()
  const server = net.createServer((c) => {
    sockets.add(c)
    c.unref()
    c.on('error', () => {})
    c.once('close', () => sockets.delete(c))
    c.end(answer())
  })
  return new Promise((done) => {
    server.once('error', (e: NodeJS.ErrnoException) => done(e.code === 'EADDRINUSE' ? 'held' : { error: message(e) }))
    server.listen(pipe, () => {
      server.on('error', () => {})
      server.unref()
      done({ server, sockets })
    })
  })
}

// Listens on the pipe, or says it is held. Off Windows a socket file outlives a process that
// died: it is removed only once a connect to it finds nobody listening, and tried once more.
async function listen(pipe: string, answer: () => string): Promise<Held | 'held' | { error: string }> {
  const got = await listenOnce(pipe, answer)
  if (got !== 'held' || process.platform === 'win32') return got
  if ((await ask(pipe)) !== null) return 'held'
  try {
    fs.rmSync(pipe, { force: true })
  } catch (e) {
    return { error: message(e) }
  }
  return listenOnce(pipe, answer)
}

// Stops listening and lets the name go. A connection still open would keep the name, so each is
// ended too.
const closeHeld = (h: Held): Promise<void> =>
  new Promise((done) => {
    h.server.close(() => done())
    for (const c of h.sockets) c.destroy()
  })

// ---------- a checkout's records ----------

type Rec<T> = { file: string; seen: Seen<T> }
// What a checkout has on disk: its lock file under this data folder, its marker, and the lock file
// the marker names when that is under another data folder.
// `old`: the marker under the name it had before the rename, read after the new one.
type Records = { repo: string; key: string; lock: Rec<Lock>; marker: Rec<Marker>; old: Rec<Marker>; away: Rec<Lock> | null }

function recordsAt(data: string, repo: string, marker: string): Records {
  const file = lockFile(data, repo)
  const m: Rec<Marker> = { file: marker, seen: look(marker, parseMarker) }
  const oldFile = oldMarkerOf(marker)
  const old: Rec<Marker> = { file: oldFile, seen: look(oldFile, parseMarker) }
  const named = m.seen.is === 'found' ? m.seen.v.lockFile : old.seen.is === 'found' ? old.seen.v.lockFile : null
  const away = named && landing(named) !== landing(file) ? { file: named, seen: look(named, parseLock) } : null
  return { repo, key: keyOf(repo), lock: { file, seen: look(file, parseLock) }, marker: m, old, away }
}

function recordsOf(data: string, repo: string): Records | { error: string } {
  const m = markerFile(repo)
  return typeof m === 'string' ? recordsAt(data, repo, m) : m
}

// Each record, the lock files first and the marker last: the order they are removed in, so a
// removal that fails part way leaves the marker, which still refuses a take.
// `here`: under this data folder.
const each = (r: Records): Array<{ what: string; here: boolean; file: string; seen: Seen<Lock | Marker> }> => [
  { what: 'lock', here: true, ...r.lock },
  ...(r.away ? [{ what: 'lock', here: false, ...r.away }] : []),
  { what: 'marker', here: false, ...r.marker },
  { what: 'marker', here: false, ...r.old },
]

// ---------- what is said ----------

// A live owner, in the words preflight, a refused take and `clear` share.
function ownerSays(a: Answer): string {
  if (a === 'silent') return 'a live process that did not answer in time (alive, not answering: it may be stalled). It is not taken over or released while it lives'
  if (a === 'damaged') return 'a live process whose answer cannot be read'
  return `run ${a.runId}, which is running (process ${a.pid}, last touch ${a.touchedAt})`
}

// Records that no process owns, or null when there are none.
function leftSays(r: Records): string | null {
  const byCheckout = `npm run engine -- clear --cwd "${r.repo}"`
  for (const { what, here, file, seen } of each(r)) {
    if (seen.is === 'missing') continue
    if (seen.is === 'failed') return `the checkout's ${what} could not be read: ${seen.error} (${file}). It is not taken over`
    if (seen.is === 'damaged') return `the checkout's ${what} cannot be read, and no process holds the checkout: ${file}. It is not taken over: look at it, then release it with "${byCheckout} --release"`
    const v = seen.v
    const byRun = `npm run engine -- clear ${v.runId}${here ? '' : ` --cwd "${r.repo}"`}`
    const facts = what === 'lock' ? `last touch ${(v as Lock).touchedAt}${here ? '' : `, in ${file}`}` : `its marker is ${file}${(v as Marker).reason ? `, and says: ${(v as Marker).reason}` : ''}`
    return `the checkout's lock was left by run ${v.runId}, which is not running (no process holds the checkout; ${facts}). It is not taken over: see what it left with "${byRun}", then release it with --release`
  }
  return null
}

const ownedReason = (a: Answer): string => `the checkout is owned by ${ownerSays(a)}`

// Why the checkout cannot be had, or null when it is free.
export async function heldReason(data: string, repo: string): Promise<string | null> {
  const a = await whoHolds(data, repo)
  if (a !== null) return ownedReason(a)
  const r = recordsOf(data, repo)
  return 'error' in r ? `${r.error}. It is not taken` : leftSays(r)
}

// ---------- the owner ----------

// A checkout this process owns. `lock` is what its lock file last said. `letGo` stops listening
// on its pipe and leaves its records as they are; it may be called more than once.
export type Holding = { readonly file: string; readonly marker: string; readonly pipe: string; lock: Lock; readonly letGo: () => Promise<void> }

const markOf = (h: Holding, reason?: string): Marker => {
  const { runId, pid, startedAt, repo, runDir } = h.lock
  return { runId, pid, startedAt, repo, runDir, lockFile: h.file, ...(reason ? { reason } : {}) }
}

// Takes the checkout, or says why not: another process holds its pipe, or a record that no
// process owns is there. Listening is the taking; the marker and then the lock file are written
// once it is had.
export async function take(data: string, lock: Lock): Promise<Holding | { refused: string }> {
  const file = lockFile(data, lock.repo)
  const pipe = pipeName(data, lock.repo)
  const marker = markerFile(lock.repo)
  if (typeof marker !== 'string') return { refused: marker.error }
  try {
    fs.mkdirSync(locksDir(data), { recursive: true })
  } catch (e) {
    return { refused: `the folder for the checkout's lock could not be made: ${message(e)}` }
  }
  // Asked who it is, the owner answers its lock as it last wrote it.
  let said = lock
  const got = await listen(pipe, () => JSON.stringify(said, null, 2))
  if (got === 'held') return { refused: (await heldReason(data, lock.repo)) ?? 'the checkout was taken by another run at the same moment: try again' }
  if ('error' in got) return { refused: `the checkout's pipe could not be listened on: ${got.error}` }
  let closing: Promise<void> | null = null
  const letGo = (): Promise<void> => (closing ??= closeHeld(got))
  const h: Holding = {
    file, marker, pipe, letGo,
    get lock() {
      return said
    },
    set lock(next: Lock) {
      said = next
    },
  }
  const left = leftSays(recordsAt(data, lock.repo, marker))
  if (left !== null) {
    await letGo()
    return { refused: left }
  }
  try {
    writeWhole(marker, markOf(h))
  } catch (e) {
    await letGo()
    return { refused: `the checkout's marker could not be written: ${message(e)} (${marker})` }
  }
  try {
    writeWhole(file, lock)
  } catch (e) {
    let kept = ''
    try {
      fs.rmSync(marker, { force: true })
    } catch (e2) {
      kept = `; its marker could not be removed either (${message(e2)}), so the checkout stays held until clear`
    }
    await letGo()
    return { refused: `the checkout's lock could not be written: ${message(e)}${kept}` }
  }
  return h
}

// `touched`: the lock is this owner's and now says the time given. `lost`: it is no longer this
// owner's (deleted or replaced by hand: no other run can take it while this one lives), and
// nothing was written. `failed`: the lock could not be looked at or rewritten this time, and
// still says the last touch that took.
export type Touch = 'touched' | 'lost' | 'failed'

export function touch(h: Holding, now: number): Touch {
  const seen = look(h.file, parseLock)
  if (seen.is === 'failed') return 'failed'
  if (seen.is !== 'found' || seen.v.runId !== h.lock.runId || seen.v.pid !== h.lock.pid) return 'lost'
  const next: Lock = { ...h.lock, touchedAt: new Date(now).toISOString() }
  try {
    writeWhole(h.file, next)
  } catch {
    // A reader had it open, or the disk said no. The next touch is ten seconds away.
    return 'failed'
  }
  h.lock = next
  return 'touched'
}

// What giving the checkout back did. `not held`: the lock is not there, or not that run's, and
// nothing was removed. `alive`: its owner lives, and a live owner is never released. `failed`:
// the disk said no, with what it said, and the lock is left as it was.
export type Released = { how: 'released' } | { how: 'not held'; why: string } | { how: 'alive'; says: string } | { how: 'failed'; error: string }

// Removes `file` if it is `runId`'s and that process's. The caller holds the pipe.
function removeIf(what: string, file: string, seen: Seen<Lock | Marker>, runId: string, pid: number): Released {
  if (seen.is === 'missing') return { how: 'not held', why: `its ${what} is gone` }
  if (seen.is === 'failed') return { how: 'failed', error: `its ${what} could not be read: ${seen.error}` }
  if (seen.is === 'damaged') return { how: 'not held', why: `its ${what} cannot be read, so it is not removed` }
  if (seen.v.runId !== runId) return { how: 'not held', why: `its ${what} names run ${seen.v.runId}` }
  if (seen.v.pid !== pid) return { how: 'not held', why: `its ${what} names process ${seen.v.pid}` }
  return remove(what, file)
}

function remove(what: string, file: string): Released {
  try {
    fs.rmSync(file)
    return { how: 'released' }
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { how: 'not held', why: `its ${what} is gone` } : { how: 'failed', error: `its ${what} could not be removed: ${message(e)}` }
  }
}

// A normal end: the lock file is removed, then the marker, then the pipe let go, whatever the
// removals did. A lock that could not be removed keeps its marker.
export async function release(h: Holding): Promise<Released> {
  try {
    const { runId, pid } = h.lock
    const r = removeIf('lock', h.file, look(h.file, parseLock), runId, pid)
    if (r.how === 'failed') return r
    const m = removeIf('marker', h.marker, look(h.marker, parseMarker), runId, pid)
    return m.how === 'failed' ? m : r
  } finally {
    await h.letGo()
  }
}

// The checkout is not given back: the marker is left, saying why, and the pipe let go. The lock
// file is left as it is, or as it was lost. What the disk said when the marker would not be
// written, or null.
export async function keep(h: Holding, reason: string): Promise<string | null> {
  try {
    writeWhole(h.marker, markOf(h, reason))
    return null
  } catch (e) {
    return message(e)
  } finally {
    await h.letGo()
  }
}

// ---------- finding what a run left ----------

// A run's checkout, found by its lock file under this data folder or, with `repo`, by the checkout
// itself. Null `runId`: whatever run the checkout's records name, or none that can be read. Of two that a run
// holds it is the one it works in. `alone`: no other than `repo` is looked at.
type Located = Records | { none: string } | { failed: string }

function locate(data: string, runId: string | null, repo: string | null, alone = false): Located {
  let top: string | null = null
  let beside: string | null = null
  const unread: string[] = []
  if (runId !== null && !alone) {
    let names: string[] = []
    try {
      names = fs.readdirSync(locksDir(data))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return { failed: `the folder of checkout locks could not be read: ${message(e)} (${locksDir(data)})` }
    }
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      const file = path.join(locksDir(data), name)
      const seen = look(file, parseLock)
      if (seen.is === 'failed') unread.push(`${file}: ${seen.error}`)
      if (seen.is === 'found' && seen.v.runId === runId) {
        if (seen.v.beside === undefined) {
          top = seen.v.repo
          break
        }
        beside = seen.v.repo
      }
    }
  }
  if (top === null && repo !== null) {
    const g = git(repo, ['rev-parse', '--show-toplevel'])
    if (!g.ok || !g.out) return { failed: `${repo} is not a git checkout: ${g.out}` }
    top = path.resolve(g.out)
  }
  top ??= beside
  if (top === null) {
    if (unread.length) return { failed: `a checkout's lock could not be read, so whether it is run ${runId}'s is not known: ${unread.join('; ')}` }
    return { none: `no checkout's lock names run ${runId}` }
  }
  const r = recordsOf(data, top)
  if ('error' in r) return { failed: r.error }
  const all = each(r)
  const failed = all.find((x) => x.seen.is === 'failed')
  if (failed && failed.seen.is === 'failed') return { failed: `the checkout's ${failed.what} could not be read: ${failed.seen.error} (${failed.file})` }
  const named = [...new Set(all.flatMap((x) => (x.seen.is === 'found' ? [x.seen.v.runId] : [])))]
  const other = named.find((n) => n !== runId)
  if (runId !== null && other !== undefined) return { none: `the checkout's records name run ${other}, not run ${runId}` }
  if (runId === null && named.length > 1) return { none: `the checkout's records name more than one run (${named.join(', ')}), so none is removed` }
  if (all.every((x) => x.seen.is === 'missing')) return { none: runId === null ? `no run has left records in the checkout ${top}` : `no checkout's lock names run ${runId}` }
  return r
}

// `clear --release`: gives the checkout back on the developer's word, unless a process holds its
// pipe, stalled or not. It holds the pipe itself while it does, so no run takes the checkout
// meanwhile and no other clear acts at the same time, and looks at the records again under it:
// what it removes is what is there then, a damaged record included.
export async function releaseIfGone(data: string, runId: string | null, repo: string | null = null, alone = false): Promise<Released> {
  const found = locate(data, runId, repo, alone)
  if ('failed' in found) return { how: 'failed', error: found.failed }
  if ('none' in found) return { how: 'not held', why: found.none }
  const pipe = pipeOf(data, found.key)
  const got = await listen(pipe, () => '')
  if (got === 'held') return { how: 'alive', says: ownerSays((await ask(pipe)) ?? 'silent') }
  if ('error' in got) return { how: 'failed', error: `the checkout's pipe could not be listened on: ${got.error}` }
  try {
    const now = locate(data, runId, found.repo, alone)
    if ('failed' in now) return { how: 'failed', error: now.failed }
    if ('none' in now) return { how: 'not held', why: now.none }
    for (const { what, file, seen } of each(now)) {
      if (seen.is === 'missing') continue
      const r = remove(what, file)
      if (r.how === 'failed') return r
    }
    return { how: 'released' }
  } finally {
    await closeHeld(got)
  }
}

// The run folders that records still name: every lock under this data folder, and the checkout's
// marker with the lock it points to under another data folder. A folder named here is a run's
// that holds, or held and left, a checkout: no other launch writes in it.
export function namedRunDirs(data: string, repo: string | null): Array<{ runId: string; runDir: string; what: string }> {
  const out: Array<{ runId: string; runDir: string; what: string }> = []
  const add = (v: { runId: string; runDir?: unknown }, what: string): void => {
    if (typeof v.runDir === 'string' && v.runDir) out.push({ runId: v.runId, runDir: v.runDir, what })
  }
  let names: string[] = []
  try {
    names = fs.readdirSync(locksDir(data))
  } catch {
    // No locks folder: no lock names anything.
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const seen = look(path.join(locksDir(data), name), parseLock)
    if (seen.is === 'found') add(seen.v, `lock ${path.join(locksDir(data), name)}`)
  }
  const m = repo ? markerFile(repo) : null
  if (typeof m === 'string') {
    for (const f of [m, oldMarkerOf(m)]) {
      const seen = look(f, parseMarker)
      if (seen.is !== 'found') continue
      add(seen.v, `marker ${f}`)
      const away = look(seen.v.lockFile, parseLock)
      if (away.is === 'found') add(away.v, `lock ${seen.v.lockFile}`)
    }
  }
  return out
}

export function findLock(data: string, runId: string): Lock | null {
  let names: string[]
  try {
    names = fs.readdirSync(locksDir(data))
  } catch {
    return null
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const lock = readLock(path.join(locksDir(data), name))
    if (lock && lock !== 'damaged' && lock.runId === runId) return lock
  }
  return null
}

// ---------- clear ----------

// `unended`: it has an end, but the end says the engine tried to end it and could not.
export type OpenCall = { label: string; seat: string; attempt: number; pid: number | null; session: string | null; unended: boolean }

// The calls a journal says were reserved and never ended, or ended only as given up on. With a
// process id, it was started and may still be running; without one, it may have run.
export function openCalls(lines: Line[]): OpenCall[] {
  const open = new Map<string, OpenCall>()
  const id = (l: Line) => `${String(l.key)}#${String(l.attempt ?? 1)}`
  const latest = new Map<string, string>()
  for (const l of lines) {
    if (l.type === 'agent_reserved') {
      open.set(id(l), { label: String(l.label), seat: String(l.seat), attempt: Number(l.attempt ?? 1), pid: null, session: null, unended: false })
      latest.set(String(l.key), id(l))
    } else if (l.type === 'agent_start') {
      const c = open.get(id(l))
      if (c && typeof l.pid === 'number') c.pid = l.pid
    } else if (l.type === 'agent_session') {
      const c = open.get(latest.get(String(l.key)) ?? '')
      if (c && typeof l.session === 'string') c.session = l.session
    } else if (l.type === 'agent_end') {
      const c = open.get(id(l))
      if (c && l.unended === true) c.unended = true
      else open.delete(id(l))
    }
  }
  return [...open.values()]
}

// The free steps (runtime.ts, Own) that were begun and have no end, or whose end says that a process would not go.
// `pid` and `command`: the last process one of them started. `cwd`: the folder it was at work in.
export type OpenStep = { name: string; cwd: string; pid: number | null; command: string | null; unended: boolean }
export function openSteps(lines: Line[]): OpenStep[] {
  const open = new Map<unknown, OpenStep>()
  for (const l of lines) {
    if (l.type === 'step_start') open.set(l.key, { name: String(l.name), cwd: String(l.cwd), pid: null, command: null, unended: false })
    const s = open.get(l.key)
    if (s && l.type === 'step_process') Object.assign(s, { pid: l.pid, command: l.command, cwd: l.cwd })
    if (s && l.type === 'step_end') {
      if (l.unended === true) s.unended = true
      else open.delete(l.key)
    }
  }
  return [...open.values()]
}

// What a run left. `runId`, `runDir` and `touchedAt` are null when no readable record says them.
// `reason`: why the run left its marker on purpose. `damaged`: records that cannot be read.
// `owner`: what the process holding the checkout's pipe said, or null when none holds it.
// `journal`: null when the run's journal was read and is the run's own; otherwise why it tells
// nothing (it could not be read, or another run's journal is in its folder), and then `ended` and
// `open` say nothing of what it holds. `incomplete`: null when every line of the journal was read;
// otherwise what is missing, and then `open` holds only the calls it can still identify.
export type ClearReport = {
  runId: string | null; repo: string; runDir: string | null; touchedAt: string | null; reason: string | null; damaged: string[]
  owner: Answer | null; ended: boolean; open: OpenCall[]; steps: OpenStep[]; journal: string | null; incomplete: string | null
}

// What a run left, for the developer to look at. It lists and ends nothing. Null: nothing found.
export async function clearReport(data: string, runId: string | null, repo: string | null = null, alone = false): Promise<ClearReport | { failed: string } | null> {
  const found = locate(data, runId, repo, alone)
  if ('failed' in found) return found
  if ('none' in found) return null
  const lock = [found.lock, found.away].map((x) => (x?.seen.is === 'found' ? x.seen.v : null)).find((v) => v !== null) ?? null
  const marker = [found.marker, found.old].map((x) => (x.seen.is === 'found' ? x.seen.v : null)).find((v) => v !== null) ?? null
  const runDir = lock?.runDir ?? marker?.runDir ?? null
  const id = runId ?? lock?.runId ?? marker?.runId ?? null
  let lines: Line[] = []
  let journal: string | null = runDir ? null : 'no record that can be read names its run folder'
  let incomplete: string | null = null
  try {
    if (runDir) {
      const read = readJournalChecked(fs.readFileSync(path.join(runDir, JOURNAL_FILE), 'utf8'))
      // The journal in the run's folder is the run's own only if it says so: another launch may
      // have written there since.
      const owner = read.lines.find((l) => l.type === 'run_start')?.runId
      if (id !== null && typeof owner === 'string' && owner !== id) journal = `the journal in its folder is run ${owner}'s, not run ${id}'s: another launch wrote there`
      else {
        lines = read.lines
        const gone = [read.damaged ? `${read.damaged} line(s) cannot be read` : '', read.missing ? `${read.missing} line number(s) are missing` : '', typeof owner === 'string' ? '' : 'its first line, naming the run, is not there']
        incomplete = gone.filter(Boolean).join('; ') || null
      }
    }
  } catch (e) {
    // Nothing known of the journal: the records are still reported, and so is that.
    journal = `it could not be read: ${e instanceof Error ? e.message : String(e)}`
  }
  const owner = await ask(pipeOf(data, found.key))
  return {
    runId: id, repo: found.repo, runDir, touchedAt: lock?.touchedAt ?? null, reason: marker?.reason ?? null,
    damaged: each(found).filter((x) => x.seen.is === 'damaged').map((x) => x.file),
    owner, ended: lines.some((l) => l.type === 'run_end'), open: openCalls(lines), steps: openSteps(lines), journal, incomplete,
  }
}

// What `clear` can say of the calls a run's journal left open, beside the ones it lists: that none
// is open only when the whole journal was read and is the run's own. Null when it lists some from
// a whole journal.
export function journalSays(r: ClearReport): string | null {
  if (r.journal !== null) return `its journal tells nothing (${r.journal}): nothing is known of the calls it started, so look for its seat processes yourself`
  if (r.incomplete !== null) {
    return r.open.length || r.steps.length
      ? `its journal is incomplete (${r.incomplete}): the calls listed are the ones it can identify, and it may have started others, so look for its seat processes yourself`
      : `its journal is incomplete (${r.incomplete}): it lists no call it can identify as started and never ended, but one may have been, so look for its seat processes yourself`
  }
  return r.open.length || r.steps.length ? null : 'its journal records no call that was started and never ended'
}

// What `clear` can say of the owner, in the words preflight uses.
export function liveness(r: ClearReport): string {
  const a = r.owner
  if (a === null) return `it is not running: no process holds its checkout (last touch ${r.touchedAt ?? 'not known'})`
  if (typeof a === 'object' && a.runId === r.runId) return `it is running (process ${a.pid}, last touch ${a.touchedAt})`
  if (typeof a === 'object') return `its checkout is owned by ${ownerSays(a)}`
  if (a === 'silent') return 'it is alive, not answering: a process holds its checkout and did not say who it is in time. It may be stalled. It is not released while it lives'
  return `it is alive: its checkout is owned by ${ownerSays(a)}`
}
