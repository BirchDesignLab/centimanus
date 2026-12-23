// Codex wrote this file. It is the oracle compare/src/lineage.ts is held to, not product code: only a
// test reads it (compare/test/lineage.test.ts). verify(port) is what a port must pass.
//
// node lineage-verify.mjs                 run dependency-free checks
// node lineage-verify.mjs --history       reproduce the review (Git required)
// node lineage-verify.mjs --history HEAD  measure another tip
// import { verify } from './lineage-verify.mjs' and call verify(yourLineage)
// with an adapter implementing the contract at the top of lineage-ref.mjs.
// Only --history touches Git. The random oracle works entirely in memory.
import assert from 'node:assert/strict'
import { lineage as reference, lines } from './lineage-ref.mjs'

function prefixes(plan, captures) {
  for (const [edge, expected] of captures.entries()) {
    const ids = plan.units.filter(u => u.edge <= edge).map(u => u.id)
    assert.deepEqual(plan.replay(ids), { ok: true, files: expected }, 'prefix ' + edge)
  }
}

// The expected states and the hand-written edits below do not use the
// reference splitter, diff, occurrence IDs or replay implementation.
const utf8 = new TextEncoder()
function file(s) {
  const rows = s.match(/[^\n]*\n|[^\n]+$/g) ?? []
  return rows.map(x => utf8.encode(x))
}
const one = s => ({ p: file(s) })
const deps = p => p.units.map(u => u.requires)
function exact(p, ids, expected, held = []) {
  assert.deepEqual(p.replay(ids, held), { ok: true, files: expected })
}
function blocked(p, ids, missing, held = []) {
  for (const result of [p.check(ids, held), p.replay(ids, held)]) {
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'requires')
    assert.equal(result.outcome, 'unknown')
    assert.equal('files' in result, false)
    assert.deepEqual(result.missing, missing)
    assert.ok([...ids, ...held].includes(result.chain[0]))
    assert.ok(missing.includes(result.chain.at(-1)))
    for (let k = 1; k < result.chain.length; k++) {
      assert.ok(p.units[result.chain[k - 1]].requires.includes(result.chain[k]))
    }
  }
}

