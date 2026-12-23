// Tests of compare-watch.mjs, on throwaway repositories in the temp folder only.
//
//   node --disable-warning=ExperimentalWarning --test scripts/probes/compare-watch.test.mjs
//
// The rules are the probe's: read only (1), a failed capture does not end the watch (2), the chain is
// kept (3), no path and no line of a file is kept or printed (4), light on the machine (5), stopping
// (6), the summary (7), one line per capture on standard output (8).

import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { chain, pin } from '../../compare/src/compare.ts'
import { git, lines, picture, storeDir, tmp, world, write } from '../../compare/test/helpers.ts'
import { fileId, inWorker, makeLooker, measure, reason, slower, uncertainty, watch } from './compare-watch.mjs'

const PROBE = path.join(import.meta.dirname, 'compare-watch.mjs')
const SLOW = { timeout: 180_000 }
// Short enough that a test sees several captures.
const QUICK = ['--capture', '--every', '2', '--quiet', '0.3', '--min-gap', '0.3']

const children = new Set()
after(() => {
  for (const child of children) child.kill()
})

const jsonLines = (out, name) => {
  try {
    // The piece after the last line feed is empty, or a line still being written.
    return fs.readFileSync(path.join(out, name), 'utf8').split('\n').slice(0, -1).map((l) => JSON.parse(l))
  } catch (e) {
    if (e.code === 'ENOENT') return []
    throw e
  }
}
const events = (out) => jsonLines(out, 'events.jsonl')
const looks = (out) => jsonLines(out, 'watch.jsonl').filter((l) => l.look !== undefined)
const summaryOf = (out) => JSON.parse(fs.readFileSync(path.join(out, 'summary.json'), 'utf8'))
const stopIt = (out) => fs.writeFileSync(path.join(out, 'stop'), '')
const newOut = () => path.join(tmp('watch-out'), 'out')

async function until(what, holds, ms = 60_000) {
  const end = Date.now() + ms
  while (!holds()) {
    if (Date.now() > end) assert.fail(`waited ${ms} ms for ${what}`)
    await sleep(25)
  }
}

/** Starts node with these arguments. `done` gives the exit code and what was printed. */
function node(args, env = {}) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', ...args], { env: { ...process.env, ...env }, windowsHide: true })
  children.add(child)
  const printed = { stdout: '', stderr: '' }
  child.stdout.on('data', (d) => (printed.stdout += d))
  child.stderr.on('data', (d) => (printed.stderr += d))
  const done = new Promise((resolve) =>
    child.on('close', (code) => {
      children.delete(child)
      resolve({ code, ...printed })
    }),
  )
  return { child, printed, done }
}

const probe = (root, out, more = [], env = {}) => node([PROBE, '--root', root, '--out', out, ...more], env)

// Every file under a folder, as one string, so a planted word is found wherever it lies.
function everything(folder) {
  return fs
    .readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => `${d.name}\n${fs.readFileSync(path.join(d.parentPath, d.name), 'latin1')}`)
    .join('\n')
}

// A watcher that says only what a test tells it to.
function fakeWatch() {
  const made = []
  const watchWith = (root, options, listener) => {
    const watcher = new EventEmitter()
    watcher.root = root
    watcher.options = options
    watcher.hear = listener
    watcher.close = () => void (watcher.closed = true)
    made.push(watcher)
    return watcher
  }
  return { watchWith, made, hear: (kind, ...parts) => made.findLast((w) => w.root === made[0].root).hear(kind, parts.length ? path.join(...parts) : null) }
}

// Captures in this thread, so a test can put a hook between compare's two scans.
const here = (between) => (ask) => makeLooker({ ...ask, between })

test('measure: the numbers are right for a made-up list of saves', () => {
  const saves = [
    [1000, 'a'], [1500, 'a'], [2000, 'b'],
    [4000, 'a'],
    [20_000, 'a'], [21_000, 'c'],
    [400_000, 'b'],
  ].map(([at, id]) => ({ at, id }))
  const m = measure(saves, 0, 600_000)
  assert.equal(m.filesSaved, 3)
  assert.equal(m.filesSavedInMoreThanOneBurst, 2)
  assert.deepEqual(m.bursts, { count: 4, medianSaves: 1.5, largestSaves: 3, medianSeconds: 0.5, longestSeconds: 1 })
  assert.deepEqual(m.quietPeriods, { count: 3, medianSeconds: 16, p90Seconds: 379, longestSeconds: 379 })
  assert.deepEqual(m.savesPerMinute, [
    { fromMinute: 0, saves: 6, perMinute: 1.2 },
    { fromMinute: 5, saves: 1, perMinute: 0.2 },
  ])
  assert.deepEqual(m.sampling, [
    { seconds: 5, saves: 7, pairs: 5, foldedShare: 0.286 },
    { seconds: 15, saves: 7, pairs: 5, foldedShare: 0.286 },
    { seconds: 30, saves: 7, pairs: 4, foldedShare: 0.429 },
    { seconds: 60, saves: 7, pairs: 4, foldedShare: 0.429 },
    { seconds: 120, saves: 7, pairs: 4, foldedShare: 0.429 },
  ])
  // A last bin that is one minute long is a rate over one minute.
  assert.deepEqual(measure([{ at: 310_000, id: 'a' }], 0, 360_000).savesPerMinute[1], { fromMinute: 5, saves: 1, perMinute: 1 })
  const none = measure([], 0, 0)
  assert.equal(none.bursts.count, 0)
  assert.equal(none.sampling[0].foldedShare, 0)
})

test('rule 5: a slow capture doubles the time between captures, up to 15 minutes', () => {
  assert.equal(slower(10_000, 120_000), 120_000)
  assert.equal(slower(10_001, 120_000), 240_000)
  assert.equal(slower(3750, 15_000), 15_000)
  assert.equal(slower(3751, 15_000), 30_000)
  assert.equal(slower(20_000, 600_000), 900_000)
  assert.equal(slower(20_000, 900_000), 900_000)
  assert.equal(slower(20_000, 3_600_000), 3_600_000)
})

test('rule 4: a reason holds no path and no line of what an error said', () => {
  const said = 'C:\\clients\\acme\\secret.txt: password = hunter2'
  for (const e of [new Error(`git update-index failed: ${said}`), new Error(said), Object.assign(new Error(said), { code: 'EBUSY' }), new SyntaxError(said)]) {
    assert.doesNotMatch(reason(e), /acme|hunter2|secret/)
  }
  assert.equal(reason(new Error(`git cat-file failed: ${said}`)), 'git cat-file failed')
  assert.equal(reason(new Error('git ls-files failed: spawnSync git ETIMEDOUT')), 'git ls-files failed (ETIMEDOUT)')
  assert.equal(reason(Object.assign(new Error(said), { code: 'EBUSY' })), 'the system said EBUSY')
})

test('rule 3: every changed capture stays in the chain, parent to child, with what was on disk', SLOW, () => {
  const { root, data } = world({ 'a.txt': '0\n' })
  const looker = makeLooker({ root, data, salt: Buffer.from('salt') })
  const seen = [looker.look()]
  for (let i = 1; i <= 3; i++) {
    write(root, 'a.txt', `${i}\n`)
    write(root, `new-${i}.txt`, `new ${i}\n`)
    seen.push(looker.look())
  }
  const store = path.join(storeDir(data), 'store.git')
  const inStore = (...args) => execFileSync('git', ['--git-dir', store, ...args], { encoding: 'utf8', windowsHide: true }).trim()
  const chain = () => inStore('rev-list', '--reverse', 'refs/captures/head').split('\n')
  const commits = chain()
  assert.equal(commits.length, 4, 'the pin and three captures')
  commits.forEach((commit, i) => {
    assert.equal(inStore('rev-parse', `${commit}^{tree}`), seen[i].tree)
    assert.equal(seen[i].commit, commit)
    assert.equal(seen[i].parent, commits[i - 1] ?? null)
    assert.equal(inStore('cat-file', 'blob', `${commit}:a.txt`), String(i))
    assert.equal(inStore('ls-tree', '--name-only', commit).split('\n').length, 1 + i, 'the files of that moment')
    assert.equal(inStore('log', '-1', '--format=%P', commit), i ? commits[i - 1] : '')
  })
  assert.equal(new Set(seen.map((s) => s.tree)).size, 4)
  // Compare keeps every capture, one with no change included: the same tree once more.
  const same = looker.look()
  assert.equal(same.changed, false)
  assert.equal(chain().length, 5)
  assert.equal(same.tree, seen[3].tree)
  assert.equal(same.parent, seen[3].commit)
  assert.notEqual(same.commit, seen[3].commit)
  assert.equal(inStore('rev-parse', 'refs/captures/head^{tree}'), seen[3].tree)
})

