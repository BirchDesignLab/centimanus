import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { buildRun, cutRun, readReplies, RUN_SLICE_MS, type RunInput } from '../src/run.ts'
import type { Run, RunAgent, RunOutcome } from '../src/types.ts'
import { at, prepare, taskOf, tokensOf, type Moment } from '../../web/src/run/model.ts'
import { sayCost } from '../../web/src/run/say.ts'
import { sectionMarks, type Plot, type SectionMarks, type SectionText } from '../../web/src/run/section.ts'
import { lineMarks } from '../../web/src/run/line.ts'
import { foldAt, foldHeight, foldProgress, foldShapes } from '../../web/src/run/fold.ts'

// The widths the sheet gives the picture: 752 at desktop, 333 on a 375 px phone.
const DESK = { width: 752, height: 440 }
const PHONE = { width: 333, height: 560 }

// Made-up runs, in the Run's own shape. Times are seconds after T0; the first agent starts at T0.

const T0 = Date.UTC(2026, 10, 22, 14, 0, 0)
const sec = (s: number): number => T0 + s * 1000

interface Spec {
  label?: string
  phase?: string
  start: number | null
  end: number
  state?: RunAgent['state']
  outcome?: RunOutcome
  held?: RunAgent['held']
  tokens?: number
}

let ids = 0
function agent(s: Spec): RunAgent {
  const start = s.start === null ? null : sec(s.start)
  const end = s.start === null ? null : sec(s.end)
  const state = s.state ?? 'returned'
  const back = state === 'returned'
  const amount = s.tokens ?? 60_000
  const k0 = Math.floor((s.start ?? 0) / 10)
  const k1 = Math.max(k0, Math.ceil(s.end / 10) - 1)
  const n = k1 - k0 + 1
  const burn: RunAgent['burn'] = Array.from({ length: n }, (_, i) => [k0 + i, amount / n, 0, 0, 0])
  return {
    id: `x${++ids}`,
    label: s.label ?? '',
    phase: s.phase ?? '',
    model: 'opus',
    start,
    end,
    state,
    seenAt: end,
    outcome: back ? (s.held ? 'blocked' : (s.outcome ?? 'done')) : null,
    fails: null,
    of: null,
    what: null,
    asks: 0,
    wants: 0,
    held: back ? (s.held ?? null) : null,
    usageKnown: true,
    tokens: { input: amount, output: 0, cacheRead: 0, cacheWrite: 0 },
    burn,
    hook: { start, stop: end },
    vendor: 'claude',
    effort: null,
    attempt: 1,
    denials: null,
    task: null,
    group: null,
    unended: false,
  }
}

function makeRun(specs: Spec[], o: { endedAt?: number } = {}): Run {
  const agents = specs.map(agent)
  const times = agents.flatMap((a) => [a.start, a.end]).filter((v): v is number => v !== null)
  const endedAt = o.endedAt === undefined ? null : sec(o.endedAt)
  return {
    id: 'wf_test',
    source: 'workflow',
    openedAt: null,
    how: null,
    endedWhy: null,
    name: endedAt === null ? null : 'test',
    nameAt: endedAt,
    state: endedAt === null ? 'running' : 'ended',
    status: endedAt === null ? null : 'completed',
    unconfirmedWhy: null,
    startedAt: Math.min(...times),
    endedAt,
    lastWordAt: Math.max(...times),
    asOf: Math.max(endedAt ?? 0, ...times),
    slice: RUN_SLICE_MS,
    timesFrom: 'hooks',
    sessionEndedAt: null,
    stops: [],
    agents,
  }
}

const moment = (run: Run, t: number): Moment => at(prepare(run), sec(t))
const T1 = '▸ sdd-task'
const T2 = '▸ sdd-task #2'
const T3 = '▸ sdd-task #3'

// The fixture: run-w3, a real wave scrubbed.