function examples(port) {
  let tested = 0
  function fixture(captures, requires, hints) {
    const p = port(captures, hints)
    assert.deepEqual(deps(p), requires)
    prefixes(p, captures)
    tested++
    return p
  }
  const text = (values, requires, hints) => fixture(values.map(one), requires, hints)
  const pay = text(['top\ntail\n', 'top\npay(1)\ntail\n', 'top\npay(2)\ntail\n'], [[], [0]])
  blocked(pay, [1], [0])
  blocked(pay, [], [0], [1])
  exact(pay, [1], one('top\npay(2)\ntail\n'), [0])
  exact(pay, [0], one('top\npay(1)\ntail\n'))
  assert.throws(() => pay.replay([2]))
  assert.throws(() => pay.closure([-1]))

  const limit = text([1, 2, 3, 1, 4].map(n => 'limit=' + n), [[], [0], [1], [2]])
  assert.deepEqual(limit.closure([3, 3]), [0, 1, 2, 3])
  assert.deepEqual(limit.check([2]).chain, [2, 1, 0])
  blocked(limit, [2], [0, 1])
  blocked(limit, [3], [0, 1], [2])
  exact(limit, [1, 0], one('limit=3'))

  // Equal bytes permit different histories. A supplied alignment controls
  // which occurrence survives, even though the final snapshots are identical.
  const dup = ['x\nx\n', 'x\n', 'v\n']
  for (const pos of [0, 1]) {
    const p = text(dup, [[], []], [{ p: [[pos, 1, pos, 0]] }])
    assert.equal(p.units[0].inferred, true)
    assert.equal(p.units[1].inferred, true)
    exact(p, [1], one(pos ? 'v\nx\n' : 'x\nv\n'))
  }
  const prefix = text(['x\nx\n', 'p\nx\nx\n', 'p\nx\nX\n'], [[], []])
  exact(prefix, [1], one('x\nX\n'))
  const between = text(['a\nb\n', 'a\nx\nb\n', 'A\nx\nB\n'], [[], [], []])
  exact(between, [1, 2], one('A\nB\n'))
  const wrapped = text(['pay(1)\n', 'f {\npay(1)\n}\n', 'f {\npay(2)\n}\n'], [[], [], []])
  exact(wrapped, [2], one('pay(2)\n'))

  const gap = text(['x\ny\nz\n', 'x\nz\n', 'x\nq\nz\n'], [[], [0]])
  blocked(gap, [1], [0])
  text(['x\ny\nz\n', 'x\nz\n', 'both\n'], [[], [0]])
  const join = text(['x\ny\nz\n', 'x\nz\n', 'u\nz\n', 'u\nq\nz\n'], [[], [], [0, 1]])
  exact(join, [1], one('u\ny\nz\n'))
  blocked(join, [1, 2], [0])
  const anchors = text(['', 'a\n', 'a\nb\n', 'a\nx\nb\n'], [[], [0], [0, 1]])
  blocked(anchors, [0, 2], [1])
  text(['x\n', 'x\ny\n', 'x\n', 'x\nz\n'], [[], [0], [1]])

  // Restoring an omitted tail after an unterminated replacement would fuse
  // records. Ordinary LF-terminated replacements must remain independent.
  const eof = text(['x\ny\n', 'x\n', 'x'], [[], [0]])
  blocked(eof, [1], [0])
  const terminated = text(['x\ny\n', 'x\n', 'X\n'], [[], []])
  exact(terminated, [1], one('X\ny\n'))
  const cr = text(['a\r\nz', 'P\na\r\nz\n', 'P\na\r\nz\n'], [[], []])
  exact(cr, [0], one('P\na\r\nz'))
  exact(cr, [1], one('a\r\nz\n'))
  text(['same', 'same'], [])
  fixture([{}], [])
  const lifetime = fixture([one('a'), {}, one('a'), { q: file('a') }, { q: file('b') }],
    [[], [0], [1], [2]])
  assert.deepEqual(lifetime.units.map(u => u.kind), ['delete', 'create', 'move', 'edit'])
  assert.equal(lifetime.units[2].from, 'p')
  blocked(lifetime, [2], [0, 1])
  const move = fixture([one('a\nb\nc'), one('A\nb\nC'), { q: file('A\nb\nC') }],
    [[], [], [0, 1]])
  blocked(move, [0, 2], [1])
  fixture([one('a\nb\n'), one('b\n'), {}], [[], [0]])
  const flags = fixture([one(''), { q: [] }], [[], []])
  exact(flags, [1], { p: [], q: [] })
  const copies = fixture([{ a: file('x'), b: file('x') }, { c: file('x') }], [[], [], []])
  assert.deepEqual(copies.units.map(u => u.kind), ['delete', 'delete', 'create'])
  const binary = text(['a\0\nb\nc', 'z\0\nb\nd'], [[]])
  assert.equal(binary.units[0].kind, 'whole')

  const bytes = Uint8Array.of(255, 13, 10, 254)
  const raw = fixture([{ p: [bytes.subarray(0, 3), bytes.subarray(3)] }, one('z\n')], [[]])
  bytes.fill(0)
  const before = { p: [Uint8Array.of(255, 13, 10), Uint8Array.of(254)] }
  exact(raw, [], before)
  raw.replay([]).files.p[0].fill(0)
  exact(raw, [], before)
  assert.throws(() => port([one('x'), one('y')], [{ p: [] }]))
  assert.throws(() => port([one('x'), one('y')], [{ p: [[1, 1, 0, 1]] }]))
  assert.throws(() => port([one('x')], [{ p: [[0, 1, 0, 1]] }]))
  assert.throws(() => port([{ p: [utf8.encode('no LF'), utf8.encode('tail')] }]))
  return tested
}

