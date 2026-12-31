// What a decision would unlock: one program and one set of facts, read as they are and again with a change
// supposed, and the difference. Pure: no files, no process, no clock, and nothing it is given is changed.
//
// It is a projection from what it was given. It gives no command and no go-ahead, and none of its fields
// is named as one: only `conduct status` and `atlas work` read what is so now.
//
// ONE READING OF STATE. Every state comes from stateOf, every queue from queue, every place from mayStart
// and every figure from forecast. What this file adds is said here and nowhere else:
//
//   suppose   a change made to the facts, never to a state. A merge is a merged pull request on the step's
//             branch, so what it does to the step's runs is stateOf's own precedence. Where a list is not
//             known, a change says one thing of it and leaves the rest not known (statesOf below).
//   placesOf  mayStart knows no holds. A step somebody holds takes a place in every state but done, so it
//             is shown to mayStart as running (the atlas's rule, atlas/README.md). It is asked twice: with
//             everything that may take a place taking one, and with only what surely does. What fits the
//             first way fits; what does not fit the second way does not; what is between is not known.
//             A step that may be ready and is ahead in the order counts the first way too. So this holds
//             back where `conduct status`, which passes over a step that is not known, would not.
//
// A step that is not known is never an opening and never a closing: it is listed with what keeps it so.

import { COSTS } from './costs.ts'
import type { Costs } from './costs.ts'
import { byBranchOf } from './facts.ts'
import type { PullRequest } from './facts.ts'
import { forecast } from './forecast.ts'
import type { Forecast, Vendor } from './forecast.ts'
import type { Change, Given, Holder } from './given.ts'
import { known } from './known.ts'
import type { Known } from './known.ts'
import { order } from './program.ts'
import type { Program, Step } from './program.ts'
import { mayStart, queue, stateOf } from './state.ts'
import type { Blocker, Facts, QueueItem, StateKind, StepState } from './state.ts'

// ---------- what comes out ----------

// What has a place, or is ahead for one. who: who holds it.
export type Taker = { step: string; how: 'runs' | 'is held' | 'may be running' | 'may be held' | 'is held, or done' | 'is ahead in the order'; who?: string[] }

export type Place =
  // It has one: it runs, or somebody holds it. It is no opening, whatever its state.
  | { is: 'takes one'; by: Taker }
  | { is: 'may take one'; because: string[] }
  // Ready, and there would be a place for it.
  | { is: 'would fit' }
  // Ready, and the places go to these.
  | { is: 'would not fit'; by: Taker[] }
  // Ready, or it may be, and whether there is a place hangs on something that is not known.
  | { is: 'not known'; because: string[] }
  // It is done, waits, is in review or stopped, or is the developer's own.
  | { is: 'asks for none' }

export type StepView = {
  step: string
  state: StateKind
  reason: string
  heldBy: Known<string[]>
  place: Place
  notKnown: string[]
  // What a person is still to do for it, or before it.
  person: string[]
}

export type Side = {
  atOnce: number
  // The order the conductor follows.
  order: string[]
  taken: Taker[]
  mayBeTaken: Taker[]
  steps: StepView[]
  queue: Duty[]
}

// What waits on a person, from queue. Its text is a name for it and not the order `status` gives, since in
// a projection there is nothing to do yet.
export type Duty = QueueItem

// altered is false when it was so already.
export type Supposed = { change: Change; altered: boolean | 'not known'; text: string; rests?: 'an open pull request' | 'no open pull request' | 'not known' }

export type Left = { need: string; text: string; person: boolean }

// person: it is the developer's own. heldBy: who has it, in which case it is no opening.
export type Then = { step: string; person: boolean; heldBy: Known<string[]> }
export type NoFit = { step: string; by: Taker[]; placeBefore: Place['is'] }
export type FitNotKnown = { step: string; because: string[]; placeBefore: Place['is'] }

// One layer further on: what it supposes done on top of the ones before it, and what that would move, in
// states and in places. placeBefore is the place in the layer before. moves is false when nothing would.
export type Layer = {
  assumes: Then[]
  wouldBecomeReady: (Then & { place: Place })[]
  wouldNowFit: string[]
  wouldNotFit: NoFit[]
  fitNotKnown: FitNotKnown[]
  moves: boolean
}

// The difference of two ranges is only ever the forecast of the steps whose work is no longer counted,
// never one end taken from the other.
export type Difference = { is: 'none' } | { is: 'less'; lo: number; hi: number; steps: string[] } | { is: 'not known'; why: string }

