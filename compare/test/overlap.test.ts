// A run and the captures of its worktree at once: a run holds the store only as it is decided and as it
// becomes the last one, so what is captured while its cells run is kept, and the run is still of the
// finish it was asked for.

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { mock, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { checkout } from '../src/cell.ts'
import { chain, now, pin, run, show } from '../src/compare.ts'
import { openStore } from '../src/git.ts'
import { takeLock } from '../src/lock.ts'
import { capturesIn, PASS, picture, recipe, storeDir, tmp, world, write } from './helpers.ts'
import { BUILT, compared, linesOf, project } from './packages.ts'

type World = { root: string; data: string }

function two(): World {
  const w = world({ 'a.txt': 'a\n', 'b.txt': 'b\n' })
  pin(w)
  write(w.root, 'a.txt', 'A\n')
  write(w.root, 'b.txt', 'B\n')
  now(w)
  return w
}

type State = { pin: { commit: string }; finish: { commit: string; tree: string } | null; last: string | null }
const stateOf = (w: World): State => JSON.parse(fs.readFileSync(path.join(storeDir(w.data), 'state.json'), 'utf8')) as State
const four = (o: string): string[] => [o, o, o, o]

test('a capture taken between cells lands: the run keeps the finish it was asked for, and the state the later one', async () => {
  const w = two()
  const bound = stateOf(w).finish
  assert.ok(bound)
  const later: string[] = []
  const r = await run({
    ...w,
    a: [1],
    b: [2],
    recipe: recipe(PASS),
    during: (cell) => {
      if (cell === 'both') return
      write(w.root, 'a.txt', `after ${cell}\n`)
      later.push(now(w).finish.commit)
      assert.equal(chain(w).finish, 1 + later.length)
      assert.throws(() => show(w), new RegExp(`no run yet for this worktree\\. a run is on now: \`run\`, process ${process.pid}, `))
    },
  })
  assert.deepEqual(r.cells.map((c) => c.outcome), four('pass'))
  assert.equal(later.length, 3)
  assert.deepEqual([r.finish.commit, r.finish.tree, r.captures], [bound.commit, bound.tree, 2])
  assert.equal(r.cells[3]?.tree, bound.tree)
  assert.deepEqual([stateOf(w).finish?.commit, stateOf(w).last], [later[2], r.id])
  const shown = show(w)
  assert.deepEqual([shown.record.id, shown.moved, shown.on], [r.id, true, null])
})

test('a pin made while cells run is not moved back when the run ends', async () => {
  const w = two()
  let pinned = ''
  const r = await run({ ...w, a: [1], b: [2], recipe: recipe(PASS), during: (cell) => void (cell === 'A' && (pinned = pin(w).start.commit)) })
  assert.deepEqual([stateOf(w).pin.commit, stateOf(w).finish, stateOf(w).last], [pinned, null, r.id])
  assert.notEqual(r.start.commit, pinned)
})

test('one run at a time in a store: a second is refused and names the first, and nothing of it starts', async () => {
  const w = two()
  const ran = path.join(tmp('compare-seen'), 'ran')
  const other = recipe(`import fs from 'node:fs'\nfs.writeFileSync(${JSON.stringify(ran)}, '')\n${PASS}`)
  const refused: Promise<void>[] = []
  await run({
    ...w,
    a: [1],
    b: [2],
    recipe: recipe(PASS),
    during: (cell) => {
      if (cell === 'neither') refused.push(assert.rejects(run({ ...w, a: [1], b: [2], recipe: other }), new RegExp(`a run of this worktree is on, and there is one at a time: \`run\`, process ${process.pid}, started \\d{4}-`)))
    },
  })
  await Promise.all(refused)
  assert.equal(refused.length, 1)
  assert.equal(fs.existsSync(ran), false)
  assert.equal(fs.readdirSync(path.join(storeDir(w.data), 'runs')).length, 1)
  // It is given back, after a run that was refused too.
  await assert.rejects(run({ ...w, a: [1], b: [9], recipe: other }), /no unit #9/)
  assert.deepEqual(fs.readdirSync(storeDir(w.data)).filter((n) => /^(lock|running)/.test(n)), [])
})

test('what a killed run left of its lock is taken over, and that is said', async () => {
  const w = two()
  const { pid } = spawnSync(process.execPath, ['-e', ''], { windowsHide: true })
  write(path.join(storeDir(w.data), 'running'), 'holder.json', JSON.stringify({ command: 'run', pid, at: '2026-01-01T00:00:00.000Z' }))
  // It is no one's, so it is in no other command's way.
  now(w)
  const said: string[] = []
  await run({ ...w, a: [1], b: [2], recipe: recipe(PASS), say: (line) => said.push(line) })
  assert.deepEqual(said, [`took over the lock of \`run\`, process ${pid}, started 2026-01-01T00:00:00.000Z: that process is gone`])
})

// Another process takes the store's lock, as a capture does, and lets it go after a second. It is held
// when this returns, and the file says when it was let go.
function heldElsewhere(dir: string): string {
  const held = path.join(tmp('compare-seen'), 'held')
  const holds = `import fs from 'node:fs'
const { takeLock } = await import(${JSON.stringify(new URL('../src/lock.ts', import.meta.url).href)})
const release = takeLock(${JSON.stringify(dir)}, 'watch', () => {})
fs.writeFileSync(${JSON.stringify(held)}, '')
setTimeout(() => { fs.writeFileSync(${JSON.stringify(held)}, String(Date.now())); release() }, 1000)
`
  spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', holds], { stdio: 'ignore', windowsHide: true })
  const until = Date.now() + 20_000
  while (!fs.existsSync(held) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
  assert.ok(fs.existsSync(held), 'the other process has the lock')
  return held
}

// What a run says of its wait: once, however often it asks again.
const WAITS = /^the store is held by `watch`, process \d+, started \d{4}-\S+: waiting for it$/

test('a run that starts while another process has the store says so once, waits for it, and runs', async () => {
  const w = two()
  const held = heldElsewhere(storeDir(w.data))
  const said: string[] = []
  const r = await run({ ...w, a: [1], b: [2], recipe: recipe(PASS), say: (line) => said.push(line) })
  assert.ok(Number(fs.readFileSync(held, 'utf8')) > 0, 'the run was made after the lock was let go')
  assert.equal(said.length, 1, said.join('\n'))
  assert.match(said[0] ?? '', WAITS)
  assert.deepEqual(r.cells.map((c) => c.outcome), four('pass'))
})

test('a run that ends while another process has the store waits for it, and is then the last run', async () => {
  const w = two()
  let held = ''
  const said: string[] = []
  const r = await run({ ...w, a: [1], b: [2], recipe: recipe(PASS), say: (line) => said.push(line), during: (cell) => void (cell === 'both' && (held = heldElsewhere(storeDir(w.data)))) })
  assert.ok(Number(fs.readFileSync(held, 'utf8')) > 0, 'the run came to its end after the lock was let go')
  assert.equal(said.length, 1, said.join('\n'))
  assert.match(said[0] ?? '', WAITS)
  assert.equal(show(w).record.id, r.id)
})

test('a run that cannot have the store at its end says where it is kept, and moves nothing', async () => {
  const w = two()
  const before = stateOf(w)
  let release = (): void => {}
  const ended = run({ ...w, a: [1], b: [2], recipe: recipe(PASS), waitMs: 100, during: (cell) => void (cell === 'both' && (release = takeLock(storeDir(w.data), 'watch', () => {}))) })
  await assert.rejects(ended, (e: Error) => {
    const [id, ...more] = fs.readdirSync(path.join(storeDir(w.data), 'runs'))
    const dir = path.join(storeDir(w.data), 'runs', id as string)
    assert.equal(more.length, 0)
    assert.equal((JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8')) as { id: string }).id, id)
    return e.message.includes(dir) && /`watch`, process/.test(e.message)
  })
  release()
  assert.deepEqual(stateOf(w), before)
})

test('what an attempt has begun and not ended is under way while its run is on, and not interrupted', async () => {
  const w = two()
  const first = await run({ ...w, a: [1], b: [2], recipe: recipe(PASS) })
  const gate = tmp('compare-gate')
  const waits = `import fs from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
fs.writeFileSync(process.env.GATE + '/read', '')
for (const until = Date.now() + 30000; !fs.existsSync(process.env.GATE + '/go') && Date.now() < until; ) await sleep(20)
${PASS}`
  const going = run({ ...w, a: [1], b: [2], recipe: recipe(waits, { env: ['GATE'] }), env: { GATE: gate } })
  try {
    for (const until = Date.now() + 30_000; !fs.existsSync(path.join(gate, 'read')) && Date.now() < until; ) await sleep(20)
    const { record, interrupted, on } = show(w)
    assert.deepEqual([record.id, interrupted, on?.pid], [first.id, [], process.pid])
  } finally {
    write(gate, 'go', '')
  }
  const second = await going
  assert.deepEqual([show(w).record.id, show(w).on], [second.id, null])
})

// The folders and the file a run writes beside its cells. Everything else in the store is a capture's.
const RUNS_OWN = /^(runs|layers|artifacts|recipes|cells|installing|running)\/|^executions\.jsonl$/
const capturesOwn = (dir: string): Record<string, string> => Object.fromEntries(Object.entries(picture(dir)).filter(([name]) => !RUNS_OWN.test(name)))

test('from its first cell to its last a run writes nothing of the store that a capture writes', async () => {
  // B has a manifest of its own, so an install runs among the cells too.
  const p = project({}, { 'src/left.mjs': 'export const left = 6\n', 'vendor/glue/index.js': "export const glue = (parts) => parts.join('') + '\\n'\n" })
  const dir = storeDir(p.data)
  const seen: Record<string, string>[] = []
  const scratch: string[] = []
  const real = fs.mkdtempSync
  try {
    const r = await compared(p, BUILT, {
      b: [p.id('vendor/glue/index.js')],
      during: (cell) => {
        if (cell === 'neither') mock.method(fs, 'mkdtempSync', (prefix: string) => (scratch.push(prefix), real(prefix)))
        if (cell === 'neither' || cell === 'both') seen.push(capturesOwn(dir))
      },
    })
    assert.deepEqual(r.cells.map((c) => c.outcome), ['pass', 'pass', 'pass', 'pass'])
    const cells = scratch.filter((at) => at.includes(`${path.sep}cells${path.sep}${r.id}${path.sep}`))
    assert.ok(cells.length > 0)
    assert.deepEqual(scratch, cells, 'every scratch folder of a cell is among the cells')
  } finally {
    mock.restoreAll()
  }
  assert.ok(Object.keys(seen[0] ?? {}).length > 5)
  assert.deepEqual(seen[1], seen[0])
  // Every line was written whole: each is JSON, and each start has its end.
  const lines = linesOf(p)
  assert.deepEqual(lines.filter((l) => l.kind.endsWith('-start')).map((l) => l.id), lines.filter((l) => !l.kind.endsWith('-start')).map((l) => l.id))
  assert.equal(lines.length, 12)
})

test('a checkout has an index of its own: one that a capture left or holds in the store is not read, and not touched', () => {
  const store = openStore(tmp('compare-store'))
  const [made] = capturesIn(store, { 'a.txt': 'a\n', 'deep/b.txt': 'b\n' })
  for (const name of ['index', 'index.lock']) fs.writeFileSync(path.join(store.git, name), 'not an index')
  const before = picture(store.dir)
  const scratch = tmp('compare-cells')
  const folder = path.join(scratch, 'neither-1')
  checkout({ ...store, scratch }, made?.tree ?? '', folder)
  assert.deepEqual(Object.keys(picture(folder)).sort(), ['a.txt', 'deep/b.txt'])
  assert.deepEqual(picture(store.dir), before)
  assert.deepEqual(fs.readdirSync(scratch), ['neither-1'])
})
