// The inbox reads an engine run from the run's own folder, by a loop of its own: at start, on a
// post that says "look now", and every 15 seconds for a registered run with no end yet. It reads
// the journal's new lines and journals those above the highest number already held for that run.
//
// Read only and optional. A run is known by the small file the engine wrote for it under the
// inbox's data folder; a missing or damaged file or folder is "nothing known", never an error.
// Nothing from an address is joined to a path: an id is looked up among the files listed.
//
// A run's folder lives in the repo it worked, and goes when that worktree is removed. The engine
// keeps a copy of it when the run ends, at engine-runs/<run id>/ beside the registration (the
// engine's keep.ts): once the run folder has no journal, the copy is read in its place. Its name is
// the listed registration's, so it too is never a path from an address.

import fs from 'node:fs'
import path from 'node:path'
import { ENGINE_RUN_ID, lockTouch, parseEngineLine, readRegistration, takeRun } from './engine.ts'
import type { EngineLine, Registration } from './engine.ts'
import type { Store } from './store.ts'
import { createTail } from './tail.ts'
import { STEP_BYTES } from './tail.ts'
import type { Fold } from './tail.ts'

export const ENGINE_PERIOD_MS = 15_000
// The most that is read in one turn of the event loop, across every run: this many steps of the
// tail, each at most a megabyte. What is left, of a run or of the runs not reached, is read on the
// turns right after.
export const ENGINE_STEPS = 4
// The most lines journaled in one turn, across every run. A run with more waiting is looked at again right after.
export const ENGINE_LINES = 500
// How long a lock's text is trusted before it is read again.
const TOUCH_FRESH_MS = 2000

export interface EngineRuns {
  // Reads what is new of one run. True when something was journaled. An id that is not listed,
  // or is not a run id at all, is ignored.
  look(runId: string): boolean
  // Every registered run with no end yet. True when something changed, a run going quiet included.
  tick(): boolean
  // When the run's owner last touched its lock. Null: no lock names that run.
  touch(runId: string): number | null
  // A run's registration, looked up among the files listed. Null: no such run.
  registration(runId: string): Registration | null
  // The loop on its timer. Returns a stop.
  start(): () => void
}

export interface EngineRunsOptions {
  store: Store
  // The inbox's data folder.
  dir: string
  now?: () => number
  // Called when a look journaled something, or a run was found to have gone quiet.
  onChange?: () => void
  // A run whose touch is this old is not running: the moment the page should hear of.
  goneMs?: number
}

// What has been read of a journal and not yet journaled, by line number, and the type of the
// highest-numbered line seen. Each line is parsed once, as it is read, and dropped once it is
// journaled, so a look costs what is new and not the whole run again.
interface Waiting {
  lines: Map<number, EngineLine>
  top: number
  topType: string
}
const waiting: Fold<Waiting, Waiting> = {
  start: () => ({ lines: new Map(), top: 0, topType: '' }),
  line: (s, raw) => {
    const l = parseEngineLine(raw)
    if (!l) return
    // The first of a number wins: a line is journaled once.
    if (!s.lines.has(l.seq)) s.lines.set(l.seq, l)
    if (l.seq > s.top) {
      s.top = l.seq
      s.topType = l.type
    }
  },
  result: (s) => s,
}

// A folder as the disk names it: through links and junctions, with short (8.3) names given in
// full and the case the disk keeps. One that cannot be resolved stays as it is spelled.
function realFolder(p: string): string {
  try {
    return fs.realpathSync.native(p)
  } catch {
    return path.resolve(p)
  }
}

// Two spellings of one folder. The engine spells its data folder as it was given, and the inbox
// opens the same folder by its own spelling, so strings are not compared: both are resolved, and
// on Windows, where a path has no case, the case is left out of it too.
export function sameFolder(a: string, b: string): boolean {
  const [x, y] = [realFolder(a), realFolder(b)]
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y
}

// What one turn of the loop may still read and journal, shared by every run it looks at.
interface Turn {
  bytes: number
  lines: number
}
const freshTurn = (): Turn => ({ bytes: ENGINE_STEPS * STEP_BYTES, lines: ENGINE_LINES })