test('a capture says counts of what changed since the last one and since the start, by id', SLOW, () => {
  const before = lines('1', '2', '3', '4', '5', '6', '7')
  const { root, data } = world({ 'a.txt': before, 'gone.txt': 'g\n', 'mv.txt': 'move me\n' })
  write(root, 'inner/x.txt', 'x\n')
  git(path.join(root, 'inner'), 'init', '-q')
  const salt = Buffer.from('salt')
  const id = (file) => fileId(salt, file)
  const looker = makeLooker({ root, data, salt })
  const pinned = looker.look()
  assert.deepEqual([pinned.changed, pinned.units, pinned.sincePin], [false, 0, { files: 0, units: 0 }])
  assert.deepEqual(pinned.left, { count: 1, first: [{ id: id('inner'), why: 'a repository of its own' }] })

  write(root, 'a.txt', lines('1', 'two', '3', '4', '5', 'six', '7'))
  fs.rmSync(path.join(root, 'gone.txt'))
  fs.renameSync(path.join(root, 'mv.txt'), path.join(root, 'moved.txt'))
  write(root, 'new.txt', 'n\n')
  const first = looker.look()
  const all = ['a.txt', 'gone.txt', 'moved.txt', 'mv.txt', 'new.txt']
  assert.deepEqual(first.files, all.map(id).sort())
  assert.equal(first.units, 5)
  assert.deepEqual(first.perFile, Object.fromEntries(all.map((f) => [id(f), f === 'a.txt' ? 2 : 1])))
  assert.deepEqual(first.kinds, { hunk: 2, deleted: 1, moved: 1, added: 1 })
  assert.deepEqual(first.sincePin, { files: 5, units: 5 })

  write(root, 'a.txt', lines('1', '2', '3', '4', '5', 'six', '7'))
  const second = looker.look()
  assert.deepEqual([second.files, second.units, second.sincePin], [[id('a.txt')], 1, { files: 5, units: 4 }])
})

test('rule 2: a capture that fails is told by its reason, and a later one works', SLOW, () => {
  const { root, data } = world()
  let saving = true
  let n = 0
  const looker = makeLooker({ root, data, salt: Buffer.from('salt'), between: () => void (saving && write(root, 'a.txt', `${++n}\n`)) })

  const first = looker.look()
  assert.equal(first.failed, 'files still changing')
  assert.deepEqual(first.scans.map((s) => s.retry), [0, 0, 1, 1, 2, 2])
  assert.deepEqual([first.capture, first.analysis, first.before, first.after], ['failed', 'not-run', null, null])
  assert.equal(first.tree, undefined)
  // The pin that failed is tried again.
  saving = false
  const pinned = looker.look()
  assert.deepEqual([pinned.failed, pinned.changed], [undefined, false])

  const lock = path.join(storeDir(data), 'lock')
  write(lock, 'holder.json', JSON.stringify({ command: 'run', pid: process.ppid, at: new Date().toISOString() }))
  write(root, 'a.txt', 'after\n')
  assert.equal(looker.look().failed, 'a lock is held')
  fs.rmSync(lock, { recursive: true })

  fs.renameSync(path.join(root, '.git'), path.join(root, 'aside'))
  assert.equal(looker.look().failed, 'the folder is not a git worktree')
  fs.renameSync(path.join(root, 'aside'), path.join(root, '.git'))

  const later = looker.look()
  assert.deepEqual([later.failed, later.changed, later.units], [undefined, true, 1])
})

test('rule 2: a failed capture is logged and the watch goes on', SLOW, async () => {
  const { root } = world()
  const out = newOut()
  let calls = 0
  let n = 0
  // Saves between the two scans of each of the first three tries: the whole first capture fails.
  const between = () => void (++calls <= 3 && write(root, 'a.txt', `${++n}\n`))
  const run = watch({ root, out, forMs: 60_000, capture: true, everyMs: 300, minGapMs: 100, looker: here(between) })
  await until('a capture after the failed one', () => looks(out).some((l) => l.tree !== undefined))
  stopIt(out)
  const summary = await run
  assert.equal(looks(out)[0].failed, 'files still changing')
  assert.equal(looks(out)[0].why, 'start')
  assert.equal(summary.observed.captures.failed['files still changing'], 1)
})

test('rule 5: a slow capture doubles the gap, and a tick due during one is passed over and logged', SLOW, async () => {
  const { root } = world()
  const out = newOut()
  const looker = () => ({
    look: async () => {
      await sleep(700)
      // Over a quarter of the 400 ms gap.
      return { tree: 'aaaaaaaaaaaa', changed: false, files: [], paths: [], units: 0, ms: 150 }
    },
  })
  const run = watch({ root, out, forMs: 60_000, capture: true, everyMs: 500, minGapMs: 400, looker })
  await until('two captures', () => looks(out).length >= 2)
  stopIt(out)
  const summary = await run
  const [first, second] = looks(out)
  assert.deepEqual(first.slower, { minGapSeconds: 0.8, everySeconds: 0.8, because: 'the capture took 150 ms' })
  assert.ok(Date.parse(second.at) - Date.parse(first.at) >= 800, 'the doubled gap is kept')
  const passed = jsonLines(out, 'watch.jsonl').filter((l) => l.skipped)
  assert.ok(passed.length >= 1)
  assert.equal(passed[0].skipped, 'the last capture was still running')
  assert.equal(summary.observed.captures.ticksSkipped, passed.length)
})

test('rule 7: the summary counts the captures, with what is observed and what is inferred apart', SLOW, async () => {
  const { root } = world()
  const out = newOut()
  const seen = (changed, files, units, ms) => ({ tree: 'aaaaaaaaaaaa', changed, files, paths: files, units, ms })
  const script = [seen(false, [], 0, 50), seen(true, ['one', 'two'], 3, 10), seen(false, [], 0, 20), seen(false, [], 0, 30), { failed: 'files still changing', ms: 40 }, seen(true, ['one'], 1, 100)]
  const looker = () => {
    let next = 0
    return {
      look: async () => {
        const result = script[next++]
        if (next === script.length) {
          stopIt(out)
          // Longer than the time between two looks for the stop file.
          await sleep(1500)
        }
        return result
      },
    }
  }
  const summary = await watch({ root, out, forMs: 60_000, capture: true, everyMs: 100, quietMs: 60_000, minGapMs: 1, looker })
  assert.deepEqual(summary, summaryOf(out))
  const c = summary.observed.captures
  assert.equal(c.looks, 6)
  assert.deepEqual(c.why, { start: 1, quiet: 0, timer: 5, reconcile: 0, stop: 0 })
  assert.equal(c.changed, 2)
  assert.deepEqual(c.failed, { 'files still changing': 1 })
  assert.equal(c.filesChanged, 2)
  assert.equal(c.filesChangedInMoreThanOneLook, 1)
  assert.equal(c.mostUnitsInOneLook, 3)
  assert.equal(c.units.sinceEachLastLook, 4)
  assert.equal(c.medianMs, 35)
  assert.equal(c.longestMs, 100)
  assert.equal(c.longestNoChange.looks, 2)
  // v2 counts missed paths (two, then one) rather than looks (two).
  assert.equal(summary.inferred.unseen, 3)
  assert.deepEqual(Object.keys(summary), ['mode', 'observed', 'inferred', 'cannot'])
  assert.deepEqual(Object.keys(summary.inferred), ['bursts', 'quietPeriods', 'filesSavedInMoreThanOneBurst', 'sampling', 'unseen'])
  assert.deepEqual(summary.cannot.slice(0, 3), ['It cannot say who made a save.', 'It cannot say whether a capture caught a half-made change.', 'It cannot say that every event was delivered.'])
})

test('a change no event told of is captured on the timer and counted as unseen', SLOW, async () => {
  const { root } = world()
  const out = newOut()
  const fake = fakeWatch()
  const run = watch({ root, out, forMs: 60_000, capture: true, everyMs: 400, minGapMs: 100, looker: here(), watchWith: fake.watchWith })
  await until('the pin', () => looks(out).length >= 1)
  write(root, 'a.txt', 'changed with no word of it\n')
  await until('a changed capture', () => looks(out).some((l) => l.changed))
  stopIt(out)
  const summary = await run
  const found = looks(out).find((l) => l.changed)
  assert.deepEqual([found.why, found.unseen], ['timer', 1])
  assert.equal(summary.inferred.unseen, 1)
  assert.equal(summary.observed.events.saves, 0)
})

