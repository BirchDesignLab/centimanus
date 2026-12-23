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
// A pending save or uncertainty gets one more look when the watch ends. Beside the store it keeps
// compare's own state, which holds the watched folder's path, so compare's commands open it, all but
// `pin`: the store is marked as the watch's, with what it leaves out.
// CENTIMANUS_DATA=<out>/data npm run compare -- chain --root <dir>
//
// It never reads a session's transcript or rollout, installs or calls a hook, changes the project,
// runs a check or a recipe, or opens a network connection. It pays for nothing and starts no vendor.
//
// The watched folder is only read. --out is a new folder outside it and its git folders, and gets
// events.jsonl (coalesced notifications), watch.jsonl (header, requests, results and gaps)
// and summary.json. None of them, and no line of output, holds a path or a line of a file: a file
// is an id made with a salt of this watch alone. The numbers may be fractions. Make the file
// <out>/stop, or press Ctrl-C, to end it early.

import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { capture, HEAD, TRIES } from '../../compare/src/capture.ts'
import { keepState, keepWatch } from '../../compare/src/compare.ts'
import { takeLock } from '../../compare/src/lock.ts'
import { git, gitLine, openStore } from '../../compare/src/git.ts'
import { units } from '../../compare/src/units.ts'
import { gitFolders, inside, realPath, worktreeKey } from '../../compare/src/where.ts'

