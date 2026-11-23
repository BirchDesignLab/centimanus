// The captured test: a real run followed while it ran (fixtures/run-live, by
// scripts/probes/capture-live.mjs). Each tick of ticks.json is what a reader held at that moment:
// each file's first lines, a cut-off copy of a half-written line, and the first hook events.
// A build from those must equal a cut of the finished run at the same moment, and where it does
// not, the build must be the one that knows less.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { buildRun, cutRun, readReplies } from '../src/run.ts'
import type { RunInput } from '../src/run.ts'
import type { Run } from '../src/types.ts'

const dir = new URL('./fixtures/run-live/', import.meta.url)
const read = (name: string): string => readFileSync(new URL(name, dir), 'utf8')

type Held = Record<string, [whole: number, partial: number]>
interface Tick {
  at: number
  files?: Held
  hooks?: number
}
interface HookRow {
  at: number
  event: { hook_event_name: string; agent_id?: string; prompt?: string; background_tasks?: Array<{ id: string; type: string; name?: string }> }
}

const capture: { ticks: Tick[]; rewritten: unknown[]; unlisted: number } = JSON.parse(read('ticks.json'))
const events: HookRow[] = JSON.parse(read('hooks.json')).events
const ids = ['a1', 'a2', 'a3']
const transcript = (id: string): string => `agent-${id}.jsonl`
const meta = (id: string): string => `agent-${id}.meta.json`
const linesOf: Record<string, string[]> = Object.fromEntries(['journal.jsonl', ...ids.map(transcript)].map((n) => [n, read(n).split('\n').filter(Boolean)]))
const models: Record<string, string> = Object.fromEntries(ids.map((id) => [id, JSON.parse(read(meta(id))).model as string]))

// What a reader held: the first whole lines of a file, and half of the next when one was being written.
function textOf(name: string, held: Held): string {
  const [whole, partial] = held[name] ?? [0, 0]
  const all = linesOf[name] ?? []
  const out = all.slice(0, whole)
  const next = all[whole]
  if (partial && next) out.push(next.slice(0, Math.ceil(next.length / 2)))
  return out.join('\n')
}

function inputAt(held: Held, hooks: number, now: number): RunInput {
  const rows = events.slice(0, hooks)
  const times: Record<string, { start?: number; stop?: number }> = {}
  for (const r of rows) {
    if (!r.event.agent_id) continue
    const h = (times[r.event.agent_id] ??= {})
    if (r.event.hook_event_name === 'SubagentStart') h.start = r.at
    if (r.event.hook_event_name === 'SubagentStop') h.stop = r.at
  }
  const woke = rows.find((r) => r.event.hook_event_name === 'UserPromptSubmit' && r.event.prompt?.startsWith('<task-notification>'))
  let wake: RunInput['wake'] = null
  if (woke?.event.prompt) {
    const task = /<task-id>(.*?)<\/task-id>/.exec(woke.event.prompt)?.[1]
    let name: string | null = null
    for (const r of rows) for (const b of r.event.background_tasks ?? []) if (b.type === 'workflow' && b.id === task && b.name) name = b.name
    wake = { at: woke.at, status: /<status>(.*?)<\/status>/.exec(woke.event.prompt)?.[1] ?? '', name }
  }
  const agents: RunInput['agents'] = {}
  for (const id of ids) {
    if (!held[transcript(id)] && !held[meta(id)]) continue
    agents[id] = { model: held[meta(id)] ? (models[id] ?? null) : null, facts: readReplies(textOf(transcript(id), held)) }
  }
  return { id: 'run-live', journal: textOf('journal.jsonl', held), agents, hooks: times, stops: [], wake, sessionEndedAt: null, now }
}

const everything: Held = Object.fromEntries([...Object.entries(linesOf).map(([n, l]): [string, [number, number]] => [n, [l.length, 0]]), ...ids.map((id): [string, [number, number]] => [meta(id), [0, 1]])])
const lastTick = capture.ticks[capture.ticks.length - 1]?.at ?? 0
const whole = (): Run => buildRun(inputAt(everything, events.length, lastTick + 60_000))

// The build knows no more than the cut: no agent the cut lacks, no state the cut has not reached,
// no token the cut does not count.
function knowsNoMore(built: Run, cut: Run): boolean {
  if (built.agents.length > cut.agents.length) return false
  if (built.state !== cut.state && built.state !== 'running') return false
  return built.agents.every((b, i) => {
    const c = cut.agents[i]
    if (!c || c.id !== b.id) return false
    if (b.state !== c.state && b.state !== 'running') return false
    if (b.outcome !== null && b.outcome !== c.outcome) return false
    if (b.start !== null && b.start !== c.start) return false
    if (b.hook.stop !== null && b.hook.stop !== c.hook.stop) return false
    const slices = new Map(c.burn.map((s) => [s[0], s]))
    return b.burn.every((s) => {
      const at = slices.get(s[0])
      return at !== undefined && s.every((n, j) => j === 0 || n <= (at[j] ?? 0))
    })
  })
}

test('the capture is whole: nothing rewritten, three agents, ended on the wake', () => {
  assert.deepEqual(capture.rewritten, [])
  assert.equal(capture.unlisted, 0)
  assert.equal(capture.ticks.length, 77)
  const run = whole()
  assert.equal(run.state, 'ended')
  assert.equal(run.status, 'completed')
  assert.equal(run.timesFrom, 'hooks')
  assert.deepEqual(
    run.agents.map((a) => [a.id, a.label, a.state, a.outcome]),
    [
      ['a1', 'implementer', 'returned', 'concerns'],
      ['a2', 'verify-head-impl', 'returned', 'done'],
      ['a3', 'ruler-concerns', 'returned', 'done'],
    ],
  )
  assert.equal(run.agents[2]?.wants, 1)
})

test('at the 77 captured moments, a build from what had been read equals a cut of the whole run, except where a read lagged', () => {
  const run = whole()
  const held: Held = {}
  let hooks = 0
  const differ: number[] = []
  capture.ticks.forEach((tick, i) => {
    Object.assign(held, tick.files ?? {})
    if (tick.hooks !== undefined) hooks = tick.hooks
    const built = buildRun(inputAt(held, hooks, tick.at))
    const cut = cutRun(run, tick.at)
    try {
      assert.deepEqual({ ...built, asOf: 0 }, { ...cut, asOf: 0 })
    } catch {
      differ.push(i)
      assert.ok(knowsNoMore(built, cut), `tick ${i}: the build knows something the cut does not`)
    }
  })
  // The seven moments a read lagged, and why. The capture read the run's journal every 0.2 s and
  // the transcripts and hook events every second, so at 1, 62, 63, 66 and 75 a journal line had
  // been read before the hook event or the meta file beside it. At 9 and 53 a slice had just
  // closed and a reply line stamped inside it had not yet landed on disk: a line's timestamp
  // comes before the line does, so a closed slice can still grow.
  assert.deepEqual(differ, [1, 9, 53, 62, 63, 66, 75])
})
