import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { buildRun, readReplies, RUN_SLICE_MS, type RunInput } from '../src/run.ts'
import type { Run, RunAgent, RunOutcome } from '../src/types.ts'
import { at, prepare, type Moment } from '../../web/src/run/model.ts'
import { lineMarks, MIN_WINDOW_MS, xAt, type LineMarks, type Ridge, type Text } from '../../web/src/run/line.ts'

// The widths the sheet gives the picture: 752 at desktop, 333 on a 375 px phone.
const DESK = { width: 752, height: 260 }
const PHONE = { width: 333, height: 220 }

// Made-up runs, in the Run's own shape. Times are seconds after T0; the first agent starts at T0.
// Each agent is billed evenly over the slices of its life, and a moment before its end sees it at
// work, since at() cuts the run there.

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
  // Billed only up to here, in seconds; its end by default.
  billedTo?: number
}

let ids = 0
function agent(s: Spec): RunAgent {
  const start = s.start === null ? null : sec(s.start)
  const end = s.start === null ? null : sec(s.end)
  const state = s.state ?? 'returned'
  const back = state === 'returned'
  const amount = s.tokens ?? 60_000
  const k0 = Math.floor((s.start ?? 0) / 10)
  const k1 = Math.max(k0, Math.ceil((s.billedTo ?? s.end) / 10) - 1)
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

function makeRun(specs: Spec[], o: { endedAt?: number; sessionEndedAt?: number } = {}): Run {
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
    sessionEndedAt: o.sessionEndedAt === undefined ? null : sec(o.sessionEndedAt),
    stops: [],
    agents,
  }
}

const moment = (run: Run, t: number): Moment => at(prepare(run), sec(t))
const T1 = '▸ sdd-task'
const T2 = '▸ sdd-task #2'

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

// Measures

const heightAt = (r: Ridge, i: number): number => Math.abs(r.top[i]!.y - r.base[i]!.y)
function area(r: Ridge): number {
  let s = 0
  for (let i = 1; i < r.top.length; i++) s += ((r.top[i]!.x - r.top[i - 1]!.x) * (heightAt(r, i) + heightAt(r, i - 1))) / 2
  return s
}
const ridgeOf = (marks: LineMarks, id: string): Ridge => {
  const r = marks.ridges.find((x) => x.agentId === id)
  assert.ok(r, `no ridge for ${id}`)
  return r
}
const allPoints = (r: Ridge) => [...r.top, ...r.base, ...r.tail]
const overlap = (a: Text, b: Text): boolean => a.box.x0 < b.box.x1 && b.box.x0 < a.box.x1 && a.box.y0 < b.box.y1 && b.box.y0 < a.box.y1
const lastSliceEnd = (run: Run, a: RunAgent): number | null => {
  const last = a.burn[a.burn.length - 1]
  return last && run.startedAt !== null ? run.startedAt + (last[0] + 1) * run.slice : null
}

// A fan-out: 80 agents at once, half making and half checking, each a seat of its own.
function fanOut(): Run {
  const specs: Spec[] = Array.from({ length: 80 }, (_, i) => ({
    label: `${i % 2 ? 'review' : 'research'}-${String.fromCharCode(97 + (i % 26))}${Math.floor(i / 26)}`,
    start: (i % 7) * 3,
    end: 300 + (i % 11) * 9,
    tokens: 20_000 + i * 7_000,
    outcome: i % 2 && i % 5 === 0 ? 'fail' : 'pass',
  }))
  return makeRun(specs, { endedAt: 400 })
}

// Rule 1

test('making is above the horizon, checking below, and a seat on no side rises above it', () => {
  const run = makeRun(
    [
      { label: 'implementer', start: 0, end: 100 },
      { label: 'review', start: 20, end: 120 },
      { label: '', start: 30, end: 110 },
    ],
    { endedAt: 130 },
  )
  const marks = lineMarks(moment(run, 130), DESK, null)
  const [make, check, unnamed] = run.agents.map((a) => ridgeOf(marks, a.id))
  const y = marks.horizon.y
  for (const r of [make!, unnamed!]) {
    assert.equal(r.down, false)
    for (const p of [...r.top, ...r.base]) assert.ok(p.y <= y + 1e-9, `${r.agentId} at ${p.y}, horizon ${y}`)
    assert.ok(r.top.some((p) => p.y < y - 1))
  }
  assert.equal(check!.down, true)
  for (const p of [...check!.top, ...check!.base]) assert.ok(p.y >= y - 1e-9)
  assert.ok(check!.top.some((p) => p.y > y + 1))
  assert.deepEqual(
    marks.texts.filter((t) => t.kind === 'side').map((t) => t.text),
    ['Making', 'Checking'],
  )
})