const dir = new URL('./fixtures/run-w3/', import.meta.url)
const read = (name: string): string => readFileSync(new URL(name, dir), 'utf8')
interface HookRow {
  at: number
  event: { hook_event_name: string; agent_id?: string; prompt?: string }
}
const hookRows: HookRow[] = JSON.parse(read('hooks.json')).events
const agentIds = Array.from({ length: 15 }, (_, i) => `a${i + 1}`)

function fixture(): Run {
  const hooks: RunInput['hooks'] = {}
  for (const r of hookRows) {
    if (!r.event.agent_id) continue
    const h = (hooks[r.event.agent_id] ??= {})
    if (r.event.hook_event_name === 'SubagentStart') h.start = r.at
    if (r.event.hook_event_name === 'SubagentStop') h.stop = r.at
  }
  const wake = hookRows.find((r) => r.event.hook_event_name === 'UserPromptSubmit' && r.event.prompt?.startsWith('<task-notification>'))
  const status = /<status>(.*?)<\/status>/.exec(wake?.event.prompt ?? '')?.[1] ?? ''
  return buildRun({
    id: 'wf_5a9bbcc2-452',
    journal: read('journal.jsonl'),
    agents: Object.fromEntries(agentIds.map((id) => [id, { model: JSON.parse(read(`agent-${id}.meta.json`)).model as string, facts: readReplies(read(`agent-${id}.jsonl`)) }])),
    hooks,
    stops: [],
    wake: wake ? { at: wake.at, status, name: 'sdd-wave' } : null,
    sessionEndedAt: null,
    now: (wake?.at ?? 0) + 60_000,
  })
}

const w3 = fixture()
const w3p = prepare(w3)
const w3First = w3.startedAt ?? 0
const w3End = w3.endedAt ?? 0
const landed = at(w3p, w3.asOf)

const plotOf = (marks: SectionMarks, id: string): Plot => {
  const p = marks.plots.find((x) => x.agentId === id)
  assert.ok(p, `no plot for ${id}`)
  return p
}
const overlap = (a: SectionText['box'], b: SectionText['box']): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1
const room = (marks: SectionMarks): number => marks.section.x1 - marks.section.x0 - marks.gap * Math.max(0, marks.columns.length - 1)

// Rule 1

test('kind is read from the label alone, and a fix before review is building, shown apart', () => {
  const run = makeRun(
    [
      { label: 'implementer', phase: T1, start: 0, end: 100, tokens: 400_000 },
      { label: 'fixer-pre', phase: T1, start: 100, end: 150, tokens: 100_000 },
      { label: 'review', phase: T1, start: 150, end: 200, outcome: 'fail' },
      { label: 'fixer-r1', phase: T1, start: 200, end: 250, tokens: 120_000 },
      { label: 're-review-r1', phase: T1, start: 250, end: 300 },
      { label: 'gate-r1', phase: T1, start: 250, end: 300 },
      { label: '', phase: T1, start: 300, end: 320, tokens: 30_000 },
    ],
    { endedAt: 330 },
  )
  const marks = sectionMarks(moment(run, 330), DESK, null)
  const [impl, pre, review, fixer, rereview, gate, unnamed] = run.agents.map((a) => plotOf(marks, a.id))
  assert.deepEqual(
    [impl, pre, review, fixer, rereview, gate, unnamed].map((p) => [p!.kind, p!.band, p!.pre, p!.hatched]),
    [
      ['build', 'build', false, false],
      ['build', 'build', true, false],
      ['check', 'check', false, false],
      ['fix', 'again', false, false],
      ['recheck', 'again', false, true],
      ['recheck', 'again', false, true],
      ['other', 'other', false, false],
    ],
  )
  // The bands, bottom up: building, unnamed work, checking, rework.
  const bands = marks.bands.filter((b) => b.column === 0)
  assert.deepEqual(
    bands.map((b) => b.kind),
    ['build', 'other', 'check', 'again'],
  )
  assert.equal(bands[0]!.y1, marks.section.bottom)
  for (let i = 1; i < bands.length; i++) assert.ok(bands[i]!.y1 <= bands[i - 1]!.y0 + 1e-9)
  // Every plot lies in its band.
  for (const p of marks.plots) {
    const b = bands.find((x) => x.kind === p.band)!
    assert.ok(p.y >= b.y0 - 1e-9 && p.y + p.h <= b.y1 + 1e-9, `${p.agentId} outside its band`)
  }
  // The fix before review is set apart at the top of the building band, not mixed in with it.
  const build = bands[0]!
  assert.ok(build.pre)
  assert.ok(Math.abs(pre!.y - build.pre.y0) < 1e-9 && Math.abs(pre!.y + pre!.h - build.pre.y1) < 1e-9)
  assert.ok(impl!.y >= build.pre.y1 - 1e-9)
  assert.equal(build.y0, build.pre.y0)
  // No band is apart where nothing was fixed before review.
  for (const b of bands.slice(1)) assert.equal(b.pre, null)
})