test('events: repeats are one, a save is told from activity, and what is ignored is only counted', SLOW, async () => {
  const { root } = world({ 'a.txt': 'one\n', 'src/x.ts': 'x\n', '.gitignore': 'logs/\n' })
  write(root, 'logs/old.log', 'old\n')
  const out = newOut()
  const fake = fakeWatch()
  const run = watch({ root, out, forMs: 60_000, exclude: ['vendor'], watchWith: fake.watchWith })
  await until('the watcher', () => fake.made.length >= 1)
  let count = 0
  const next = async (kind, ...parts) => {
    fake.hear(kind, ...parts)
    count++
    await until(`event ${count}`, () => events(out).length === count)
    return events(out).at(-1)
  }

  write(root, 'a.txt', 'two\n')
  for (let i = 0; i < 4; i++) fake.hear('change', 'a.txt')
  const saved = await next('change', 'a.txt')
  // v2 drops free-form extensions and retains raw callback counts before coalescing.
  assert.deepEqual(Object.keys(saved), ['at', 'kind', 'id', 'firstSeq', 'lastSeq', 'raw', 'firstMonoMs', 'lastMonoMs', 'size', 'mtimeMs'])
  assert.deepEqual([saved.kind, saved.raw, saved.firstSeq, saved.lastSeq, saved.size], ['change', 5, 1, 5, 4])
  assert.match(saved.id, /^[0-9a-f]{10}$/)
  const again = await next('change', 'a.txt')
  assert.deepEqual([again.id, again.same], [saved.id, true])

  write(root, 'New.TS', 'n\n')
  const added = await next('rename', 'New.TS')
  assert.deepEqual([added.ext, added.same], [undefined, undefined])
  fs.rmSync(path.join(root, 'New.TS'))
  const removed = await next('rename', 'New.TS')
  assert.deepEqual([removed.gone, removed.same, removed.id], [true, undefined, added.id])
  const scratch = await next('rename', 'a.txt.tmp.123')
  assert.deepEqual([scratch.gone, scratch.same], [true, true])
  const folder = await next('change', 'src')
  assert.deepEqual([folder.dir, folder.same], [true, true])

  for (const parts of [['logs', 'old.log'], ['.git', 'index'], ['node_modules', 'p', 'i.js'], ['vendor', 'v.js'], ['src', 'dist', 'x.js']]) fake.hear('change', ...parts)
  const unnamed = await next('change')
  assert.equal(unnamed.unnamed, true)

  stopIt(out)
  const summary = await run
  assert.equal(events(out).length, count)
  assert.deepEqual(summary.observed.events, { raw: 16, logged: 7, saves: 3, same: 3, gone: 2, transient: 1, unreadable: 0, withoutName: 1, leftOut: { git: 1, ignored: 1, excluded: 3 } })
  assert.deepEqual(summary.observed.savedBytes, { median: 3, largest: 4 })
  assert.equal(summary.observed.filesSaved, 2)
})

test('git is asked again for the ignored folders, and a metadata watch says where it stands', SLOW, async () => {
  const { root } = world({ 'a.txt': 'one\n', '.gitignore': 'logs/\n' })
  const out = newOut()
  const fake = fakeWatch()
  const said = []
  const run = watch({ root, out, forMs: 60_000, watchWith: fake.watchWith, ignoreMs: 200, sayMs: 200, say: (line) => said.push(line) })
  await until('the watcher', () => fake.made.length >= 1)
  // Ignored, but not there when git was first asked.
  write(root, 'logs/new.log', 'n\n')
  await sleep(1500)
  fake.hear('change', 'logs', 'new.log')
  write(root, 'a.txt', 'two\n')
  fake.hear('change', 'a.txt')
  await until('a line with the save', () => said.some((l) => /^\d\d:\d\d:\d\dZ events=1 saves=1 files=1$/.test(l)))
  stopIt(out)
  const summary = await run
  assert.equal(summary.observed.events.leftOut.ignored, 1)
  assert.ok(summary.observed.ignoreList.reads >= 2)
  assert.equal(summary.observed.ignoreList.failed, 0)
})

test('a watcher that fails is started again, and both are counted', SLOW, async () => {
  const { root } = world()
  const out = newOut()
  const fake = fakeWatch()
  const run = watch({ root, out, forMs: 60_000, watchWith: fake.watchWith })
  await until('the watcher', () => fake.made.length >= 1)
  fake.made[0].emit('error', Object.assign(new Error(`EPERM: ${root}`), { code: 'EPERM' }))
  await until('a new watcher', () => fake.made.length === 2)
  assert.equal(fake.made[0].closed, true)
  write(root, 'a.txt', 'two\n')
  fake.hear('change', 'a.txt')
  await until('its event', () => events(out).length === 1)
  stopIt(out)
  const summary = await run
  assert.deepEqual(summary.observed.watcher, { errors: 1, restarts: 1 })
  assert.equal(jsonLines(out, 'watch.jsonl').find((l) => l.watcher).watcher, 'the system said EPERM')
})

test('metadata only: no file is opened, no store is made, and no name or line is kept', SLOW, async (t) => {
  const secret = 'hunter2-PLANTED'
  const name = 'PRIVATE-NAME'
  const { root } = world({ 'a.txt': `${secret}\n`, [`${name}/${name}.txt`]: `${secret}\n` })
  const out = newOut()

  const opened = []
  let writing = false
  const inRoot = (p) => typeof p === 'string' && !path.relative(root, path.resolve(p)).startsWith('..') && !path.isAbsolute(path.relative(root, p)) && !p.includes(`${path.sep}.git`)
  const spy = (holder, method) => {
    const real = holder[method]
    t.mock.method(holder, method, function (file, ...rest) {
      if (!writing && inRoot(file)) opened.push(method)
      return real.call(this, file, ...rest)
    })
  }
  for (const method of ['open', 'openSync', 'readFile', 'readFileSync', 'createReadStream', 'copyFileSync']) spy(fs, method)
  for (const method of ['open', 'readFile']) spy(fs.promises, method)
  fs.readFileSync(path.join(root, 'a.txt'))
  assert.ok(opened.length >= 1, 'the spy sees an open')
  opened.length = 0

  const save = (file, body) => {
    writing = true
    write(root, file, body)
    writing = false
  }
  const said = []
  const run = watch({ root, out, forMs: 60_000, say: (line) => said.push(line) })
  await until('the watch to begin', () => said.length >= 1)
  save('a.txt', `${secret} changed\n`)
  save(`${name}/${name}-2.txt`, `${secret}\n`)
  await until('both saves', () => events(out).filter((e) => !e.same).length >= 2)
  stopIt(out)
  const summary = await run

  assert.deepEqual(opened, [])
  assert.equal(summary.mode, 'metadata')
  assert.equal(summary.observed.captures, undefined)
  assert.equal(summary.inferred.unseen, undefined)
  assert.deepEqual(fs.readdirSync(out).sort(), ['events.jsonl', 'stop', 'summary.json', 'watch.jsonl'])
  const kept = `${everything(out)}\n${said.join('\n')}`
  assert.ok(!kept.includes(secret))
  assert.ok(!kept.includes(name))
})

/** Saves in a repository and keeps what it wrote, so a test can say what must be on disk. */
function saver(root) {
  const held = new Map()
  return {
    held,
    save(file, body) {
      write(root, file, body)
      held.set(file, body)
    },
    remove(file) {
      fs.rmSync(path.join(root, file))
      held.set(file, null)
    },
  }
}

const worktreeOnly = (root) => Object.fromEntries(Object.entries(picture(root)).filter(([name]) => !name.startsWith('.git/')))
const gitOnly = (root) => Object.fromEntries(Object.entries(picture(root)).filter(([name]) => name.startsWith('.git/')))
const state = (root) => ({ status: git(root, 'status', '--porcelain=v2', '--untracked-files=all'), refs: git(root, 'for-each-ref'), head: git(root, 'rev-parse', 'HEAD') })

for (const [mode, args] of [['metadata only', []], ['with captures', QUICK]]) {
  test(`rule 1: a watch ${mode}, with saves landing during it, leaves the repository as it was`, SLOW, async () => {
    const { root } = world({ 'a.txt': 'one\n', 'src/b.txt': 'bee\n', '.gitignore': 'logs/\n' })
    write(root, 'staged.txt', 'staged\n')
    git(root, 'add', 'staged.txt')
    write(root, 'untracked.txt', 'untracked\n')
    const before = { all: picture(root), git: gitOnly(root), ...state(root) }
    const decoy = tmp('watch-decoy')
    const out = newOut()
    const { printed, done } = probe(root, out, args, { CENTIMANUS_DATA: decoy })
    await until('the watch to begin', () => printed.stdout.includes(args.length ? 'pinned' : 'watching'))

    const s = saver(root)
    const changedLooks = () => looks(out).filter((l) => l.changed).length
    for (let round = 1; round <= 2; round++) {
      s.save('a.txt', `round ${round}\n`)
      s.save(`new-${round}.txt`, `new ${round}\n`)
      if (round === 1) s.remove('src/b.txt')
      else s.save('src/b.txt', 'back\n')
      if (args.length) await until(`changed capture ${round}`, () => changedLooks() >= round)
      else await until(`events of round ${round}`, () => events(out).filter((e) => !e.same).length >= round * 3)
    }
    // While it still runs: the files are what was saved, and git's folder is untouched.
    const now = worktreeOnly(root)
    for (const [file, body] of s.held) assert.equal(body === null ? file in now : fs.readFileSync(path.join(root, file), 'utf8'), body === null ? false : body)
    assert.deepEqual(gitOnly(root), before.git)

    write(root, 'a.txt', 'one\n')
    write(root, 'src/b.txt', 'bee\n')
    for (let round = 1; round <= 2; round++) fs.rmSync(path.join(root, `new-${round}.txt`))
    stopIt(out)
    const ran = await done
    assert.equal(ran.code, 0, ran.stderr)
    assert.deepEqual(picture(root), before.all)
    assert.deepEqual(state(root), { status: before.status, refs: before.refs, head: before.head })
    assert.deepEqual(fs.readdirSync(decoy), [], 'CENTIMANUS_DATA is not used')
    assert.equal(fs.existsSync(path.join(out, 'data', 'compare')), args.length > 0)
  })
}