export type Figures = {
  assumes: string[]
  baseline: Forecast
  projected: Forecast
  // Steps that are not known, which a forecast counts as still to do.
  countsNotKnown: { baseline: string[]; projected: string[] }
  difference: {
    calls: Difference
    minutes: Difference
    windows: { vendor: Vendor; points: Difference }[]
    sittings: { is: 'counted'; baseline: number; projected: number } | { is: 'not known'; why: string }
    finish: { is: 'the same chain' } | { is: 'not subtracted' | 'not known'; why: string }
  }
  costs: Costs
}

export type WhatIf = {
  projection: string
  program: string
  base: string
  supposed: Supposed[]
  altersNothing: boolean | 'not known'
  baseline: Side
  projected: Side
  difference: {
    wouldBecomeReady: { step: string; before: StateKind; person: boolean; place: Place }[]
    // It would fit, and as given it did not, or that is not known: placeBefore says which.
    wouldNowFit: { step: string; placeBefore: Place['is'] }[]
    wouldStillFit: string[]
    wouldNotFit: NoFit[]
    fitNotKnown: FitNotKnown[]
    furtherOn: { layers: Layer[]; thenStillWaits: { step: string; met: string[]; left: Left[]; notKnown: string[] }[] }
    stillWaits: { step: string; met: string[]; left: Left[] }[]
    queue: {
      // before: whether it was there as given.
      appears: { item: Duty; before: 'not there' | 'not known' }[]
      goes: Duty[]
      // A ruling for other steps than as given: those it was for, and those of which that is not known.
      stays: { item: Duty; stepsBefore?: string[]; stepsNotKnownBefore?: string[] }[]
    }
  }
  notKnown: { step: string; met: string[]; because: string[] }[]
  forecast: Figures
}

export const PROJECTION = 'A projection from the files given. It is not read from anything as it is now, it gives no permission, and it starts nothing.'

// ---------- a world: the facts, with what is supposed ----------

type World = {
  // The steps as the program has them: what is shown, and what a forecast reads.
  program: Program
  // The steps in the order supposed, and the atOnce supposed: what mayStart and queue read.
  arranged: Program
  facts: Facts
  holds: Known<Holder[]>
  // Steps whose holders a change said, whatever the list says or does not.
  settled: Map<string, Holder[]>
  // What was supposed and was not so before.
  rulings: string[]
  done: string[]
  merged: Map<string, PullRequest>
}

const worldOf = (program: Program, given: Given): World => ({ program, arranged: program, facts: given.facts, holds: given.holds, settled: new Map(), rulings: [], done: [], merged: new Map() })

const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i])
const uniq = <T>(xs: T[]): T[] => [...new Set(xs)]
const idsInOrder = (p: Program): string[] => order(p).steps.map((s) => s.id)
const holdersOf = (w: World, step: string): Known<Holder[]> => {
  const said = w.settled.get(step)
  if (said !== undefined) return known(said)
  return w.holds.known ? known(w.holds.value.filter((h) => h.step === step).sort((a, b) => (a.who < b.who ? -1 : a.who > b.who ? 1 : 0))) : w.holds
}

const openOf = (w: World, step: Step): PullRequest | undefined => (w.facts.prs.known ? w.facts.prs.value.byBranch.get(step.branch ?? '')?.find((p) => p.state === 'OPEN' && p.baseRefName === w.program.base) : undefined)

// The world with one change made. The one it is given stays as it was. A change that is so already gives
// that very world back.
function suppose(w: World, c: Change): World {
  if (c.kind === 'ruled') {
    if (w.rulings.includes(c.ruling) || (w.facts.rulings.known && w.facts.rulings.value.includes(c.ruling))) return w
    return { ...w, rulings: [...w.rulings, c.ruling], facts: { ...w.facts, rulings: w.facts.rulings.known ? known([...w.facts.rulings.value, c.ruling]) : w.facts.rulings } }
  }
  if (c.kind === 'done') {
    if (w.done.includes(c.step) || (w.facts.done.known && w.facts.done.value.includes(c.step))) return w
    return { ...w, done: [...w.done, c.step], facts: { ...w.facts, done: w.facts.done.known ? known([...w.facts.done.value, c.step]) : w.facts.done } }
  }
  if (c.kind === 'merged') {
    const step = w.program.steps.find((s) => s.id === c.step)
    if (step?.branch === undefined || w.merged.has(c.step)) return w
    const open = openOf(w, step)
    // With none open there is no number to give. Nothing below shows it: a step supposed merged says so.
    const pr: PullRequest = { ...(open ?? { number: 0, headRefName: step.branch, baseRefName: w.program.base, url: '' }), state: 'MERGED', mergedAt: 'supposed' }
    const merged = new Map(w.merged).set(c.step, pr)
    if (!w.facts.prs.known) return { ...w, merged }
    const byBranch = new Map(w.facts.prs.value.byBranch)
    byBranch.set(step.branch, [pr, ...(byBranch.get(step.branch) ?? []).filter((p) => p !== open)])
    return { ...w, merged, facts: { ...w.facts, prs: known({ ...w.facts.prs.value, byBranch }) } }
  }
  if (c.kind === 'atOnce') return c.atOnce === w.arranged.atOnce ? w : { ...w, arranged: { ...w.arranged, atOnce: c.atOnce } }
  if (c.kind === 'order') {
    const steps = c.steps.flatMap((id) => w.program.steps.filter((s) => s.id === id))
    const arranged = { ...w.arranged, steps }
    return same(idsInOrder(arranged), idsInOrder(w.arranged)) ? w : { ...w, arranged }
  }
  const now = holdersOf(w, c.step)
  if (c.kind === 'released') return { ...w, settled: new Map(w.settled).set(c.step, []) }
  if (now.known && now.value.some((h) => h.who === c.who)) return w
  const { kind: _, ...holder } = c
  return { ...w, settled: new Map(w.settled).set(c.step, [...(now.known ? now.value : []), holder].sort((a, b) => (a.who < b.who ? -1 : 1))) }
}

