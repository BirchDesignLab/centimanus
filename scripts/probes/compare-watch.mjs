// A passive watch of one folder that several agents are editing, to learn what real shared-folder
// work looks like.
//
//   node --disable-warning=ExperimentalWarning scripts/probes/compare-watch.mjs --root <dir> --out <dir>
//     [--for <minutes, default 240>] [--exclude <name>]...
//     [--capture [--every <seconds, default 120>] [--quiet <seconds, default 5>] [--min-gap <seconds, default 15>]]
//
// Metadata only unless --capture is given: it hears the system's file notifications, lists folders
// and stats files (size and modified time), and never opens a file of the watched folder. No store
// is made and nothing is captured. It asks git which folders are ignored. --capture adds captures
// of the content through compare, into a private store under <out>/data: copies of the files,
// untracked ones included, which stay until someone deletes them. What --exclude and the built-in
// names leave out of the events they leave out of every capture too, at any depth, and so do the
// repository's ignore rules. None of these keeps out a file the repository tracks: that is captured.
// If a save was seen since the last capture, one more is taken when the watch ends.
//
// It never reads a session's transcript or rollout, installs or calls a hook, changes the project,
// runs a check or a recipe, or opens a network connection. It pays for nothing and starts no vendor.
//
// The watched folder is only read. --out is a new folder outside it and its git folders, and gets
// events.jsonl (one line per notification), watch.jsonl (one line per capture, and what went wrong)
// and summary.json. None of them, and no line of output, holds a path or a line of a file: a file
// is an id made with a salt of this watch alone. The numbers may be fractions. Make the file
// <out>/stop, or press Ctrl-C, to end it early.

import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { now, pin } from '../../compare/src/compare.ts'
import { openStore } from '../../compare/src/git.ts'
import { units } from '../../compare/src/units.ts'
import { gitFolders, inside, realPath, worktreeKey } from '../../compare/src/where.ts'

const CAP_MS = 15 * 60_000
const SLOW_MS = 10_000
const STEP_MS = 100
const STOP_MS = 1000
const SAY_MS = 60_000
const IGNORE_MS = 10 * 60_000
const RESTART_MS = 1000
const COALESCE_MS = 50
const BURST_GAP_MS = 2000
const BIN_MS = 5 * 60_000
const INTERVALS = [5, 15, 30, 60, 120]
const LEFT_SHOWN = 10
const SIGNALS = ['SIGINT', 'SIGBREAK', 'SIGTERM', 'SIGHUP']
// Anything with a part of this name is left out of the events and the captures, at any depth.
const EXCLUDED = ['node_modules', 'dist', 'build', '.next', 'coverage', '.turbo', 'out']
const CANNOT = [
  'It cannot say who made a save.',
  'It cannot say whether a capture caught a half-made change.',
  'It cannot say that every event was delivered.',
  'It cannot see a rewrite that leaves the size and the modified time as they were.',
]

class Refused extends Error {}

const fold = (file) => (process.platform === 'win32' ? file.toLowerCase() : file)

/** The name a file goes by in everything kept: made of its path from the root, with forward slashes. */
export const fileId = (salt, file) => crypto.createHmac('sha256', salt).update(fold(file)).digest('hex').slice(0, 10)

/** The smallest time between captures after one that took `ms`: doubled when it was slow, up to the cap. */
export function slower(ms, gapMs) {
  if (ms <= SLOW_MS && ms <= gapMs / 4) return gapMs
  // A time already over the cap, asked for by hand, stays as it is.
  return Math.max(gapMs, Math.min(gapMs * 2, CAP_MS))
}

const KNOWN = [
  [/^files still changing/, 'files still changing'],
  [/another compare command is at work|cannot take the lock/, 'a lock is held'],
  [/differ only by letter case|is a file in one of these/, 'two paths cannot both be on this disk'],
  [/is not the top of a git worktree/, 'the folder is not a git worktree'],
  [/holds files, but none of them/, 'every file would be left out'],
  [/the store spells/, 'the store spells a path other than the folder does'],
  [/changed ranges|showed no change|cannot give the content|gave only part/, 'the store gave an answer that cannot be trusted'],
]

