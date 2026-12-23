// Codex wrote this file. It is the oracle compare/src/lineage.ts is held to, not product code: only a
// test reads it (compare/test/lineage.test.ts). The rule is what this does.
//
// Dependency-free, in-memory model. A capture is { [path]: Uint8Array[] }.
// Each record includes its LF, if any. Paths are exact keys, with filesystem
// policy (case, modes, legal names) left to the caller. Missing and [] differ.
//
// const plan = lineage([c0, c1, ...])
// plan.units: chain-local zero-based IDs, 1-based edges, zero-based ranges.
// Ordered by edge, destination path (source for deletes), then old offset.
// Each unit exposes {id, edge, path, kind, range, requires, inferred},
// plus from on moves. requires lists the direct reads, in ascending order.
// plan.closure(ids) returns the IDs that would be needed, including ids.
// plan.check(ids, held = []) checks both together, without adding anything.
// plan.replay(ids, held = []) returns {ok:true, files} or a diagnostic with
// outcome 'unknown'. It never returns partial bytes. Selections are iterables
// of IDs. Invalid IDs and malformed captures/ranges throw.
//
// Optional ranges[edge-1][path] = [[oldStart,oldCount,newStart,newCount], ...]
// takes the caller's exact -U0 boundaries. The deterministic fallback below
// is an LCS for small fixtures. It needn't share Git's duplicate tie breaks.

export function lines(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('expected bytes')
  const out = []
  let start = 0
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 10) continue
    out.push(bytes.subarray(start, i + 1))
    start = i + 1
  }
  if (start < bytes.length) out.push(bytes.subarray(start))
  return out
}

// One code unit per byte. No Unicode decoding, newline normalization or
// references to caller-owned buffers survive planning.
function snapshot(record) {
  return new Map(Object.entries(record).map(([path, rows]) => {
    if (!path || !Array.isArray(rows)) throw new TypeError('bad file')
    return [path, Array.from(rows, (bytes, i) => {
      if (!(bytes instanceof Uint8Array) || !bytes.length) throw new TypeError('empty or invalid line')
      const lf = bytes.indexOf(10)
      if (lf < 0 ? i !== rows.length - 1 : lf !== bytes.length - 1) {
        throw new TypeError('malformed byte line in ' + path)
      }
      let s = ''
      for (const b of bytes) s += String.fromCharCode(b)
      return s
    })]
  }))
}
function unpack(s) {
  const bytes = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i)
  return bytes
}
const equal = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])
const sorted = ids => [...new Set(ids)].filter(x => x !== null).sort((a, b) => a - b)
const raw = file => file.rows.map(r => r.s)
const mint = (rows, producer) => rows.map(s => ({ s, producer }))
const fresh = (rows, owner) => ({ rows, owner, gaps: Array(rows.length + 1).fill([]) })
const binary = rows => rows.some(s => s.includes('\0'))
const unterminated = rows => rows.length > 0 && !rows.at(-1).s.endsWith('\n')

// Strip equal ends, then take a longest common subsequence. Match first,
// prefer deleting on ties, and coalesce contiguous edits into one range.
function diff(a, b) {
  let head = 0, m = a.length, n = b.length
  while (head < m && head < n && a[head] === b[head]) head++
  while (m > head && n > head && a[m - 1] === b[n - 1]) { m--; n-- }
  if (head === m || head === n) return [[head, m - head, head, n - head]]
  const width = n - head + 1, size = (m - head + 1) * width
  if (size > 16_000_000) throw new RangeError('supply -U0 ranges for large rewrites')
  const dp = new Uint32Array(size)
  const at = (i, j) => (i - head) * width + j - head
  for (let i = m - 1; i >= head; i--) {
    for (let j = n - 1; j >= head; j--) {
      const k = at(i, j)
      dp[k] = a[i] === b[j] ? 1 + dp[k + width + 1] : Math.max(dp[k + width], dp[k + 1])
    }
  }
  const ranges = []
  let i = head, j = head
  while (i < m || j < n) {
    if (i < m && j < n && a[i] === b[j]) { i++; j++; continue }
    const start = i, dest = j
    while ((i < m || j < n) && (i === m || j === n || a[i] !== b[j])) {
      if (i < m && (j === n || dp[at(i + 1, j)] >= dp[at(i, j + 1)])) i++
      else j++
    }
    ranges.push([start, i - start, dest, j - dest])
  }
  return ranges
}

// Validate unchanged spans too. Coalesced hunks must be separated by at
// least one retained line. Never slide a supplied range to make it fit.
function validate(a, b, ranges) {
  let i = 0, j = 0
  for (const [k, r] of ranges.entries()) {
    const [p, d, q, n] = r
    if (r.length !== 4 || !r.every(x => Number.isSafeInteger(x) && x >= 0) ||
        p - i !== q - j || p - i < (k ? 1 : 0) || p + d > a.length || q + n > b.length ||
        !equal(a.slice(i, p), b.slice(j, q)) ||
        equal(a.slice(p, p + d), b.slice(q, q + n))) throw Error('invalid hunk')
    i = p + d
    j = q + n
  }
  if (!equal(a.slice(i), b.slice(j))) throw Error('incomplete hunk coverage')
}