// Each step's state, in the program's order. A list that is not known cannot carry a change made to it,
// and one step's question may still have its answer: a step that asks the list only for what is supposed is
// given a list that says that much. One that asks for more keeps the list not known, and is judged without
// the needs that are supposed to hold, so that only what is truly not known is named.
function statesOf(w: World): StepState[] {
  const { program, facts } = w
  const plain = stateOf(program, facts)
  if (facts.prs.known && facts.rulings.known && facts.done.known) return plain
  const byId = new Map(program.steps.map((s) => [s.id, s]))
  return program.steps.map((step, i) => {
    const as = plain[i] as StepState
    if (as.kind !== 'not known') return as
    const seen: Facts = { ...facts }
    const drop = new Set<string>()
    // own: the step itself is judged by this list. supposed: the names said of it.
    const ask = (own: boolean, isOf: (kind: string, name: string) => boolean, supposed: string[]): boolean => {
      const asked = own ? [step.id] : step.needs.filter((n) => isOf(n.kind, n.name)).map((n) => n.name)
      if (asked.length > 0 && asked.every((n) => supposed.includes(n))) return true
      if (!own) for (const n of step.needs) if (isOf(n.kind, n.name) && supposed.includes(n.name)) drop.add(`${n.kind}:${n.name}`)
      return false
    }
    const isYou = (kind: string, name: string): boolean => kind === 'done' && byId.get(name)?.kind === 'you'
    const isMerge = (kind: string, name: string): boolean => kind !== 'ruled' && byId.get(name)?.kind !== 'you'
    if (!facts.rulings.known && ask(false, (kind) => kind === 'ruled', w.rulings)) seen.rulings = known(w.rulings)
    if (!facts.done.known && ask(step.kind === 'you', isYou, w.done)) seen.done = known(w.done)
    if (!facts.prs.known && ask(step.kind !== 'you', isMerge, [...w.merged.keys()])) seen.prs = known({ byBranch: byBranchOf([...w.merged.values()]), truncated: false, complete: new Set<string>() })
    const steps = program.steps.map((s) => (s === step ? { ...s, needs: s.needs.filter((n) => !drop.has(`${n.kind}:${n.name}`)) } : s))
    return stateOf({ ...program, steps }, seen)[i] as StepState
  })
}

// The needs that hold by what is supposed, and did not hold or were not known to before.
function metBy(w: World): Set<string> {
  return new Set([...w.rulings.map((r) => `ruled:${r}`), ...w.done.map((s) => `done:${s}`), ...[...w.merged.keys()].flatMap((s) => [`merged:${s}`, `done:${s}`])])
}
const metOf = (step: Step, met: Set<string>): string[] => uniq(step.needs.map((n) => `${n.kind}:${n.name}`)).filter((n) => met.has(n))

// Whether a merge of this step can be told from the list.
const mergeKnown = (w: World, step: Step): boolean => w.facts.prs.known && (!w.facts.prs.value.truncated || w.facts.prs.value.complete.has(step.branch ?? ''))

// A step that is not known only through its needs, as it would be if what is not known of them held: the
// most it can be now. Any other step is what it is.
function atBest(w: World, s: StepState): StepState {
  if (s.kind !== 'not known' || s.holdsSlot) return s
  const i = w.program.steps.findIndex((x) => x.id === s.step)
  let best = w
  for (const n of w.program.steps[i]?.needs ?? []) {
    const on = w.program.steps.find((x) => x.id === n.name)
    if (n.kind === 'ruled') best = w.facts.rulings.known ? best : suppose(best, { kind: 'ruled', ruling: n.name })
    else if (on?.kind === 'you') best = w.facts.done.known ? best : suppose(best, { kind: 'done', step: n.name })
    else if (on !== undefined && !mergeKnown(w, on)) best = suppose(best, { kind: 'merged', step: n.name })
  }
  return statesOf(best)[i] ?? s
}
// If so it may stand ahead of another for a place.
const mayBeReady = (w: World, s: StepState): boolean => s.kind === 'not known' && atBest(w, s).kind === 'ready'