test('a run with no named seats is one plot, each agent its own piece', () => {
  const run = makeRun(
    [
      { start: 0, end: 100, tokens: 200_000 },
      { start: 20, end: 120, tokens: 100_000 },
      { start: 40, end: 90, tokens: 50_000 },
    ],
    { endedAt: 130 },
  )
  const marks = sectionMarks(moment(run, 130), DESK, null)
  assert.equal(marks.named, false)
  assert.equal(marks.columns.length, 1)
  assert.equal(marks.columns[0]!.w, room(marks))
  assert.deepEqual(
    marks.bands.map((b) => b.kind),
    ['other'],
  )
  assert.equal(marks.plots.length, 3)
})

test('phases that are not tasks are a column each, and seats in no task go last', () => {
  const run = makeRun(
    [
      { label: 'research-a', phase: 'Research', start: 0, end: 100 },
      { label: 'synth', phase: 'Synthesis', start: 110, end: 200 },
      { label: 'verify-head', phase: 'Wave', start: 205, end: 210, tokens: 5_000 },
    ],
    { endedAt: 220 },
  )
  const marks = sectionMarks(moment(run, 220), DESK, null)
  assert.deepEqual(
    marks.columns.map((c) => [c.title, c.chapter]),
    [
      ['Research', 0],
      ['Synthesis', 1],
      ['Between', -1],
    ],
  )
  assert.ok(marks.columns.every((c) => c.pips.length === 0))
})

// Rule 2

test('over the fixture, every plot\'s area is its tokens, and so is the measure', () => {
  for (const size of [DESK, PHONE]) {
    const marks = sectionMarks(landed, size, null)
    const drawn = marks.plots.filter((p) => p.tokens > 0)
    assert.equal(drawn.length, landed.agents.filter((a) => tokensOf(a) > 0).length)
    const ratios = drawn.map((p) => (p.w * p.h) / p.tokens)
    const lo = Math.min(...ratios)
    const hi = Math.max(...ratios)
    assert.ok(hi / lo <= 1.05, `area per token from ${lo} to ${hi} at ${size.width}`)
    assert.ok(marks.measure)
    const per = (marks.measure.side * marks.measure.side) / marks.measure.tokens
    assert.ok(per >= lo * 0.95 && per <= hi * 1.05, `measure ${per}, plots ${lo} to ${hi}`)
    assert.ok(marks.texts.some((x) => x.kind === 'measure' && x.text === `${marks.measure!.figure} tokens`))
  }
})

// Rule 3