test('rule 1: an --out inside the watched folder or its git folders is refused before anything is made', SLOW, async () => {
  const { root } = world()
  const linked = path.join(tmp('watch-linked'), 'tree')
  git(root, 'worktree', 'add', '-q', linked)
  const link = path.join(tmp('watch-link'), 'into')
  fs.symlinkSync(root, link, 'junction')
  const half = tmp('watch-half')
  fs.symlinkSync(root, path.join(half, 'data'), 'junction')
  const before = [picture(root), picture(linked)]
  const cases = [
    [root, root],
    [root, path.join(root, 'out')],
    [root, path.join(root, '.git', 'out')],
    [linked, path.join(linked, 'out')],
    // The git folders of a linked worktree are in the repository it was made from.
    [linked, path.join(root, '.git', 'out')],
    [linked, path.join(root, '.git', 'worktrees', 'tree', 'out')],
    [root, path.join(link, 'out')],
    [root, half],
  ]
  for (const [watched, out] of cases) {
    for (const args of [[], ['--capture']]) {
      const ran = await probe(watched, out, [...args, '--for', '0.01']).done
      assert.equal(ran.code, 2, `${out}: ${ran.stderr}`)
      assert.match(ran.stderr, /inside the watched folder or its git folders/)
    }
  }
  assert.deepEqual([picture(root), picture(linked)], before)
  assert.deepEqual(fs.readdirSync(half), ['data'])

  const used = tmp('watch-used')
  write(used, 'watch.jsonl', '')
  const again = await probe(root, used).done
  assert.equal(again.code, 2)
  assert.match(again.stderr, /is there already/)
  assert.deepEqual(fs.readdirSync(used), ['watch.jsonl'])

  const notGit = await probe(tmp('watch-plain'), newOut()).done
  assert.equal(notGit.code, 2)
  assert.match(notGit.stderr, /not the top of a git worktree/)
})

test('the capture options are refused without --capture', SLOW, async () => {
  const { root } = world()
  for (const name of ['--every', '--quiet', '--min-gap']) {
    const out = newOut()
    const ran = await probe(root, out, [name, '5']).done
    assert.equal(ran.code, 2)
    assert.match(ran.stderr, /add --capture/)
    assert.equal(fs.existsSync(out), false)
  }
})

test('rules 4 and 8: with captures, no path and no line of a file is kept or printed', SLOW, async () => {
  const secret = 'hunter2-PLANTED'
  const name = 'PRIVATE-NAME'
  const { root } = world({ [`${name}.txt`]: lines('a', secret, 'c'), [`${name}-gone.txt`]: `${secret}\n`, 'b.bin': Buffer.from(`\0${secret}`) })
  write(root, `${name}-inner/x.txt`, `${secret}\n`)
  git(path.join(root, `${name}-inner`), 'init', '-q')
  const out = newOut()
  const { printed, done } = probe(root, out, QUICK)
  await until('the pin', () => printed.stdout.includes('pinned'))
  write(root, `${name}.txt`, lines('a', `${secret} changed`, 'c'))
  write(root, `${name}-new.txt`, `new ${secret}\n`)
  write(root, 'b.bin', Buffer.from(`\0${secret}${secret}`))
  fs.rmSync(path.join(root, `${name}-gone.txt`))
  // The saves may fall in one capture or in two: all four files since the start.
  await until('every change in a capture', () => looks(out).some((l) => l.sincePin?.units >= 4))
  stopIt(out)
  const ran = await done
  assert.equal(ran.code, 0, ran.stderr)

  const kept = [...['events.jsonl', 'watch.jsonl', 'summary.json'].map((f) => fs.readFileSync(path.join(out, f), 'utf8')), ran.stdout, ran.stderr].join('\n')
  // In JSON a backslash is written twice.
  for (const word of [secret, name, path.basename(root)]) assert.ok(!kept.includes(word), word)

  const allowed = ['at', 'look', 'why', 'ms', 'tree', 'changed', 'files', 'units', 'perFile', 'kinds', 'sincePin', 'left', 'failed', 'slower', 'unseen',
    'type', 'attempt', 'request', 'completed', 'timerDue', 'workerRestarts', 'scans', 'refUpdate', 'capture', 'analysis', 'before',
    'beforeTree', 'candidate', 'after', 'commit', 'parent', 'status', 'uncertainty', 'raw', 'coverage']
  for (const line of looks(out)) for (const key of Object.keys(line)) assert.ok(allowed.includes(key), key)

  // The salt is beside the store, so an id can be joined to its name later.
  const salt = Buffer.from(fs.readFileSync(path.join(out, 'data', 'salt'), 'utf8'), 'hex')
  const id = fileId(salt, `${name}.txt`)
  assert.ok(events(out).some((e) => e.id === id))
  assert.ok(looks(out).some((l) => l.files?.includes(id)))
  assert.deepEqual(looks(out)[0].left.first, [{ id: fileId(salt, `${name}-inner`), why: 'a repository of its own' }])

  const perLook = ran.stdout.split('\n').filter((l) => / (start|quiet|timer|reconcile|stop) /.test(l))
  assert.equal(perLook.length, looks(out).length, 'one line per capture')
  for (const line of perLook) assert.match(line, /^\d\d:\d\d:\d\dZ (start pinned|(quiet|timer|reconcile|stop) (changed|same) files=\d+ units=\d+|(start|quiet|timer|reconcile|stop) failed: [a-z ]+) ms=\d+( min-gap=[\d.]+s)?$/)
})

test('a save is captured once the folder is quiet, and captures keep their distance', SLOW, async () => {
  const { root } = world()
  const out = newOut()
  const { printed, done } = probe(root, out, ['--capture', '--every', '600', '--quiet', '1', '--min-gap', '3'])
  await until('the pin', () => printed.stdout.includes('pinned'))
  const saved = Date.now()
  write(root, 'a.txt', 'two\n')
  await until('the first capture', () => looks(out).length >= 2)
  write(root, 'a.txt', 'three\n')
  await until('the second capture', () => looks(out).length >= 3)
  stopIt(out)
  assert.equal((await done).code, 0)
  const [start, first, second] = looks(out)
  assert.deepEqual([first.why, first.changed, second.why, second.changed], ['quiet', true, 'quiet', true])
  assert.ok(Date.parse(first.at) - saved >= 1000, 'not before the folder was quiet')
  assert.ok(Date.parse(first.at) - Date.parse(start.at) >= 3000)
  assert.ok(Date.parse(second.at) - Date.parse(first.at) >= 3000)
})

test('where the folder is never quiet, the timer still captures', SLOW, async () => {
  const { root } = world()
  const out = newOut()
  const { done } = probe(root, out, ['--capture', '--every', '3', '--quiet', '30', '--min-gap', '0.5'])
  let n = 0
  const saving = setInterval(() => write(root, 'a.txt', `${++n}\n`), 200)
  try {
    await until('two timer captures', () => looks(out).filter((l) => l.why === 'timer').length >= 2)
  } finally {
    clearInterval(saving)
  }
  stopIt(out)
  assert.equal((await done).code, 0)
  assert.equal(looks(out).filter((l) => l.why === 'quiet').length, 0)
})

const ended = (out) => jsonLines(out, 'watch.jsonl').at(-1).ended

test('rule 6: the stop file ends it within seconds, however long the interval', SLOW, async () => {
  const { root } = world()
  for (const args of [[], ['--capture', '--every', '600']]) {
    const out = newOut()
    const { printed, done } = probe(root, out, args)
    await until('the watch to begin', () => printed.stdout.includes(args.length ? 'pinned' : 'watching'))
    const asked = Date.now()
    stopIt(out)
    const ran = await done
    assert.equal(ran.code, 0, ran.stderr)
    assert.ok(Date.now() - asked < 5000)
    assert.equal(ended(out), 'stop file')
    assert.equal(summaryOf(out).mode, args.length ? 'capture' : 'metadata')
  }
})

test('rule 6: the time limit ends it', SLOW, async () => {
  const { root } = world()
  const out = newOut()
  const started = Date.now()
  const { printed, done } = probe(root, out, ['--for', '0.05', '--exclude', 'vendor', '--exclude', 'scratch'])
  await until('the watch to begin', () => printed.stdout.includes('watching'))
  write(root, 'vendor/v.js', 'v\n')
  write(root, 'scratch/s.txt', 's\n')
  const ran = await done
  assert.equal(ran.code, 0, ran.stderr)
  assert.ok(summaryOf(out).observed.events.leftOut.excluded >= 2, 'both names given are left out')
  assert.deepEqual(events(out), [])
  assert.ok(Date.now() - started >= 3000)
  assert.equal(ended(out), 'time limit')
  assert.ok(summaryOf(out).observed.seconds >= 3)
})