const CAP_MS = 15 * 60_000
const SLOW_MS = 10_000
const STEP_MS = 100
const STOP_MS = 1000
const SAY_MS = 60_000
const IGNORE_MS = 10 * 60_000
const RESTART_MS = 1000
const NATIVE_RECURSION = process.platform === 'win32' || process.platform === 'darwin'
const RETRIES = 5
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
  'Metadata cannot see a rewrite that leaves the size and the modified time as they were.',
  'It cannot identify the cause of a nameless callback or see every intermediate version.',
  'Matching notifications can belong to either side of a scan. They do not prove which write was captured.',
  'An interruption can leave a request without a result. Failed writes can leave the logs incomplete.',
  'A listening gap can begin before discovery. New ignore rules and tracked exceptions take time to reach listeners.',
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
  [/has a start that is not a watch's/, "the store has a start that is not a watch's"],
  [/the watch that keeps this store leaves out/, "the store's watch leaves out other patterns"],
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
  if (!git) throw new Refused('the folder is not the top of a git worktree (it has no .git)')
  const kept = realPath(out)
  const watched = [folder, realPath(git.own), realPath(git.common)]
  // Each thing written, since any one of them may be a link.
  for (const name of ['', 'data', 'events.jsonl', 'watch.jsonl', 'summary.json']) {
    const at = realPath(path.join(kept, name))
    if (watched.some((w) => inside(w, at))) throw new Refused('--out is inside the watched folder or its git folders')
  }
  for (const name of ['data', 'events.jsonl', 'watch.jsonl', 'summary.json', 'stop', 'absent-index']) {
    if (fs.existsSync(path.join(kept, name))) throw new Refused('output is there already, give --out a new folder')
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

// These timestamps share one monotonic time base across the worker and the listener.
const mono = () => Number(process.hrtime.bigint()) / 1e6
const time = (ms) => new Date(ms).toISOString()
const stamp = () => ({ utc: time(Date.now()), monoMs: mono() })
const dueAt = (anchor, delay) => ({ utc: time(Date.parse(anchor.utc) + delay), monoMs: anchor.monoMs + delay })

function head(store) {
  const row = gitLine(store, ['for-each-ref', '--format=%(objectname) %(tree) %(parent)', HEAD])
  if (!row) return null
  const [commit, tree, parent] = row.split(' ')
  if (!/^[0-9a-f]+ [0-9a-f]+( [0-9a-f]+)?$/.test(row)) throw new Error('unexpected capture ref')
  return { commit, tree, parent: parent ?? null }
}

// The ref, not the return value of a diff, decides whether this attempt landed. Also used on
// worker death. Do not give this attempt credit for another writer's commit.
function reconcile(store, seen) {
  const after = head(store)
  seen.after = after?.commit ?? null
  if (after && after.commit === seen.candidate && after.parent === seen.before) {
    Object.assign(seen, after, { capture: 'landed', changed: seen.before !== null && after.tree !== seen.beforeTree })
  } else if (seen.after === seen.before) {
    seen.capture = 'failed'
  } else {
    seen.capture = 'unknown'
  }
}

// What compare's capture tells as it goes. Each time is taken where the thing happens, so none is
// inferred from how long analysis took.
function observer(seen, progress) {
  return {
    onParent({ commit, tree }) {
      seen.before = commit
      seen.beforeTree = tree
    },
    onScanStart({ retry, pass }) {
      seen.scans.push({ retry, pass, start: stamp() })
      progress(seen)
    },
    onScanEnd({ tree, error }) {
      const record = seen.scans.at(-1)
      if (tree === null) record.failed = reason(error)
      else record.tree = tree
      record.end = stamp()
      progress(seen)
    },
    onRefStart({ candidate }) {
      seen.candidate = candidate
      seen.refUpdate = { start: stamp() }
      progress(seen)
    },
    onRefEnd() {
      seen.refUpdate.end = stamp()
      progress(seen)
    },
  }
}

const storeDir = ({ root, data }) => path.join(data, 'compare', worktreeKey(root))

// A broken hunk analysis or a lost worker may leave a perfectly usable path list.
function recoverPaths(store, seen, id) {
  if (!seen.changed || seen.paths) return
  try {
    const names = git(store, ['diff-tree', '-r', '--no-renames', '--name-only', '-z', seen.beforeTree, seen.tree])
    seen.paths = names.toString().split('\0').filter(Boolean)
    seen.files = seen.paths.map(id).sort()
  } catch {
    seen.coverageMissing = true
  }
}

/** The first commit is the baseline, even after a worker restart. Paths stay in memory only. */
export function makeLooker({ root, data, salt, between, exclude = [], analyze = units, progress = () => {} }) {
  const dir = storeDir({ root, data })
  const id = (file) => fileId(salt, file)
  let baseline

  function look() {
    const started = mono()
    const seen = { scans: [], refUpdate: null, capture: 'failed', analysis: 'not-run' }
    let release
    let store
    try {
      if (!gitFolders(root)) throw new Error('root is not the top of a git worktree')
      fs.mkdirSync(dir, { recursive: true })
      release = takeLock(dir, 'watch', () => {})
      store = openStore(dir)
      // Before the first capture: the store is this watch's, and `pin` is refused in it.
      keepWatch(store, exclude)
      let result
      try {
        result = capture(store, root, exclude, between, undefined, observer(seen, progress))
      } finally {
        // Where the head could not be read, nothing was tried that could have landed.
        if (seen.before !== undefined) {
          seen.capture = 'unknown'
          reconcile(store, seen)
          progress(seen)
        }
      }
      if (seen.capture !== 'landed') throw new Error('unexpected capture ref')
      seen.leftPaths = result.left.map((entry) => entry.path)
      const omitted = result.left.map(({ path, why }) => ({ id: id(path), why: why.split(':')[0] }))
      seen.left = { count: omitted.length, first: omitted.slice(0, LEFT_SHOWN) }
      seen.analysis = 'failed'
      try {
        baseline ??= seen.before === null ? seen.tree : gitLine(store, ['log', '--max-parents=0', '--format=%T', seen.commit])
        const found = seen.changed ? analyze(store, seen.beforeTree, seen.tree) : []
        Object.assign(seen, counted(found, id))
        seen.paths = pathsOf(found)
        const since = seen.tree === baseline ? [] : seen.beforeTree === baseline ? found : analyze(store, baseline, seen.tree)
        seen.sincePin = { files: pathsOf(since).length, units: since.length }
        seen.analysis = 'ok'
      } catch (e) {
        recoverPaths(store, seen, id)
        throw e
      }
    } catch (e) {
      seen.failed = reason(e)
    } finally {
      // Still under the lock, and whatever the analysis came to: the capture is there to be opened.
      if (seen.capture === 'landed') {
        try {
          keepState(store, root, exclude, seen.commit)
        } catch (e) {
          seen.failed ??= reason(e)
        }
      }
      try {
        release?.()
      } catch (e) {
        seen.failed ??= reason(e)
      }
    }
    seen.ms = Math.round(mono() - started)
    return seen
  }

  return { look }
}

// Git is synchronous. Keep the listener on the main thread and a checkpoint there in case the
// worker dies between publishing a commit and answering. One request at a time.
// A file worker cannot inherit --input-type from a caller using node -e or standard input.
const newWorker = (ask) => new Worker(new URL(import.meta.url), {
  execArgv: ['--disable-warning=ExperimentalWarning'], workerData: { compareWatch: ask },
})

export function inWorker(ask, doubt, create = newWorker) {
  let closing = false
  let worker
  let pending
  let starts = 0
  function start() {
    const w = create(ask)
    worker = w
    starts++
    w.on('message', ({ progress, result }) => {
      if (progress) pending.progress = progress
      else {
        pending.resolve({ ...result, workerRestarts: starts - 1 })
        pending = null
      }
    })
    w.on('error', () => {}) // exit follows, after any messages already sent
    w.on('exit', () => {
      worker = null
      if (closing) return
      if (!pending) return doubt('worker')
      const seen = pending.progress ?? { scans: [], refUpdate: null, capture: 'failed' }
      if (seen.candidate) {
        try {
          const store = openStore(storeDir(ask))
          reconcile(store, seen)
          recoverPaths(store, seen, (file) => fileId(ask.salt, file))
        } catch {
          seen.capture = 'unknown'
        }
      }
      // The dead thread may not have kept compare's state. Its lock is taken over.
      if (seen.capture === 'landed') {
        try {
          const release = takeLock(storeDir(ask), 'watch', () => {})
          try {
            keepState(openStore(storeDir(ask)), ask.root, ask.exclude ?? [], seen.commit)
          } finally {
            release()
          }
        } catch {
          // The next capture keeps it.
        }
      }
      pending.resolve({ ...seen, workerRestarts: starts - 1, workerLost: true, analysis: 'not-run', failed: 'the capture thread ended' })
      pending = null
    })
  }
  return {
    look() {
      if (!worker) start()
      return new Promise((resolve) => {
        pending = { resolve }
        worker.postMessage('look')
      })
    },
    async close() {
      closing = true
      await worker?.terminate()
    },
  }
}

// What a caller's environment may still say to git, as in compare.
const GIT_KEPT = new Set(['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM', 'GIT_EXEC_PATH'])

// Keep git outside the watched folder. An empty index lets us discover even ignored directories
// containing tracked exceptions. The real index supplies the exceptions in a separate query.
function query(root, cwd, args, { empty = false, input } = {}) {
  const env = {}
  for (const [name, value] of Object.entries(process.env)) if (!name.toUpperCase().startsWith('GIT_') || GIT_KEPT.has(name.toUpperCase())) env[name] = value
  Object.assign(env, { GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C' })
  if (empty) env.GIT_INDEX_FILE = path.join(cwd, 'absent-index')
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['-C', root, '-c', 'core.fsmonitor=false', ...args], { cwd, env, windowsHide: true, timeout: 120_000, maxBuffer: 256 * 1024 * 1024 }, (error, out) => {
      // check-ignore exits 1 when no path matched.
      if (error && !(args[0] === 'check-ignore' && error.code === 1)) reject(error)
      else resolve(out)
    })
    if (input !== undefined) {
      child.stdin.on('error', reject)
      child.stdin.end(input)
    }
  })
}

async function policy(root, out, excluded) {
  const [names, ignoredNames] = await Promise.all([
    query(root, out, ['ls-files', '-z', '--cached']),
    query(root, out, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'], { empty: true }),
  ])
  const tracked = new Set(names.split('\0').filter(Boolean).map(fold))
  const parents = new Set()
  for (const name of tracked) {
    for (let at = name.indexOf('/'); at >= 0; at = name.indexOf('/', at + 1)) parents.add(name.slice(0, at))
  }
  // ls-files can also return a directory whose current contents all happen to be ignored.
  // Check the directory itself, without a trailing slash (which could match "dir/*").
  const candidates = ignoredNames.split('\0').filter((e) => e.endsWith('/')).map((e) => './' + e.slice(0, -1))
  const matches = candidates.length
    ? await query(root, out, ['check-ignore', '--no-index', '-z', '--stdin'], { input: candidates.join('\0') + '\0' })
    : ''
  const ignored = new Set(matches.split('\0').filter(Boolean).map((e) => fold(e.slice(2))))
  return (file) => {
    const key = fold(file)
    const parts = key.split('/')
    if (parts.includes('.git')) return 'git'
    if (tracked.has(key) || parents.has(key)) return null
    if (parts.some((p) => excluded.has(p))) return 'excluded'
    return hasAncestor(file, ignored) ? 'ignored' : null
  }
}

const hasAncestor = (file, names) => fold(file).split('/').some((_, i, parts) => names.has(parts.slice(0, i + 1).join('/')))
const below = (file, folder) => !folder || fold(file).startsWith(fold(folder) + '/')

// Windows refuses a directory rename while a handle below it is open. Where the OS supports
// recursive delivery, hold only the root. Elsewhere subscribe separately and measure the gaps.
function subscriptions({ root, out, excluded, id, watchWith, recursive, heard, seed, inventory, note, doubt, ignoreMs, restartMs }) {
  const live = new Map()
  const directories = new Set()
  const missing = new Map()
  const gaps = []
  const watcher = { errors: 0, restarts: 0 }
  const ignoreList = { reads: 0, failed: 0 }
  const index = path.join(gitFolders(root).own, 'index')
  let indexTime
  let leftOut
  let valid = false
  let refreshing
  let closed = false
  let refreshAt = Infinity
  let nextIndex = 0
  let nextRead = 0
  let first = true
  let stopped

  function gap(folder, cause, at = stamp()) {
    if (missing.has(folder)) return
    const item = { folder, start: at, cause }
    missing.set(folder, item)
    gaps.push(item)
    note({ gap: 'open', id: id(folder), cause, at: at.utc, start: at })
    doubt(cause)
  }
  function finish(folder, outcome) {
    const item = missing.get(folder)
    if (!item) return
    missing.delete(folder)
    item.end = stamp()
    note({ gap: outcome, id: id(folder), at: item.end.utc, start: item.start, end: item.end, ms: item.end.monoMs - item.start.monoMs })
    if (outcome === 'listening') {
      if (item.failures) watcher.restarts++
      doubt('listening')
    }
  }
  function forget(folder) {
    const current = live.get(folder)
    live.delete(folder)
    current?.handle.close()
  }
  function failed(folder, error) {
    forget(folder)
    watcher.errors++
    // A continuing outage is one reason to capture. Retrying the same inaccessible directory
    // should not keep scheduling fresh captures. Park it after five retries.
    gap(folder, 'watcher')
    const outage = missing.get(folder)
    outage.failures = (outage.failures ?? 0) + 1
    const retryMs = outage.failures <= RETRIES ? restartMs * 2 ** (outage.failures - 1) : null
    outage.retryAt = retryMs === null ? Infinity : mono() + retryMs
    note({ at: time(Date.now()), id: id(folder), watcher: reason(error), retryMs })
    refreshAt = Math.min(refreshAt, outage.retryAt)
  }

  function identity(folder) {
    const stat = fs.lstatSync(path.join(root, folder), { bigint: true })
    return stat.isDirectory() ? String(stat.dev) + '/' + String(stat.ino) : null
  }
  function stale(folder, key, part) {
    // A deleted handle can report its absolute path in a tight loop. Close immediately,
    // independently of the next policy refresh, even when git is unavailable.
    try {
      if (!path.isAbsolute(part) && !path.win32.isAbsolute(part) && identity(folder) === key) return false
    } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') {
        failed(folder, e)
        return true
      }
    }
    forget(folder)
    refreshAt = 0
    return true
  }
  // A tree can move without a single callback for any of its files. Keep the folder
  // indication separate from saves so that even an immediate stop will check the bytes.
  function departed(folder) {
    if (!directories.delete(id(folder))) return false
    doubt('directory')
    return true
  }
  function discover(folder, at, kind) {
    if (closed || live.has(folder)) return
    const key = id(folder)
    const fresh = !directories.has(key)
    directories.add(key)
    if (recursive) {
      if (fresh || kind === 'rename') doubt('directory')
      refreshAt = Math.min(refreshAt, mono() + RESTART_MS)
      return
    }
    gap(folder, 'discovery', at)
    refreshAt = 0
  }
  function listen(folder, key) {
    const handle = watchWith(path.join(root, folder), { recursive }, (kind, name) => {
      if (closed || live.get(folder)?.handle !== handle) return
      const part = name == null ? '' : String(name).split(path.sep).join('/')
      if (!recursive && stale(folder, key, part)) return
      // A missing name never identifies a particular lost change.
      const file = !part || part.split('/').some((p) => !p || p === '.' || p === '..') ? null : folder ? folder + '/' + part : part
      heard(kind, file)
      if (file && (fold(path.posix.basename(file)) === '.gitignore' || (kind === 'rename' && live.has(file)))) refreshAt = 0
    })
    live.set(folder, { handle, key })
    handle.on('error', (e) => {
      if (live.get(folder)?.handle === handle) failed(folder, e)
    })
    handle.on('close', () => {
      if (live.get(folder)?.handle === handle) failed(folder, new Error('closed'))
    })
  }

  function sync() {
    const wanted = new Set()
    function visit(folder) {
      if (folder) directories.add(id(folder))
      const listenHere = !recursive || !folder
      if (listenHere) wanted.add(folder)
      let key
      try {
        let opening = false
        if (listenHere) {
          const outage = missing.get(folder)
          if (outage?.failures && outage.retryAt > mono()) {
            refreshAt = Math.min(refreshAt, outage.retryAt)
            return
          }
          key = identity(folder)
          if (!key) {
            wanted.delete(folder)
            return
          }
          opening = live.get(folder)?.key !== key
          if (opening) {
            if (!first) gap(folder, 'discovery')
            forget(folder)
            listen(folder, key)
          }
        }
        // Native recursion needs one initial inventory. Policy updates only change its filter.
        if (!recursive || first) {
          const entries = fs.readdirSync(path.join(root, folder), { withFileTypes: true })
          for (const entry of entries) {
            const file = folder ? folder + '/' + entry.name : entry.name
            if (leftOut(file)) continue
            if (entry.isDirectory()) visit(file)
            else if (entry.isFile()) {
              if (first) seed(file)
              else if (opening) inventory(file)
            }
          }
        }
        if (listenHere) finish(folder, 'listening')
      } catch (e) {
        if (listenHere) failed(folder, e)
        else {
          gap(folder, 'inventory')
          finish(folder, 'unreadable')
        }
      }
    }
    visit('')
    if (first && !live.has('')) throw new Refused('Cannot listen to the root folder. The watch did not start.')
    for (const folder of live.keys()) if (!wanted.has(folder)) forget(folder)
    for (const folder of missing.keys()) if (!wanted.has(folder)) finish(folder, 'gone-or-excluded')
    first = false
  }
  async function refresh() {
    refreshAt = Infinity
    nextRead = mono() + ignoreMs
    try {
      const next = await policy(root, out, excluded)
      if (closed) return
      leftOut = next
      valid = true
      ignoreList.reads++
    } catch (e) {
      if (closed) return
      valid = false
      ignoreList.failed++
      const failure = Number.isInteger(e.code) ? 'exit ' + e.code : reason(e)
      const message = 'Git could not read the tracked paths and ignored folders (' + failure + ')'
      note({ at: time(Date.now()), ignoreList: message })
      if (first) throw new Refused(message + '. The watch did not start.')
      gap('', 'policy')
      refreshAt = mono() + RESTART_MS
      return
    }
    sync()
  }
  function tick(now) {
    if (now >= nextIndex) {
      nextIndex = now + RESTART_MS
      let current
      try {
        const stat = fs.lstatSync(index, { bigint: true })
        current = String(stat.ino) + '/' + String(stat.mtimeNs)
      } catch {
        current = null
      }
      if (current !== indexTime) refreshAt = 0
      indexTime = current
    }
    if (!refreshing && now >= Math.min(nextRead, refreshAt)) refreshing = refresh().finally(() => { refreshing = null })
    return refreshing
  }
  return {
    tick, discover, departed, watcher, ignoreList,
    leftOut: (file) => leftOut?.(file),
    refreshSoon() { refreshAt = Math.min(refreshAt, mono() + RESTART_MS) },
    snapshot: () => valid ? leftOut : null,
    uncertain(file, from) {
      return !valid || gaps.some((g) => (!g.end || g.end.monoMs >= from) && below(file, g.folder))
    },
    close() {
      if (closed) return
      closed = true
      stopped = stamp()
      for (const folder of live.keys()) forget(folder)
      for (const folder of missing.keys()) finish(folder, 'stopped')
    },
    stats: () => ({ stopped, gaps: gaps.length, longestMs: largest(gaps.map((g) => (g.end?.monoMs ?? mono()) - g.start.monoMs)) }),
  }
}