test('it fills the width with what has been spent so far, the same whether the run ended or was cut there', () => {
  let seen = 0
  for (let s = 15; s * 1000 < w3End - w3First + 30_000; s += 23) {
    const t = w3First + s * 1000
    const m = at(w3p, t)
    const cut = at(prepare(cutRun(w3, t)), t)
    for (const size of [DESK, PHONE]) {
      const marks = sectionMarks(m, size, null)
      assert.deepEqual(sectionMarks(cut, size, null), marks, `${s}s at ${size.width}`)
      // Count from the whole record. The wake closes the final slice before its ten seconds are up.
      const spent = w3.agents.reduce((n, a) => (a.start === null || a.start > t ? n : a.burn.reduce((k, b) => (Math.min(w3End, w3First + (b[0] + 1) * RUN_SLICE_MS) <= t ? k + b[1] + b[2] + b[4] : k), n)), 0)
      assert.equal(m.agents.reduce((n, a) => n + tokensOf(a), 0), spent)
      if (spent <= 0) {
        assert.deepEqual(marks.columns, [])
        continue
      }
      seen++
      const cols = marks.columns
      const sum = cols.reduce((n, c) => n + c.tokens, 0)
      assert.equal(sum, spent)
      // Edge to edge, each column as wide as its share of what has been spent.
      assert.equal(cols[0]!.x, marks.section.x0)
      const last = cols[cols.length - 1]!
      assert.ok(Math.abs(last.x + last.w - marks.section.x1) < 1e-6, `${s}s: ends at ${last.x + last.w}`)
      for (const c of cols) assert.ok(Math.abs(c.w / room(marks) - c.tokens / spent) < 1e-9)
      // The hours run to the moment, not to the run's end.
      const edge = m.run.state === 'ended' ? m.run.endedAt! : t
      assert.equal(marks.strip.to, edge)
    }
  }
  assert.ok(seen > 40)
})

// Rule 4

test('pips: a ring only for a clean task, a square for each fix round, and a no has neither and says so', () => {
  const marks = sectionMarks(landed, DESK, null)
  const [one, two] = marks.columns
  assert.equal(taskOf(landed, 0).rounds.length, 1)
  assert.deepEqual(
    one!.pips.map((p) => p.kind),
    ['square'],
  )
  assert.equal(taskOf(landed, 1).clean, true)
  assert.deepEqual(
    two!.pips.map((p) => p.kind),
    ['ring'],
  )
  // Beside the name, on its line.
  const name = marks.texts.find((x) => x.kind === 'name' && x.column === 0)!
  for (const p of one!.pips) assert.ok(p.x >= name.box.x1 && p.y + p.size <= name.y + 1)

  const run = makeRun(
    [
      // Ended on a no: nothing after the review that said no.
      { label: 'implementer', phase: T1, start: 0, end: 100 },
      { label: 'review', phase: T1, start: 100, end: 150, outcome: 'fail' },
      // Two fix rounds.
      { label: 'implementer', phase: T2, start: 200, end: 300 },
      { label: 'review', phase: T2, start: 300, end: 350, outcome: 'fail' },
      { label: 'fixer-r1', phase: T2, start: 350, end: 400 },
      { label: 're-review-r1', phase: T2, start: 400, end: 450, outcome: 'fail' },
      { label: 'fixer-r2', phase: T2, start: 450, end: 500 },
      { label: 're-review-r2', phase: T2, start: 500, end: 550, outcome: 'pass' },
      // Nothing said yes: no verdict, so no ring.
      { label: 'implementer', phase: T3, start: 600, end: 700 },
      { label: 'ruler', phase: T3, start: 700, end: 750 },
    ],
    { endedAt: 760 },
  )
  const m = moment(run, 760)
  const made = sectionMarks(m, DESK, null)
  assert.deepEqual(
    made.columns.map((c) => [c.ending, c.pips.map((p) => p.kind)]),
    [
      ['no', []],
      ['fixed', ['square', 'square']],
      ['no verdict', []],
    ],
  )
  assert.match(made.columns[0]!.name, /ended on a no/)
  assert.doesNotMatch(made.columns[1]!.name, /ended on a no/)
  assert.ok(made.texts.some((x) => x.kind === 'ending' && x.column === 0 && x.text === 'ended on a no'))
  // A task under way is never a ring, however it is going.
  const mid = sectionMarks(moment(run, 740), DESK, null)
  assert.equal(mid.columns[2]!.ending, 'under way')
  const clean = makeRun([
    { label: 'implementer', phase: T1, start: 0, end: 100 },
    { label: 'review', phase: T1, start: 100, end: 150, outcome: 'pass' },
    { label: 'implementer', phase: T2, start: 200, end: 300 },
  ])
  assert.deepEqual(
    sectionMarks(moment(clean, 250), DESK, null).columns.map((c) => c.pips.map((p) => p.kind)),
    [['ring'], []],
  )
})