test('rule 6: Ctrl-C ends it with its last line', SLOW, async () => {
  const { root } = world()
  const out = newOut()
  // Windows has no way to send another process a Ctrl-C, so the process raises it on itself.
  const script = `const probe = await import(${JSON.stringify(pathToFileURL(PROBE).href)})
const timer = setInterval(() => { if (process.listenerCount('SIGINT')) { clearInterval(timer); setTimeout(() => process.emit('SIGINT', 'SIGINT'), 500) } }, 50)
process.exitCode = await probe.main(process.argv.slice(1))`
  const ran = await node(['--input-type=module', '-e', script, '--', '--root', root, '--out', out, '--capture']).done
  assert.equal(ran.code, 0, ran.stderr)
  assert.equal(ended(out), 'Ctrl-C')
  assert.equal(looks(out)[0].capture, 'landed')
  assert.equal(looks(out).length, 1)
  assert.equal(summaryOf(out).observed.captures.looks, 1)
})

/** The paths, and one file, of the newest capture in the store under `out`. */
function newest(out) {
  const store = path.join(storeDir(path.join(out, 'data')), 'store.git')
  const inStore = (...args) => execFileSync('git', ['--git-dir', store, ...args], { encoding: 'utf8', windowsHide: true })
  return {
    names: inStore('ls-tree', '-r', '-z', '--name-only', 'refs/captures/head').split('\0').filter(Boolean).sort(),
    read: (file) => inStore('cat-file', 'blob', `refs/captures/head:${file}`),
  }
}

test('what is left out of the events is left out of every capture, at any depth', SLOW, async () => {
  const { root } = world({ 'a.txt': 'one\n' })
  // None of these is ignored by the repository, which has no ignore file.
  const upper = process.platform === 'win32' ? 'Build' : 'build'
  for (const file of ['node_modules/x.js', 'src/deep/dist/y.js', `${upper}/z.js`, 'vendor/v.js', 'src/vendor/w.js', '[gen]/g.js']) write(root, file, 'left out\n')
  write(root, 'src/a.js', 'a\n')
  // A name is a name and not a pattern: `[gen]` does not leave out `g`.
  write(root, 'g/kept.js', 'kept\n')
  const out = newOut()
  const { printed, done } = probe(root, out, [...QUICK, '--exclude', 'vendor', '--exclude', '[gen]'])
  await until('the pin', () => printed.stdout.includes('pinned'))
  const kept = ['a.txt', 'g/kept.js', 'src/a.js']
  assert.deepEqual(newest(out).names, kept)
  write(root, 'src/a.js', 'a changed\n')
  write(root, 'node_modules/later.js', 'left out\n')
  await until('a changed capture', () => looks(out).some((l) => l.changed))
  stopIt(out)
  const ran = await done
  assert.equal(ran.code, 0, ran.stderr)
  assert.deepEqual(newest(out).names, kept)
})

test('a save made just before the stop is in the newest capture', SLOW, async () => {
  const { root } = world()
  const out = newOut()
  // Neither quiet nor the timer can capture it before the stop.
  const { printed, done } = probe(root, out, ['--capture', '--every', '600', '--quiet', '600', '--min-gap', '600'])
  await until('the pin', () => printed.stdout.includes('pinned'))
  write(root, 'a.txt', 'the last save\n')
  stopIt(out)
  const ran = await done
  assert.equal(ran.code, 0, ran.stderr)
  assert.equal(newest(out).read('a.txt'), 'the last save\n')
  assert.deepEqual(looks(out).map((l) => l.why), ['start', 'stop'])
  assert.equal(ended(out), 'stop file')
  assert.equal(jsonLines(out, 'watch.jsonl').at(-1).lastCapture, undefined)
  assert.equal(summaryOf(out).observed.captures.why.stop, 1)
})

test('a last capture that fails is told in the last line, and the watch still ends well', SLOW, async () => {
  const { root } = world()
  const out = newOut()
  const fake = fakeWatch()
  let calls = 0
  const looker = () => ({
    look: async () => (++calls === 1 ? { tree: 'aaaaaaaaaaaa', changed: false, files: [], paths: [], units: 0, ms: 1 } : { failed: 'files still changing', ms: 1 }),
  })
  const run = watch({ root, out, forMs: 60_000, capture: true, everyMs: 600_000, quietMs: 600_000, minGapMs: 600_000, looker, watchWith: fake.watchWith })
  await until('the pin', () => looks(out).length === 1)
  write(root, 'a.txt', 'two\n')
  fake.hear('change', 'a.txt')
  stopIt(out)
  const summary = await run
  assert.equal(calls, 2)
  assert.equal(jsonLines(out, 'watch.jsonl').at(-1).lastCapture, 'failed: files still changing')
  assert.deepEqual(summary.observed.captures.failed, { 'files still changing': 1 })
})

test('with no save since the last capture, the stop takes none', SLOW, async () => {
  const { root } = world()
  const out = newOut()
  const { printed, done } = probe(root, out, ['--capture', '--every', '600'])
  await until('the pin', () => printed.stdout.includes('pinned'))
  stopIt(out)
  assert.equal((await done).code, 0)
  assert.equal(looks(out).length, 1)
})

// v2 regression cases. Drive the scheduler with a deterministic watcher. Keep real git where
// commit identity, retries, diff errors or the bytes in the captured tree are under test.
const instant = (extra = {}) => ({ tree: 'a'.repeat(40), changed: false, files: [], paths: [], units: 0, ms: 1, ...extra })
const quickWatch = { forMs: 60_000, capture: true, everyMs: 60_000, minGapMs: 100, quietMs: 75 }

test('v2: noisy Y cannot hide silent X, and a callback seen only inside a scan is marked', SLOW, async () => {
  const { root } = world({ 'x.txt': 'x\n', 'y.txt': 'y\n', 'z.txt': 'z\n' })
  const out = newOut()
  const fake = fakeWatch()
  let calls = 0
  const looker = ({ salt }) => ({
    look() {
      if (++calls !== 2) return instant()
      const paths = ['x.txt', 'y.txt', 'z.txt', 'dist/a.js']
      const start = { monoMs: Number(process.hrtime.bigint()) / 1e6 }
      fake.hear('change', 'z.txt')
      const end = { monoMs: Number(process.hrtime.bigint()) / 1e6 }
      return instant({ changed: true, files: paths.map((p) => fileId(salt, p)), paths, units: 4, scans: [{ start, end }] })
    },
  })
  const run = watch({ root, out, ...quickWatch, watchWith: fake.watchWith, looker })
  await until('the pin', () => looks(out).length === 1)
  write(root, 'x.txt', 'changed X')
  write(root, 'y.txt', 'changed Y')
  for (let i = 0; i < 5; i++) fake.hear('change', 'y.txt')
  await until('the changed look', () => looks(out).length >= 2)
  stopIt(out)
  const summary = await run
  const row = looks(out)[1]
  const [x, y, z, excluded] = row.coverage
  assert.deepEqual(row.coverage.map((p) => p.id), row.files)
  assert.deepEqual([x.eligibility, x.named, x.saves, x.firstSeq, x.lastSeq, x.onlyInScan], ['eligible', 0, 0, null, null, false])
  assert.deepEqual([y.named, y.saves, y.firstSeq, y.lastSeq, y.onlyInScan], [5, 1, 1, 5, false])
  assert.deepEqual([z.named, z.saves, z.onlyInScan], [1, 0, true])
  assert.equal(excluded.eligibility, 'excluded')
  assert.equal(row.unseen, 2)
  assert.equal(summary.inferred.unseen, 2)
  assert.equal(summary.observed.events.raw, 6)
})