// Hand oracle. Generate the edit script BEFORE asking a port to diff any
// captures. A separate paper model retains every line ever written in a
// single ordered list per path, including crossed-out lines. Selecting a
// subset is just filtering that list by birth and erasure. No splicing,
// anchor search, hunk matching, or production dependency graph at replay.
const seed = 0x51a7c0de
function generator(initial) {
  let x = initial >>> 0
  return n => {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    return (x >>> 0) % n
  }
}
const bit = id => 1 << id
const idsOf = mask => {
  const ids = []
  for (let k = 0; mask; k++, mask >>>= 1) if (mask & 1) ids.push(k)
  return ids
}
const paths = ['p', 'q']
function script(pick, repeated, size) {
  let serial = 0
  function token(born, last, allowCopy) {
    const tag = allowCopy && repeated && pick(3) ? 'same' : '#' + ++serial
    const eol = last && !pick(4) ? '' : pick(3) ? '\n' : '\r\n'
    return { born, erased: -1, bytes: utf8.encode(tag + eol) }
  }
  const live = {}, paper = {}
  for (const path of paths) {
    const n = pick(6)
    live[path] = Array.from({ length: n }, (_, i) => token(-1, i === n - 1, true))
    paper[path] = live[path].slice()
  }
  const state = () => Object.fromEntries(paths.map(path => [path, live[path].map(t => t.bytes)]))
  const captures = [state()], hints = [], edits = [], needs = []
  while (edits.length < size) {
    const edge = captures.length, ranges = {}
    const changed = size - edits.length >= 2 && !pick(4) ? paths : [paths[pick(2)]]
    for (const path of changed) {
      const rows = live[path], all = paper[path], len = rows.length
      const noLF = len && rows.at(-1).bytes.at(-1) !== 10
      const split = !repeated && len > 1 && changed.length === 1 && size - edits.length > 1 && !pick(3)
      const mid = split ? pick(len - 1) : 0
      const pieces = split ? [[0, mid], [mid + 1, len]] : [[0, len]]
      ranges[path] = []
      let delta = 0
      const work = []
      for (const [lo, hi] of pieces) {
        const id = edits.length
        let p = lo + pick(hi - lo + 1)
        if (noLF && p === len) p--
        const d = noLF && p === len - 1 ? 1 : pick(Math.min(3, hi - p) + 1)
        const n = d ? pick(4) : 1 + pick(3)
        const old = rows.slice(p, p + d)
        const put = Array.from({ length: n }, (_, j) =>
          token(id, p + d === len && j + 1 === n, !d || j > 0))
        const range = [p, d, p + delta, n]
        ranges[path].push(range)
        edits.push({ path, edge, range })
        delta += n - d

        // A line needs its writer. In a contiguous read, intervening
        // crossed-out lines need their erasers. This derives transitive
        // prerequisites without creating or merging any gap objects.
        const left = d ? old[0] : rows[p - 1]
        const right = d ? (n && put.at(-1).bytes.at(-1) !== 10 ? undefined : old.at(-1)) : rows[p]
        let required = bit(id)
        for (const t of d ? old : [left, right]) {
          if (t && t.born >= 0) required |= needs[t.born]
        }
        const low = left ? all.indexOf(left) : -1, high = right ? all.indexOf(right) : all.length
        for (const t of all.slice(low + 1, high)) if (t.erased >= 0) required |= needs[t.erased]
        needs.push(required)
        work.push({ id, p, d, old, put })
      }
      for (const { id, p, d, old, put } of work.reverse()) {
        const place = rows[p] ? all.indexOf(rows[p]) : all.length
        for (const t of old) t.erased = id
        all.splice(place, 0, ...put)
        rows.splice(p, d, ...put)
      }
    }
    hints.push(ranges)
    captures.push(state())
  }
  function hand(mask) {
    return Object.fromEntries(paths.map(path => [path, paper[path].filter(t =>
      (t.born < 0 || mask & bit(t.born)) && (t.erased < 0 || !(mask & bit(t.erased))))
      .map(t => t.bytes)]))
  }
  return { captures, hints: repeated ? hints : undefined, edits, needs, hand }
}

function randomChains(port, count = 512, initial = seed) {
  const pick = generator(initial)
  let selections = 0, closed = 0, prefixesChecked = 0
  for (let i = 0; i < count; i++) {
    const size = 3 + pick(7)
    const { captures, hints, edits, needs, hand } = script(pick, i % 2 === 1, size)
    const label = 'seed ' + initial.toString(16) + ', chain ' + i
    const original = structuredClone(captures)
    const plan = port(captures, hints)
    assert.deepEqual(captures, original, label)
    assert.equal(plan.units.length, size, label)
    const graph = []
    for (const [id, u] of plan.units.entries()) {
      const { path, edge, range } = u
      assert.equal(u.id, id, label)
      assert.deepEqual({ path, edge, range }, edits[id], label)
      let implied = bit(id)
      for (const dep of u.requires) {
        assert.ok(Number.isInteger(dep) && dep >= 0 && edits[dep].edge < edge, label)
        implied |= graph[dep]
      }
      assert.equal(implied, needs[id], label + ', unit ' + id)
      graph.push(implied)
    }
    prefixes(plan, original)
    prefixesChecked += original.length
    for (let mask = 0; mask < bit(size); mask++) {
      selections++
      const context = label + ', mask ' + mask
      const ids = idsOf(mask)
      const wanted = ids.reduce((all, id) => all | needs[id], 0)
      assert.deepEqual(plan.closure(ids), idsOf(wanted), context)
      if (wanted !== mask) {
        blocked(plan, ids, idsOf(wanted & ~mask))
        continue
      }
      closed++
      assert.equal(plan.check(ids).ok, true, context)
      const actual = plan.replay(ids)
      assert.equal(actual.ok, true, context)
      assert.deepEqual(actual.files, hand(mask), context)
    }
  }
  return { chains: count, prefixes: prefixesChecked, selections, closed, blocked: selections - closed }
}

