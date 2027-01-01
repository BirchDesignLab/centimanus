// The order of a run's journal where no fallback is named: line for line what the engine at c108cff wrote, before
// seats could go either way (#102). And nothing is started once a run was ended. The seats are stand-ins, and
// nothing is paid for.
//
// fixtures/order.json was made by this very file in a checkout of c108cff, and is not made again to fit:
//   ORDER_RECORD=1 node --disable-warning=ExperimentalWarning --test engine/test/order.test.ts

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { JOURNAL_FILE, readJournal } from '../src/journal.ts'
import { run } from '../src/runtime.ts'
import type { RunSpec, SeatMap } from '../src/runtime.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { FakeReply } from '../src/seats/fake.ts'
import type { Limits } from '../src/seats/room.ts'
import type { SeatRequest } from '../src/seats/types.ts'
import { fixture, guard, limits, repo, tmp } from './helpers.ts'
import { lane } from './review-shape.ts'

const HOUR = 3_600_000
const CODEX = { seat: 'codex', model: 'gpt-x', effort: 'high' }
// Labels that begin with r are Codex's, all else is Claude's, and neither goes anywhere.
const MIX: SeatMap = { default: { seat: 'claude' }, rules: { 'r*': CODEX } }
type Reply = (req: SeatRequest, nth: number) => FakeReply
const refused = (until: number | null = null): FakeReply => ({ fail: 'refused', failure: 'exit', wall: { until } })
const far = (): Limits => limits(Date.now(), 10, 96)
const free = (): Limits => limits(Date.now(), 10, 10)

const ONE = "return await agent('x', { label: 'a1' })"
const THREE = "return await parallel([1, 2, 3].map((i) => () => agent('x' + i, { label: 'a' + i })))"
const TWO = "return await parallel([() => agent('x', { label: 'a1' }), () => agent('y', { label: 'r1' })])"
const BUILDER = "return await agent('x', { label: 'implementer' })"
// Codex's window fills while the first call is out.
const AFTER = `await agent('0', { label: 'a0' })\n${TWO}`

type Case = { body: string; map?: SeatMap; claude?: Reply; codex?: Reply; full?: 'from the start' | 'after the first'; linked?: boolean; cap?: number; own?: Partial<RunSpec> }
const CASES: Record<string, Case> = {
  'a word between calls that nobody awaited': { body: "phase('A')\nconst p = agent('x', { label: 'a1' })\nlog('after the call was asked')\nphase('B')\nconst q = agent('y', { label: 'r1' })\nlog('after the second')\nreturn await Promise.all([p, q])" },
  'three side by side': { body: THREE },
  "two side by side, and the second one's window is full for days": { body: TWO, full: 'from the start' },
  "two side by side, and the first one's window is full for days": { body: "return await parallel([() => agent('y', { label: 'r1' }), () => agent('x', { label: 'a1' })])", full: 'from the start' },
  'refused, and its reset is near': { body: ONE, claude: (_q, n) => (n === 1 ? refused(Date.now() + 30) : { output: 'ok' }) },
  'refused, and its reset is not known': { body: ONE, claude: () => refused() },
  'refused, and its reset is days away': { body: ONE, claude: () => refused(Date.now() + 48 * HOUR) },
  'three refused side by side': { body: THREE, claude: (_q, n) => (n <= 3 ? refused(Date.now() + 60) : { output: 'ok' }) },
  'Codex refused, and its reset is past the longest wait': { body: "return await agent('x', { label: 'r1' })", codex: () => ({ fail: "codex failed: You've hit your usage limit.", failure: 'exit' }), own: { holdMaxMs: 1000 } },
  'four side by side at a cap of two': { body: THREE.replace('3]', '3, 4]'), cap: 2 },
  'refused at the cap': { body: ONE, cap: 1, claude: () => refused(Date.now() + 10) },
  'three, one at a time': { body: THREE.replace("'a' + i", "(i === 2 ? 'r' : 'a') + i"), own: { maxAtOnce: 1 } },
  'one that cannot be started, twice': { body: ONE, claude: () => ({ unstarted: true }) },
  'a call that nobody awaits, and the script returns': { body: "agent('x', { label: 'a1' })\nreturn 'gone'" },
  'a call that nobody awaits, and the script throws': { body: "agent('x', { label: 'a1' })\nthrow new Error('boom')" },
  'a Codex builder in a linked worktree': { body: BUILDER, map: { default: CODEX }, linked: true },
  'a Claude builder in a linked worktree': { body: BUILDER, linked: true },
  'two side by side after the first filled the window of the second': { body: AFTER, full: 'after the first', claude: (q) => (q.label === 'a0' ? { output: 'ok' } : { output: 'late', afterMs: 200 }) },
  'the same, and the one that is out never comes back': { body: AFTER, full: 'after the first', claude: (q) => (q.label === 'a0' ? { output: 'ok' } : { never: true }) },
}