test('a run with no named seats rises above the horizon as one range, not sorted', () => {
  const run = makeRun(
    [
      { start: 0, end: 100 },
      { start: 20, end: 120 },
      { start: 40, end: 90 },
    ],
    { endedAt: 130 },
  )
  const marks = lineMarks(moment(run, 130), DESK, null)
  assert.equal(marks.named, false)
  assert.equal(marks.ridges.length, 3)
  for (const r of marks.ridges) {
    assert.equal(r.down, false)
    for (const p of r.top) assert.ok(p.y <= marks.horizon.y + 1e-9)
  }
  // The horizon sits low, since nothing hangs below it.
  assert.ok(marks.horizon.y - marks.plot.top > 0.85 * (marks.plot.bottom - marks.plot.top))
  assert.deepEqual(
    marks.texts.filter((t) => t.kind === 'side').map((t) => t.text),
    ['Agents'],
  )
})

// Rule 2

test('over the fixture, area is tokens for every agent drawn, the seats between steps included', () => {
  for (const size of [DESK, PHONE]) {
    const marks = lineMarks(landed, size, null)
    const billed = marks.ridges.filter((r) => r.tokens > 0)
    // The seats that only keep the books are drawn and counted like any other.
    const books = landed.agents.filter((a) => a.seat === 'verify-head' && billed.some((r) => r.agentId === a.id))
    assert.ok(books.length >= 3, `verify-head seats drawn: ${books.length}`)
    const ratios = billed.map((r) => area(r) / r.tokens)
    const lo = Math.min(...ratios)
    const hi = Math.max(...ratios)
    assert.ok(hi / lo <= 1.05, `area per token from ${lo} to ${hi} at ${size.width}`)
    // And the scale is the one given: a token a minute is perMinute pixels tall.
    const spp = (marks.window.to - marks.window.from) / (marks.plot.right - marks.plot.left)
    const expected = (marks.perMinute * 60_000) / spp
    assert.ok(Math.abs(lo / expected - 1) < 0.05 && Math.abs(hi / expected - 1) < 0.05)
  }
})

// Rule 3

test('an agent with no start is not drawn and not in the sum', () => {
  const run = makeRun(
    [
      { label: 'implementer', start: 0, end: 100 },
      { label: 'review', start: null, end: 100, state: 'failed', tokens: 500_000 },
    ],
    { endedAt: 120 },
  )
  const m = moment(run, 120)
  assert.equal(m.agents.length, 2)
  const marks = lineMarks(m, DESK, null)
  assert.deepEqual(
    marks.ridges.map((r) => r.agentId),
    [run.agents[0]!.id],
  )
  // Over the fixture, one ridge to each agent that has a start.
  const fixtureMarks = lineMarks(landed, DESK, null)
  assert.equal(fixtureMarks.ridges.length, landed.agents.filter((a) => a.start !== null).length)
})

// Rule 4

test('the window is what has happened and a tenth, never under two minutes, and the pen holds its place', () => {
  assert.equal(MIN_WINDOW_MS, 120_000)
  const W = (marks: LineMarks): number => marks.plot.right - marks.plot.left
  for (const size of [DESK, PHONE]) {
    const one = lineMarks(at(w3p, w3First + 60_000), size, null)
    assert.equal(one.window.to - one.window.from, 120_000)
    assert.ok(one.pen)
    assert.ok(Math.abs(one.pen.x - (one.plot.left + W(one) / 2)) < 1e-6)
    const ten = lineMarks(at(w3p, w3First + 600_000), size, null)
    assert.ok(Math.abs(ten.window.to - ten.window.from - 660_000) < 1e-6)
    assert.ok(ten.pen)
    assert.ok(Math.abs(ten.pen.x - (ten.plot.left + (W(ten) * 10) / 11)) < 1e-6)
    assert.equal(ten.gap, null)
  }
})

