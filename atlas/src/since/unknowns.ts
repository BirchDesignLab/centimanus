// What is not known now, what was read in part, and what was known before and is not now. Pure.

import { quoted } from '../evidence/words.ts'
import { keyOf } from '../ids.ts'
import type { StepView } from '../work/view.ts'
import { because, clashText, entry, idText, nameOf, projectOf, runName, short, sorted, standsText, told, unread, when } from './facts.ts'
import type { Entry, Index, RunFact, Scope } from './facts.ts'
import type { Observation } from './observation.ts'

const lost = (was: boolean | undefined): string => (was === true ? 'known before, not now' : 'not known')
const again = 'It was not known before, so what of it is new cannot be told'

// ---------- the work ----------

function stepUnknowns(s: StepView, was: StepView | undefined, sources: Map<string, { known: boolean }>): Entry[] {
  const out: Entry[] = []
  const change = nameOf(s)
  const name = idText(change)
  const refs = [keyOf(s.change)]
  const { pulls, runs } = s.evidence
  // A source that was not read at all is said once, and not of every step.
  if (sources.get('pull requests')?.known === true) {
    if (!pulls.known) out.push(entry(lost(was?.evidence.pulls.known), change, `${name}: its pull requests are not known: ${told(pulls.why)}`, { refs }))
    else if (was !== undefined && !was.evidence.pulls.known) out.push(entry('known again', change, `${name}: its pull requests are known now. ${again}`, { refs }))
    // With no pull request there is no head to know: that is a state, and nothing that was not read.
    if (pulls.known && pulls.value.length > 0 && !s.revision.known) out.push(entry(lost(was?.revision.known), change, `${name}: its head is not known: ${told(s.revision.why)}`, { refs, urls: pulls.value.map((p) => p.url) }))
  }
  if (!runs.known || s.process.seen === 'not known') out.push(entry(lost(was === undefined ? undefined : was.evidence.runs.known && was.process.seen !== 'not known'), change, `${name}: whether anything runs for it is not known: ${told(s.process.text)}`, { refs }))
  else if (was?.process.seen === 'not known') out.push(entry('known again', change, `${name}: what runs for it is known now. ${again}`, { refs }))
  if (out.length === 0 && s.eligibility.kind === 'not known' && [...sources.values()].every((x) => x.known)) out.push(entry(lost(was === undefined ? undefined : was.eligibility.kind !== 'not known'), change, `${name}: ${standsText(s.eligibility)}`, { refs }))
  for (const why of unread(s)) out.push(entry(lost(was === undefined || was.dispatch.answer === 'withheld' ? undefined : true), change, `${name}: something that bears on a start of it was not read: ${told(why)}`, { refs }))
  return out
}

function workUnknowns(b: Observation, a: Observation, bi: Index, ai: Index): Entry[] {
  if (!a.work.known) return [entry(lost(b.work.known), null, `the work was not read: ${told(a.work.why)}. Who holds a step, what may start and what waits on a decision are not known`)]
  const view = a.work.value
  const out: Entry[] = []
  if (!b.work.known) out.push(entry('known again', null, `the work is known now, and was not read before: ${told(b.work.why)}. What of it is new, and whether both observations are of one program, cannot be told`))
  const before = b.work.known ? b.work.value : undefined
  if (before !== undefined && before.at === view.at) out.push(entry('not read again', null, `the work was not read again: both observations hold the reading of ${when(view.at)}`))
  const sources = new Map(view.sources.map((s) => [s.source as string, s]))
  for (const s of view.sources) {
    const was = before?.sources.find((x) => x.source === s.source)
    // Of the engine's runs the view names one step, and here every step is named.
    if (!s.known && s.source !== 'engine runs') out.push(entry(lost(was?.known), null, `the ${s.source} were not read: ${because(s.why)}`))
    else if (s.known && was?.known === false && s.source !== 'engine runs') out.push(entry('known again', null, `the ${s.source} are known now, and were not read before: ${because(was.why)}. What of them is new cannot be told`))
    if (s.cut) out.push(entry('read in part', null, `the list of ${s.source} is cut at its limit`))
  }
  for (const s of view.steps) out.push(...stepUnknowns(s, before?.steps.find((x) => x.step === s.step), sources))
  for (const s of view.steps) {
    const head = ai.heads.get(nameOf(s))
    // When the readings of its pull request differ, that is said of the pull request.
    if (head?.known === false && head.clash !== null) out.push(entry(lost(bi.heads.get(nameOf(s))?.known), nameOf(s), `${idText(nameOf(s))}: its head is not known: ${head.why}`, { refs: [keyOf(s.change)], urls: s.evidence.pulls.known ? s.evidence.pulls.value.map((p) => p.url) : [] }))
  }
  return out
}

// ---------- the pull requests ----------