// ---------- places ----------

function placesOf(w: World, states: StepState[]): { places: Place[]; taken: Taker[]; mayBeTaken: Taker[] } {
  const isYou = new Set(w.program.steps.filter((s) => s.kind === 'you').map((s) => s.id))
  const taken: Taker[] = []
  const mayBeTaken: Taker[] = []
  for (const [i, s] of states.entries()) {
    if (s.kind === 'done' || isYou.has(s.step)) continue
    const holders = holdersOf(w, s.step)
    if (holders.known && holders.value.length > 0) {
      const who = holders.value.map((h) => h.who)
      // One that may be merged may be done, and a hold on a step that is done takes no place.
      if (s.kind === 'not known' && !mergeKnown(w, w.program.steps[i] as Step)) mayBeTaken.push({ step: s.step, how: 'is held, or done', who })
      else taken.push({ step: s.step, how: s.kind === 'running' ? 'runs' : 'is held', who })
    }
    else if (s.kind === 'running') taken.push({ step: s.step, how: 'runs' })
    else if (s.kind === 'not known' && s.holdsSlot) mayBeTaken.push({ step: s.step, how: 'may be running' })
    else if (!holders.known) mayBeTaken.push({ step: s.step, how: 'may be held' })
  }
  const has = (list: Taker[], step: string): Taker | undefined => list.find((t) => t.step === step)
  const asRunning = (s: StepState): StepState => ({ kind: 'running', step: s.step, runId: '', reason: 'it takes a place' })
  const asReady = (s: StepState): StepState => ({ kind: 'ready', step: s.step, owner: 'conductor', reason: 'it may be ready' })
  const freed = (s: StepState): StepState => (s.kind === 'not known' ? { ...s, holdsSlot: false } : s)

  const rivals = states.filter((s) => !isYou.has(s.step) && !has(taken, s.step) && mayBeReady(w, s)).map((s) => s.step)
  const surely = mayStart(states.map((s) => (has(taken, s.step) || has(mayBeTaken, s.step) ? asRunning(s) : rivals.includes(s.step) ? asReady(s) : s)), w.arranged).map((s) => s.id)
  const atMost = mayStart(states.map((s) => (has(taken, s.step) ? asRunning(s) : freed(s))), w.arranged).map((s) => s.id)

  const why = (t: Taker): string => {
    const s = states.find((x) => x.step === t.step)
    if (s?.kind !== 'not known' || t.how === 'may be held') return whyHeld(w)
    return `${t.step} ${t.how === 'may be running' ? 'may be running' : `is held by ${(t.who ?? []).join(' and ')}, or is done`}: ${s.because.join('; ')}`
  }
  const followed = idsInOrder(w.arranged)
  const ahead = (step: string): string[] =>
    states.flatMap((s) => (s.kind === 'not known' && rivals.includes(s.step) && followed.indexOf(s.step) < followed.indexOf(step) ? [`${s.step} may be ready, and is ahead of it in the order: ${s.because.join('; ')}`] : []))
  const places = states.map((s): Place => {
    const mine = has(taken, s.step)
    if (mine !== undefined) return { is: 'takes one', by: mine }
    const maybe = has(mayBeTaken, s.step)
    if (s.kind !== 'ready' || isYou.has(s.step)) {
      if (maybe !== undefined) return { is: 'may take one', because: [why(maybe)] }
      return s.kind === 'not known' && rivals.includes(s.step) ? { is: 'not known', because: s.because } : { is: 'asks for none' }
    }
    if (surely.includes(s.step)) return { is: 'would fit' }
    if (!atMost.includes(s.step)) return { is: 'would not fit', by: [...taken, ...atMost.map((step): Taker => ({ step, how: 'is ahead in the order' }))] }
    return { is: 'not known', because: uniq([...mayBeTaken.map(why), ...ahead(s.step)]) }
  })
  return { places, taken, mayBeTaken }
}

const whyHeld = (w: World): string => `who holds a step outside the engine is not known${w.holds.known ? '' : `: ${w.holds.why}`}`

// ---------- one side ----------

// A merge that can be made now is a person's, and so is a pull request to be opened for a finished run. A
// merge with neither is work first.
function leftOf(b: Blocker, states: StepState[]): Left {
  const on = states.find((s) => s.step === b.step)
  const unopened = b.on === 'merge' && on?.kind === 'waits' ? on.blockers.find((x) => x.on === 'pull-request') : undefined
  return { need: b.need, text: unopened === undefined ? b.text : `${b.text}; ${unopened.text}`, person: b.on !== 'merge' || b.pr !== undefined || unopened !== undefined }
}