test('a run that ended fills the width and has no pen', () => {
  const marks = lineMarks(landed, DESK, null)
  assert.equal(marks.pen, null)
  assert.equal(marks.gap, null)
  assert.equal(marks.window.from, w3First)
  assert.equal(marks.window.to, w3End)
  assert.ok(Math.abs(xAt(marks, w3End) - marks.plot.right) < 1e-6)
  const last = Math.max(...landed.agents.map((a) => a.end ?? 0))
  assert.ok(marks.plot.right - xAt(marks, last) < 2)
})

test('a run whose end was not reported ends at its last word, with a ruled gap after it and no pen', () => {
  const run = makeRun(
    [
      { label: 'implementer', start: 0, end: 200 },
      // Still at work when the record stops: billed to 280 s, and its session ended at 300 s.
      { label: 'review', start: 210, end: 2000, billedTo: 280 },
    ],
    { sessionEndedAt: 300 },
  )
  const m = moment(run, 900)
  assert.equal(m.run.state, 'unconfirmed')
  const lastWord = m.run.lastWordAt ?? 0
  const marks = lineMarks(m, DESK, null)
  assert.equal(marks.pen, null)
  assert.ok(Math.abs(marks.window.to - marks.window.from - (lastWord - sec(0)) * 1.1) < 1e-6)
  assert.ok(marks.gap)
  assert.ok(Math.abs(marks.gap.x0 - xAt(marks, lastWord)) < 1e-6)
  assert.equal(marks.gap.x1, marks.plot.right)
  // The seat still at work when the record stops is drawn no further than the last word.
  const review = ridgeOf(marks, run.agents[1]!.id)
  assert.equal(review.tone, 'live')
  for (const p of allPoints(review)) assert.ok(p.x <= marks.gap.x0 + 1e-9)
})

// Rule 5

test('nothing lies to the right of the pen but the usual ends, and after the last slice a ridge is a hairline', () => {
  let liveSeen = 0
  for (let s = 15; s * 1000 < w3End - w3First; s += 23) {
    const t = w3First + s * 1000
    const m = at(w3p, t)
    for (const size of [DESK, PHONE]) {
      const marks = lineMarks(m, size, null)
      const pen = marks.pen
      assert.ok(pen, `pen at ${s}s`)
      const right = pen.x + 1e-9
      for (const r of marks.ridges) for (const p of allPoints(r)) assert.ok(p.x <= right, `${r.agentId} at ${p.x}, pen ${pen.x}, ${s}s`)
      for (const k of marks.ticks) assert.ok(k.x <= right)
      for (const k of marks.rules) assert.ok(k.x <= right)
      for (const k of marks.refs) assert.ok(k.x1 <= right)
      // Only the words beside a usual end, which go with it, are ahead of the pen.
      for (const x of marks.texts) if (x.kind !== 'usual') assert.ok(x.box.x1 <= right, `${x.kind} "${x.text}" at ${s}s, pen ${pen.x}, ${size.width}`)
      for (const u of marks.usualEnds) assert.ok(u.x > pen.x)
      for (const r of marks.ridges) {
        const a = m.agents.find((x) => x.id === r.agentId)!
        if (a.state !== 'running') {
          assert.deepEqual(r.tail, [])
          continue
        }
        liveSeen++
        assert.equal(r.tone, 'live')
        assert.ok(r.tail.length >= 2)
        assert.ok(Math.abs(r.tail[r.tail.length - 1]!.x - pen.x) < 1e-9)
        const billedTo = lastSliceEnd(m.run, a)
        const from = billedTo === null ? xAt(marks, a.start!) : xAt(marks, billedTo)
        // Height only up to the last slice given, and its foot.
        for (let i = 0; i < r.top.length; i++) if (heightAt(r, i) > 1e-6) assert.ok(r.top[i]!.x <= from + 1.5 + 1e-9, `${a.label} at ${s}s`)
        if (r.top.length) assert.deepEqual(r.tail[0], r.top[r.top.length - 1])
      }
    }
  }
  assert.ok(liveSeen > 20)
})