// Rule 5

test('a clay corner only for a check that returned a no', () => {
  const run = makeRun(
    [
      { label: 'review', phase: T1, start: 0, end: 100, outcome: 'fail' },
      { label: 'fixer', phase: T1, start: 0, end: 100, outcome: 'fail' },
      { label: 'gate', phase: T1, start: 0, end: 100, held: 'blocked' },
      { label: 'gate', phase: T1, start: 0, end: 100, outcome: 'pass' },
      { label: 'review', phase: T1, start: 0, end: 100, state: 'failed' },
      { label: 'review', phase: T1, start: 0, end: 100, outcome: 'concerns' },
    ],
    { endedAt: 110 },
  )
  const corners = (t: number) => {
    const marks = sectionMarks(moment(run, t), DESK, null)
    return run.agents.map((a) => plotOf(marks, a.id).corner !== null)
  }
  assert.deepEqual(corners(110), [true, false, false, false, false, false])
  // Not while it is still at work, whatever it later returns.
  assert.deepEqual(corners(95), Array(6).fill(false))
  const c = plotOf(sectionMarks(moment(run, 110), DESK, null), run.agents[0]!.id)
  assert.ok(c.corner! > 0 && c.corner! <= Math.min(11, c.w / 2, c.h / 2))
  // The fixture's one review that said no, and nothing else.
  const review = w3.agents.find((a) => a.outcome === 'fail')!
  assert.deepEqual(
    sectionMarks(landed, DESK, null)
      .plots.filter((p) => p.corner !== null)
      .map((p) => p.agentId),
    [review.id],
  )
})

// Rule 6

test('a band of more than 16 agents is ordered by size; one of 16 or fewer keeps its order', () => {
  const sizes = (n: number) => Array.from({ length: n }, (_, i) => 10_000 + ((i * 7919) % 23) * 9_000)
  const specs = (n: number): Spec[] => sizes(n).map((tokens, i) => ({ label: `research-${String.fromCharCode(97 + i)}`, phase: 'Research', start: i, end: 200, tokens }))
  const along = (p: Plot, wide: boolean): number => (wide ? p.x : p.y)
  for (const [n, sorted] of [
    [17, true],
    [16, false],
  ] as const) {
    const run = makeRun(specs(n), { endedAt: 210 })
    const marks = sectionMarks(moment(run, 210), DESK, null)
    const order = marks.plots.map((p) => p.agentId)
    const expected = sorted ? [...run.agents].sort((a, b) => tokensOf(b) - tokensOf(a)).map((a) => a.id) : run.agents.map((a) => a.id)
    assert.deepEqual(order, expected, `${n} agents`)
    // Laid out in that order along the band.
    const wide = marks.plots[0]!.w < marks.columns[0]!.w - 1e-9
    for (let i = 1; i < marks.plots.length; i++) assert.ok(along(marks.plots[i]!, wide) > along(marks.plots[i - 1]!, wide))
  }
})

// Rule 7