/** Why something failed, as one of a fixed set of words: an error's own may hold a path or a line of a file. */
export function reason(e) {
  const message = String(e?.message ?? e)
  const git = /^git ([a-z][a-z-]*) failed/.exec(message)
  if (git) {
    const code = /spawnSync git (E[A-Z]+)/.exec(message)?.[1]
    return `git ${git[1]} failed${code ? ` (${code})` : ''}`
  }
  const known = KNOWN.find(([words]) => words.test(message))
  if (known) return known[1]
  if (e instanceof SyntaxError) return 'a JSON file in the data folder cannot be read'
  if (typeof e?.code === 'string' && /^E[A-Z0-9]+$/.test(e.code)) return `the system said ${e.code}`
  return 'an error that is not one of the known ones'
}

const sorted = (numbers) => [...numbers].sort((a, b) => a - b)
const median = (list) => {
  if (!list.length) return 0
  const s = sorted(list)
  const half = s.length >> 1
  return s.length % 2 ? s[half] : (s[half - 1] + s[half]) / 2
}
// The nearest rank.
const percentile = (list, share) => (list.length ? sorted(list)[Math.ceil(share * list.length) - 1] : 0)
const largest = (list) => list.reduce((most, n) => Math.max(most, n), 0)
const seconds = (ms) => Math.round(ms / 100) / 10

/**
 * What the saves alone say, from `from` to `to` (ms): bursts, the quiet between them, and how many
 * saves a capture at each interval would fold into another. A save is { at, id }.
 */
export function measure(saves, from, to) {
  const list = [...saves].sort((a, b) => a.at - b.at)
  const bursts = []
  for (const save of list) {
    const burst = bursts.at(-1)
    if (burst && save.at - burst.last < BURST_GAP_MS) {
      burst.last = save.at
      burst.saves++
      burst.ids.add(save.id)
    } else bursts.push({ first: save.at, last: save.at, saves: 1, ids: new Set([save.id]) })
  }
  const inBursts = new Map()
  for (const burst of bursts) for (const id of burst.ids) inBursts.set(id, (inBursts.get(id) ?? 0) + 1)
  const sizes = bursts.map((b) => b.saves)
  const lengths = bursts.map((b) => b.last - b.first)
  const gaps = bursts.slice(1).map((b, i) => b.first - bursts[i].last)

  const bins = Array.from({ length: Math.max(1, Math.ceil((to - from) / BIN_MS)) }, () => 0)
  for (const save of list) bins[Math.min(bins.length - 1, Math.max(0, Math.floor((save.at - from) / BIN_MS)))]++

  return {
    filesSaved: inBursts.size,
    // The last bin is over its own length, which may be short of five minutes.
    savesPerMinute: bins.map((n, i) => {
      const length = Math.min(BIN_MS, to - from - i * BIN_MS)
      return { fromMinute: (i * BIN_MS) / 60_000, saves: n, perMinute: length > 0 ? Math.round((n / (length / 60_000)) * 100) / 100 : 0 }
    }),
    bursts: { count: bursts.length, medianSaves: median(sizes), largestSaves: largest(sizes), medianSeconds: seconds(median(lengths)), longestSeconds: seconds(largest(lengths)) },
    quietPeriods: { count: gaps.length, medianSeconds: seconds(median(gaps)), p90Seconds: seconds(percentile(gaps, 0.9)), longestSeconds: seconds(largest(gaps)) },
    filesSavedInMoreThanOneBurst: [...inBursts.values()].filter((n) => n > 1).length,
    sampling: INTERVALS.map((interval) => {
      const pairs = new Set(list.map((s) => `${s.id} ${Math.floor((s.at - from) / (interval * 1000))}`)).size
      return { seconds: interval, saves: list.length, pairs, foldedShare: list.length ? Math.round(((list.length - pairs) / list.length) * 1000) / 1000 : 0 }
    }),
  }
}

// Refused before anything is made: a watch writes nothing in the folder it watches.
function places(root, out) {
  const folder = realPath(root)
  const git = gitFolders(folder)
  if (!git) throw new Refused(`${root} is not the top of a git worktree (it has no .git)`)
  const kept = realPath(out)
  const watched = [folder, realPath(git.own), realPath(git.common)]
  // Each thing written, since any one of them may be a link.
  for (const name of ['', 'data', 'events.jsonl', 'watch.jsonl', 'summary.json']) {
    const at = realPath(path.join(kept, name))
    if (watched.some((w) => inside(w, at))) throw new Refused(`--out ${out} is inside the watched folder or its git folders: give a folder outside them`)
  }
  for (const name of ['events.jsonl', 'watch.jsonl', 'stop']) {
    if (fs.existsSync(path.join(kept, name))) throw new Refused(`${path.join(kept, name)} is there already: give --out a new folder`)
  }
  return { root: folder, out: kept }
}