// Conservative warning only. A changed record that also occurs on the
// opposite side may represent a different alignment. Remember touched
// occurrences, including the survivors of a duplicate deletion.
function markInferred(old, next, ranges, weak) {
  const before = new Set(raw(old)), after = new Set(next)
  const suspect = new Set()
  for (const [p, d, q, n] of ranges) {
    for (const row of old.rows.slice(p, p + d)) if (after.has(row.s)) suspect.add(row.s)
    for (const s of next.slice(q, q + n)) if (before.has(s)) suspect.add(s)
  }
  for (const row of old.rows) if (suspect.has(row.s)) weak.add(row)
  return suspect
}

function moves(before, after) {
  const groups = new Map(), moves = new Map()
  function add(path, rows, kind) {
    if (!rows.length) return
    const key = rows.join('')
    if (!groups.has(key)) groups.set(key, { removed: [], added: [] })
    groups.get(key)[kind].push(path)
  }
  for (const [p, file] of before) if (!after.has(p)) add(p, raw(file), 'removed')
  for (const [p, rows] of after) if (!before.has(p)) add(p, rows, 'added')
  for (const { removed, added } of groups.values()) {
    if (removed.length === 1 && added.length === 1) moves.set(added[0], removed[0])
  }
  return moves
}

// No replay by text. Each minted object is an immutable occurrence ID
// carrying its bytes. Both boundary sentinels are scoped to a file owner.
function locate(file, index, op) {
  if (!file || file.owner !== op.owner) return -1
  if (op.old.length) {
    const i = index.get(op.old[0])
    if (i === undefined || !op.old.every((r, k) => file.rows[i + k] === r)) return -1
    if (unterminated(op.put) && i + op.old.length !== file.rows.length) return -1
    return i
  }
  const i = op.left ? index.get(op.left) + 1 : 0
  return Number.isInteger(i) && file.rows[i] === op.right ? i : -1
}

function replace(file, pos, op) {
  const { rows, gaps, owner } = file, end = pos + op.old.length
  let between
  if (!op.put.length) {
    // Deleting creates adjacency. Keep both exterior joins, even when a
    // later replacement on just one side doesn't need them for itself.
    const joined = new Set([op.id])
    for (let i = pos; i <= end; i++) for (const id of gaps[i]) joined.add(id)
    between = [[...joined]]
  } else if (end === pos) {
    between = Array(op.put.length + 1).fill([])
  } else {
    between = [gaps[pos]].concat(Array(op.put.length - 1).fill([]), [gaps[end]])
  }
  return {
    owner, rows: rows.slice(0, pos).concat(op.put, rows.slice(end)),
    gaps: gaps.slice(0, pos).concat(between, gaps.slice(end + 1))
  }
}

// All hunks on an edge refer to its parent. Validate before publishing
// the new map. A malformed selection never yields a partial capture.
function applyEdge(files, ops) {
  const result = new Map(files), byPath = new Map()
  for (const op of ops) {
    if (op.kind === 'edit') {
      if (!byPath.has(op.path)) byPath.set(op.path, [])
      byPath.get(op.path).push(op)
      continue
    }
    if (op.kind !== 'create') {
      const path = op.from ?? op.path, file = files.get(path)
      if (!file || file.owner !== op.owner || !equal(file.rows, op.old)) return null
      result.delete(path)
    }
    if (op.kind !== 'delete') {
      if (op.kind !== 'whole' && files.has(op.path)) return null
      result.set(op.path, fresh(op.put, op.id))
    }
  }
  for (const [path, list] of byPath) {
    let file = files.get(path)
    if (!file) return null
    const index = new Map(file.rows.map((r, i) => [r, i]))
    let bound = Infinity
    for (let k = list.length - 1; k >= 0; k--) {
      const op = list[k], pos = locate(files.get(path), index, op)
      if (pos < 0 || pos + op.old.length > bound) return null
      file = replace(file, pos, op)
      bound = pos
    }
    result.set(path, file)
  }
  return result
}