function dutyOf(q: QueueItem, program: Program): Duty {
  switch (q.kind) {
    // A facts file says nothing of checks, so no pull request is red here.
    case 'red':
    case 'merge':
      return { ...q, text: `the merge of pull request #${q.pr.number} for ${q.step}: ${q.pr.url}${q.note ?? ''}` }
    case 'you': {
      const what = program.steps.find((s) => s.id === q.step)?.what
      return { ...q, text: `your own step ${q.step}${what === undefined ? '' : ` (${what})`}` }
    }
    case 'ruling':
      return { ...q, text: `the ruling "${q.ruling}", the last thing ${q.steps.join(', ')} would wait for` }
    case 'answer':
      return { ...q, text: `${q.review ? 'a decision on' : 'an answer for'} ${q.text}` }
    case 'look':
      return { ...q, text: `a look at ${q.text}` }
    case 'pull-request':
      return { ...q, text: `a pull request for ${q.text}` }
  }
}

function reasonOf(w: World, s: StepState): string {
  if (s.kind !== 'done') return s.reason
  if (w.done.includes(s.step)) return 'supposed: the developer says it is done'
  const pr = w.merged.get(s.step)
  return pr === undefined ? s.reason : `supposed: ${pr.number > 0 ? `pull request #${pr.number} is` : 'its work is made and'} merged into ${w.program.base}`
}

function sideOf(w: World, states: StepState[]): Side {
  const { places, taken, mayBeTaken } = placesOf(w, states)
  const waiting = queue(states, w.arranged).map((q) => dutyOf(q, w.program))
  const steps = states.map((s, i): StepView => {
    const holders = holdersOf(w, s.step)
    const asked = s.kind === 'waits' ? s.blockers.map((b) => leftOf(b, states)).filter((l) => l.person).map((l) => l.text) : waiting.filter((q) => q.kind !== 'ruling' && q.step === s.step).map((q) => q.text)
    return { step: s.step, state: s.kind, reason: reasonOf(w, s), heldBy: holders.known ? known(holders.value.map(holderText)) : holders, place: places[i] as Place, notKnown: s.kind === 'not known' ? s.because : [], person: asked }
  })
  return { atOnce: w.arranged.atOnce, order: idsInOrder(w.arranged), taken, mayBeTaken, steps, queue: waiting }
}

const holderText = (h: Holder): string => (h.from === undefined ? h.who : `${h.who} (${h.from})`)

// ---------- what is supposed, in words ----------

const KIND_ORDER: Change['kind'][] = ['ruled', 'done', 'merged', 'held', 'released', 'order', 'atOnce']

// The changes in one order, whatever order the file lists them in: they are applied together.
function sorted(changes: Change[], program: Program): Change[] {
  const at = (c: Change): string => ('ruling' in c ? c.ruling : 'step' in c ? String(program.steps.findIndex((s) => s.id === c.step)).padStart(9, '0') : '')
  return [...changes].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || (at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : 0))
}

function supposedOf(c: Change, w: World, side: Side): Supposed {
  const next = suppose(w, c)
  const list = c.kind === 'ruled' ? w.facts.rulings : c.kind === 'done' ? w.facts.done : c.kind === 'held' || c.kind === 'released' ? w.holds : null
  const step = 'step' in c ? w.program.steps.find((s) => s.id === c.step) : undefined
  const unsure = c.kind === 'merged' ? step !== undefined && openOf(w, step) === undefined && !mergeKnown(w, step) : list?.known === false
  const altered = next === w ? false : unsure ? 'not known' : true
  const already = altered === false ? ', as it is already' : unsure && c.kind !== 'released' ? '. Whether it is so already is not known' : ''
  const view = side.steps.find((s) => 'step' in c && s.step === c.step)
  // What it is now, when that makes it a bigger thing to suppose.
  const now = view === undefined || !altered || view.state === 'ready' || view.state === 'in review' || view.state === 'done' ? '' : `. Now it is ${view.state}: ${view.reason.replace(/^(waits|not known): /, '')}`
  const held = view?.place.is === 'takes one' && view.place.by.who !== undefined ? `. ${view.place.by.who.join(' and ')} has it now, and a step that is done takes no place` : ''
  switch (c.kind) {
    case 'ruled':
      return { change: c, altered, text: `the ruling "${c.ruling}" is made${already}` }
    case 'done':
      return { change: c, altered, text: `the developer says ${c.step} is done${already}${now}` }
    case 'merged': {
      const open = step === undefined ? undefined : openOf(w, step)
      const rests = open !== undefined ? 'an open pull request' : unsure ? 'not known' : 'no open pull request'
      const how = open !== undefined ? `pull request #${open.number}, open now, is merged` : rests === 'not known' ? 'it is merged, and whether it has a pull request, open or merged, is not known' : 'it is merged, and it has no open pull request: this supposes its work, its review and its pull request as well'
      return { change: c, altered, rests, text: `${c.step} is merged into ${w.program.base}: ${how}${now}${held}` }
    }
    case 'held':
      return { change: c, altered, text: `${holderText(c)} holds ${c.step}${already}` }
    case 'released': {
      const holders = holdersOf(w, c.step)
      return { change: c, altered, text: `${c.step} is given back${holders.known ? ` by ${holders.value.map(holderText).join(' and ')}` : '. Whether anybody holds it is not known'}` }
    }
    case 'order': {
      const follows = idsInOrder(next.arranged)
      return { change: c, altered, text: altered !== false ? `the steps are in the order ${c.steps.join(', ')}${same(follows, c.steps) ? '' : `. The conductor follows ${follows.join(', ')}: no step goes before one it needs`}` : `the steps are in the order ${c.steps.join(', ')}, and the conductor follows the same order as before: ${follows.join(', ')}` }
    }
    case 'atOnce':
      return { change: c, altered, text: `${c.atOnce} at once${altered !== false ? `, not ${w.arranged.atOnce}` : already}` }
  }
}