const pathsOf = (found) => [...new Set(found.flatMap((u) => u.files.map((f) => f.path)))]

// The counts of a list of units. A unit's hint is a line of a file and is never taken. A moved file
// is one unit and counts for both its paths.
function counted(found, id) {
  const perFile = new Map()
  const kinds = new Map()
  for (const u of found) {
    kinds.set(u.kind, (kinds.get(u.kind) ?? 0) + 1)
    for (const file of pathsOf([u])) perFile.set(id(file), (perFile.get(id(file)) ?? 0) + 1)
  }
  return { files: [...perFile.keys()].sort(), units: found.length, perFile: Object.fromEntries(perFile), kinds: Object.fromEntries(kinds) }
}

/**
 * Captures of one folder, one at each `look`: the first pins, each later one says what changed since
 * the one before and since the pin. `between` is compare's hook between its two scans, for tests.
 * `paths` in what comes back is for the caller's own use and is never written.
 */
export function makeLooker({ root, data, salt, between, recipe }) {
  const where = { root, data, between, recipe, say: (line) => process.stderr.write(`compare-watch: ${line}\n`) }
  const id = (file) => fileId(salt, file)
  // The tree of the last look that had one.
  let last = null

  function look() {
    const started = performance.now()
    const start = last === null
    const seen = {}
    let tree = null
    try {
      // The first look pins, and so does each one after it until a pin has worked.
      const taken = start ? pin(where) : now(where)
      tree = start ? taken.start.tree : taken.finish.tree
      const since = start ? [] : taken.units
      seen.tree = tree.slice(0, 12)
      seen.changed = !start && tree !== last
      const found = seen.changed ? units(openStore(path.join(data, 'compare', worktreeKey(root))), last, tree) : []
      Object.assign(seen, counted(found, id))
      seen.paths = pathsOf(found)
      seen.sincePin = { files: pathsOf(since).length, units: since.length }
      seen.left = { count: taken.left.length, first: taken.left.slice(0, LEFT_SHOWN).map((l) => ({ id: id(l.path), why: l.why })) }
    } catch (e) {
      seen.failed = reason(e)
    }
    if (tree !== null) last = tree
    seen.ms = Math.round(performance.now() - started)
    return seen
  }

  return { look }
}

// Compare waits on git, so it runs in a thread of its own: a notification that nobody is there to
// take is soon lost.
function inWorker(ask) {
  let worker = null
  return {
    look() {
      worker ??= new Worker(new URL(import.meta.url), { workerData: { compareWatch: ask } })
      const w = worker
      return new Promise((resolve) => {
        const done = (seen) => {
          w.off('message', done)
          w.off('error', ended)
          w.off('exit', ended)
          resolve(seen)
        }
        const ended = () => {
          worker = null
          done({ failed: 'the capture thread ended', ms: 0 })
        }
        w.once('message', done)
        w.once('error', ended)
        w.once('exit', ended)
        w.postMessage('look')
      })
    },
    close: async () => void (await worker?.terminate()),
  }
}