// Keep a high-water mark. Taking work moves its oldest timestamp into the request. An
// unsuccessful capture puts it back. In-flight events always have a later generation.
export function uncertainty(quietMs) {
  let total = 0
  let cleared = 0
  let first = null
  let last = null
  const reasons = {}
  const boundMs = Math.min(15_000, 2 * quietMs)
  return {
    boundMs,
    add(why, at = mono()) {
      total++
      reasons[why] = (reasons[why] ?? 0) + 1
      first ??= at
      last = at
      return total
    },
    due: () => first === null ? Infinity : Math.min(last + quietMs, first + boundMs),
    begin() {
      const mark = { through: total, first, cleared }
      first = null
      return mark
    },
    finish(mark, ok) {
      if (ok) cleared = mark.through
      else first = mark.first ?? first
    },
    pending: () => total > cleared,
    stats: () => ({ total, cleared, pending: total - cleared, reasons: { ...reasons } }),
  }
}

// Include notifications during either endpoint's scans. They may describe bytes already
// captured or ones that first appear on the next edge. A matching ID cannot settle that.
function coverage(paths, id, history, scans, folders, previous, request, unread) {
  const matched = new Map()
  for (const event of history) {
    const list = matched.get(event.id) ?? []
    list.push(event)
    matched.set(event.id, list)
  }
  const seen = new Set()
  const collisions = new Set()
  for (const file of paths) {
    const key = id(file)
    if (seen.has(key)) collisions.add(key)
    seen.add(key)
  }
  return paths.map((file) => {
    const key = id(file)
    const events = matched.get(key) ?? []
    const before = previous?.policy?.(file)
    const after = request.policy?.(file)
    const unclear = !previous?.policy || !request.policy || before !== after || after !== folders.leftOut(file) ||
      collisions.has(key) || hasAncestor(file, unread) || events.some((event) => event.unreadable) ||
      folders.uncertain(file, previous.start.monoMs)
    const eligibility = unclear ? 'uncertain' : after ? 'excluded' : 'eligible'
    const callbacks = events.filter((event) => event.raw > 0)
    const onlyInScan = callbacks.length > 0 && callbacks.every((e) => e.times.every((ms) =>
      scans.some((s) => s.start.monoMs <= ms && ms <= s.end?.monoMs)))
    return {
      id: key, eligibility,
      named: events.reduce((n, e) => n + e.raw, 0),
      saves: events.filter((e) => !e.same).length,
      firstSeq: callbacks[0]?.firstSeq ?? null, lastSeq: callbacks.at(-1)?.lastSeq ?? null, onlyInScan,
    }
  })
}