// ---------- the difference ----------

const keyOf = (q: QueueItem): string => (q.kind === 'ruling' ? `ruling ${q.ruling}` : q.kind === 'merge' || q.kind === 'red' ? `merge ${q.step} ${q.pr.number}` : q.kind === 'you' ? `you ${q.step}` : `${q.kind} ${q.step} ${q.runId}`)

// Whether an item might have been there for this step, though the step is not known.
function mayAsk(w: World, s: StepState, q: QueueItem): boolean {
  if (s.kind !== 'not known') return false
  const best = atBest(w, s)
  if (best.kind === 'not known') return true
  if (q.kind === 'ruling') return best.kind === 'waits' && best.blockers.every((b) => b.on === 'ruling') && best.blockers.some((b) => b.ruling === q.ruling)
  return q.kind === 'you' && best.kind === 'ready'
}

function queueDifference(w: World, states: StepState[], before: Duty[], after: Duty[]): WhatIf['difference']['queue'] {
  const maybe = (q: QueueItem): string[] => states.filter((s) => (q.kind === 'ruling' ? q.steps.includes(s.step) : q.step === s.step) && mayAsk(w, s, q)).map((s) => s.step)
  const was = new Map(before.map((q) => [keyOf(q), q]))
  const is = new Set(after.map(keyOf))
  return {
    appears: after.filter((q) => !was.has(keyOf(q))).map((item) => ({ item, before: maybe(item).length > 0 ? 'not known' : 'not there' })),
    goes: before.filter((q) => !is.has(keyOf(q))),
    stays: after.filter((q) => was.has(keyOf(q))).map((item) => {
      const b = was.get(keyOf(item))
      return item.kind === 'ruling' && b?.kind === 'ruling' && !same([...b.steps].sort(), [...item.steps].sort()) ? { item, stepsBefore: b.steps, ...(maybe(item).length > 0 ? { stepsNotKnownBefore: maybe(item) } : {}) } : { item }
    }),
  }
}