export function lineage(captures, ranges = []) {
  if (!Array.isArray(captures) || !captures.length) throw new TypeError('missing c0')
  if (!Array.isArray(ranges) || ranges.length >= captures.length) throw new TypeError('invalid range edges')
  const base = new Map(), absent = new Map(), weak = new Set()
  const ops = [], edges = []
  for (const [path, rows] of snapshot(captures[0])) base.set(path, fresh(mint(rows, null), null))
  let files = base
  for (let edge = 1; edge < captures.length; edge++) {
    const next = snapshot(captures[edge])
    const moved = moves(files, next), sources = new Set(moved.values())
    const step = [], hints = new Map(Object.entries(ranges[edge - 1] ?? {}))
    function record(path, kind, file, nextRows, range, from, suspect) {
      const [p, d, q, n] = range, id = ops.length
      const old = file ? file.rows.slice(p, p + d) : []
      const put = mint(nextRows.slice(q, q + n), id)
      const owner = file?.owner ?? null
      const left = file?.rows[p - 1], right = file?.rows[p + d]
      const deps = new Set([owner])
      let inferred = put.some(r => suspect?.has(r.s))
      function read(r) {
        if (!r) return
        deps.add(r.producer)
        if (weak.has(r)) inferred = true
      }
      function gap(i) {
        for (const x of file.gaps[i]) deps.add(x)
      }
      for (const r of old) read(r)
      if (kind !== 'edit') {
        if (file) for (let i = 0; i <= d; i++) gap(i)
        if (kind === 'move' || kind === 'create') deps.add(absent.get(path) ?? null)
      } else if (!d) {
        read(left)
        read(right)
        gap(p)
      } else {
        for (let i = p + 1; i < p + d; i++) gap(i)
        // An unterminated last record cannot be placed before a restored
        // tail. Otherwise two distinct byte lines silently fuse.
        if (unterminated(put)) gap(p + d)
      }
      const requires = sorted(deps)
      inferred ||= requires.some(x => ops[x].inferred)
      const op = { id, edge, kind, path, from, range: range.slice(), requires, inferred,
        old, put, owner, left, right }
      step.push(op)
      ops.push(op)
    }
    for (const path of [...new Set([...files.keys(), ...next.keys()])].sort()) {
      if (sources.has(path)) continue
      const from = moved.get(path)
      const file = files.get(from ?? path), rows = next.get(path)
      const before = file ? raw(file) : []
      if (file && rows && !from && equal(before, rows)) continue
      const kind = from ? 'move' : !file ? 'create' : !rows ? 'delete'
        : binary(before) || binary(rows) ? 'whole' : 'edit'
      if (kind !== 'edit') {
        record(path, kind, file, rows ?? [], [0, before.length, 0, rows?.length ?? 0], from)
        continue
      }
      const hunks = hints.has(path) ? hints.get(path) : diff(before, rows)
      hints.delete(path)
      validate(before, rows, hunks)
      const suspect = markInferred(file, rows, hunks, weak)
      for (const h of hunks) record(path, 'edit', file, rows, h, undefined, suspect)
    }
    if (hints.size) throw Error('unexpected range path on edge ' + edge)
    for (const op of step) {
      if (op.kind === 'move' || op.kind === 'delete') absent.set(op.from ?? op.path, op.id)
    }
    files = applyEdge(files, step)
    if (!files || files.size !== next.size) throw Error('bad replay on edge ' + edge)
    for (const [p, rows] of next) {
      if (!files.has(p) || !equal(raw(files.get(p)), rows)) throw Error('bad replay of ' + p)
    }
    edges.push(step)
  }

  function selection(ids, held) {
    const chosen = new Set([...ids, ...held])
    for (const id of chosen) {
      if (!Number.isSafeInteger(id) || !ops[id]) throw new RangeError('unknown unit')
    }
    return chosen
  }
  function closure(ids, held = []) {
    const needed = selection(ids, held)
    for (const id of needed) for (const dep of ops[id].requires) needed.add(dep)
    return sorted(needed)
  }
  function check(ids, held = []) {
    const chosen = selection(ids, held)
    const missing = closure(chosen).filter(id => !chosen.has(id))
    if (!missing.length) return { ok: true }
    // Show a complete chain from a requested unit to the earliest missing
    // prerequisite, including intermediate units even if some are held.
    const target = missing[0], via = new Map([[target, null]])
    for (let i = target + 1; i < ops.length; i++) {
      const parent = ops[i].requires.find(x => via.has(x))
      if (parent !== undefined) via.set(i, parent)
    }
    const chain = []
    let id = sorted(chosen).find(x => via.has(x))
    while (id != null) { chain.push(id); id = via.get(id) }
    return { ok: false, reason: 'requires', outcome: 'unknown', missing, chain }
  }
  function replay(ids, held = []) {
    const chosen = selection(ids, held), status = check(chosen)
    if (!status.ok) return status
    let here = base
    for (const step of edges) {
      const selected = step.filter(op => chosen.has(op.id))
      if (!selected.length) continue
      here = applyEdge(here, selected)
      if (!here) return { ok: false, reason: 'preimage', outcome: 'unknown', edge: selected[0].edge }
    }
    return { ok: true, files: Object.fromEntries(Array.from(here, ([path, file]) =>
      [path, file.rows.map(r => unpack(r.s))])) }
  }

  const units = ops.map(({ id, edge, kind, path, from, range, requires, inferred }) =>
    ({ id, edge, kind, path, ...(from ? { from } : {}), range: range.slice(),
      requires: requires.slice(), inferred }))
  return { units, closure, check, replay }
}
