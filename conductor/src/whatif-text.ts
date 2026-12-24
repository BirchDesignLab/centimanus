// The comparison of whatif.ts as text. Pure. It prints no command: what it shows is supposed, so there is
// nothing in it to run.

import { minutesText, rangeText } from './forecast.ts'
import type { Forecast, Ranged } from './forecast.ts'
import type { Difference, Left, Place, Side, StepView, Taker, WhatIf } from './whatif.ts'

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

// What a step that would fit had as given.
function givenPlace(is: Place['is'] | undefined): string {
  if (is === 'would not fit') return 'There was none for it as given'
  if (is === 'takes one') return 'As given it was held, and was no opening'
  return is === 'not known' ? 'As given that was not known' : 'As given it was not ready'
}

const stateText = (v: StepView): string => `${v.state}${placeText(v.place) === '' ? '' : `, ${placeText(v.place)}`}`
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
  const nothing = unsure ? '  nothing that is known; see Not known' : '  nothing'
  const section = (title: string, lines: string[], empty: string | null = '  nothing'): void => {
    if (lines.length === 0 && empty === null) return
    out.push('', title, ...(lines.length === 0 ? [empty as string] : lines))
  }

  out.push(`${w.program}  what if`, w.projection)
  section('Supposed, together', w.supposed.map((x) => `  - ${x.text}`))
  if (w.altersNothing) out.push('', `This alters nothing: every step, place and wait is as it was${unsure ? ', as far as is known' : ''}.`)

  const a = wide(w.baseline.steps.map((v) => v.step))
  const b = wide(w.baseline.steps.map(stateText))
  section('Steps, as given and then as supposed', w.baseline.steps.map((v, i) => {
    const after = w.projected.steps[i] as StepView
    return stateText(v) === stateText(after) ? `  ${pad(v.step, a)}  ${stateText(v)}` : `  ${pad(v.step, a)}  ${pad(stateText(v), b)}  ->  ${stateText(after)}`
  }))

  section('Would become ready', d.wouldBecomeReady.map((x) => {
    const room = x.person ? 'it is yours to do' : x.place.is === 'takes one' ? `it is no opening: ${takerText(x.place.by)} has it` : placeText(x.place)
    return `  ${x.step}  (${x.before} before); ${room}`
  }), nothing)

  const room = [`  as given: ${placesText(w.baseline)}`, `  supposed: ${placesText(w.projected)}`]
  if (w.baseline.order.join(' ') !== w.projected.order.join(' ')) room.push(`  order followed, as given: ${w.baseline.order.join(', ')}`, `  order followed, supposed: ${w.projected.order.join(', ')}`)
  for (const id of d.wouldNowFit) room.push(`  ${id}: a place would be free. ${givenPlace(w.baseline.steps.find((v) => v.step === id)?.place.is)}`)
  for (const id of d.wouldStillFit) room.push(`  ${id}: a place would be free, as before`)
  for (const x of d.wouldNotFit) room.push(`  ${x.step}: crowded out by ${x.by.map(takerText).join(', ')}${x.fitBefore ? '. There was a place for it before' : ''}`)
  for (const x of d.fitNotKnown) room.push(`  ${x.step}: whether there is a place is not known. ${x.because.join('; ')}`)
  section('Places', room)

  const further: string[] = []
  d.furtherOn.layers.forEach((l, i) => {
    const people = l.assumes.filter((x) => x.person).map((x) => x.step)
    const work = l.assumes.filter((x) => !x.person).map((x) => x.step)
    const parts = [work.length > 0 ? `${work.join(', ')} ${work.length === 1 ? 'were' : 'were all'} merged` : '', people.length > 0 ? `you had done ${people.join(', ')}` : ''].filter((x) => x !== '')
    const then = l.wouldBecomeReady.map((x) => (x.person ? `${x.step} (yours)` : x.step))
    further.push(`  ${i + 1}. if ${i === 0 ? '' : 'all that, and '}${parts.join(' and ')}: ${then.length === 0 ? 'nothing more' : then.join(', ')}`)
  })
  for (const x of d.furtherOn.thenStillWaits) further.push(`  ${x.step} would still wait, though ${x.met.join(' and ')} would hold. Left: ${x.left.length > 0 ? x.left.map(leftText).join('; ') : `not known: ${x.notKnown.join('; ')}`}`)
  section('Further on, each line assuming the ones before it', further, '  nothing: nothing opened')

  section('Still waits', d.stillWaits.flatMap((x) => {
    const lines = x.left.map((l) => `      ${leftText(l)}`)
    return [`  ${x.step}${x.met.length === 0 ? ' waits for' : `: ${x.met.join(' and ')} would hold, and that alone does not free it. Left`}`, ...lines]
  }))

  section('Waiting on you', [
    ...d.queue.appears.map((q) => `  new: ${q.text}`),
    ...d.queue.goes.map((q) => `  gone: ${q.text}`),
    ...d.queue.stays.map((q) => `  as before: ${q.item.text}${q.stepsBefore === undefined ? '' : ` (before: for ${q.stepsBefore.join(', ')})`}`),
  ], nothing)

  section('Not known, so neither opened nor closed', w.notKnown.map((x) => `  ${x.step}${x.met.length === 0 ? '' : ` (${x.met.join(' and ')} would hold)`}: ${x.because.join('; ')}`), null)

  out.push('', ...figures(w), '', w.projection)
  return `${out.join('\n')}\n`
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
  for (const v of ['claude', 'codex'] as const) cost(`${v} window points a call`, `${c.windowPerCall[v].median}, and one call has moved it ${c.windowPerCall[v].high}`, c.windowPerCall[v].source)
  cost('wait for a merge', `${c.mergeWaitMinutes.median} minute${s(c.mergeWaitMinutes.median)}`, c.mergeWaitMinutes.source)
  if (c.session === null) out.push('  a session step: no figure')
  else {
    cost('calls a session step', rangeText(c.session.calls), c.session.calls.source)
    cost('minutes a session step', rangeText(c.session.minutes), c.session.minutes.source)
  }
  return out
}