// Compare takes what to leave out from a recipe, as ignore patterns: each name is written so that
// git reads it as that name and nothing else. It asks for a check, which the probe never runs.
function leftOutRecipe(names) {
  const exclude = names.filter(Boolean).map((name) => name.replace(/[\\*?[\]!# ]/g, '\\$&'))
  return `${JSON.stringify({ capture: { exclude }, check: ['never-run'] })}\n`
}

// What a caller's environment may still say to git, as in compare.
const GIT_KEPT = new Set(['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM', 'GIT_EXEC_PATH'])

// The folders the repository ignores. It only reads, and git is never started from inside the
// watched folder: on Windows a bare program name is looked for in the working folder first.
function ignoredFolders(root, cwd) {
  const env = {}
  for (const [name, value] of Object.entries(process.env)) if (!name.toUpperCase().startsWith('GIT_') || GIT_KEPT.has(name.toUpperCase())) env[name] = value
  Object.assign(env, { GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C' })
  const args = ['-C', root, '-c', 'core.fsmonitor=false', 'ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory']
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, env, windowsHide: true, timeout: 120_000, maxBuffer: 256 * 1024 * 1024 }, (error, out) => {
      if (error) reject(error)
      else resolve(new Set(out.split('\0').filter((e) => e.endsWith('/')).map((e) => fold(e.slice(0, -1)))))
    })
  })
}

/**
 * Watches until the stop file, the time limit or a signal, and gives back the summary. `say` is
 * given each line of output. `looker` and `watchWith` stand in for the captures and for `fs.watch`
 * in tests, and `sayMs` and `ignoreMs` are how often a metadata watch says where it stands and how
 * often git is asked for the ignored folders again.
 */
export async function watch({ root: asked, out: given, forMs, capture = false, everyMs = 120_000, quietMs = 5000, minGapMs = 15_000, exclude = [], say = () => {}, looker = inWorker, watchWith = fs.watch, sayMs = SAY_MS, ignoreMs = IGNORE_MS }) {
  let why = null
  const signalled = (signal) => void (why ??= signal === 'SIGINT' ? 'Ctrl-C' : signal)
  const { root, out } = places(asked, given)
  for (const s of SIGNALS) process.on(s, signalled)
  let watcher = null
  let engine = null
  let flushTimer = null
  try {
    fs.mkdirSync(out, { recursive: true })
    const salt = crypto.randomBytes(32)
    // Compare's data folder is the watch's own, whatever CENTIMANUS_DATA says. The salt stays with
    // the store, which holds the names anyway; without captures it is never written.
    const data = path.join(out, 'data')
    if (capture) {
      fs.mkdirSync(data, { recursive: true })
      fs.writeFileSync(path.join(data, 'salt'), salt.toString('hex'))
      const recipe = path.join(data, 'recipe.json')
      fs.writeFileSync(recipe, leftOutRecipe([...EXCLUDED, ...exclude]))
      engine = looker({ root, data, salt, recipe })
    }
    const id = (file) => fileId(salt, file)

    const append = (name, lines) => {
      if (!lines.length) return
      try {
        fs.appendFileSync(path.join(out, name), lines.map((l) => `${JSON.stringify(l)}\n`).join(''))
      } catch (e) {
        process.stderr.write(`compare-watch: cannot write ${name}: ${e.code ?? 'unknown error'}\n`)
      }
    }
    const note = (line) => append('watch.jsonl', [line])
    const time = (ms) => new Date(ms).toISOString()
    const clock = (ms) => `${time(ms).slice(11, 19)}Z`

    const count = { logged: 0, same: 0, gone: 0, transient: 0, unreadable: 0, withoutName: 0, leftOut: { git: 0, ignored: 0, excluded: 0 } }
    const watcherCount = { errors: 0, restarts: 0 }
    const ignoreList = { reads: 0, failed: 0 }
    const saves = []
    const savedBytes = []
    let lastSaveAt = 0

    // What is left out of the events.
    let ignored = new Set()
    const excluded = new Set([...EXCLUDED, ...exclude].map(fold))
    const leftOut = (file) => {
      const parts = fold(file).split('/')
      if (parts.includes('.git')) return 'git'
      if (parts.some((p) => excluded.has(p))) return 'excluded'
      return parts.some((_, i) => ignored.has(parts.slice(0, i + 1).join('/'))) ? 'ignored' : null
    }
    const readIgnored = async () => {
      try {
        ignored = await ignoredFolders(root, out)
        ignoreList.reads++
      } catch {
        ignoreList.failed++
        note({ at: time(Date.now()), ignoreList: 'git could not list the ignored folders' })
      }
    }

    // The size and time last seen for each id; null when it was seen to be gone.
    const records = new Map()
    const walk = (folder) => {
      let entries = []
      try {
        entries = fs.readdirSync(path.join(root, folder), { withFileTypes: true })
      } catch {
        // not to be listed: its files are new when they are first heard of
      }
      for (const entry of entries) {
        const file = folder ? `${folder}/${entry.name}` : entry.name
        if (leftOut(file)) continue
        if (entry.isDirectory()) walk(file)
        else if (entry.isFile()) {
          try {
            const { size, mtimeMs } = fs.lstatSync(path.join(root, file))
            records.set(id(file), { size, mtimeMs })
          } catch {
            // gone already
          }
        }
      }
    }

    // One line of events.jsonl, from one look at the file.
    const heardOf = (file, at, kind) => {
      const line = { at, kind, id: id(file), ext: path.posix.extname(file).toLowerCase() }
      const had = records.get(line.id)
      let stat = null
      try {
        stat = fs.lstatSync(path.join(root, file))
      } catch (e) {
        if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') {
          count.unreadable++
          return Object.assign(line, { unreadable: e.code, same: true })
        }
      }
      if (stat === null) {
        line.gone = true
        count.gone++
        // Never seen as a file: made and gone again before it could be looked at, as the scratch
        // file of a save is. No save of its own.
        if (had === undefined) count.transient++
        if (!had) line.same = true
        records.set(line.id, null)
      } else if (stat.isDirectory()) {
        Object.assign(line, { dir: true, same: true })
      } else {
        Object.assign(line, { size: stat.size, mtimeMs: stat.mtimeMs })
        if (had && had.size === stat.size && had.mtimeMs === stat.mtimeMs) line.same = true
        records.set(line.id, { size: stat.size, mtimeMs: stat.mtimeMs })
      }
      if (!line.same) {
        saves.push({ at, id: line.id })
        lastSaveAt = at
        if (stat) savedBytes.push(stat.size)
      }
      return line
    }

    // Repeats of one path inside 50 ms are one event. Oldest first, so the first young one ends it.
    const pending = new Map()
    const flush = (all = false) => {
      clearTimeout(flushTimer)
      flushTimer = null
      const lines = []
      const at = Date.now()
      for (const [file, event] of pending) {
        if (!all && at - event.at < COALESCE_MS) break
        pending.delete(file)
        lines.push(heardOf(file, event.at, event.kind))
      }
      count.logged += lines.length
      count.same += lines.filter((l) => l.same).length
      append('events.jsonl', lines)
      if (pending.size) flushTimer = setTimeout(() => flush(), Math.max(1, COALESCE_MS - (at - pending.values().next().value.at)))
    }
    const heard = (kind, name) => {
      // No name: the system had more to say than there was room for.
      if (name === null || name === undefined) {
        count.withoutName++
        count.logged++
        append('events.jsonl', [{ at: Date.now(), kind, unnamed: true }])
        return
      }
      const file = String(name).split(path.sep).join('/')
      const left = leftOut(file)
      if (left) {
        count.leftOut[left]++
        return
      }
      const event = pending.get(file)
      if (event) {
        if (kind === 'rename') event.kind = kind
        return
      }
      pending.set(file, { at: Date.now(), kind })
      flushTimer ??= setTimeout(() => flush(), COALESCE_MS)
    }

    let restartAt = null
    const startWatcher = () => {
      const started = watchWith(root, { recursive: true }, heard)
      watcher = started
      started.on('error', (e) => {
        // A watcher already given up may still complain.
        if (watcher !== started) return
        watcherCount.errors++
        note({ at: time(Date.now()), watcher: reason(e) })
        started.close()
        watcher = null
        restartAt = Date.now() + RESTART_MS
      })
    }

    // Captures.
    let every = everyMs
    let gap = minGapMs
    let busy = null
    let lastStart = 0
    // Why the newest capture failed, if it did.
    let lastFailed
    let timerDue = 0
    let savesAtStart = 0
    // The saves seen when the last capture that worked began.
    let savesAtLast = 0
    let looks = 0
    let changed = 0
    let unseen = 0
    let skipped = 0
    let mostUnits = 0
    let allUnits = 0
    const allKinds = new Map()
    let sincePin = { files: 0, units: 0 }
    let quietSince = null
    let quietLooks = 0
    const longestNoChange = { looks: 0, seconds: 0 }
    const times = []
    const reasons = { start: 0, quiet: 0, timer: 0, stop: 0 }
    const failures = new Map()
    const changedFiles = new Map()

    const taken = (because, at, mark, { paths, ms, ...seen }) => {
      flush(true)
      const line = { at: time(at), look: looks++, why: because, ms, ...seen }
      reasons[because]++
      times.push(ms)
      if (seen.tree !== undefined) {
        // Changed, and no save was heard of since the last capture began: events were lost.
        if (seen.changed && saves.length === savesAtLast && (paths ?? []).some((p) => !leftOut(p))) {
          line.unseen = true
          unseen++
        }
        savesAtLast = mark
        if (seen.changed || quietSince === null) {
          quietSince = at
          quietLooks = 0
        } else {
          quietLooks++
          longestNoChange.looks = Math.max(longestNoChange.looks, quietLooks)
          longestNoChange.seconds = Math.max(longestNoChange.seconds, Math.round((at - quietSince) / 1000))
        }
      }
      if (seen.changed) changed++
      if (seen.failed !== undefined) failures.set(seen.failed, (failures.get(seen.failed) ?? 0) + 1)
      mostUnits = Math.max(mostUnits, seen.units ?? 0)
      allUnits += seen.units ?? 0
      for (const [kind, n] of Object.entries(seen.kinds ?? {})) allKinds.set(kind, (allKinds.get(kind) ?? 0) + n)
      sincePin = seen.sincePin ?? sincePin
      for (const file of seen.files ?? []) changedFiles.set(file, (changedFiles.get(file) ?? 0) + 1)
      const next = slower(ms, gap)
      if (next !== gap) {
        gap = next
        every = Math.max(every, gap)
        line.slower = { minGapSeconds: gap / 1000, everySeconds: every / 1000, because: `the capture took ${ms} ms` }
      }
      note(line)
      lastFailed = seen.failed
      const what = seen.failed !== undefined ? `failed: ${seen.failed}` : because === 'start' ? 'pinned' : `${seen.changed ? 'changed' : 'same'} files=${seen.files.length} units=${seen.units}`
      say(`${clock(at)} ${because} ${what} ms=${ms}${line.slower ? ` min-gap=${line.slower.minGapSeconds}s` : ''}`)
    }

    const take = (because) => {
      const at = Date.now()
      const mark = saves.length
      lastStart = at
      timerDue = at + every
      savesAtStart = mark
      busy = Promise.resolve()
        .then(() => engine.look())
        .catch((e) => ({ failed: reason(e), ms: Date.now() - at }))
        .then((seen) => taken(because, at, mark, seen))
        .catch((e) => void process.stderr.write(`compare-watch: a capture could not be counted: ${reason(e)}\n`))
        .finally(() => void (busy = null))
    }

    await readIgnored()
    walk('')
    startWatcher()
    const from = Date.now()
    const end = from + forMs
    const stop = path.join(out, 'stop')
    let stopAt = 0
    let sayAt = from + sayMs
    let ignoreAt = from + ignoreMs
    say(`${clock(from)} watching, ${capture ? 'with captures' : 'metadata only'}`)
    if (capture) take('start')

    for (;;) {
      const t = Date.now()
      if (why === null && t >= stopAt) {
        stopAt = t + STOP_MS
        if (fs.existsSync(stop)) why = 'stop file'
      }
      if (why === null && t >= end) why = 'time limit'
      if (why !== null) break
      if (restartAt !== null && t >= restartAt) {
        restartAt = null
        try {
          startWatcher()
          watcherCount.restarts++
        } catch (e) {
          watcherCount.errors++
          note({ at: time(t), watcher: reason(e) })
          restartAt = t + RESTART_MS
        }
      }
      if (t >= ignoreAt) {
        ignoreAt = t + ignoreMs
        void readIgnored()
      }
      if (capture) {
        // The timer came due while a capture was still running: passed over, never made up.
        if (busy && t >= timerDue) {
          skipped++
          note({ at: time(timerDue), skipped: 'the last capture was still running' })
          timerDue += every
        }
        if (!busy && t >= lastStart + gap) {
          if (saves.length > savesAtStart && t - lastSaveAt >= quietMs) take('quiet')
          else if (t >= timerDue) take('timer')
        }
      } else if (t >= sayAt) {
        sayAt += sayMs
        say(`${clock(t)} events=${count.logged} saves=${saves.length} files=${new Set(saves.map((s) => s.id)).size}`)
      }
      await sleep(Math.max(1, Math.min(STEP_MS, end - t)))
    }

    // A save made just before the stop may still be on its way here.
    await sleep(STEP_MS)
    watcher?.close()
    watcher = null
    flush(true)
    await busy
    let lastCapture
    if (capture && saves.length > savesAtLast) {
      take('stop')
      await busy
      if (lastFailed !== undefined) lastCapture = `failed: ${lastFailed}`
    }
    const to = Date.now()
    note({ at: time(to), ended: why, lastCapture })
    const measured = measure(saves, from, to)
    const summary = {
      mode: capture ? 'capture' : 'metadata',
      observed: {
        from: time(from),
        to: time(to),
        seconds: Math.round((to - from) / 1000),
        events: { logged: count.logged, saves: saves.length, same: count.same, gone: count.gone, transient: count.transient, unreadable: count.unreadable, withoutName: count.withoutName, leftOut: count.leftOut },
        savedBytes: { median: median(savedBytes), largest: largest(savedBytes) },
        filesSaved: measured.filesSaved,
        savesPerMinute: measured.savesPerMinute,
        watcher: watcherCount,
        ignoreList,
        ...(capture && {
          captures: {
            looks,
            why: reasons,
            changed,
            failed: Object.fromEntries(failures),
            filesChanged: changedFiles.size,
            filesChangedInMoreThanOneLook: [...changedFiles.values()].filter((n) => n > 1).length,
            mostUnitsInOneLook: mostUnits,
            units: { sinceEachLastLook: allUnits, kinds: Object.fromEntries(allKinds), sincePinAtTheEnd: sincePin },
            medianMs: Math.round(median(times)),
            longestMs: largest(times),
            longestNoChange,
            ticksSkipped: skipped,
            everySeconds: every / 1000,
            minGapSeconds: gap / 1000,
          },
        }),
      },
      inferred: {
        bursts: measured.bursts,
        quietPeriods: measured.quietPeriods,
        filesSavedInMoreThanOneBurst: measured.filesSavedInMoreThanOneBurst,
        sampling: measured.sampling,
        ...(capture && { unseen }),
      },
      cannot: CANNOT,
    }
    fs.writeFileSync(path.join(out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`)
    say(JSON.stringify(summary, null, 2))
    return summary
  } finally {
    for (const s of SIGNALS) process.off(s, signalled)
    clearTimeout(flushTimer)
    watcher?.close()
    await engine?.close?.()
  }
}

function parse(argv) {
  const value = {}
  const exclude = []
  let capture = false
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].startsWith('--') ? argv[i].slice(2) : ''
    if (name === 'capture') {
      capture = true
      continue
    }
    if (!['root', 'out', 'every', 'quiet', 'min-gap', 'for', 'exclude'].includes(name)) throw new Refused(`no option ${argv[i]}`)
    const given = argv[++i]
    if (given === undefined) throw new Refused(`--${name} needs a value`)
    if (name === 'exclude') exclude.push(given)
    else value[name] = given
  }
  for (const name of ['root', 'out']) if (value[name] === undefined) throw new Refused(`--${name} is needed`)
  for (const name of ['every', 'quiet', 'min-gap']) if (!capture && value[name] !== undefined) throw new Refused(`--${name} is about captures: add --capture, or leave it out`)
  const positive = (name, fallback) => {
    const n = value[name] === undefined ? fallback : Number(value[name])
    if (!(n > 0 && Number.isFinite(n))) throw new Refused(`--${name} is a number over 0, not "${value[name]}"`)
    return n
  }
  return {
    root: path.resolve(value.root),
    out: path.resolve(value.out),
    forMs: positive('for', 240) * 60_000,
    capture,
    everyMs: positive('every', 120) * 1000,
    quietMs: positive('quiet', 5) * 1000,
    minGapMs: positive('min-gap', 15) * 1000,
    exclude,
  }
}

export async function main(argv) {
  try {
    await watch({ ...parse(argv), say: (line) => void process.stdout.write(`${line}\n`) })
    return 0
  } catch (e) {
    process.stderr.write(`compare-watch: ${e.message}\n`)
    return 2
  }
}

if (!isMainThread && workerData?.compareWatch) {
  const looker = makeLooker(workerData.compareWatch)
  parentPort.on('message', () => parentPort.postMessage(looker.look()))
} else if (isMainThread && import.meta.main) process.exitCode = await main(process.argv.slice(2))
