// The comparison of whatif.ts as text. Pure. It prints no command: what it shows is supposed, so there is
// nothing in it to run.

import { minutesText, rangeText } from './forecast.ts'
import type { Forecast, Ranged } from './forecast.ts'
import { flat } from './given.ts'
import type { Difference, Layer, Left, Place, Side, StepView, Taker, Then, WhatIf } from './whatif.ts'

const pad = (s: string, n: number): string => s + ' '.repeat(Math.max(0, n - s.length))
const wide = (xs: string[]): number => Math.max(0, ...xs.map((x) => x.length))
const s = (n: number): string => (n === 1 ? '' : 's')

function takerText(t: Taker): string {
  if (t.how === 'is held') return `${t.step} (held by ${(t.who ?? []).join(' and ')})`
  if (t.how === 'runs') return `${t.step} (it runs${t.who === undefined ? '' : `, and is held by ${t.who.join(' and ')}`})`
  if (t.how === 'is held, or done') return `${t.step} (held by ${(t.who ?? []).join(' and ')}, or done)`
  return `${t.step} (${t.how === 'is ahead in the order' ? 'ahead of it in the order' : t.how})`
}

function placeText(p: Place): string {
  switch (p.is) {
    case 'takes one':
      return p.by.who === undefined ? 'has a place' : `has a place, held by ${p.by.who.join(' and ')}`
    case 'may take one':
      return 'may have a place'
    case 'would fit':
      return 'a place would be free'
    case 'would not fit':
      return 'no place'
    case 'not known':
      return 'whether there is a place is not known'
    case 'asks for none':
      return ''
  }
}

// The place a step had before.
function givenPlace(is: Place['is']): string {
  switch (is) {
    case 'would fit':
      return 'There was a place for it before'
    case 'would not fit':
      return 'There was none for it as given'
    case 'takes one':
      return 'As given it was held, and was no opening'
    case 'asks for none':
      return 'As given it was not ready'
    case 'may take one':
    case 'not known':
      return 'As given that was not known'
  }
}

const heldText = (x: Then): string => (x.heldBy.known && x.heldBy.value.length > 0 ? `held by ${x.heldBy.value.join(' and ')}` : '')
// What there is for a step that would become ready.
const openingText = (x: Then & { place: Place }): string => (x.person ? 'yours to do' : x.place.is === 'takes one' ? `${heldText(x) || 'it runs'}: no opening` : placeText(x.place))

// A step that may be ready says no more than that it is not known.
function stateText(v: StepView): string {
  const place = v.state === 'not known' && v.place.is === 'not known' ? '' : placeText(v.place)
  return `${v.state}${place === '' ? '' : `, ${place}`}`
}
const leftText = (l: Left): string => `${l.need}${l.person ? ' (a person)' : ''}: ${l.text}`
const placesText = (x: Side): string => `${x.atOnce} at once; ${x.taken.length === 0 ? 'none taken' : `taken by ${x.taken.map(takerText).join(', ')}`}${x.mayBeTaken.length === 0 ? '' : `; not known of ${x.mayBeTaken.map(takerText).join(', ')}`}`

function differenceText(d: Difference, unit: (n: number) => string): string {
  if (d.is === 'none') return 'no difference: the same work is counted'
  if (d.is === 'not known') return `difference not known: ${d.why}`
  return `${rangeText(d, unit)} less: the work of ${d.steps.join(', ')} is no longer counted`
}