test('v2: analysis fails after publication, then a fresh worker compares with that commit and the original pin', SLOW, async () => {
  const { root } = world()
  const out = newOut()
  const fake = fakeWatch()
  let n = 0
  const looker = (ask) => ({
    look() {
      if (++n === 2) return makeLooker({ ...ask, analyze: () => { throw new Error('private-analysis-error') } }).look()
      return makeLooker(ask).look()
    },
  })
  const run = watch({ root, out, ...quickWatch, watchWith: fake.watchWith, looker })
  await until('the pin', () => looks(out).length === 1)
  write(root, 'a.txt', 'different\n')
  fake.hear('change', 'a.txt')
  await until('partial success', () => looks(out).length === 2)
  write(root, 'b.txt', 'new\n')
  fake.hear('rename', 'b.txt')
  await until('recovery', () => looks(out).length === 3)
  stopIt(out)
  const summary = await run
  const [pin, partial, result] = looks(out)
  const rows = jsonLines(out, 'watch.jsonl')
  assert.equal(rows[0].version, 2)
  assert.equal(rows[0].settings.capture, true)
  assert.deepEqual(rows.filter((r) => r.type === 'request').map((r) => r.attempt), [1, 2, 3])
  assert.deepEqual([partial.capture, partial.analysis, partial.status], ['landed', 'failed', 'partial'])
  const store = path.join(storeDir(path.join(out, 'data')), 'store.git')
  const actual = git(store, 'log', '-3', '--format=%H %T', 'refs/captures/head').trim().split('\n')
  assert.deepEqual(actual, [result, partial, pin].map((r) => r.commit + ' ' + r.tree))
  assert.equal(partial.parent, pin.commit)
  assert.equal(partial.before, pin.commit)
  assert.equal(partial.after, partial.commit)
  assert.equal(partial.coverage[0].saves, 1)
  assert.equal(result.parent, partial.commit)
  assert.deepEqual([result.units, result.sincePin.units], [1, 2])
  assert.equal(summary.observed.captures.analysisFailures, 1)
  assert.equal(summary.observed.captures.landed, 3)
  assert.ok(!JSON.stringify(rows).includes('private-analysis-error'))
  for (const row of [pin, partial, result]) {
    const [a, b] = row.scans
    assert.deepEqual([a.retry, a.pass, b.retry, b.pass], [0, 1, 0, 2])
    assert.ok(Number.isFinite(row.timerDue.monoMs))
    const stamps = [row.request, a.start, a.end, b.start, b.end, row.refUpdate.start, row.refUpdate.end, row.completed]
    for (const [i, s] of stamps.entries()) {
      assert.ok(Number.isFinite(Date.parse(s.utc)))
      assert.ok(s.monoMs >= (stamps[i - 1]?.monoMs ?? 0))
    }
  }
})

test('v2: a nameless burst gets one look, another callback mid-scan gets the final look at stop', SLOW, async () => {
  const { root } = world()
  const out = newOut()
  const fake = fakeWatch()
  let n = 0
  const looker = () => ({
    async look() {
      if (++n === 2) {
        fake.hear('change')
        stopIt(out)
        await sleep(1200)
      }
      return instant()
    },
  })
  const run = watch({ root, out, ...quickWatch, watchWith: fake.watchWith, looker })
  await until('the pin', () => looks(out).length === 1)
  for (let i = 0; i < 50; i++) fake.hear('change')
  const summary = await run
  assert.deepEqual(looks(out).map((r) => r.why), ['start', 'reconcile', 'stop'])
  assert.deepEqual(looks(out).map((r) => r.uncertainty.recovered), [0, 50, 1])
  assert.deepEqual([summary.observed.events.raw, summary.observed.events.saves], [51, 0])
  assert.equal(summary.observed.uncertainty.pending, 0)
})

test('v2: continuous uncertainty has a fixed deadline and a failed attempt never clears it', () => {
  const debt = uncertainty(5000)
  for (let i = 0; i < 10000; i++) debt.add('unnamed', i)
  assert.equal(debt.due(), 10000)
  const first = debt.begin()
  debt.add('capture', 10010)
  debt.finish(first, false)
  assert.equal(debt.due(), 10000)
  const second = debt.begin()
  debt.add('watcher', 10020)
  debt.finish(second, true)
  assert.equal(debt.stats().pending, 1)
  assert.equal(debt.due(), 15020)
  assert.equal(uncertainty(60000).boundMs, 15000)
})

test('v2: skip ignored trees, follow tracked exceptions and new folders, measure listening gaps', SLOW, async () => {
  const { root } = world({ '.gitignore': 'ignored/\ntemp/\n', 'src/one.txt': '1' })
  for (const file of ['ignored/nested/a.txt', 'ignored/noise/b.txt', 'dist/other/t.txt', 'dist/kept.txt', 'temp/a.txt']) write(root, file, 'base')
  git(root, 'add', '-f', 'ignored/nested/a.txt', 'dist/kept.txt')
  const out = newOut()
  const fake = fakeWatch()
  // Exercise the fallback explicitly even on platforms with native recursion.
  const run = watch({ root, out, forMs: 60_000, recursive: false, watchWith: fake.watchWith })
  const listener = (folder) => fake.made.findLast((w) => w.root === path.join(root, folder) && !w.closed)
  await until('subscriptions', () => listener('src'))
  assert.deepEqual(fake.made.map((w) => path.relative(root, w.root).split(path.sep).join('/')).sort(), ['', 'dist', 'ignored', 'ignored/nested', 'src'])
  assert.ok(fake.made.every((w) => w.options.recursive === false))
  write(root, 'ignored/nested/a.txt', 'changed')
  listener('ignored/nested').hear('change', 'a.txt')
  write(root, 'dist/kept.txt', 'changed')
  listener('dist').hear('change', 'kept.txt')
  write(root, 'fresh/sub/a.txt', 'new')
  fake.hear('rename', 'fresh')
  await until('a new subfolder', () => listener('fresh/sub'))
  listener('fresh/sub').hear('change', 'a.txt')
  await until('all three saves', () => events(out).filter((e) => !e.same).length === 3)
  // A previously ignored subtree becomes relevant when a tracked exception appears.
  git(root, 'add', '-f', 'temp/a.txt')
  await until('newly tracked exception', () => listener('temp'), 10_000)
  stopIt(out)
  const summary = await run
  const rows = jsonLines(out, 'watch.jsonl')
  assert.ok(rows.some((r) => r.gap === 'listening' && r.ms >= 0))
  assert.ok(summary.observed.listening.gaps >= 3)
  assert.equal(summary.observed.ignoreList.failed, 0)
  assert.equal(fs.existsSync(path.join(out, 'data')), false)
  assert.ok(!everything(out).includes('fresh'))
})

test('v2: watcher loss, restart and a failed scan each trigger reconciliation without a save', SLOW, async () => {
  const { root } = world()
  const out = newOut()
  const fake = fakeWatch()
  let calls = 0
  const looker = () => ({
    look() {
      if (++calls === 2) return { failed: 'files still changing', ms: 1 }
      if (calls === 3) return instant({ changed: true, paths: ['a.txt'], units: 1 })
      return instant()
    },
  })
  const run = watch({ root, out, ...quickWatch, watchWith: fake.watchWith, looker })
  await until('the pin', () => looks(out).length === 1)
  fake.made[0].emit('error', new Error('private-error'))
  await until('reconciliation after restart', () => looks(out).length >= 4, 10_000)
  stopIt(out)
  const summary = await run
  const [, failed, duringGap, recovered] = looks(out)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.uncertainty.pending, 2)
  assert.equal(duringGap.coverage[0].eligibility, 'uncertain')
  assert.equal(duringGap.unseen, 0)
  assert.equal(recovered.why, 'reconcile')
  assert.equal(summary.observed.uncertainty.pending, 0)
  assert.deepEqual(summary.observed.uncertainty.reasons, { watcher: 1, capture: 1, listening: 1 })
  assert.equal(summary.observed.watcher.restarts, 1)
  assert.equal(summary.observed.events.raw, 0)
})

test('v2: the scheduler reconciles under continuous noise before the periodic timer', SLOW, async () => {
  const { root } = world()
  const out = newOut()
  const fake = fakeWatch()
  const run = watch({ root, out, ...quickWatch, quietMs: 250, watchWith: fake.watchWith, looker: () => ({ look: () => instant() }) })
  await until('the pin', () => looks(out).length === 1)
  fake.hear('change')
  const noise = setInterval(() => fake.hear('change'), 20)
  try {
    await until('a bounded reconciliation', () => looks(out).length >= 2, 5000)
  } finally {
    clearInterval(noise)
    stopIt(out)
  }
  await run
  const [header] = jsonLines(out, 'watch.jsonl')
  const [, first] = looks(out)
  assert.equal(first.why, 'reconcile')
  assert.ok(first.raw >= 3)
  assert.equal(header.settings.boundMs, 500)
  // The exact deadline is covered by the deterministic test. Allow dispatch jitter here.
  assert.ok(first.request.monoMs - events(out)[0].firstMonoMs < header.settings.boundMs + 500)
})

test('v2: worker lost after update-ref recovers the exact edge and retries without a named save', SLOW, async () => {
  const { root } = world()
  const out = newOut()
  const fake = fakeWatch()
  let calls = 0
  // Drop the worker's answer and its final checkpoint once. The commit really lands in git.
  const create = (ask) => {
    const worker = new EventEmitter()
    const looker = makeLooker({ ...ask, progress(value) {
      if (value.after === undefined) worker.emit('message', { progress: structuredClone(value) })
    } })
    worker.postMessage = () => {
      const result = looker.look()
      if (++calls === 2) worker.emit('exit', 1)
      else worker.emit('message', { result })
    }
    worker.terminate = () => worker.emit('exit', 0)
    return worker
  }
  const looker = (ask, doubt) => inWorker(ask, doubt, create)
  const run = watch({ root, out, ...quickWatch, watchWith: fake.watchWith, looker })
  await until('the pin', () => looks(out).length === 1)
  write(root, 'a.txt', 'edited')
  fake.hear('change')
  await until('the new worker', () => looks(out).length >= 3)
  stopIt(out)
  const summary = await run
  const [pin, lost, next] = looks(out)
  assert.deepEqual([lost.capture, lost.status, lost.workerLost], ['landed', 'partial', true])
  assert.equal(lost.parent, pin.commit)
  assert.equal(lost.coverage[0].named, 0)
  assert.equal(lost.unseen, 1)
  assert.equal(next.parent, lost.commit)
  assert.equal(next.tree, lost.tree)
  assert.equal(next.sincePin.units, 1)
  assert.equal(next.workerRestarts, 1)
  assert.equal(summary.observed.uncertainty.pending, 0)
  assert.equal(summary.observed.captures.workerRestarts, 1)
})