test('an opened task widens to about two thirds, and the measure is withheld', () => {
  for (const size of [DESK, PHONE]) {
    const plain = sectionMarks(landed, size, null)
    assert.ok(plain.measure)
    for (const k of [0, 1]) {
      const marks = sectionMarks(landed, size, k)
      const col = marks.columns.find((c) => c.chapter === k)!
      assert.equal(col.open, true)
      assert.ok(Math.abs(col.w / room(marks) - 2 / 3) < 0.01, `task ${k + 1} at ${size.width}: ${col.w / room(marks)}`)
      assert.equal(marks.measure, null)
      assert.ok(!marks.texts.some((x) => x.kind === 'measure'))
      assert.ok(marks.texts.some((x) => x.kind === 'opened'))
      // The rest keep their proportions to each other, and the width is still filled.
      const rest = marks.columns.filter((c) => c !== col)
      const before = plain.columns.filter((c) => c.chapter !== k)
      for (let i = 1; i < rest.length; i++) assert.ok(Math.abs(rest[i]!.w / rest[0]!.w - before[i]!.w / before[0]!.w) < 1e-9)
      const last = marks.columns[marks.columns.length - 1]!
      assert.ok(Math.abs(last.x + last.w - marks.section.x1) < 1e-6)
    }
  }
  // A task already past two thirds is not narrowed.
  const run = makeRun(
    [
      { label: 'implementer', phase: T1, start: 0, end: 100, tokens: 900_000 },
      { label: 'implementer', phase: T2, start: 110, end: 200, tokens: 100_000 },
    ],
    { endedAt: 210 },
  )
  const marks = sectionMarks(moment(run, 210), DESK, 0)
  assert.ok(Math.abs(marks.columns[0]!.w / room(marks) - 0.9) < 1e-9)
})

// The clock strip and the run's own column

test('each task is tied to its hours on the clock, and every agent sits in its task\'s lane', () => {
  for (const size of [DESK, PHONE]) {
    const marks = sectionMarks(landed, size, null)
    const { strip } = marks
    assert.equal(strip.from, w3First)
    const sx = (t: number): number => strip.x0 + ((t - strip.from) / (strip.to - strip.from)) * (strip.x1 - strip.x0)
    for (const col of marks.columns) {
      if (col.chapter < 0) {
        assert.equal(col.tie, null)
        continue
      }
      const c = landed.chapters[col.chapter]!
      assert.ok(col.tie)
      assert.ok(Math.abs(col.tie.x0 - col.x) < 1e-9 && Math.abs(col.tie.x1 - (col.x + col.w)) < 1e-9)
      assert.ok(Math.abs(col.tie.a - sx(c.start)) < 1e-9 && Math.abs(col.tie.b - sx(c.end)) < 1e-9)
      assert.ok(col.tie.y0 > marks.section.bottom && col.tie.y1 < strip.y0 + strip.lanes * strip.lane)
    }
    assert.equal(strip.marks.length, landed.agents.filter((a) => a.start !== null).length)
    for (const s of strip.marks) {
      const a = landed.agents.find((x) => x.id === s.agentId)!
      const col = marks.columns.find((c) => c.chapter === a.chapter)!
      assert.equal(s.lane, col.lane)
      assert.ok(Math.abs(s.x0 - sx(a.start!)) < 1e-9)
      assert.ok(s.x1 <= strip.x1 + 1e-9)
    }
    assert.ok(marks.texts.some((x) => x.kind === 'clock' && x.text === '10m'))
    // While it runs, the clock says the time so far.
    const five = sectionMarks(at(w3p, w3First + 300_000), size, null)
    assert.equal(five.strip.to, w3First + 300_000)
    assert.ok(five.texts.some((x) => x.kind === 'clock' && x.text === '5m so far'))
  }
})