export function whatIfText(w: WhatIf): string {
  const out: string[] = []
  const d = w.difference
  const unsure = w.notKnown.length > 0 || d.fitNotKnown.length > 0
  // Only a step that is not known can hide one. A place that is not known hides none of these.
  const nothing = w.notKnown.length > 0 ? '  nothing that is known; see Not known' : '  nothing'
  const section = (title: string, lines: string[], empty: string | null = '  nothing'): void => {
    if (lines.length === 0 && empty === null) return
    out.push('', title, ...(lines.length === 0 ? [empty as string] : lines))
  }

  out.push(`${w.program}  what if`, w.projection)
  section('Supposed, together', w.supposed.map((x) => `  - ${x.text}`))
  if (w.altersNothing === true) out.push('', `This alters nothing: every step, place and wait is as it was${unsure ? ', as far as is known' : ''}.`)
  if (w.altersNothing === 'not known') out.push('', 'Whether this alters anything is not known.')

  const a = wide(w.baseline.steps.map((v) => v.step))
  const b = wide(w.baseline.steps.map(stateText))
  section('Steps, as given and then as supposed', w.baseline.steps.map((v, i) => {
    const after = w.projected.steps[i] as StepView
    return stateText(v) === stateText(after) ? `  ${pad(v.step, a)}  ${stateText(v)}` : `  ${pad(v.step, a)}  ${pad(stateText(v), b)}  ->  ${stateText(after)}`
  }))

  section('Would become ready', d.wouldBecomeReady.map((x) => {
    const room = x.person ? 'it would be yours to do' : x.place.is === 'takes one' ? `it is no opening: ${takerText(x.place.by)} has it` : placeText(x.place)
    return `  ${x.step}  (${x.before} before); ${room}`
  }), nothing)

  const room = [`  as given: ${placesText(w.baseline)}`, `  supposed: ${placesText(w.projected)}`]
  if (w.baseline.order.join(' ') !== w.projected.order.join(' ')) room.push(`  order followed, as given: ${w.baseline.order.join(', ')}`, `  order followed, supposed: ${w.projected.order.join(', ')}`)
  for (const x of d.wouldNowFit) room.push(`  ${x.step}: a place would be free. ${givenPlace(x.placeBefore)}`)
  for (const id of d.wouldStillFit) room.push(`  ${id}: a place would be free, as before`)
  for (const x of d.wouldNotFit) room.push(`  ${x.step}: crowded out by ${x.by.map(takerText).join(', ')}${x.placeBefore === 'would fit' ? '. There was a place for it before' : unknownPlace(x.placeBefore) ? '. As given that was not known' : ''}`)
  for (const x of d.fitNotKnown) room.push(`  ${x.step}: whether there is a place is not known. ${x.because.join('; ')}`)
  section('Places', room)

  const further: string[] = []
  d.furtherOn.layers.forEach((l, i) => {
    const people = l.assumes.filter((x) => x.person).map((x) => x.step)
    const work = l.assumes.filter((x) => !x.person).map((x) => (heldText(x) === '' ? x.step : `${x.step} (${heldText(x)})`))
    const parts = [work.length > 0 ? `${work.join(', ')} ${work.length === 1 ? 'were' : 'were all'} merged` : '', people.length > 0 ? `you had done ${people.join(', ')}` : ''].filter((x) => x !== '')
    further.push(`  ${i + 1}. if ${i === 0 ? '' : 'all that, and '}${parts.join(' and ')}: ${layerText(l)}`)
  })
  for (const x of d.furtherOn.thenStillWaits) further.push(`  ${x.step} would still wait, though ${x.met.join(' and ')} would hold. Left: ${x.left.length > 0 ? x.left.map(leftText).join('; ') : `not known: ${x.notKnown.join('; ')}`}`)
  section('Further on, each line assuming the ones before it', further, d.wouldBecomeReady.length === 0 ? '  nothing: nothing opened' : '  nothing: what became ready has no place')

  section('Still waits', d.stillWaits.flatMap((x) => {
    const lines = x.left.map((l) => `      ${leftText(l)}`)
    return [`  ${x.step}${x.met.length === 0 ? ' waits for' : `: ${x.met.join(' and ')} would hold, and that alone does not free it. Left`}`, ...lines]
  }))

  section('Would wait on you', [
    ...d.queue.appears.map((q) => (q.before === 'not known' ? `  would be there, and whether it is already is not known: ${q.item.text}` : `  would be new: ${q.item.text}`)),
    ...d.queue.goes.map((q) => `  would be gone: ${q.text}`),
    ...d.queue.stays.map((q) => `  as before: ${q.item.text}${q.stepsBefore === undefined ? '' : ` (as given for ${q.stepsBefore.join(', ')}${q.stepsNotKnownBefore === undefined ? '' : `; for ${q.stepsNotKnownBefore.join(', ')} that was not known`})`}`),
  ], nothing)

  section('Not known, so neither opened nor closed', w.notKnown.map((x) => `  ${x.step}${x.met.length === 0 ? '' : ` (${x.met.join(' and ')} would hold)`}: ${x.because.join('; ')}`), null)

  out.push('', ...figures(w), '', w.projection)
  // One line stays one line, whatever a question or a reason in the files has in it.
  return `${out.map(flat).join('\n')}\n`
}

const unknownPlace = (is: Place['is']): boolean => is === 'not known' || is === 'may take one'

// What one layer would move: who would become ready, and who would get a place, lose it, or still have none.
function layerText(l: Layer): string {
  const ready = new Set(l.wouldBecomeReady.map((x) => x.step))
  const parts = l.wouldBecomeReady.map((x) => `${x.step} would become ready (${openingText(x)})`)
  for (const id of l.wouldNowFit) if (!ready.has(id)) parts.push(`${id} would have a place`)
  for (const x of l.fitNotKnown) if (!ready.has(x.step) && x.placeBefore !== 'not known') parts.push(`whether ${x.step} would have a place is not known`)
  const without = l.wouldNotFit.filter((x) => !ready.has(x.step))
  for (const x of without) if (x.placeBefore !== 'would not fit') parts.push(`${x.step} would have no place${x.placeBefore === 'would fit' ? ' any more' : ''}`)
  if (!l.moves) {
    // Whether one of these gets its place here is not known, so it may be more.
    const open = l.fitNotKnown.filter((x) => !ready.has(x.step) && x.placeBefore === 'not known').map((x) => x.step)
    parts.push(open.length > 0 ? `nothing more that is known; whether ${open.join(', ')} ${open.length === 1 ? 'has' : 'have'} a place is not known` : 'nothing more')
  }
  const still = without.filter((x) => x.placeBefore === 'would not fit').map((x) => x.step)
  if (still.length > 0) parts.push(`still no place for ${still.join(', ')}`)
  return parts.join('; ')
}