function pullUnknowns(a: Observation, ai: Index): Entry[] {
  const out: Entry[] = []
  const project = projectOf(a) ?? ''
  const refs = (changes: string[]): string[] => changes.map((change) => keyOf({ kind: 'change', project, change }))
  for (const [url, { value: p }] of ai.pulls) {
    const from = { refs: refs(p.changes), urls: [url] }
    for (const clash of p.clash) out.push(entry('not known', p.changes[0] ?? null, `pull request #${p.number}: ${clashText(clash)}`, from))
    if (p.head !== null) for (const o of p.older) out.push(entry('older reading', p.changes[0] ?? null, `pull request #${p.number}: a reading of ${when(o.read)} has its head as ${short(o.head)}, and the later one of ${when(p.headRead)} as ${short(p.head)}, which is taken for its head`, from))
  }
  const open = [...ai.pulls.values()].map((f) => f.value).filter((p) => p.state === 'open')
  if (open.length > 0) out.push(entry('no source', null, `no reviews are read, so who reviews ${sorted(open.map((p) => `#${p.number}`)).join(', ')}, and whether anybody approved it at any commit, is not known`, { refs: refs(open.flatMap((p) => p.changes)), urls: open.map((p) => p.url) }))
  return out
}

// ---------- the runs ----------

const of = (s: Scope): string => `${idText(s.change)} at ${short(s.revision)}`

function scopeUnknowns(was: Scope | undefined, now: Scope): Entry[] {
  const out: Entry[] = []
  const say = (kind: string, text: string): unknown => out.push(entry(kind, now.change, text, { refs: [now.key] }))
  if (was !== undefined && now.read <= was.read) say(now.read < was.read ? 'older reading' : 'not read again', `the runs of ${of(now)} were not read again: the later observation holds ${now.recorded ? 'a recording begun' : 'the reading of'} ${when(now.read)}${now.read < was.read ? `, and the earlier one had a reading of ${when(was.read)}` : ''}`)
  if (!now.runs.known) say(lost(was?.runs.known), `the runs of ${of(now)} were not read: ${because(now.runs.why)}`)
  else {
    if (was !== undefined && !was.runs.known) say('known again', `the runs of ${of(now)} are known now. ${again}`)
    if (!now.runs.whole) say('read in part', `not every run of ${of(now)} was read: ${because(now.runs.why)}`)
  }
  if (!now.pulls.known) say(lost(was?.pulls.known), `the pull requests of ${of(now)} were not read: ${told(now.pulls.why)}`)
  else {
    if (was !== undefined && !was.pulls.known) say('known again', `the pull requests of ${of(now)} are known now. ${again}`)
    for (const p of now.pulls.value) if (p.mergedAs !== null && !p.mergedAs.known) out.push(entry('not known', now.change, `which commit the merge of pull request #${p.number} made is not known: ${told(p.mergedAs.why)}`, { refs: [now.key], urls: [p.url] }))
  }
  return out
}

function runUnknowns(b: Index, a: Index): Entry[] {
  const out: Entry[] = []
  // The source gives one reason for many runs, so they are said together.
  const worked = new Map<string, RunFact[]>()
  for (const [key, f] of a.runs) {
    const r = f.value
    const was = b.runs.get(key)
    const say = (kind: string, text: string): unknown => out.push(entry(kind, r.ref.change, text, { refs: [key], urls: [r.url] }))
    if (f.whole === null) {
      if (f.jobs.size === 0) say(was !== undefined && was.jobs.size > 0 ? 'known before, not now' : 'not known', `the jobs of ${runName(r)} were not read: ${because(f.short)}`)
      else say('read in part', `not every job of ${runName(r)} was read: ${because(f.short)}`)
    } else if (was !== undefined && was.jobs.size === 0 && f.jobs.size > 0) say('known again', `the jobs of ${runName(r)} are known now. ${again}`)
    const newest = r.newestAttempt
    if (!newest.known) say(lost(was?.value.newestAttempt.known), `whether ${runName(r)} has a newer attempt is not known: ${told(newest.why)}`)
    else if (![...a.runs.values()].some((x) => x.value.run === r.run && x.value.ref.change === r.ref.change && x.value.attempt >= newest.value)) say('read in part', `run ${idText(r.run)} has an attempt ${newest.value}, and nothing of it was read`)
    if (!r.checkedOut.known) {
      const id = JSON.stringify([r.ref.change, lost(was?.value.checkedOut.known), r.checkedOut.why])
      worked.set(id, [...(worked.get(id) ?? []), f])
    }
    const jobs = sorted([...f.jobs.values()].filter((j) => j.value.ran === 'not known').map((j) => quoted(j.value.name)))
    if (jobs.length > 0) say('not known', `whether these jobs ran in ${runName(r)}, or in an attempt before it, is not known: ${jobs.join(', ')}`)
  }
  for (const [id, runs] of worked) {
    const [change, kind, why] = JSON.parse(id) as [string, string, string]
    out.push(entry(kind, change, `which commit the jobs of ${sorted(runs.map((f) => runName(f.value))).join(', ')} worked on is not known: ${told(why)}`, { refs: runs.map((f) => f.key), urls: runs.map((f) => f.value.url) }))
  }
  return out
}

export function unknownsOf(b: Observation, a: Observation, bi: Index, ai: Index): Entry[] {
  const out = [...workUnknowns(b, a, bi, ai), ...pullUnknowns(a, ai), ...runUnknowns(bi, ai)]
  for (const [id, now] of ai.scopes) out.push(...scopeUnknowns(bi.scopes.get(id), now))
  for (const [id, was] of bi.scopes) if (!ai.scopes.has(id)) out.push(entry(was.runs.known ? 'known before, not now' : 'not known', was.change, `the runs of ${of(was)} are not in the later observation: nobody read them again`, { refs: [was.key] }))
  for (const [which, o] of [['earlier', b], ['later', a]] as const) {
    for (const e of o.evidence) {
      const { change } = e.asked
      const what = `${idText(change)} at ${short(e.asked.revision)}`
      const key = keyOf({ kind: 'change', project: e.asked.project, change, revision: e.asked.revision })
      if (e.recorded) out.push(entry('from a recording', change, `the ${which} observation has the runs of ${what} from a recording begun ${when(e.at)}, and not from the source. No answer in it is older, and how much later they are is not said`, { refs: [key] }))
      if (o === a) for (const x of e.elsewhere) out.push(entry('of another commit', change, `run ${idText(x.run)} attempt ${x.attempt} was asked for and is filed under ${short(x.filedUnder)}: it says nothing about ${what}`, { refs: [key], urls: [x.url] }))
    }
  }
  return out
}