/**
 * Watches until the stop file, the time limit or a signal, and gives back the summary. `say` is
 * given each line of output. `looker` and `watchWith` stand in for the captures and for `fs.watch`
 * in tests, and `sayMs` and `ignoreMs` are how often a metadata watch says where it stands and how
 * often git is asked for the ignored folders again.
 */
export async function watch({ root: asked, out: given, forMs, capture = false, everyMs = 120_000, quietMs = 5000, minGapMs = 15_000, exclude = [], say = () => {}, looker = inWorker, watchWith = fs.watch, sayMs = SAY_MS, ignoreMs = IGNORE_MS, recursive = NATIVE_RECURSION, restartMs = RESTART_MS }) {
  let why = null
  const signalled = (signal) => void (why ??= signal === 'SIGINT' ? 'Ctrl-C' : signal)
  const { root, out } = places(asked, given)
  for (const s of SIGNALS) process.on(s, signalled)
  let folders
  let engine
  let flushTimer
  try {
    fs.mkdirSync(out, { recursive: true })
    const salt = crypto.randomBytes(32)
    const id = (file) => fileId(salt, file)
    const names = [...EXCLUDED, ...exclude].filter(Boolean)
    const excluded = new Set(names.map(fold))
    const debt = uncertainty(quietMs)
    const doubt = (why) => debt.add(why)
    let writeFailures = 0
    const append = (name, lines) => {
      if (!lines.length) return
      try {
        fs.appendFileSync(path.join(out, name), lines.map((l) => JSON.stringify(l) + '\n').join(''))
      } catch (e) {
        writeFailures++
        process.stderr.write('compare-watch: cannot write ' + name + ': ' + reason(e) + '\n')
      }
    }
    const note = (line) => append('watch.jsonl', [line])
    const clock = (ms) => time(ms).slice(11, 19) + 'Z'
    const data = path.join(out, 'data')
    if (capture) {
      fs.mkdirSync(data)
      fs.writeFileSync(path.join(data, 'salt'), salt.toString('hex'))
      // Keep exactly what scan receives privately, including escapes. No runnable check.
      const patterns = names.map((name) => name.replace(/[\\*?[\]!# ]/g, '\\$&'))
      fs.writeFileSync(path.join(data, 'capture.json'), JSON.stringify({ exclude: patterns }) + '\n')
      engine = looker({ root, data, salt, exclude: patterns }, doubt)
    }
    const gitVersion = await query(root, out, ['--version']).catch(() => '')
    note({
      type: 'run', version: 2, started: stamp(), node: process.version, platform: process.platform,
      git: gitVersion.match(/\d+\.\d+\.\d+[\w.]*/)?.[0] ?? null,
      settings: { capture, recursive, forMs, everyMs, quietMs, minGapMs, ignoreMs, excluded: names.map(id),
        coalesceMs: COALESCE_MS, boundMs: debt.boundMs, tries: TRIES, tickMs: STEP_MS, restartMs, retries: RETRIES },
    })

    const count = { raw: 0, logged: 0, same: 0, gone: 0, transient: 0, unreadable: 0, withoutName: 0, leftOut: { git: 0, ignored: 0, excluded: 0 } }
    const saves = []
    const savedBytes = []
    let lastSaveAt = 0
    const records = new Map()
    const seed = (file) => {
      try {
        const { size, mtimeMs } = fs.lstatSync(path.join(root, file))
        records.set(id(file), { size, mtimeMs })
      } catch {
        // A file can disappear during the initial inventory.
      }
    }
    const heardOf = (file, { at, kind, firstSeq, lastSeq, times }) => {
      const line = { at, kind, id: id(file), firstSeq, lastSeq, raw: times.length, firstMonoMs: times[0], lastMonoMs: times.at(-1) }
      const had = records.get(line.id)
      let stat = null
      try {
        stat = fs.lstatSync(path.join(root, file))
      } catch (e) {
        if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') {
          count.unreadable++
          doubt('stat')
          return Object.assign(line, { unreadable: reason(e), same: true })
        }
      }
      if (stat === null) {
        line.gone = true
        count.gone++
        if (!had && folders.departed(file)) return Object.assign(line, { dir: true, same: true })
        // Never seen as a file: made and gone again before it could be looked at, as the scratch
        // file of a save is. No save of its own.
        if (had === undefined) count.transient++
        if (!had) line.same = true
        records.set(line.id, null)
      } else if (stat.isDirectory()) {
        folders.discover(file, { utc: time(at), monoMs: times[0] }, kind)
        Object.assign(line, { dir: true, same: true })
      } else {
        Object.assign(line, { size: stat.size, mtimeMs: stat.mtimeMs })
        if (had && had.size === stat.size && had.mtimeMs === stat.mtimeMs) line.same = true
        records.set(line.id, { size: stat.size, mtimeMs: stat.mtimeMs })
      }
      if (!line.same) {
        saves.push({ at, id: line.id })
        lastSaveAt = Math.max(lastSaveAt, times.at(-1))
        if (stat) savedBytes.push(stat.size)
      }
      return line
    }

    // Flush at both ends of a request, so the 50 ms reduction never crosses a boundary.
    let history = []
    const pending = new Map()
    const flush = (all = false) => {
      clearTimeout(flushTimer)
      flushTimer = null
      const lines = []
      const now = mono()
      for (const [file, event] of pending) {
        if (!all && now - event.times[0] < COALESCE_MS) break
        pending.delete(file)
        const line = heardOf(file, event)
        lines.push(line)
        if (capture) history.push({ ...line, times: event.times })
      }
      count.logged += lines.length
      count.same += lines.filter((l) => l.same).length
      append('events.jsonl', lines)
      if (pending.size) flushTimer = setTimeout(() => flush(), Math.max(1, COALESCE_MS - (now - pending.values().next().value.times[0])))
    }
    const heard = (kind, file) => {
      const seq = ++count.raw
      const ms = mono()
      if (file === null) {
        count.withoutName++
        count.logged++
        const generation = doubt('unnamed')
        append('events.jsonl', [{ at: Date.now(), kind, unnamed: true, raw: 1, firstSeq: seq, lastSeq: seq, firstMonoMs: ms, lastMonoMs: ms, generation }])
        folders.refreshSoon()
        return
      }
      const left = folders.leftOut(file)
      if (left) {
        count.leftOut[left]++
        return
      }
      const event = pending.get(file)
      if (event) {
        event.times.push(ms)
        event.lastSeq = seq
        if (kind === 'rename') event.kind = kind
        return
      }
      pending.set(file, { at: Date.now(), kind, firstSeq: seq, lastSeq: seq, times: [ms] })
      flushTimer ??= setTimeout(() => flush(), COALESCE_MS)
    }
    // A file created before its parent listener opened has no named callback. Record the
    // observed state separately without inventing a callback sequence or a time of creation.
    const inventory = (file) => {
      const line = heardOf(file, { at: Date.now(), kind: 'inventory', firstSeq: null, lastSeq: null, times: [mono()] })
      if (line.same) return
      line.raw = 0
      count.logged++
      if (capture) history.push({ ...line, times: [] })
      append('events.jsonl', [line])
    }
    folders = subscriptions({ root, out, excluded, id, watchWith, recursive, heard, seed, inventory, note, doubt, ignoreMs, restartMs })

    // Captures.
    let every = everyMs
    let gap = minGapMs
    let busy = null
    let lastStart = 0
    // Why the newest capture failed, if it did.
    let lastFailed
    let timerDue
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
    const reasons = { start: 0, quiet: 0, timer: 0, reconcile: 0, stop: 0 }
    const failures = new Map()
    const changedFiles = new Map()

    let previous
    let scans = []
    let workerRestarts = 0
    let landed = 0
    let analysisFailures = 0
    let reportingFailures = 0

    const taken = (request, { paths, leftPaths = [], ...seen }) => {
      flush(true)
      const { start, because, mark, attempt } = request
      const at = Date.parse(start.utc)
      const ms = seen.ms ?? Math.round(mono() - start.monoMs)
      const captured = seen.capture === 'landed' || (!seen.capture && seen.tree !== undefined)
      if (seen.workerLost) doubt('worker')
      if (!captured) doubt('capture')
      else if (seen.scans?.some((s) => s.failed)) doubt('scan')
      if (seen.analysis === 'failed') analysisFailures++
      workerRestarts = seen.workerRestarts ?? workerRestarts
      debt.finish(mark, captured)
      const status = !seen.failed ? 'ok' : captured ? 'partial' : seen.capture === 'unknown' ? 'unknown' : 'failed'
      const line = {
        type: 'result', attempt, at: start.utc, look: looks++, why: because,
        request: start, timerDue: request.timerDue, workerRestarts, ...seen, ms, status,
        uncertainty: { ...debt.stats(), through: mark.through, recovered: captured ? mark.through - mark.cleared : 0 },
        raw: count.raw, coverage: [],
      }
      reasons[because]++
      times.push(ms)
      scans.push(...(seen.scans ?? []))
      if (captured) {
        landed++
        request.left = new Set(leftPaths.map(fold))
        const unread = new Set([...(previous?.left ?? []), ...request.left])
        line.coverage = coverage(paths ?? [], id, history, scans, folders, previous, request, unread)
        if (seen.changed && !paths) line.coverageMissing = true
        const missed = line.coverage.filter((row) => row.eligibility === 'eligible' && row.saves === 0)
        line.unseen = missed.length
        unseen += missed.length
        previous = request
        history = history.slice(request.historyAt)
        scans = seen.scans?.slice() ?? []
        savesAtLast = request.saves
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
      if (captured) sincePin = seen.sincePin ?? null
      for (const file of seen.files ?? []) changedFiles.set(file, (changedFiles.get(file) ?? 0) + 1)
      const next = slower(ms, gap)
      if (next !== gap) {
        gap = next
        every = Math.max(every, gap)
        line.slower = { minGapSeconds: gap / 1000, everySeconds: every / 1000, because: `the capture took ${ms} ms` }
      }
      line.completed = stamp()
      note(line)
      request.recorded = true
      lastFailed = seen.failed
      const what = seen.failed !== undefined ? `failed: ${seen.failed}` : because === 'start' ? 'pinned' : `${seen.changed ? 'changed' : 'same'} files=${seen.files.length} units=${seen.units}`
      say(`${clock(at)} ${because} ${what} ms=${ms}${line.slower ? ` min-gap=${line.slower.minGapSeconds}s` : ''}`)
    }

    const take = (because) => {
      flush(true)
      const start = stamp()
      const due = timerDue ?? start
      const mark = debt.begin()
      const attempt = looks + 1
      const request = { start, because, mark, attempt, timerDue: due, historyAt: history.length, saves: saves.length, policy: folders.snapshot() }
      note({ type: 'request', attempt, why: because, request: start, timerDue: due, through: mark.through, raw: count.raw })
      lastStart = start.monoMs
      timerDue = dueAt(start, every)
      savesAtStart = request.saves
      busy = Promise.resolve()
        .then(() => engine.look())
        .catch((e) => ({ capture: 'unknown', analysis: 'not-run', failed: reason(e), scans: [], refUpdate: null }))
        .then((seen) => {
          try {
            taken(request, seen)
          } catch (e) {
            // Accounting or the output sink can fail after a perfectly good capture.
            // Keep its identity and a terminal row, without copying paths or raw exceptions.
            reportingFailures++
            const failed = 'could not report this look: ' + reason(e)
            if (request.recorded) {
              note({ type: 'report-error', attempt, failed, at: time(Date.now()) })
              return
            }
            doubt('report')
            lastFailed = failed
            if (looks < attempt) {
              looks = attempt
              reasons[because]++
            }
            const { paths, leftPaths, ...result } = seen
            note({ ...result, type: 'result', attempt, look: attempt - 1, why: because, at: start.utc,
              request: start, timerDue: due, completed: stamp(), failed, coverageMissing: true,
              status: seen.capture === 'landed' ? 'partial' : 'unknown', uncertainty: debt.stats() })
          }
        })
        .finally(() => void (busy = null))
    }

    await folders.tick(mono())
    const from = Date.now()
    note({ type: 'listening', started: stamp() })
    const end = mono() + forMs
    const stop = path.join(out, 'stop')
    let stopAt = 0
    let sayAt = mono() + sayMs
    say(clock(from) + ' watching, ' + (capture ? 'with captures' : 'metadata only'))
    if (capture) take('start')

    for (;;) {
      const t = mono()
      if (why === null && t >= stopAt) {
        stopAt = t + STOP_MS
        if (fs.existsSync(stop)) why = 'stop file'
      }
      if (why === null && t >= end) why = 'time limit'
      if (why !== null) break
      void folders.tick(t)
      if (capture) {
        if (busy && t >= timerDue.monoMs) {
          skipped++
          note({ at: timerDue.utc, timerDue, skipped: 'the last capture was still running' })
          timerDue = dueAt(timerDue, every)
        }
        if (!busy && t >= lastStart + gap) {
          if (t >= timerDue.monoMs) take('timer')
          else if (t >= debt.due()) take('reconcile')
          else if (saves.length > savesAtStart && t - lastSaveAt >= quietMs) take('quiet')
        }
      } else if (t >= sayAt) {
        sayAt += sayMs
        say(clock(Date.now()) + ' events=' + count.logged + ' saves=' + saves.length + ' files=' + new Set(saves.map((s) => s.id)).size)
      }
      const next = capture && !busy ? Math.max(lastStart + gap, Math.min(debt.due(), timerDue.monoMs)) : Infinity
      await sleep(Math.max(1, Math.min(STEP_MS, end - t, next - t)))
    }

    // Drain a running scan with the listeners still open. One final attempt, including when
    // no named save arrived. A failed last attempt leaves visible debt, never a retry loop.
    await sleep(STEP_MS)
    await busy
    flush(true)
    folders.close()
    let lastCapture
    if (capture && (saves.length > savesAtLast || debt.pending())) {
      take('stop')
      await busy
      if (lastFailed !== undefined) lastCapture = 'failed: ' + lastFailed
    }
    const to = Date.now()
    note({ at: time(to), ended: why, lastCapture, completed: stamp(), raw: count.raw, uncertainty: debt.stats(), writeFailures })
    const measured = measure(saves, from, to)
    const summary = {
      mode: capture ? 'capture' : 'metadata',
      observed: {
        from: time(from),
        to: time(to),
        seconds: Math.round((to - from) / 1000),
        events: { raw: count.raw, logged: count.logged, saves: saves.length, same: count.same, gone: count.gone, transient: count.transient, unreadable: count.unreadable, withoutName: count.withoutName, leftOut: count.leftOut },
        savedBytes: { median: median(savedBytes), largest: largest(savedBytes) },
        filesSaved: measured.filesSaved,
        savesPerMinute: measured.savesPerMinute,
        watcher: folders.watcher,
        listening: folders.stats(),
        ignoreList: folders.ignoreList,
        writeFailures,
        uncertainty: debt.stats(),
        ...(capture && {
          captures: {
            looks, landed, analysisFailures, reportingFailures, workerRestarts,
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
    folders?.close()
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
    if (!['root', 'out', 'every', 'quiet', 'min-gap', 'for', 'exclude'].includes(name)) throw new Refused('unknown option')
    const given = argv[++i]
    if (given === undefined) throw new Refused(`--${name} needs a value`)
    if (name === 'exclude') exclude.push(given)
    else value[name] = given
  }
  for (const name of ['root', 'out']) if (value[name] === undefined) throw new Refused(`--${name} is needed`)
  for (const name of ['every', 'quiet', 'min-gap']) if (!capture && value[name] !== undefined) throw new Refused(`--${name} is about captures: add --capture, or leave it out`)
  const positive = (name, fallback) => {
    const n = value[name] === undefined ? fallback : Number(value[name])
    if (!(n > 0 && Number.isFinite(n))) throw new Refused(`--${name} needs a number over 0`)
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
    process.stderr.write(`compare-watch: ${e instanceof Refused ? e.message : reason(e)}\n`)
    return 2
  }
}

if (!isMainThread && workerData?.compareWatch) {
  const looker = makeLooker({ ...workerData.compareWatch, progress: (progress) => parentPort.postMessage({ progress }) })
  parentPort.on('message', () => parentPort.postMessage({ result: looker.look() }))
} else if (isMainThread && import.meta.main) process.exitCode = await main(process.argv.slice(2))