test('a live watch leaves nested folders free for fs.rename and git mv', SLOW, async () => {
  const { root } = world({ 'src/components/deep/a.ts': 'a', 'app/components/deep/b.ts': 'b' })
  const out = newOut()
  const errors = []
  let ready = false
  const run = watch({ root, out, forMs: 15_000, say: () => { ready = true } })
  try {
    await until('the live listener', () => ready)
    try {
      await fs.promises.rename(path.join(root, 'src'), path.join(root, 'lib'))
    } catch (e) {
      errors.push('fs.rename ' + e.code)
    }
    try {
      git(root, 'mv', 'app', 'moved')
    } catch (e) {
      errors.push('git mv ' + e.stderr)
    }
    assert.deepEqual(errors, [])
    assert.equal(fs.readFileSync(path.join(root, 'lib/components/deep/a.ts'), 'utf8'), 'a')
    assert.equal(git(root, 'ls-files', '--', 'moved').trim(), 'moved/components/deep/b.ts')
  } finally {
    stopIt(out)
    await run
  }
})

test('native recursion holds one root handle and filters ignored folders except tracked files', SLOW, async () => {
  const { root } = world({ '.gitignore': 'generated/\n', 'src/child/one': '1' })
  write(root, 'generated/kept', 'old')
  write(root, 'generated/log', 'old')
  git(root, 'add', '-f', 'generated/kept')
  const out = newOut()
  const fake = fakeWatch()
  const run = watch({ root, out, forMs: 15_000, recursive: true, watchWith: fake.watchWith })
  await until('the root watcher', () => fake.made.length === 1)
  write(root, 'generated/kept', 'changed')
  fake.hear('change', 'generated', 'kept')
  fake.hear('change', 'generated', 'log')
  fake.hear('rename', '.git', 'index')
  stopIt(out)
  const summary = await run
  assert.equal(fake.made[0].root, root)
  assert.equal(fake.made[0].options.recursive, true)
  assert.equal(fake.made.length, 1)
  assert.equal(summary.observed.events.raw, 3)
  assert.equal(summary.observed.events.saves, 1)
  assert.deepEqual(summary.observed.events.leftOut, { git: 1, excluded: 0, ignored: 1 })
})

test('an ignored file does not exclude its folder or hide a later README from coverage', SLOW, async () => {
  const { root } = world({ '.gitignore': '*.log\n' })
  write(root, 'logs/one.log', 'test')
  const out = newOut()
  const fake = fakeWatch()
  let calls = 0
  const looker = ({ salt }) => ({
    look() {
      if (++calls !== 2) return instant()
      const paths = ['logs/README.md', 'logs/silent']
      return instant({ changed: true, paths, files: paths.map((p) => fileId(salt, p)), units: 2 })
    },
  })
  const run = watch({ root, out, ...quickWatch, recursive: false, watchWith: fake.watchWith, looker })
  await until('the baseline', () => looks(out).length === 1)
  write(root, 'logs/README.md', 'now included')
  write(root, 'logs/silent', 'no notification')
  const logs = fake.made.find((w) => w.root === path.join(root, 'logs'))
  try {
    assert.ok(logs)
    logs.hear('rename', 'README.md')
    await until('the next look', () => looks(out).length > 1, 5000)
  } finally {
    stopIt(out)
    await run
  }
  const row = looks(out)[1]
  assert.deepEqual(row.coverage.map((e) => [e.eligibility, e.named, e.saves]), [['eligible', 1, 1], ['eligible', 0, 0]])
  assert.equal(row.unseen, 1)
})

test('unreadable initial Git policy refuses startup without saying it is watching or printing a path', SLOW, async () => {
  const { root } = world()
  write(root, '.git/index', 'broken-index-PLANTED')
  const out = newOut()
  const result = await probe(root, out, ['--for', '0.02']).done
  assert.equal(result.code, 2)
  assert.match(result.stderr, /Git could not read the tracked paths and ignored folders .*watch did not start/)
  assert.doesNotMatch(result.stdout, /watching/)
  const all = result.stderr + result.stdout + everything(out)
  assert.ok(!all.includes(path.basename(root)))
  assert.ok(!all.includes('broken-index-PLANTED'))
  assert.ok(!fs.existsSync(path.join(out, 'summary.json')))
})

test('per-directory discovery inventories a burst of five files without inventing named callbacks', SLOW, async () => {
  const { root } = world()
  const out = newOut()
  const fake = fakeWatch()
  const run = watch({ root, out, forMs: 15_000, recursive: false, watchWith: fake.watchWith })
  await until('the listener', () => fake.made.length > 0)
  for (let i = 0; i < 5; i++) write(root, 'fresh/sub/' + i, 'made at once')
  fake.hear('rename', 'fresh')
  await until('the inventory', () => events(out).filter((e) => e.kind === 'inventory').length === 5, 5000)
  const sub = fake.made.find((w) => w.root === path.join(root, 'fresh/sub'))
  fs.unlinkSync(path.join(root, 'fresh/sub/0'))
  sub.hear('rename', '0')
  stopIt(out)
  const summary = await run
  const rows = events(out).filter((e) => e.kind === 'inventory')
  assert.ok(rows.every((e) => !e.same && e.raw === 0 && e.firstSeq === null && e.lastSeq === null))
  assert.equal(events(out).at(-1).gone, true)
  assert.equal(summary.observed.events.saves, 6)
  assert.equal(summary.observed.filesSaved, 5)
  assert.equal(summary.observed.events.transient, 0)
  assert.equal(summary.observed.events.raw, 2)
})

test('per-directory listeners close on disappearance and discard stale callbacks even with a bad index', SLOW, async () => {
  const { root } = world({ 'gone/file': 'before', 'other/file': 'also before' })
  const out = newOut()
  const fake = fakeWatch()
  const run = watch({ root, out, forMs: 15_000, recursive: false, watchWith: fake.watchWith })
  await until('three listeners', () => fake.made.length === 3)
  write(root, '.git/index', 'unreadable')
  fs.renameSync(path.join(root, 'gone'), path.join(root, 'elsewhere'))
  const gone = fake.made.find((w) => w.root === path.join(root, 'gone'))
  const other = fake.made.find((w) => w.root === path.join(root, 'other'))
  for (let i = 0; i < 100; i++) {
    gone.hear('rename', null)
    other.hear('rename', path.resolve(other.root))
  }
  assert.equal(gone.closed, true)
  assert.equal(other.closed, true)
  stopIt(out)
  const summary = await run
  assert.deepEqual(events(out), [])
  assert.equal(summary.observed.events.raw, 0)
  assert.equal(summary.observed.events.withoutName, 0)
  assert.ok(summary.observed.ignoreList.failed > 0)
})

test('per-directory refusal retries with capped backoff and creates only one reason to capture', SLOW, async () => {
  const { root } = world({ 'denied/file': 'x' })
  const out = newOut()
  const fake = fakeWatch()
  let tries = 0
  const watchWith = (folder, ...rest) => {
    if (folder !== root) {
      tries++
      throw Object.assign(new Error('denied-PLANTED'), { code: 'EPERM' })
    }
    return fake.watchWith(folder, ...rest)
  }
  const run = watch({ root, out, ...quickWatch, recursive: false, watchWith, restartMs: 10, ignoreMs: 200, looker: () => ({ look: () => instant() }) })
  await until('the last retry', () => tries === 6, 10_000)
  await sleep(650)
  stopIt(out)
  const summary = await run
  assert.equal(tries, 6)
  assert.deepEqual(jsonLines(out, 'watch.jsonl').filter((r) => r.watcher).map((r) => r.retryMs), [10, 20, 40, 80, 160, null])
  assert.equal(summary.observed.uncertainty.total, 1)
  assert.deepEqual(looks(out).map((r) => r.why), ['start'])
  assert.ok(!JSON.stringify(jsonLines(out, 'watch.jsonl')).includes('denied-PLANTED'))
})

test('only private capture data keeps the exact escaped patterns supplied to scan', SLOW, async () => {
  const { root } = world()
  const out = newOut()
  let scanned
  const looker = ({ exclude }) => {
    scanned = exclude
    return { look: () => instant() }
  }
  const name = 'PRIVATE[folder]'
  const run = watch({ root, out, ...quickWatch, exclude: [name], looker })
  await until('first look', () => looks(out).length > 0)
  stopIt(out)
  await run
  const saved = JSON.parse(fs.readFileSync(path.join(out, 'data', 'capture.json'), 'utf8'))
  assert.deepEqual(saved.exclude, scanned)
  assert.ok(saved.exclude.includes('PRIVATE\\[folder\\]'))
  assert.ok(saved.exclude.includes('node_modules'))
  for (const file of ['summary.json', 'watch.jsonl']) assert.ok(!fs.readFileSync(path.join(out, file), 'utf8').includes('PRIVATE'))
})