// Optional, independent of verify(). Only git log and git show, anchored
// to the same commit for all three histories. Run here with --history.
async function history(revision = '22f4a3f5a89d2d6bea836976ce4e27959b3f3584') {
  if (!/^(HEAD|[0-9a-f]{7,64})$/.test(revision)) throw Error('expected a commit ID or HEAD')
  const { execFileSync } = await import('node:child_process')
  const git = (...args) => execFileSync('git', ['--no-pager', '--no-optional-locks', ...args], {
    cwd: new URL('../../../', import.meta.url), windowsHide: true,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, maxBuffer: 16 << 20
  })
  const head = git('log', '-1', '--format=%H', revision).toString().trim()
  console.log('Pinned', head)
  for (const path of ['server/src/view.ts', 'engine/src/runtime.ts', 'wire/src/wire.ts']) {
    const commits = git('log', '-40', '--format=%H', head, '--', path)
      .toString().trim().split(/\s+/).filter(Boolean).reverse()
    assert.ok(commits.length)
    const captures = [], hints = []
    for (const hash of commits) {
      const blob = git('show', '--no-textconv', '--no-ext-diff', hash + ':' + path)
      captures.push({ [path]: lines(blob).map(b => new Uint8Array(b)) })
      if (captures.length === 1) continue
      const patch = git('show', '--format=', '--no-color', '--no-ext-diff', '--no-textconv',
        '--no-renames', '--diff-algorithm=myers', '--indent-heuristic',
        '--inter-hunk-context=0', '-U0', hash, '--', path)
      const ranges = []
      for (const line of patch.toString('latin1').split('\n')) {
        const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
        if (!h) continue
        const d = Number(h[2] ?? 1), n = Number(h[4] ?? 1)
        ranges.push([Number(h[1]) - (d ? 1 : 0), d, Number(h[3]) - (n ? 1 : 0), n])
      }
      hints.push({ [path]: ranges })
    }
    const plan = reference(captures, hints)
    prefixes(plan, captures)
    console.log(path, commits.length, commits[0].slice(0, 7), commits.at(-1).slice(0, 7))
    console.log('Git -U0', metrics(plan, true))
    console.log('Fixture LCS', metrics(reference(captures)))
  }
}

function metrics(plan, verifyCells = false) {
  const { units } = plan
  const closures = units.map(u => new Set(plan.closure([u.id])))
  const used = new Set(units.flatMap(u => u.requires))
  const contexts = new Set(), heldCounts = []
  function tryCell(ids) {
    const key = ids.sort((a, b) => a - b).join(',')
    if (contexts.has(key)) return
    contexts.add(key)
    const result = plan.replay(ids)
    assert.ok(result.ok, 'blocked ' + key)
  }
  let atFinish = 0
  let independent = 0, crossPairs = 0, crossIndependent = 0, fromBase = 0
  for (const u of units) {
    for (const v of units.slice(0, u.id)) {
      const cross = u.edge !== v.edge
      if (cross) crossPairs++
      // v precedes u, so only u can transitively need the other. With
      // everything else on, both must also have no dependents. With
      // everything else off, neither can have any prerequisite.
      if (closures[u.id].has(v.id)) continue
      independent++
      if (!used.has(u.id) && !used.has(v.id)) atFinish++
      if (cross) crossIndependent++
      const held = new Set([...closures[u.id], ...closures[v.id]])
      held.delete(u.id)
      held.delete(v.id)
      heldCounts.push(held.size)
      if (verifyCells) {
        tryCell([...held])
        tryCell([...held, u.id])
        tryCell([...held, v.id])
        tryCell([...held, u.id, v.id])
      }
      if (!u.requires.length && !v.requires.length) fromBase++
    }
  }
  heldCounts.sort((a, b) => a - b)
  const mid = (heldCounts.length - 1) / 2
  const medianHeld = heldCounts.length ? (heldCounts[Math.floor(mid)] + heldCounts[Math.ceil(mid)]) / 2 : 0
  return {
    units: units.length, dependent: units.filter(u => u.requires.length).length,
    largest: Math.max(0, ...closures.map(c => c.size)),
    pairs: units.length * (units.length - 1) / 2, independent, fromBase,
    crossPairs, crossIndependent, atFinish,
    medianHeld, maxHeld: heldCounts.at(-1),
    ...(verifyCells && { replayedSelections: contexts.size })
  }
}

export function verify(port = reference) {
  const fixtures = examples(port)
  return { fixtures, seed: '0x' + seed.toString(16), ...randomChains(port) }
}

if (import.meta.main) {
  if (process.argv[2] === '--history') await history(process.argv[3])
  else console.log('PASS', verify())
}