test('the run\'s own column has the same bands, with the shares the words give', () => {
  for (const size of [DESK, PHONE]) {
    const marks = sectionMarks(landed, size, null)
    assert.ok(marks.own)
    assert.deepEqual(
      marks.own.parts.map((p) => p.kind),
      ['build', 'check', 'fix', 'recheck'],
    )
    const total = marks.own.parts.reduce((n, p) => n + p.tokens, 0)
    assert.equal(
      total,
      landed.agents.reduce((n, a) => n + tokensOf(a), 0),
    )
    const shares = marks.texts.filter((x) => x.kind === 'share')
    const words = marks.texts.filter((x) => x.kind === 'share-word').map((x) => x.text)
    assert.deepEqual(words, ['Building', 'Checking', 'Rework'])
    // The rework share is the figure the section's sentence leads with.
    assert.equal(shares[2]!.text, sayCost(landed).figure)
    assert.equal(shares[2]!.ink, 'clay')
  }
})

// Rule 8, over every picture the tests make

function pictures(): Array<{ name: string; marks: SectionMarks }> {
  const out: Array<{ name: string; marks: SectionMarks }> = []
  const fan = makeRun(
    Array.from({ length: 60 }, (_, i) => ({ label: `${i % 3 ? 'research' : 'review'}-${i}`, phase: i < 30 ? 'Research' : 'Review', start: i < 30 ? i : 400 + i, end: i < 30 ? 300 : 700, tokens: 5_000 + ((i * 7919) % 31) * 20_000, outcome: (i % 7 === 0 ? 'fail' : 'pass') as RunOutcome })),
    { endedAt: 720 },
  )
  const moments: Array<[string, Moment]> = [
    ['fixture landed', landed],
    ['fixture at 1m', at(w3p, w3First + 60_000)],
    ['fixture at 5m', at(w3p, w3First + 300_000)],
    ['fixture at 10m', at(w3p, w3First + 600_000)],
    ['fan-out landed', moment(fan, 720)],
    ['fan-out at work', moment(fan, 500)],
  ]
  for (const [name, m] of moments) {
    for (const size of [DESK, PHONE]) {
      out.push({ name: `${name} at ${size.width}`, marks: sectionMarks(m, size, null) })
      for (const c of m.chapters) out.push({ name: `${name} at ${size.width}, task ${c.k + 1} open`, marks: sectionMarks(m, size, c.k) })
    }
  }
  return out
}

// The typefaces as they really set, measured by scripts/probes/type-widths.mjs, as run-line.test.ts
// holds the line's texts.
const typeWidths: { faces: Record<'display' | 'reading' | 'readingItalic', { kernMax: number; chars: Record<string, number> }> } = JSON.parse(
  readFileSync(new URL('./fixtures/type-widths.json', import.meta.url), 'utf8'),
)
const CAPS_TRACK = 0.16
function setBox(x: SectionText): SectionText['box'] {
  const face = typeWidths.faces[x.caps ? 'display' : x.italic ? 'readingItalic' : 'reading']
  const chars = [...(x.caps ? x.text.toUpperCase() : x.text)]
  let em = Math.max(0, chars.length - 1) * face.kernMax + (x.caps ? chars.length * CAPS_TRACK : 0)
  for (const c of chars) {
    const w = face.chars[c]
    assert.ok(w !== undefined, `"${c}" in "${x.text}" was not measured`)
    em += w
  }
  const w = em * x.size
  const x0 = x.anchor === 'start' ? x.x : x.anchor === 'middle' ? x.x - w / 2 : x.x - w
  return { ...x.box, x0, x1: x0 + w }
}