test('a seat at work with an earlier one to go by shows where the usual would end, ahead of the pen', () => {
  const run = makeRun([
    { label: 'implementer', phase: T1, start: 0, end: 60 },
    { label: 'implementer', phase: T2, start: 150, end: 400 },
  ])
  // At 200 s the window is 220 s, and the second implementer would end at 210 s as the first did.
  const marks = lineMarks(moment(run, 200), DESK, null)
  assert.ok(marks.pen)
  assert.equal(marks.usualEnds.length, 1)
  const u = marks.usualEnds[0]!
  assert.equal(u.agentId, run.agents[1]!.id)
  assert.equal(u.at, sec(210))
  assert.ok(Math.abs(u.x - xAt(marks, sec(210))) < 1e-9)
  assert.ok(u.x > marks.pen.x)
  const words = marks.texts.filter((x) => x.kind === 'usual')
  assert.equal(words.length, 1)
  assert.ok(words[0]!.box.x0 > marks.pen.x)
  // One beyond the window is not drawn, and the window does not stretch to reach it.
  const earlier = lineMarks(moment(run, 160), DESK, null)
  assert.deepEqual(earlier.usualEnds, [])
  assert.equal(earlier.window.to - earlier.window.from, 176_000)
  // Nor is one on a phone given words.
  assert.deepEqual(
    lineMarks(moment(run, 200), PHONE, null).texts.filter((x) => x.kind === 'usual'),
    [],
  )
})

// Rule 6

test('tone: no only for a no or a stop, blocked; live while at work; done is plain, never yes', () => {
  const run = makeRun(
    [
      { label: 'review', start: 0, end: 100, outcome: 'fail' },
      { label: 'fixer', start: 0, end: 100, held: 'blocked' },
      { label: 'fixer', start: 0, end: 100, held: 'needs context' },
      { label: 'gate', start: 0, end: 100, outcome: 'pass' },
      { label: 'implementer', start: 0, end: 100, outcome: 'pass' },
      { label: 'gate', start: 0, end: 100, outcome: 'done' },
      { label: 'review', start: 0, end: 100, state: 'failed' },
      { label: 'review', start: 0, end: 100, outcome: 'concerns' },
    ],
    { endedAt: 110 },
  )
  const tones = (t: number) => lineMarks(moment(run, t), DESK, null).ridges.map((r) => r.tone)
  assert.deepEqual(tones(110), ['no', 'no', 'plain', 'yes', 'plain', 'plain', 'plain', 'plain'])
  assert.deepEqual(tones(50), Array(8).fill('live'))
  // The fixture's review that said no is live until it returns.
  const review = w3.agents.find((a) => a.outcome === 'fail')!
  assert.equal(ridgeOf(lineMarks(at(w3p, review.end! - 1000), DESK, null), review.id).tone, 'live')
  assert.equal(ridgeOf(lineMarks(at(w3p, review.end!), DESK, null), review.id).tone, 'no')
})

// Rule 7

test('agents at work at once on the same side are stacked, so the outline is the total', () => {
  const run = makeRun([
    { label: 'research-a', start: 0, end: 200, tokens: 400_000 },
    { label: 'research-b', start: 50, end: 200, tokens: 300_000 },
    { label: 'review', start: 50, end: 200, tokens: 100_000 },
  ])
  const marks = lineMarks(moment(run, 180), DESK, null)
  const [a, b, c] = run.agents.map((x) => ridgeOf(marks, x.id))
  let shared = 0
  for (let i = 0; i < b!.base.length; i++) {
    const x = b!.base[i]!.x
    const j = a!.top.findIndex((p) => Math.abs(p.x - x) < 1e-9)
    if (j < 0) continue
    shared++
    assert.ok(Math.abs(b!.base[i]!.y - a!.top[j]!.y) < 1e-9)
    // The outline is the two heights added.
    const total = marks.horizon.y - b!.top[i]!.y
    assert.ok(Math.abs(total - (heightAt(a!, j) + heightAt(b!, i))) < 1e-6)
  }
  assert.ok(shared > 50)
  // The other side stands on the horizon alone.
  for (const p of c!.base) assert.ok(Math.abs(p.y - marks.horizon.y) < 1e-9)
})

// Rule 8

test('an opened task takes about two thirds of the width on its own scale, and the rest fold beside it', () => {
  for (const size of [DESK, PHONE]) {
    for (const k of [0, 1]) {
      const marks = lineMarks(landed, size, k)
      const c = landed.chapters[k]!
      const W = marks.plot.right - marks.plot.left
      const x0 = xAt(marks, c.start)
      const x1 = xAt(marks, c.next ?? c.end)
      assert.ok(Math.abs((x1 - x0) / W - 2 / 3) < 0.01, `task ${k + 1} at ${size.width}: ${(x1 - x0) / W}`)
      // The rest fold beside it, each in proportion to its own time.
      const before = (x0 - marks.plot.left) / Math.max(c.start - w3First, 1)
      const after = (marks.plot.right - x1) / Math.max(w3End - (c.next ?? c.end), 1)
      if (c.start > w3First && (c.next ?? c.end) < w3End) assert.ok(Math.abs(before / after - 1) < 1e-6)
      assert.ok(Math.abs(xAt(marks, w3End) - marks.plot.right) < 1e-6)
      // Its own agents are drawn inside its span.
      for (const a of c.agents) {
        const r = ridgeOf(marks, a.id)
        for (const p of r.top) assert.ok(p.x >= x0 - 1.5 && p.x <= x1 + 1.5)
      }
    }
  }
  // Nothing opened is the whole run on one scale.
  assert.equal(lineMarks(landed, DESK, null).scale.length, 1)
})