// `said`: what the terminal was told, in its order. `late`: calls that were started once the run was ended.
type Ran = { end: unknown; lines: string[]; said: string[]; late: number }
async function ran(c: Case): Promise<Ran> {
  const r = c.linked ? lane(true) : repo()
  const script = path.join(tmp('engine-script-'), 's.js')
  fs.writeFileSync(script, `export const meta = {\n  name: 's',\n}\n${c.body}\n`)
  const dir = path.join(r.dir, 'sandbox', 'engine', 'en_order')
  let [made, late] = [0, 0]
  const said: string[] = []
  const seat = (name: 'claude' | 'codex') => fakeSeat(name, (q, n) => {
    made += 1
    if (q.signal?.aborted) late += 1
    if (c.linked) fs.writeFileSync(path.join(r.dir, 'made.txt'), 'made\n')
    return c[name]?.(q, n) ?? { output: 'ok' }
  })
  const full = (): boolean => c.full === 'from the start' || (c.full === 'after the first' && made > 0)
  const end = await run({
    runId: 'en_order', script, args: {}, argsFile: null, seats: { claude: seat('claude'), codex: seat('codex') }, seatMap: c.map ?? MIX, cap: c.cap ?? 20,
    runDir: dir, cwd: r.dir, extraDirs: [], timeoutMs: 5000, say: (l) => said.push(l), lookMs: 5, holdSpareMs: 5, holdMaxMs: 5 * HOUR, seatCommits: Boolean(c.linked),
    guard: guard(r.data, { codexLimits: () => (full() ? far() : free()) }), ...c.own,
  })
  // No time, commit or place of this machine: of an error its first line.
  const plain = (s: string): string => s.replace(/(?:\\n|\n) {4}at [^"]*/g, '').replace(/\bcommitted [0-9a-f]{7}\b/g, 'committed <commit>').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>').replace(/\b[0-9a-f]{40}\b/g, '<commit>')
  const keys: unknown[] = []
  const lines = readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8')).map((l) => {
    if (l.key !== undefined && !keys.includes(l.key)) keys.push(l.key)
    const call = l.key === undefined ? null : `call ${keys.indexOf(l.key) + 1}`
    return plain([l.type, call, l.label, l.attempt, l.seat, l.model, l.how, l.ok, l.title, l.message, l.error, l.reason].filter((x) => x !== undefined && x !== null).join(' | '))
  })
  return { end: JSON.parse(plain(JSON.stringify(end))) as unknown, lines, said: said.map((l) => plain(l).replace(/\b\d+s\b/g, '<n>s')), late }
}

const FILE = fixture('order.json')
const kept = (): Record<string, Ran> => (fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : {}) as Record<string, Ran>
for (const [name, c] of Object.entries(CASES)) test(`with no fallback the journal is in the order it was: ${name}`, async () => {
  const got = await ran(c)
  if (process.env.ORDER_RECORD === '1') fs.writeFileSync(FILE, `${JSON.stringify({ ...kept(), [name]: got }, null, 1)}\n`)
  assert.deepEqual(got, kept()[name])
})
