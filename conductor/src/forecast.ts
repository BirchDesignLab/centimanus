// The forecast: from a program, the states of its steps and the costs table, what is left in calls and
// minutes (a range), five-hour window points per vendor, the sittings the developer has, and the
// earliest finish. Pure: no files, no process, no clock. Every figure carries the source of the costs it
// came from; a costs table with a figure that has none is refused (checkCosts) and nothing is forecast.
//
// WHAT IS COUNTED
//   Work left     a wave step whose state is not done and not in review (a pull request open means the
//                 work is made). Calls and minutes are tasks x the per-task range; tasks are the names in
//                 the step's `tasks`. A session step is one unit with costs.session; with none it is
//                 listed as having no figure and adds nothing.
//                 A wave with `then: pr` is reviewed before its pull request: costs.reviewCalls once, up to
//                 its `reviewCap`, and nothing with `review: none`. No minutes and no window points: a
//                 review has no figure for either.
//   Window points work-left calls x the vendor's median points a call, as a range (the call range). The
//                 vendor is the step's `builds` (a wave) or `on` (a session) when it names claude or
//                 codex, else "not said", which has no figure. A per-call high is shown, not multiplied
//                 through: most calls are cheap and a few are not.
//   Sittings      merges (a wave or session step not done, each ends in a pull request merged), you steps
//                 not done, rulings (the distinct rulings the waiting steps' blockers name) and answers
//                 (stopped steps). Counted from the states given.
//   Earliest      the longest chain of steps not done, following merged:X and done:X needs. A step takes
//                 its work minutes (none for a you step, a session with no figure, or one in review), and
//                 a wave or session step then waits the median merge wait. Low uses the low minutes, high
//                 the high. A chain through a step with no figure is "at least" what is shown.
// An empty forecast (every step done) has empty: true and nothing else to say.

import { checkCosts } from './costs.ts'
import type { Costs, Range } from './costs.ts'
import type { Program, Step } from './program.ts'
import type { StepState } from './state.ts'

export type Vendor = 'claude' | 'codex' | 'not said'

export type Ranged = { lo: number; hi: number; source: string }

// How `dry` and `whatif` print a figure.
export const minutesText = (n: number): string => (n < 90 ? `${Math.round(n)} min` : `${(n / 60).toFixed(1)} h`)
export const rangeText = (r: { lo: number; hi: number }, unit: (n: number) => string = String): string => (r.lo === r.hi ? unit(r.lo) : `${unit(r.lo)} to ${unit(r.hi)}`)

export type WindowForecast = {
  vendor: Vendor
  steps: string[]
  // null: no figure (vendor not said, or no calls).
  points: Ranged | null
  // The vendor's one-call high, for the reader; not multiplied through. null for "not said".
  perCallHigh: { points: number; source: string } | null
}

export type Forecast =
  | { empty: true }
  | {
      empty: false
      // The steps not done, in the program's order.
      remaining: string[]
      calls: Ranged | null
      minutes: Ranged | null
      // Steps that have work left and no figure for it (a session with no figure).
      noFigure: string[]
      windows: WindowForecast[]
      sittings: { merges: string[]; you: string[]; rulings: string[]; answers: string[]; total: number; source: string }
      finish: { lo: number; hi: number; chain: string[]; atLeast: boolean; mergeWait: number; source: string } | null
    }

const SOURCE_STATES = 'the program and the step states read now'

export function vendorOf(step: Step): Vendor {
  const word = (step.kind === 'session' ? step.on : step.builds)?.toLowerCase() ?? ''
  if (word.includes('codex')) return 'codex'
  if (word.includes('claude')) return 'claude'
  return 'not said'
}

const taskCount = (step: Step): number => (step.tasks ?? '').split(',').filter((t) => t.trim() !== '').length

// The work of one step still to do: calls and minutes, or null when it has no figure.
function work(step: Step, state: StepState, costs: Costs): { calls: Range; minutes: Range; sources: string[]; review?: Range } | null {
  if (state.kind === 'in review') return { calls: { lo: 0, hi: 0, source: '' }, minutes: { lo: 0, hi: 0, source: '' }, sources: [] }
  if (step.kind === 'you') return null
  if (step.kind === 'session') {
    if (costs.session === null) return null
    return { ...costs.session, sources: [costs.session.calls.source, costs.session.minutes.source] }
  }
  const n = taskCount(step)
  const c = costs.callsPerTask
  const m = costs.minutesPerTask
  const most = step.reviewCap ?? Infinity
  const r = costs.reviewCalls
  return {
    calls: { lo: c.lo * n, hi: c.hi * n, source: c.source }, minutes: { lo: m.lo * n, hi: m.hi * n, source: m.source }, sources: [c.source, m.source],
    ...(step.then === 'pr' && step.review !== 'none' ? { review: { lo: Math.min(r.lo, most), hi: Math.min(r.hi, most), source: r.source } } : {}),
  }
}

