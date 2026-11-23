#!/usr/bin/env node
// Is a reply ever billed twice by the inbox's sums? Read only.
//
//   node scripts/probes/reply-repeats.mjs [--top 15]
//
// Reads every transcript under ~/.claude/projects, less the folders named in
// docs/private/probe-skip.txt, and keeps of each assistant line only its message id, its request
// id and its four token counts. It prints counts, and folder names only in the per-session list.
//
// The inbox counts a reply once per file, by message id (server/src/usage.ts, server/src/run.ts).
// What this asks:
//   1. Inside one file, do a reply's lines ever disagree, and is the last line the largest?
//   2. Inside one session (the transcript plus its subagents, what cost.ts adds up), is a reply
//      in more than one file?
//   3. Inside one workflow run (what run.ts adds up), the same.
//   4. Across sessions, is a reply in more than one session's files?
//   5. When it is, does each line's own sessionId say which session wrote it first?

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'

const args = process.argv.slice(2)
const top = Number(args.includes('--top') ? args[args.indexOf('--top') + 1] : 15)
const root = path.join(os.homedir(), '.claude', 'projects')
let skip = []
try {
  skip = fs
    .readFileSync(path.join(import.meta.dirname, '..', '..', 'docs', 'private', 'probe-skip.txt'), 'utf8')
    .split('\n')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
} catch {
  console.error('no docs/private/probe-skip.txt: reading nothing')
  process.exit(2)
}

const KEYS = ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']
const sum = (c) => c[0] + c[1] + c[2] + c[3]

// One entry per file: which session it belongs to, what kind of file it is, and its replies.
const files = []
function walk(dir, project, session, kind, run) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (session === null) walk(full, project, e.name, 'agent', null)
      else if (e.name === 'workflows') walk(full, project, session, 'workflow', null)
      else if (kind === 'workflow' && run === null) walk(full, project, session, 'workflow', e.name)
      else walk(full, project, session, kind, run)
    } else if (e.name.endsWith('.jsonl') && e.name !== 'journal.jsonl') {
      if (session === null) files.push({ full, project, session: e.name.replace(/\.jsonl$/, ''), kind: 'main', run: null })
      else if (/^agent-.*\.jsonl$/.test(e.name)) files.push({ full, project, session, kind, run })
    }
  }
}
for (const project of fs.readdirSync(root)) {
  if (skip.some((s) => project.toLowerCase().includes(s))) continue
  walk(path.join(root, project), project, null, 'main', null)
}

let lines = 0
let disagree = 0
let lastNotLargest = 0
let lastShortBy = 0
let requestIdsDiffer = 0
// id -> [{ file index, counts }]
const where = new Map()

for (let i = 0; i < files.length; i++) {
  const last = new Map()
  const largest = new Map()
  const request = new Map()
  const own = new Map()
  const rl = readline.createInterface({ input: fs.createReadStream(files[i].full), crlfDelay: Infinity })
  for await (const raw of rl) {
    if (!raw.includes('"assistant"')) continue
    let j
    try {
      j = JSON.parse(raw)
    } catch {
      continue
    }
    const m = j?.message
    if (j.type !== 'assistant' || !m || typeof m.id !== 'string' || !m.usage || typeof m.usage !== 'object') continue
    lines += 1
    const c = KEYS.map((k) => (typeof m.usage[k] === 'number' ? m.usage[k] : 0))
    const before = last.get(m.id)
    if (before && before.some((n, k) => n !== c[k])) disagree += 1
    last.set(m.id, c)
    // Whether the line names the session whose file it is in. Null when it names none.
    own.set(m.id, typeof j.sessionId === 'string' ? j.sessionId === files[i].session : null)
    if (!largest.has(m.id) || sum(c) > sum(largest.get(m.id))) largest.set(m.id, c)
    if (typeof j.requestId === 'string') {
      if (request.has(m.id) && request.get(m.id) !== j.requestId) requestIdsDiffer += 1
      request.set(m.id, j.requestId)
    }
  }
  for (const [id, c] of last) {
    const big = sum(largest.get(id))
    if (big > sum(c)) {
      lastNotLargest += 1
      lastShortBy += big - sum(c)
    }
    const list = where.get(id)
    if (list) list.push({ i, c, own: own.get(id) })
    else where.set(id, [{ i, c, own: own.get(id) }])
  }
}

const sessionKey = (f) => `${f.project}/${f.session}`
let replies = 0
let billed = 0
const within = { replies: 0, extra: 0, tokens: 0, kinds: new Map() }
const inRun = { replies: 0, extra: 0, tokens: 0 }
const across = { replies: 0, extra: 0, tokens: 0, kinds: new Map() }
const differ = { replies: 0 }
// Of the replies in more than one session: how many files name themselves on the line.
const owners = new Map()
const alone = { own: 0, other: 0, none: 0 }
const bySession = new Map()
const bump = (map, key, n) => map.set(key, (map.get(key) ?? 0) + n)