function figures(w: WhatIf): string[] {
  const f = w.forecast
  const plain = (n: number): string => String(n)
  type Live = Extract<Forecast, { empty: false }>
  const side = (x: Forecast, pick: (l: Live) => Ranged | null, unit: (n: number) => string): string => {
    if (x.empty) return 'nothing is left'
    const r = pick(x)
    return r === null ? 'no figure' : rangeText(r, unit)
  }
  const row = (name: string, pick: (l: Live) => Ranged | null, d: Difference, unit: (n: number) => string): string[] => [`  ${name}`, `      as given ${side(f.baseline, pick, unit)}; supposed ${side(f.projected, pick, unit)}`, `      ${differenceText(d, unit)}`]
  const out = ['Forecast, rough', ...row('calls', (l) => l.calls, f.difference.calls, plain), ...row('minutes', (l) => l.minutes, f.difference.minutes, minutesText)]
  for (const v of f.difference.windows) out.push(...row(`${v.vendor === 'not said' ? 'window points, no vendor named' : `${v.vendor} window points`}`, (l) => l.windows.find((x) => x.vendor === v.vendor)?.points ?? (l.windows.some((x) => x.vendor === v.vendor) ? null : { lo: 0, hi: 0, source: '' }), v.points, plain))

  const total = (x: Forecast): string => (x.empty ? '0' : String(x.sittings.total))
  const sit = f.difference.sittings
  const fewer = sit.is === 'counted' ? sit.baseline - sit.projected : 0
  out.push('  sittings for you', `      as given ${total(f.baseline)}; supposed ${total(f.projected)}`, `      ${sit.is === 'not known' ? `difference not known: ${sit.why}` : fewer === 0 ? 'no difference' : `${Math.abs(fewer)} ${fewer > 0 ? 'fewer' : 'more'}`}`)

  const finish = (x: Forecast): string => (x.empty ? 'nothing is left' : x.finish === null ? 'no figure' : `${rangeText(x.finish, minutesText)}${x.finish.atLeast ? ' at least' : ''}, through ${x.finish.chain.join(' -> ')}`)
  const fin = f.difference.finish
  out.push('  earliest finish', `      as given ${finish(f.baseline)}`, `      supposed ${finish(f.projected)}`, `      ${fin.is === 'the same chain' ? 'no difference: the same chain' : fin.is === 'not known' ? `difference not known: ${fin.why}` : `not subtracted: ${fin.why}`}`)

  const lacking = (x: Forecast): string => (x.empty || x.noFigure.length === 0 ? 'none' : x.noFigure.join(', '))
  if (lacking(f.baseline) !== 'none' || lacking(f.projected) !== 'none') out.push(`  no figure for: as given ${lacking(f.baseline)}; supposed ${lacking(f.projected)}`)
  const unsure = f.countsNotKnown
  if (unsure.baseline.length + unsure.projected.length > 0) out.push(`  counted as still to do, and not known: as given ${unsure.baseline.join(', ') || 'none'}; supposed ${unsure.projected.join(', ') || 'none'}`)

  const c = f.costs
  out.push('', 'What the forecast assumes', ...f.assumes.map((x) => `  - ${x}`))
  out.push('', 'Costs')
  const cost = (name: string, text: string, source: string): void => void out.push(`  ${name}: ${text}`, `      source: ${source}`)
  cost('calls a task', rangeText(c.callsPerTask), c.callsPerTask.source)
  cost('minutes a task', rangeText(c.minutesPerTask), c.minutesPerTask.source)
  cost("calls of a branch's review", rangeText(c.reviewCalls), c.reviewCalls.source)
  for (const v of ['claude', 'codex'] as const) cost(`${v} window points a call`, `${c.windowPerCall[v].median}, and one call has moved it ${c.windowPerCall[v].high}`, c.windowPerCall[v].source)
  cost('wait for a merge', `${c.mergeWaitMinutes.median} minute${s(c.mergeWaitMinutes.median)}`, c.mergeWaitMinutes.source)
  if (c.session === null) out.push('  a session step: no figure')
  else {
    cost('calls a session step', rangeText(c.session.calls), c.session.calls.source)
    cost('minutes a session step', rangeText(c.session.minutes), c.session.minutes.source)
  }
  return out
}
