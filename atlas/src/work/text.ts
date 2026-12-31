// The work view as text: a line for each of the things the view keeps apart, and then the answer.

import { stateText } from './view.ts'
import type { Reason, StepView, View } from './view.ts'

const when = (at: number): string => new Date(at).toISOString().replace(/\.\d+Z$/, 'Z')
const records = (ids: number[] | undefined): string => (ids === undefined || ids.length === 0 ? '' : `record${ids.length === 1 ? '' : 's'} ${ids.join(', ')}`)
const reason = (r: Reason): string => `${r.source}: ${r.text}${r.records === undefined ? '' : ` (${records(r.records)})`}`

function age(ms: number): string {
  if (ms < 0) return 'after this reading, by the clock'
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 120) return `${minutes} min ago`
  return minutes < 2880 ? `${Math.floor(minutes / 60)} h ago` : `${Math.floor(minutes / 1440)} days ago`
}

function revisionText(s: StepView): string {
  if (!s.revision.known) return `not known: ${s.revision.why}`
  const r = s.revision.value
  return `${r.id}, the head of pull request #${r.pull} (${r.state.toLowerCase()})${r.state === 'MERGED' ? '; the commit its merge made is another, and is not read' : ''}`
}

const words = (s: string): string => (s === '' ? '' : `: "${s.replace(/\s+/g, ' ')}"`)

function ownerText(s: StepView): string[] {
  if (!s.ownership.known) return [`not known: ${s.ownership.why}`]
  const o = s.ownership.value
  const out = [
    ...o.holders.map((h) => `${h.who}, by their own word (request ${h.request})${words(h.words)}`),
    ...o.offers.map((f) => `offered to ${f.to}, not accepted (request ${f.request})${words(f.words)}`),
  ]
  if (out.length === 0) out.push(o.trouble.length === 0 ? 'nobody says they hold it' : 'nobody can be named: what was said does not add up')
  else if (s.eligibility.kind === 'done') out.push('the step is done and this was never released; it blocks nothing')
  // Elsewhere these are among the reasons.
  if (s.eligibility.kind === 'done') out.push(...o.trouble.map((t) => `${t.text} (${records(t.records)})`))
  if (o.released.length > 0) out.push(`given back: request ${o.released.join(', ')}`)
  if (o.voided.length > 0) out.push(`void: ${records(o.voided)}`)
  return [...out, ...o.notes]
}

function evidenceText(s: StepView): string[] {
  const { pulls, runs } = s.evidence
  const out: string[] = []
  if (!pulls.known) out.push(`not known: ${pulls.why}`)
  else if (pulls.value.length === 0) out.push('no pull request')
  else for (const p of pulls.value) out.push(`pull request #${p.number} ${p.state.toLowerCase()} into ${p.base}${p.branch === s.branch ? '' : ` from branch ${p.branch}`}: ${p.url}`)
  if (!runs.known) out.push(`engine runs not known: ${runs.why}`)
  else if (runs.value.length === 0) out.push(`${out.pop() ?? ''}; no engine run`)
  else for (const r of runs.value) out.push(`engine run ${r.run} ${r.is}${r.how === null ? '' : ` (${r.how})`}${r.cameTo === null ? '' : `, reported ${r.cameTo}`}${r.why === undefined ? '' : `: ${r.why}`}`)
  return out
}

const lines = (label: string, texts: string[]): string[] => texts.map((t, i) => `    ${(i === 0 ? label : '').padEnd(9)} ${t}`)

function stepText(s: StepView, at: number): string[] {
  const said = s.freshness.statements.map((t) => `${t.says} by ${t.who} recorded ${when(t.recorded)}, ${age(at - t.recorded)}${t.old ? ', old' : ''}; ${t.about} (${records(t.records)})`)
  // The conductor's reason is on the line above it already when the step is not ready.
  const why = (r: Reason): string => (r.source === 'conductor' && s.eligibility.kind !== 'ready' ? `conductor: it is ${s.eligibility.kind === 'waits' ? 'waiting' : s.eligibility.kind}` : reason(r))
  // A step of the developer's own has no branch, no pull request and no run to tell of.
  const work = s.branch === null ? [] : [...lines('revision', [revisionText(s)]), ...lines('evidence', evidenceText(s)), ...lines('process', [s.process.text])]
  return [
    '',
    `${s.step}  ${s.dispatch.answer}  (${s.change.change})`,
    ...lines('eligible', [stateText(s.eligibility)]),
    ...work,
    ...lines('owner', ownerText(s)),
    ...lines('said', said),
    ...(s.dispatch.answer === 'clear' ? lines('start', [s.dispatch.command]) : lines('withheld', s.dispatch.reasons.map(why))),
  ]
}

const oneLine = (s: string): string => s.replace(/\s+/g, ' ')

// As `conduct status` has it. "nothing" is said only when all that the queue leans on is known.
function waitingText({ items, unsure }: View['waiting']): string[] {
  const out = items.flatMap((i) => [`  - ${oneLine(i.text)}`, ...i.commands.map((c) => `      ${c}`)])
  if (unsure.length > 0) out.push('  more may wait, since not all is known:', ...unsure.map((r) => `      ${oneLine(reason(r))}`))
  return ['', 'Waiting on you', ...(out.length === 0 ? ['  nothing'] : out)]
}

export function workText(view: View): string {
  const clear = view.steps.filter((s) => s.dispatch.answer === 'clear').length
  const out = [`${view.program}  project ${view.project}  at ${when(view.at)}`]
  for (const s of view.sources) out.push(`  ${s.source.padEnd(13)} read ${when(s.at)}${s.cut ? '  cut at its limit' : ''}${s.known ? '' : `  not known: ${s.why ?? ''}`}`)
  for (const p of view.problems) out.push(`  ${reason(p)}`)
  out.push(`${clear} of ${view.steps.length} clear to start${clear > view.room ? `, each by itself: the program has room for ${view.room} now` : ''}`)
  return `${[...out, ...view.steps.flatMap((s) => stepText(s, view.at)), ...waitingText(view.waiting)].join('\n')}\n`
}