test('a throw while reporting a completed look leaves one terminal result and a summary', SLOW, async () => {
  const { root } = world()
  const out = newOut()
  const say = (line) => {
    if (line.includes('start pinned')) {
      stopIt(out)
      throw new Error('output-PLANTED')
    }
  }
  const summary = await watch({ root, out, ...quickWatch, say, looker: () => ({ look: () => instant() }) })
  assert.deepEqual(summaryOf(out), summary)
  assert.equal(summary.observed.captures.reportingFailures, 1)
  assert.equal(looks(out).length, 1)
  assert.equal(jsonLines(out, 'watch.jsonl').filter((r) => r.type === 'report-error').length, 1)
  assert.ok(!everything(out).includes('output-PLANTED'))
})

test('directory-only moves and removals trigger a final capture without inventing file saves', SLOW, async () => {
  const { root } = world({ 'src/nested/f': 'moved', 'old/nested/g': 'removed' })
  const out = newOut()
  const fake = fakeWatch()
  const run = watch({ root, out, forMs: 60_000, capture: true, recursive: true, watchWith: fake.watchWith,
    everyMs: 60_000, minGapMs: 60_000, quietMs: 60_000 })
  await until('the pin', () => looks(out).length === 1)
  git(root, 'mv', 'src', 'lib')
  fs.renameSync(path.join(root, 'old'), path.join(tmp('watch-moved'), 'outside'))
  fake.hear('rename', 'src')
  fake.hear('rename', 'lib')
  fake.hear('rename', 'old')
  stopIt(out)
  const summary = await run
  assert.deepEqual(looks(out).map((r) => r.why), ['start', 'stop'])
  assert.deepEqual(newest(out).names, ['lib/nested/f'])
  assert.ok(events(out).every((e) => e.dir && e.same))
  assert.equal(summary.observed.events.saves, 0)
  assert.equal(summary.observed.events.transient, 0)
  assert.equal(summary.observed.uncertainty.reasons.directory, 3)
  assert.equal(summary.observed.uncertainty.pending, 0)
})

test('compare opens the store a watch made: chain lists the same captures, with the units the probe counted', SLOW, async () => {
  const { root } = world({ 'a.txt': lines('1', '2', '3', '4', '5', '6', '7'), 'gone.txt': 'g\n' })
  const out = newOut()
  const { printed, done } = probe(root, out, QUICK)
  await until('the pin', () => printed.stdout.includes('pinned'))
  write(root, 'a.txt', lines('1', 'two', '3', '4', '5', 'six', '7'))
  await until('a changed capture', () => looks(out).some((l) => l.changed))
  fs.rmSync(path.join(root, 'gone.txt'))
  write(root, 'new.txt', 'n\n')
  write(root, 'node_modules/x.js', 'left out\n')
  await until('both later changes', () => looks(out).some((l) => l.sincePin?.units >= 4))
  stopIt(out)
  const ran = await done
  assert.equal(ran.code, 0, ran.stderr)

  const rows = looks(out)
  const data = path.join(out, 'data')
  // What `npm run compare -- chain` starts.
  const command = (...args) => node([path.join(import.meta.dirname, '..', '..', 'compare', 'src', 'main.ts'), ...args, '--root', root], { CENTIMANUS_DATA: data }).done
  const told = await command('chain')
  assert.equal(told.code, 0, told.stderr)
  assert.equal(told.stdout.split('\n').filter((l) => /^ *\d+ {2}\d{4}-/.test(l)).length, rows.length)
  assert.match(told.stdout, new RegExp(`\`run\` takes the chain up to capture ${rows.length - 1}\n`))

  const salt = Buffer.from(fs.readFileSync(path.join(data, 'salt'), 'utf8'), 'hex')
  const { steps } = chain({ root, data })
  assert.deepEqual(steps.map((s) => [s.commit, s.tree]), rows.map((r) => [r.commit, r.tree]))
  assert.deepEqual(steps.map((s) => [s.came.units, s.came.files.map((f) => fileId(salt, f)).sort()]), rows.map((r) => [r.units, r.files]))
  assert.equal(steps.reduce((n, s) => n + s.came.units, 0), 4)

  // `now` goes on from the same start and leaves out what the watch left out.
  const further = await command('now')
  assert.equal(further.code, 0, further.stderr)
  assert.match(further.stdout, /a\.txt:2/)
  assert.doesNotMatch(further.stdout, /node_modules/)
})

test('a watch\'s store is not pinned by hand: nothing moves, nothing left out gets in, and compare and the probe see no change', SLOW, async () => {
  const { root, data } = world({ 'a.txt': 'a\n' })
  write(root, 'dist/artifact.txt', 'built, and left out by the watch\n')
  const salt = Buffer.from('salt')
  const look = () => makeLooker({ root, data, salt, exclude: ['dist'] }).look()
  const command = (...args) => node([path.join(import.meta.dirname, '..', '..', 'compare', 'src', 'main.ts'), ...args, '--root', root], { CENTIMANUS_DATA: data }).done
  const objects = () => git(path.join(storeDir(data), 'store.git'), 'cat-file', '--batch-all-objects', '--batch-check=%(objectname)').split('\n')
  const head = () => fs.readFileSync(path.join(storeDir(data), 'store.git', 'refs', 'captures', 'head'), 'utf8')

  const first = look()
  assert.equal(first.capture, 'landed', first.failed)
  const before = head()
  const pinned = await command('pin')
  assert.equal(pinned.code, 2, pinned.stdout)
  assert.match(pinned.stderr, /a watch keeps the start in this store/)
  assert.equal(head(), before)
  assert.ok(objects().includes(git(root, 'hash-object', 'a.txt').trim()))
  assert.ok(!objects().includes(git(root, 'hash-object', 'dist/artifact.txt').trim()))

  const second = look()
  assert.deepEqual([second.capture, second.changed, second.sincePin], ['landed', false, { files: 0, units: 0 }])
  const told = await command('chain')
  assert.equal(told.code, 0, told.stderr)
  assert.match(told.stdout, /  the start\n/)
  assert.doesNotMatch(told.stdout, /unit/)
  const further = await command('now')
  assert.equal(further.code, 0, further.stderr)
  assert.match(further.stdout, /nothing has changed since the start/)
})

test('a store that has a start of its own takes no capture from a watch, and the reason is told', SLOW, () => {
  const { root, data } = world()
  pin({ root, data })
  const before = chain({ root, data }).steps.map((s) => s.commit)
  const seen = makeLooker({ root, data, salt: Buffer.from('salt') }).look()
  assert.deepEqual([seen.capture, seen.failed, seen.scans], ['failed', "the store has a start that is not a watch's", []])
  assert.deepEqual(chain({ root, data }).steps.map((s) => s.commit), before)
})

test('compare\'s state is kept when the analysis fails and when the capture thread dies, and a head git cannot read is no capture', SLOW, async () => {
  const { root, data } = world()
  const salt = Buffer.from('salt')
  const listed = () => chain({ root, data }).steps.map((s) => s.commit)
  const first = makeLooker({ root, data, salt }).look()
  write(root, 'a.txt', 'two\n')
  const partial = makeLooker({ root, data, salt, analyze: () => { throw new Error('no analysis') } }).look()
  assert.deepEqual([partial.capture, partial.analysis], ['landed', 'failed'])
  assert.equal(JSON.parse(fs.readFileSync(path.join(storeDir(data), 'state.json'), 'utf8')).finish.commit, partial.commit)
  assert.deepEqual(listed(), [first.commit, partial.commit])

  // The thread ends after the ref moved and before it kept anything.
  const state = path.join(storeDir(data), 'state.json')
  fs.rmSync(state)
  const create = (ask) => {
    const worker = new EventEmitter()
    const looker = makeLooker({ ...ask, progress: (value) => value.after === undefined && worker.emit('message', { progress: structuredClone(value) }) })
    worker.postMessage = () => {
      looker.look()
      fs.rmSync(state)
      worker.emit('exit', 1)
    }
    return worker
  }
  write(root, 'a.txt', 'three\n')
  const lost = await inWorker({ root, data, salt }, () => {}, create).look()
  assert.deepEqual([lost.capture, lost.workerLost], ['landed', true])
  assert.deepEqual(listed(), [first.commit, partial.commit, lost.commit])
  assert.equal(chain({ root, data }).finish, 2)

  fs.writeFileSync(path.join(storeDir(data), 'store.git', 'refs', 'captures', 'head'), 'no commit\n')
  const unread = makeLooker({ root, data, salt }).look()
  assert.deepEqual([unread.capture, unread.failed, unread.scans, unread.before], ['failed', 'git for-each-ref failed', [], undefined])
})