for (const list of where.values()) {
  replies += 1
  for (const { i, c } of list) {
    billed += sum(c)
    const s = (bySession.get(sessionKey(files[i])) ?? { billed: 0, extra: 0 })
    s.billed += sum(c)
    bySession.set(sessionKey(files[i]), s)
  }
  if (list.length === 1) {
    if (files[list[0].i].kind === 'main') alone[list[0].own === null ? 'none' : list[0].own ? 'own' : 'other'] += 1
    continue
  }
  if (list.some((x) => x.c.some((n, k) => n !== list[0].c[k]))) differ.replies += 1

  // Group this reply's files by session.
  const groups = new Map()
  for (const x of list) {
    const key = sessionKey(files[x.i])
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(x)
  }
  for (const [key, g] of groups) {
    if (g.length < 2) continue
    const tokens = g.slice(1).reduce((n, x) => n + sum(x.c), 0)
    within.replies += 1
    within.extra += g.length - 1
    within.tokens += tokens
    bySession.get(key).extra += tokens
    bump(within.kinds, g.map((x) => files[x.i].kind).sort().join(' + '), 1)
    const runs = new Map()
    for (const x of g) if (files[x.i].run) bump(runs, files[x.i].run, 1)
    for (const n of runs.values()) {
      if (n < 2) continue
      inRun.replies += 1
      inRun.extra += n - 1
      inRun.tokens += (n - 1) * sum(g[0].c)
    }
  }
  if (groups.size > 1) {
    const mains = list.filter((x) => files[x.i].kind === 'main')
    const named = mains.filter((x) => x.own === true).length
    const unnamed = mains.filter((x) => x.own === null).length
    bump(owners, unnamed > 0 ? 'some line names no session' : `${named} of ${mains.length} files name themselves`, 1)
    across.replies += 1
    across.extra += groups.size - 1
    across.tokens += [...groups.values()].slice(1).reduce((n, g) => n + sum(g[0].c), 0)
    bump(across.kinds, [...groups.values()].map((g) => files[g[0].i].kind).sort().join(' + '), 1)
  }
}

const pct = (n, of) => (of === 0 ? '0%' : `${((100 * n) / of).toFixed(2)}%`)
const kinds = (map) => [...map.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}: ${n}`).join('; ') || 'none'

console.log(`${files.length} files in ${bySession.size} sessions: ${lines} assistant lines, ${replies} replies, ${billed} tokens as the inbox adds them`)
console.log('')
console.log('1. Inside one file')
console.log(`   line pairs of one reply that disagree: ${disagree}`)
console.log(`   replies whose last line is not their largest: ${lastNotLargest}, short by ${lastShortBy} tokens`)
console.log(`   line pairs of one reply with different request ids: ${requestIdsDiffer}`)
console.log('2. Inside one session, a reply in more than one file')
console.log(`   replies: ${within.replies}, extra copies: ${within.extra}, tokens counted again: ${within.tokens} (${pct(within.tokens, billed)} of all)`)
console.log(`   file kinds: ${kinds(within.kinds)}`)
console.log('3. Inside one workflow run')
console.log(`   replies: ${inRun.replies}, extra copies: ${inRun.extra}, tokens counted again: ${inRun.tokens}`)
console.log('4. Across sessions')
console.log(`   replies: ${across.replies}, extra copies: ${across.extra}, tokens in the later sessions: ${across.tokens} (${pct(across.tokens, billed)} of all)`)
console.log(`   file kinds: ${kinds(across.kinds)}`)
console.log(`   copies of one reply whose counts differ between files: ${differ.replies}`)
console.log('5. The sessionId on the line')
console.log(`   replies in one transcript only: ${alone.own} name that session, ${alone.other} name another, ${alone.none} name none`)
console.log(`   replies in more than one session: ${kinds(owners)}`)
console.log('')
console.log(`Sessions counting the most again, of ${[...bySession.values()].filter((s) => s.extra > 0).length} that count any:`)
for (const [key, s] of [...bySession.entries()].filter(([, s]) => s.extra > 0).sort((a, b) => b[1].extra - a[1].extra).slice(0, top)) {
  console.log(`   ${pct(s.extra, s.billed).padStart(7)}  ${String(s.extra).padStart(12)} of ${String(s.billed).padStart(13)}  ${key.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, (id) => id.slice(0, 8))}`)
}