// Rules 9 and 10, over every picture the tests make

function pictures(): Array<{ name: string; marks: LineMarks; m: Moment }> {
  const out: Array<{ name: string; marks: LineMarks; m: Moment }> = []
  const fan = fanOut()
  const moments: Array<[string, Moment]> = [
    ['fixture landed', landed],
    ['fixture at 1m', at(w3p, w3First + 60_000)],
    ['fixture at 5m', at(w3p, w3First + 300_000)],
    ['fixture at 10m', at(w3p, w3First + 600_000)],
    ['fan-out landed', moment(fan, 400)],
    ['fan-out at work', moment(fan, 200)],
  ]
  for (const [name, m] of moments) {
    for (const size of [DESK, PHONE]) {
      out.push({ name: `${name} at ${size.width}`, marks: lineMarks(m, size, null), m })
      for (const c of m.chapters) out.push({ name: `${name} at ${size.width}, task ${c.k + 1} open`, marks: lineMarks(m, size, c.k), m })
    }
  }
  return out
}

test('labels: one to an agent at most, the largest first, and no two boxes overlap', () => {
  for (const { name, marks, m } of pictures()) {
    const labels = marks.texts.filter((x) => x.kind === 'label')
    const ids = labels.map((x) => x.agentId)
    assert.equal(new Set(ids).size, ids.length, name)
    const tokens = labels.map((x) => marks.ridges.find((r) => r.agentId === x.agentId)!.tokens)
    for (let i = 1; i < tokens.length; i++) assert.ok(tokens[i]! <= tokens[i - 1]!, `${name}: labels out of order`)
    for (let i = 0; i < marks.texts.length; i++) {
      for (let j = i + 1; j < marks.texts.length; j++) {
        const a = marks.texts[i]!
        const b = marks.texts[j]!
        assert.ok(!overlap(a, b), `${name}: "${a.text}" over "${b.text}"`)
      }
    }
    // A label never names an agent still at work.
    for (const x of labels) assert.notEqual(m.agents.find((a) => a.id === x.agentId)?.state, 'running')
  }
  // The landed fixture and the fan-out are named where they have room.
  assert.ok(lineMarks(landed, DESK, null).texts.filter((x) => x.kind === 'label').length >= 3)
  assert.ok(lineMarks(moment(fanOut(), 400), DESK, null).texts.filter((x) => x.kind === 'label').length >= 6)
  const working = lineMarks(moment(fanOut(), 200), DESK, null)
  assert.ok(working.texts.some((x) => x.kind === 'pen-seat' && /^and \d+ more$/.test(x.text)))
})

test('under 700 pixels wide only task numerals and the pen\'s label are kept', () => {
  for (const { name, marks } of pictures().filter((p) => p.marks.width < 700)) {
    for (const x of marks.texts) {
      assert.ok(x.kind === 'pen' || (x.kind === 'heading' && /^\d+$/.test(x.text)), `${name}: ${x.kind} "${x.text}"`)
    }
  }
  const one = lineMarks(at(w3p, w3First + 60_000), PHONE, null)
  assert.deepEqual(
    one.texts.map((x) => [x.kind, x.text]),
    [
      ['pen', '1m'],
      ['heading', '1'],
    ],
  )
  // At desktop the same moment says more.
  const desk = lineMarks(at(w3p, w3First + 60_000), DESK, null)
  assert.ok(desk.texts.some((x) => x.kind === 'heading' && x.text === 'Task 1'))
  assert.ok(desk.texts.some((x) => x.kind === 'pen-seat' && x.text === 'implementer'))
})