/** Throws when the costs table has a figure with no source or a bad figure. */
export function forecast(program: Program, states: StepState[], costs: Costs): Forecast {
  const bad = checkCosts(costs)
  if (bad.length > 0) throw new Error(`the costs table is refused: ${bad.join('; ')}`)

  const stateOf = new Map(states.map((s) => [s.step, s]))
  const left = program.steps.filter((s) => stateOf.get(s.id)?.kind !== 'done')
  if (left.length === 0) return { empty: true }

  const works = new Map<string, ReturnType<typeof work>>()
  for (const s of left) {
    const st = stateOf.get(s.id)
    if (st !== undefined && s.kind !== 'you') works.set(s.id, work(s, st, costs))
  }
  const sum = (pick: (w: NonNullable<ReturnType<typeof work>>) => Range, src: (c: Costs) => string): Ranged | null => {
    const parts = [...works.values()].filter((w): w is NonNullable<typeof w> => w != null)
    const active = parts.filter((w) => w.sources.length > 0)
    if (active.length === 0) return null
    return { lo: parts.reduce((a, w) => a + pick(w).lo, 0), hi: parts.reduce((a, w) => a + pick(w).hi, 0), source: src(costs) }
  }
  const reviewed = [...works.values()].some((w) => w?.review)
  const calls = sum(
    (w) => ({ ...w.calls, lo: w.calls.lo + (w.review?.lo ?? 0), hi: w.calls.hi + (w.review?.hi ?? 0) }),
    (c) => [c.callsPerTask, ...(c.session === null ? [] : [c.session.calls]), ...(reviewed ? [c.reviewCalls] : [])].map((x) => x.source).join('; '),
  )
  const minutes = sum((w) => w.minutes, (c) => (c.session === null ? c.minutesPerTask.source : `${c.minutesPerTask.source}; ${c.session.minutes.source}`))
  const noFigure = left.filter((s) => s.kind !== 'you' && works.get(s.id) === null).map((s) => s.id)

  // Window points per vendor: that vendor's steps' calls x its median points a call.
  const windows: WindowForecast[] = []
  for (const vendor of ['claude', 'codex', 'not said'] as const) {
    const mine = left.filter((s) => s.kind !== 'you' && vendorOf(s) === vendor)
    if (mine.length === 0) continue
    const usable = mine.map((s) => works.get(s.id)).filter((w): w is NonNullable<typeof w> => w != null && w.sources.length > 0)
    if (vendor === 'not said') {
      windows.push({ vendor, steps: mine.map((s) => s.id), points: null, perCallHigh: null })
      continue
    }
    const per = costs.windowPerCall[vendor]
    const lo = usable.reduce((a, w) => a + w.calls.lo, 0) * per.median
    const hi = usable.reduce((a, w) => a + w.calls.hi, 0) * per.median
    windows.push({ vendor, steps: mine.map((s) => s.id), points: usable.length === 0 ? null : { lo, hi, source: `${costs.callsPerTask.source}; ${per.source}` }, perCallHigh: { points: per.high, source: per.source } })
  }

  // Sittings.
  const merges = left.filter((s) => s.kind !== 'you').map((s) => s.id)
  const you = left.filter((s) => s.kind === 'you').map((s) => s.id)
  const rulings = [...new Set(states.flatMap((s) => (s.kind === 'waits' ? s.blockers.filter((b) => b.on === 'ruling').map((b) => b.ruling ?? '') : [])))].filter((r) => r !== '')
  const answers = states.filter((s) => s.kind === 'stopped').map((s) => s.step)
  const sittings = { merges, you, rulings, answers, total: merges.length + you.length + rulings.length + answers.length, source: SOURCE_STATES }

  // Earliest finish: the longest chain of steps not done, each its work then (wave, session) its merge wait.
  const wait = costs.mergeWaitMinutes.median
  const open = new Set(left.map((s) => s.id))
  const byId = new Map(program.steps.map((s) => [s.id, s]))
  const best = new Map<string, { lo: number; hi: number; chain: string[] }>()
  const finishOf = (id: string, seen: Set<string>): { lo: number; hi: number; chain: string[] } => {
    const got = best.get(id)
    if (got !== undefined) return got
    const step = byId.get(id) as Step
    let before = { lo: 0, hi: 0, chain: [] as string[] }
    if (!seen.has(id)) {
      seen.add(id)
      for (const n of step.needs) {
        if (n.kind === 'ruled' || !open.has(n.name)) continue
        const f = finishOf(n.name, seen)
        if (f.hi > before.hi || (f.hi === before.hi && (f.lo > before.lo || (f.lo === before.lo && f.chain.length > before.chain.length)))) before = f
      }
      seen.delete(id)
    }
    const w = works.get(id) ?? null
    const own = step.kind === 'you' ? 0 : wait
    const r = { lo: before.lo + (w?.minutes.lo ?? 0) + own, hi: before.hi + (w?.minutes.hi ?? 0) + own, chain: [...before.chain, id] }
    best.set(id, r)
    return r
  }
  let top: { lo: number; hi: number; chain: string[] } | null = null
  for (const s of left) {
    const f = finishOf(s.id, new Set())
    if (top === null || f.hi > top.hi || (f.hi === top.hi && (f.lo > top.lo || (f.lo === top.lo && f.chain.length > top.chain.length)))) top = f
  }
  const finish =
    top === null
      ? null
      : {
          lo: top.lo,
          hi: top.hi,
          chain: top.chain,
          atLeast: top.chain.some((id) => byId.get(id)?.kind === 'you' || works.get(id) === null),
          mergeWait: wait,
          source: `${costs.minutesPerTask.source}; ${costs.mergeWaitMinutes.source}`,
        }

  return { empty: false, remaining: left.map((s) => s.id), calls, minutes, noFigure, windows, sittings, finish }
}