// What would move if what opened were then done, layer by layer. Opened: it became ready or got a place, by
// the change or in a layer. Each layer supposes done, on top of the ones before it, every opened step that
// has a place, that somebody holds or that is the developer's own. One with no place waits until it has
// one: the places are placesOf's, asked of the facts the layer supposes.
function furtherOn(w: World, states: StepState[], places: Place[], first: string[]): WhatIf['difference']['furtherOn'] {
  const { program } = w
  const isYou = (id: string): boolean => program.steps.find((s) => s.id === id)?.kind === 'you'
  const then = (id: string, x: World): Then => {
    const h = holdersOf(x, id)
    return { step: id, person: isYou(id), heldBy: h.known ? known(h.value.map(holderText)) : h }
  }
  const layers: Layer[] = []
  const opened = new Set(first)
  let at = w
  let was = { states, places }
  for (;;) {
    const assumed = was.states.filter((s, i) => opened.has(s.step) && s.kind === 'ready' && was.places[i]?.is !== 'would not fit').map((s) => s.step)
    if (assumed.length === 0) break
    const assumes = assumed.map((id) => then(id, at))
    for (const id of assumed) at = suppose(at, isYou(id) ? { kind: 'done', step: id } : { kind: 'merged', step: id })
    const after = statesOf(at)
    const now = { states: after, places: placesOf(at, after).places }
    const steps = after.map((s, i) => ({ step: s.step, state: s.kind, place: now.places[i] as Place, stateBefore: was.states[i]?.kind, placeBefore: (was.places[i] as Place).is }))
    const became = steps.filter((s) => s.state === 'ready' && s.stateBefore !== 'ready')
    const fits = steps.filter((s) => s.place.is === 'would fit' && s.placeBefore !== 'would fit')
    for (const s of [...became, ...fits]) opened.add(s.step)
    layers.push({
      assumes,
      wouldBecomeReady: became.map((s) => ({ ...then(s.step, at), place: s.place })),
      wouldNowFit: fits.map((s) => s.step),
      wouldNotFit: steps.flatMap((s) => (s.place.is === 'would not fit' ? [{ step: s.step, by: s.place.by, placeBefore: s.placeBefore }] : [])),
      fitNotKnown: steps.flatMap((s) => (s.state === 'ready' && s.place.is === 'not known' ? [{ step: s.step, because: s.place.because, placeBefore: s.placeBefore }] : [])),
      moves: became.length > 0 || steps.some((s) => s.state !== 'done' && s.place.is !== s.placeBefore),
    })
    was = now
  }
  const already = metBy(w)
  const met = new Set([...metBy(at)].filter((n) => !already.has(n)))
  const thenStillWaits = was.states.flatMap((s, i) => {
    const mine = metOf(program.steps[i] as Step, met)
    if (mine.length === 0 || (s.kind !== 'waits' && s.kind !== 'not known')) return []
    return [{ step: s.step, met: mine, left: s.kind === 'waits' ? s.blockers.map((b) => leftOf(b, was.states)) : [], notKnown: s.kind === 'not known' ? s.because : [] }]
  })
  return { layers, thenStillWaits }
}

// ---------- the forecast ----------

const ASSUMES = [
  'A forecast is the whole of what is left, as `conduct dry` gives it, from the costs table below.',
  'It counts no atOnce, no order, no hold and no wait for a ruling or for the developer. A change to those moves no work and no finish here, which does not say that nothing gets faster.',
  'A step that is not known is counted as still to do.',
  'A step with no figure adds nothing to a sum, so the sum is short of it.',
  'A difference is the forecast of the steps whose work is no longer counted. One range is not taken from another, end from end.',
]

function figuresOf(program: Program, before: StepState[], after: StepState[], costs: Costs): Figures {
  const baseline = forecast(program, before, costs)
  const projected = forecast(program, after, costs)
  const unsure = (states: StepState[]): string[] => states.filter((s) => s.kind === 'not known').map((s) => s.step)

  // The steps a change took out of the count, each forecast by itself: its work, none left, or no figure.
  const gone = before.filter((s, i) => s.kind !== 'done' && after[i]?.kind === 'done' && program.steps[i]?.kind !== 'you')
  const alone = (states: StepState[]): Extract<Forecast, { empty: false }> | null => {
    const f = forecast({ ...program, steps: program.steps.filter((s) => states.some((x) => x.step === s.id)).map((s) => ({ ...s, needs: [] })) }, states, costs)
    return f.empty ? null : f
  }
  const hasWork = gone.filter((s) => {
    const f = alone([s])
    return f !== null && (f.calls !== null || f.noFigure.length > 0)
  })
  type Pick = (f: Extract<Forecast, { empty: false }>) => { lo: number; hi: number } | null
  const differ = (pick: Pick, of: StepState[]): Difference => {
    const lacks = [baseline, projected].flatMap((f, i) => (f.empty || pick(f) !== null ? [] : [i === 0 ? 'as given' : 'as supposed']))
    if (lacks.length > 0) return { is: 'not known', why: `there is no figure ${lacks.length > 1 ? 'on either side' : lacks[0]}` }
    if (of.length === 0) return { is: 'none' }
    const doubt = of.filter((s) => s.kind === 'not known').map((s) => s.step)
    if (doubt.length > 0) return { is: 'not known', why: `whether ${doubt.join(', ')} had work left is not known` }
    const f = alone(of)
    if (f === null || f.noFigure.length > 0) return { is: 'not known', why: `${f?.noFigure.join(', ') ?? ''} has no figure` }
    const r = pick(f)
    return r === null ? { is: 'not known', why: `${of.map((s) => s.step).join(', ')} has no figure` } : { is: 'less', lo: r.lo, hi: r.hi, steps: of.map((s) => s.step) }
  }
  const windows = (baseline.empty ? [] : baseline.windows).map(({ vendor, steps }) => {
    const pick: Pick = (f) => {
      const v = f.windows.find((x) => x.vendor === vendor)
      return v === undefined ? { lo: 0, hi: 0 } : v.points
    }
    return { vendor, points: differ(pick, hasWork.filter((s) => steps.includes(s.step))) }
  })

  const notKnown = uniq([...unsure(before), ...unsure(after)])
  const total = (f: Forecast): number => (f.empty ? 0 : f.sittings.total)
  const a = baseline.empty ? null : baseline.finish
  const b = projected.empty ? null : projected.finish
  const through = notKnown.filter((id) => a?.chain.includes(id) || b?.chain.includes(id))
  const finish: Figures['difference']['finish'] =
    through.length > 0
      ? { is: 'not known', why: `${through.join(', ')}, in the longest chain, ${through.length === 1 ? 'is' : 'are'} not known, and may be done` }
      : (a === null && b === null) || (a !== null && b !== null && same(a.chain, b.chain) && a.lo === b.lo && a.hi === b.hi)
        ? { is: 'the same chain' }
        : a?.atLeast || b?.atLeast
          ? { is: 'not known', why: 'a step in the longest chain has no figure' }
          : { is: 'not subtracted', why: 'the longest chain is not the same one, so the two ranges are of different work' }

  return {
    assumes: ASSUMES,
    baseline,
    projected,
    countsNotKnown: { baseline: unsure(before), projected: unsure(after) },
    difference: {
      calls: differ((f) => f.calls, hasWork),
      minutes: differ((f) => f.minutes, hasWork),
      windows,
      sittings: notKnown.length > 0 ? { is: 'not known', why: `what ${notKnown.join(', ')} would ask of you is not known` } : { is: 'counted', baseline: total(baseline), projected: total(projected) },
      finish,
    },
    costs,
  }
}