// The typefaces as they really set, measured by scripts/probes/type-widths.mjs: a text's box must
// hold the text, so that boxes that do not overlap hold words that do not. Capitals are allowed up
// to 0.16 em of letterspacing, as the page's engraved capitals are set.
const typeWidths: { faces: Record<'display' | 'reading' | 'readingItalic', { kernMax: number; chars: Record<string, number> }> } = JSON.parse(
  readFileSync(new URL('./fixtures/type-widths.json', import.meta.url), 'utf8'),
)
const CAPS_TRACK = 0.16
function setWidth(x: Text): number {
  const face = typeWidths.faces[x.caps ? 'display' : x.italic ? 'readingItalic' : 'reading']
  const chars = [...(x.caps ? x.text.toUpperCase() : x.text)]
  let em = Math.max(0, chars.length - 1) * face.kernMax + (x.caps ? chars.length * CAPS_TRACK : 0)
  for (const c of chars) {
    const w = face.chars[c]
    assert.ok(w !== undefined, `"${c}" in "${x.text}" was not measured`)
    em += w
  }
  return em * x.size
}
function setBox(x: Text): Text['box'] {
  const w = setWidth(x)
  const x0 = x.anchor === 'start' ? x.x : x.anchor === 'middle' ? x.x - w / 2 : x.x - w
  return { ...x.box, x0, x1: x0 + w }
}

test('every text box holds its words as the typefaces set them, so no two set texts overlap', () => {
  const all = pictures().map((p) => ({ name: p.name, marks: p.marks }))
  for (let s = 15; s * 1000 < w3End - w3First; s += 23) {
    for (const size of [DESK, PHONE]) all.push({ name: `fixture at ${s}s at ${size.width}`, marks: lineMarks(at(w3p, w3First + s * 1000), size, null) })
  }
  let texts = 0
  for (const { name, marks } of all) {
    const set = marks.texts.map(setBox)
    marks.texts.forEach((x, i) => {
      texts++
      assert.ok(set[i]!.x0 >= x.box.x0 - 1e-9 && set[i]!.x1 <= x.box.x1 + 1e-9, `${name}: "${x.text}" sets ${(set[i]!.x1 - set[i]!.x0).toFixed(2)} px in a box of ${(x.box.x1 - x.box.x0).toFixed(2)}`)
    })
    for (let i = 0; i < set.length; i++) {
      for (let j = i + 1; j < set.length; j++) {
        const a = set[i]!
        const b = set[j]!
        const over = a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1
        assert.ok(!over, `${name}: "${marks.texts[i]!.text}" set over "${marks.texts[j]!.text}"`)
      }
    }
  }
  // 962 as of 11-23-26: with cache reads left out a ridge is spikier and fewer labels find room.
  assert.ok(texts > 900, `texts checked: ${texts}`)
})

test('no text is smaller than 11 pixels, and everything is placed inside the width given', () => {
  for (const { name, marks } of pictures()) {
    assert.ok(marks.plot.right <= marks.width, name)
    for (const x of marks.texts) {
      assert.ok(x.size >= 11, `${name}: "${x.text}" at ${x.size}px`)
      assert.ok(x.box.x0 >= 0 && x.box.x1 <= marks.width, `${name}: "${x.text}" leaves the width`)
    }
    for (const r of marks.ridges) for (const p of allPoints(r)) assert.ok(p.x >= 0 && p.x <= marks.width)
  }
  assert.equal(lineMarks(landed, PHONE, null).plot.right, 333)
  assert.equal(lineMarks(landed, DESK, null).plot.right, 742)
})

test('cache reads add nothing to the line: every reply reads the same context again', () => {
  const plain = makeRun([{ label: 'implementer', phase: T1, start: 0, end: 100 }, { label: 'review', phase: T1, start: 110, end: 200 }], { endedAt: 210 })
  const reads: Run = {
    ...plain,
    agents: plain.agents.map((a) => ({
      ...a,
      tokens: { ...a.tokens, cacheRead: 9_000_000 },
      burn: a.burn.map(([k, i, o, , w]): RunAgent['burn'][number] => [k, i, o, 1_000_000, w]),
    })),
  }
  const a = lineMarks(moment(plain, 220), DESK, null)
  const b = lineMarks(moment(reads, 220), DESK, null)
  assert.deepEqual(
    b.ridges.map((r) => [r.tokens, r.top]),
    a.ridges.map((r) => [r.tokens, r.top]),
  )
  assert.deepEqual(a.ridges.map((r) => Math.round(r.tokens)), [60_000, 60_000])
})