export function createEngineRuns(o: EngineRunsOptions): EngineRuns {
  const now = o.now ?? (() => Date.now())
  const goneMs = o.goneMs ?? 60_000
  const runsDir = path.join(o.dir, 'engine-runs')
  const locksDir = path.join(o.dir, 'engine-locks')
  const tail = createTail()
  const known = new Map<string, Registration>()
  // Done with: its end is in, or its journal ended before what the store keeps.
  const done = new Set<string>()
  const quiet = new Map<string, boolean>()
  const touches = new Map<string, { at: number; value: number | null }>()
  // The highest line number held for each run: asked of the store once, then kept here.
  const heldAt = new Map<string, number>()
  // Runs with more to read or journal than one turn allowed.
  const more = new Set<string>()
  let again: NodeJS.Immediate | null = null

  // The registered runs, as listed. A file that is not a run's is passed over.
  const list = (): string[] => {
    let names: string[]
    try {
      names = fs.readdirSync(runsDir)
    } catch {
      return []
    }
    const ids: string[] = []
    for (const name of names) {
      const id = name.endsWith('.json') ? name.slice(0, -'.json'.length) : ''
      if (!ENGINE_RUN_ID.test(id)) continue
      if (!known.has(id)) {
        try {
          const reg = readRegistration(fs.readFileSync(path.join(runsDir, name), 'utf8'))
          if (reg && reg.runId === id) known.set(id, reg)
        } catch {
          // Nothing known of it yet.
        }
      }
      if (known.has(id)) ids.push(id)
    }
    return ids
  }

  // Where a listed run is read from now: its own folder while its journal is there, else the copy
  // the engine kept when that has one, else its own folder (nothing known, as before).
  const folderNow = (reg: Registration): string => {
    if (fs.existsSync(path.join(reg.runDir, 'journal.jsonl'))) return reg.runDir
    const kept = path.join(runsDir, reg.runId)
    return fs.existsSync(path.join(kept, 'journal.jsonl')) ? kept : reg.runDir
  }

  const read = (id: string, turn: Turn): boolean => {
    const reg = known.get(id)
    if (!reg) return false
    // The turn is spent by the runs before this one: it is taken up on the next.
    if (turn.bytes <= 0 || turn.lines <= 0) {
      more.add(id)
      return false
    }
    const file = path.join(folderNow(reg), 'journal.jsonl')
    tail.follow(file, waiting)
    let unread = false
    for (let i = 0; i < ENGINE_STEPS && turn.bytes > 0; i++) {
      const before = tail.bytes()
      unread = tail.step(file).more
      turn.bytes -= tail.bytes() - before
      if (!unread) break
    }
    const read = tail.answer(file, waiting).value
    if (!read) return false
    const held = heldAt.get(id) ?? o.store.engineSeq(id)
    const next = takeRun(read.lines, held)
    // What is already held is not kept waiting: the file was read again from its start.
    if (!next.length && read.lines.size) for (const seq of read.lines.keys()) if (seq <= held) read.lines.delete(seq)
    const batch = next.slice(0, turn.lines)
    turn.lines -= batch.length
    let changed = false
    let at = held
    if (batch.length) {
      o.store.together(() => {
        for (const line of batch) {
          if (o.store.ingestEngine(id, line, now())) changed = true
          read.lines.delete(line.seq)
          at = line.seq
        }
      })
    }
    heldAt.set(id, at)
    if (next.length > batch.length || unread) more.add(id)
    else more.delete(id)
    // Its end is in, or its last line is an end too old to keep: either way there is no more to read.
    if (o.store.get(id)?.engine?.how || (read.topType === 'run_end' && at === read.top)) done.add(id)
    return changed
  }

  const touch = (id: string): number | null => {
    const reg = known.get(id)
    if (!reg?.lock) return null
    // Only a lock in the inbox's own folder is read.
    if (!sameFolder(path.dirname(reg.lock), locksDir)) return null
    const cached = touches.get(id)
    if (cached && now() - cached.at < TOUCH_FRESH_MS) return cached.value
    let value: number | null = null
    try {
      value = lockTouch(fs.readFileSync(reg.lock, 'utf8'), id)
    } catch {
      value = null
    }
    touches.set(id, { at: now(), value })
    return value
  }

  // What one turn did not finish is taken up on the next, so nothing else waits behind a long run.
  const carryOn = (): void => {
    if (again || more.size === 0) return
    again = setImmediate(() => {
      again = null
      let changed = false
      const turn = freshTurn()
      for (const id of [...more]) if (read(id, turn)) changed = true
      if (changed) o.onChange?.()
      carryOn()
    })
    again.unref()
  }

  const look = (runId: string): boolean => {
    if (typeof runId !== 'string' || !ENGINE_RUN_ID.test(runId)) return false
    if (!known.has(runId) && !list().includes(runId)) return false
    const changed = read(runId, freshTurn())
    if (changed) o.onChange?.()
    carryOn()
    return changed
  }

  const tick = (): boolean => {
    let changed = false
    // One turn for all the runs: the first look at many runs is not many turns' work in one.
    const turn = freshTurn()
    for (const id of list()) {
      if (done.has(id)) continue
      if (read(id, turn)) changed = true
      if (done.has(id)) continue
      // A run that has stopped touching its lock: the page hears once, when it goes quiet.
      const s = o.store.get(id)
      const last = touch(id) ?? s?.lastEventAt ?? now()
      const isQuiet = now() - last >= goneMs
      if (isQuiet !== (quiet.get(id) ?? false)) changed = true
      quiet.set(id, isQuiet)
    }
    if (changed) o.onChange?.()
    carryOn()
    return changed
  }

  const registration = (runId: string): Registration | null => {
    if (typeof runId !== 'string' || !ENGINE_RUN_ID.test(runId)) return null
    if (!known.has(runId)) list()
    const reg = known.get(runId)
    return reg ? { ...reg, runDir: folderNow(reg) } : null
  }

  return {
    look,
    tick,
    touch,
    registration,
    start(): () => void {
      tick()
      const timer = setInterval(tick, ENGINE_PERIOD_MS)
      timer.unref()
      return () => clearInterval(timer)
    },
  }
}