// ---------- the whole ----------

/** The baseline, the same with the changes supposed together, and the difference. */
export function whatIf(program: Program, given: Given, changes: Change[], costs: Costs = COSTS): WhatIf {
  const base = worldOf(program, given)
  const list = sorted(changes, program)
  const next = list.reduce(suppose, base)
  const before = statesOf(base)
  const after = statesOf(next)
  const baseline = sideOf(base, before)
  const projected = sideOf(next, after)

  const pairs = program.steps.map((step, i) => ({ step, was: baseline.steps[i] as StepView, is: projected.steps[i] as StepView, state: after[i] as StepState }))
  const became = pairs.filter((p) => p.is.state === 'ready' && p.was.state !== 'ready')
  const fits = pairs.filter((p) => p.is.place.is === 'would fit')
  const nowFits = fits.filter((p) => p.was.place.is !== 'would fit')
  const met = metBy(next)
  const supposed = list.map((c) => supposedOf(c, base, baseline))
  // Equal on both sides is nothing altered, unless what is not known might hide it. Not equal is altered,
  // unless all that is supposed may be so already.
  const equal = JSON.stringify(baseline) === JSON.stringify(projected)
  const hidden = equal ? supposed.some((x) => x.altered !== false) && pairs.some((p) => p.is.state === 'not known' || p.is.place.is === 'not known') : supposed.every((x) => x.altered !== true)

  return {
    projection: PROJECTION,
    program: program.name,
    base: program.base,
    supposed,
    altersNothing: hidden ? 'not known' : equal,
    baseline,
    projected,
    difference: {
      wouldBecomeReady: became.map((p) => ({ step: p.step.id, before: p.was.state, person: p.step.kind === 'you', place: p.is.place })),
      wouldNowFit: nowFits.map((p) => ({ step: p.step.id, placeBefore: p.was.place.is })),
      wouldStillFit: fits.filter((p) => !nowFits.includes(p)).map((p) => p.step.id),
      wouldNotFit: pairs.flatMap((p) => (p.is.place.is === 'would not fit' ? [{ step: p.step.id, by: p.is.place.by, placeBefore: p.was.place.is }] : [])),
      fitNotKnown: pairs.flatMap((p) => (p.is.state === 'ready' && p.is.place.is === 'not known' ? [{ step: p.step.id, because: p.is.place.because, placeBefore: p.was.place.is }] : [])),
      furtherOn: furtherOn(next, after, projected.steps.map((s) => s.place), pairs.filter((p) => became.includes(p) || nowFits.includes(p)).map((p) => p.step.id)),
      stillWaits: pairs.flatMap((p) => (p.state.kind === 'waits' ? [{ step: p.step.id, met: metOf(p.step, met), left: p.state.blockers.map((b) => leftOf(b, after)) }] : [])),
      queue: queueDifference(base, before, baseline.queue, projected.queue),
    },
    notKnown: pairs.flatMap((p) => (p.state.kind === 'not known' ? [{ step: p.step.id, met: metOf(p.step, met), because: p.state.because }] : [])),
    forecast: figuresOf(program, before, after, costs),
  }
}