test('text is never under 11 pixels, a plot too small for its name has none, and no two texts overlap', () => {
  let named = 0
  let unnamed = 0
  for (const { name, marks } of pictures()) {
    const set = marks.texts.map(setBox)
    marks.texts.forEach((x, i) => {
      assert.ok(x.size >= 11, `${name}: "${x.text}" at ${x.size}px`)
      assert.ok(x.box.x0 >= 0 && x.box.x1 <= marks.width && x.box.y0 >= 0 && x.box.y1 <= marks.height, `${name}: "${x.text}" leaves the frame`)
      assert.ok(set[i]!.x0 >= x.box.x0 - 1e-9 && set[i]!.x1 <= x.box.x1 + 1e-9, `${name}: "${x.text}" outgrows its box`)
      for (let j = i + 1; j < marks.texts.length; j++) {
        assert.ok(!overlap(x.box, marks.texts[j]!.box), `${name}: "${x.text}" over "${marks.texts[j]!.text}"`)
        assert.ok(!overlap(set[i]!, set[j] ?? setBox(marks.texts[j]!)), `${name}: "${x.text}" set over "${marks.texts[j]!.text}"`)
      }
    })
    // A plot's words lie inside it, or it has none.
    for (const p of marks.plots) {
      const own = marks.texts.filter((x) => x.agentId === p.agentId)
      if (own.length) named++
      else unnamed++
      for (const x of own) assert.ok(x.box.x0 >= p.x && x.box.x1 <= p.x + p.w && x.box.y0 >= p.y && x.box.y1 <= p.y + p.h, `${name}: "${x.text}" leaves its plot`)
    }
  }
  assert.ok(named > 20 && unnamed > 20, `named ${named}, unnamed ${unnamed}`)
  // The fixture's largest seats are named at desktop.
  const big = [...landed.agents].sort((a, b) => tokensOf(b) - tokensOf(a))[0]!
  assert.ok(sectionMarks(landed, DESK, null).texts.some((x) => x.kind === 'plot' && x.agentId === big.id))
})

// The fold between the faces

test('the fold: one shape to an agent, a ridge at one end and its plot at the other, tasks leading from the left', () => {
  const run = makeRun(
    [
      { label: 'implementer', phase: T1, start: 0, end: 100 },
      { label: 'review', phase: T1, start: 100, end: 150, outcome: 'fail' },
      { label: 'fixer-r1', phase: T1, start: 150, end: 200 },
      { label: 'implementer', phase: T2, start: 200, end: 300 },
      { label: 'review', phase: T2, start: 300, end: 350, outcome: 'pass' },
    ],
    { endedAt: 360 },
  )
  const m = moment(run, 360)
  const line = lineMarks(m, { width: 752, height: 260 }, null)
  const section = sectionMarks(m, DESK, null)
  const shapes = foldShapes(line, section)
  assert.deepEqual(shapes.map((s) => s.agentId).sort(), run.agents.map((a) => a.id).sort())
  const box = (pts: Array<{ x: number; y: number }>): number[] => [Math.min(...pts.map((q) => q.x)), Math.min(...pts.map((q) => q.y)), Math.max(...pts.map((q) => q.x)), Math.max(...pts.map((q) => q.y))].map((v) => Math.round(v * 10) / 10)
  for (const s of shapes) {
    const plot = plotOf(section, s.agentId)!
    const ridge = line.ridges.find((r) => r.agentId === s.agentId)!
    // Every point of a shape has its partner at the other end.
    assert.equal(s.asRidge.length, s.asPlot.length)
    assert.deepEqual(box(foldAt(s, 1)), [plot.x, plot.y, plot.x + plot.w, plot.y + plot.h].map((v) => Math.round(v * 10) / 10))
    assert.deepEqual(box(foldAt(s, 0)), box([...ridge.top, ...ridge.base]))
  }
  // The first task starts at once and the last waits; both have arrived at the end, and none before the start.
  const first = shapes.find((s) => s.agentId === run.agents[0]!.id)!
  const last = shapes.find((s) => s.agentId === run.agents[4]!.id)!
  assert.equal(first.lead, 0)
  assert.equal(last.lead, 1)
  assert.ok(foldProgress(first.lead, 0.3) > 0)
  assert.equal(foldProgress(last.lead, 0.3), 0)
  assert.equal(foldProgress(first.lead, 0), 0)
  assert.equal(foldProgress(last.lead, 1), 1)
  assert.equal(foldHeight(line, section, 0), 260)
  assert.equal(foldHeight(line, section, 1), 440)
})
