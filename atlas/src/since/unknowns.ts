// What is not known now, what was read in part, and what was known before and is not now. Pure.

import { keyOf } from '../ids.ts'
import type { StepView } from '../work/view.ts'
import { quoted } from '../evidence/words.ts'
import { entry, nameOf, runName, sorted, when } from './facts.ts'
import type { Entry, Index, RunFact, Scope } from './facts.ts'
import type { Observation } from './observation.ts'

const lost = (was: boolean | undefined): string => (was === true ? 'known before, not now' : 'not known')
const again = 'It was not known before, so what of it is new cannot be told'

// ---------- the work ----------

function stepUnknowns(s: StepView, was: StepView | undefined, sources: Map<string, { known: boolean }>): Entry[] {
  const out: Entry[] = []
  const name = nameOf(s)
  const refs = [keyOf(s.change)]
  const { pulls, runs } = s.evidence
  // A source that was not read at all is said once, and not of every step.
  if (sources.get('pull requests')?.known === true) {
    if (!pulls.known) out.push(entry(lost(was?.evidence.pulls.known), name, `${name}: its pull requests are not known: ${pulls.why}`, { refs }))
    else if (was !== undefined && !was.evidence.pulls.known) out.push(entry('known again', name, `${name}: its pull requests are known now. ${again}`, { refs }))
    // With no pull request there is no head to know: that is a state, and nothing that was not read.
    if (pulls.known && pulls.value.length > 0 && !s.revision.known) out.push(entry(lost(was?.revision.known), name, `${name}: its head is not known: ${s.revision.why}`, { refs, urls: pulls.value.map((p) => p.url) }))
  }
  if (!runs.known || s.process.seen === 'not known') out.push(entry(lost(was === undefined ? undefined : was.evidence.runs.known && was.process.seen !== 'not known'), name, `${name}: whether anything runs for it is not known: ${s.process.text}`, { refs }))
  else if (was?.process.seen === 'not known') out.push(entry('known again', name, `${name}: what runs for it is known now. ${again}`, { refs }))
  if (out.length === 0 && s.eligibility.kind === 'not known' && [...sources.values()].every((x) => x.known)) out.push(entry(lost(was === undefined ? undefined : was.eligibility.kind !== 'not known'), name, `${name}: where it stands is ${s.eligibility.reason}`, { refs }))
  return out
}

function workUnknowns(b: Observation, a: Observation): Entry[] {
  if (!a.work.known) return [entry(lost(b.work.known), null, `the work was not read: ${a.work.why}. Who holds a step, what may start and what waits on a decision are not known`)]
  const view = a.work.value
  const out: Entry[] = []
  if (!b.work.known) out.push(entry('known again', null, `the work is known now, and was not read before: ${b.work.why}. What of it is new, and whether both observations are of one program, cannot be told`))
  const before = b.work.known ? b.work.value : undefined
  if (before !== undefined && before.at === view.at) out.push(entry('not read again', null, `the work was not read again: both observations hold the reading of ${when(view.at)}`))
  const sources = new Map(view.sources.map((s) => [s.source as string, s]))
  for (const s of view.sources) {
    const was = before?.sources.find((x) => x.source === s.source)
    // Of the engine's runs the view names one step, and here every step is named.
    if (!s.known && s.source !== 'engine runs') out.push(entry(lost(was?.known), null, `the ${s.source} were not read: ${s.why ?? 'it does not say why'}`))
    else if (s.known && was?.known === false && s.source !== 'engine runs') out.push(entry('known again', null, `the ${s.source} are known now, and were not read before: ${was.why ?? 'it does not say why'}. What of them is new cannot be told`))
    if (s.cut) out.push(entry('read in part', null, `the list of ${s.source} is cut at its limit`))
  }
  for (const s of view.steps) out.push(...stepUnknowns(s, before?.steps.find((x) => x.step === s.step), sources))
  const open = view.steps.flatMap((s) => (s.evidence.pulls.known ? s.evidence.pulls.value.filter((p) => p.state === 'OPEN').map((p) => ({ p, s })) : []))
  if (open.length > 0) out.push(entry('no source', null, `no reviews are read, so who reviews ${sorted(open.map(({ p }) => `#${p.number}`)).join(', ')}, and whether anybody approved it at any commit, is not known`, { refs: open.map(({ s }) => keyOf(s.change)), urls: open.map(({ p }) => p.url) }))
  return out
}

// ---------- the runs ----------

const of = (s: Scope): string => `${s.change} at ${s.revision.slice(0, 10)}`

function scopeUnknowns(was: Scope | undefined, now: Scope): Entry[] {
  const out: Entry[] = []
  const say = (kind: string, text: string): unknown => out.push(entry(kind, now.change, text, { refs: [now.key] }))
  if (was !== undefined && now.read <= was.read) say(now.read < was.read ? 'older reading' : 'not read again', `the runs of ${of(now)} were not read again: the later observation holds the reading of ${when(now.read)}${now.read < was.read ? `, and the earlier one had one of ${when(was.read)}` : ''}`)
  if (!now.runs.known) say(lost(was?.runs.known), `the runs of ${of(now)} were not read: ${now.runs.why ?? 'it does not say why'}`)
  else {
    if (was !== undefined && !was.runs.known) say('known again', `the runs of ${of(now)} are known now. ${again}`)
    if (!now.runs.whole) say('read in part', `not every run of ${of(now)} was read: ${now.runs.why ?? 'it does not say why'}`)
  }
  if (!now.pulls.known) say(lost(was?.pulls.known), `the pull requests of ${of(now)} were not read: ${now.pulls.why}`)
  else {
    if (was !== undefined && !was.pulls.known) say('known again', `the pull requests of ${of(now)} are known now. ${again}`)
    for (const p of now.pulls.value) if (p.mergedAs !== null && !p.mergedAs.known) out.push(entry('not known', now.change, `which commit the merge of pull request #${p.number} made is not known: ${p.mergedAs.why}`, { refs: [now.key], urls: [p.url] }))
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
      if (f.jobs.size === 0) say(was !== undefined && was.jobs.size > 0 ? 'known before, not now' : 'not known', `the jobs of ${runName(r)} were not read: ${f.short ?? 'it does not say why'}`)
      else say('read in part', `not every job of ${runName(r)} was read: ${f.short ?? 'it does not say why'}`)
    } else if (was !== undefined && was.jobs.size === 0 && f.jobs.size > 0) say('known again', `the jobs of ${runName(r)} are known now. ${again}`)
    const newest = r.newestAttempt
    if (!newest.known) say(lost(was?.value.newestAttempt.known), `whether ${runName(r)} has a newer attempt is not known: ${newest.why}`)
    else if (![...a.runs.values()].some((x) => x.value.run === r.run && x.value.ref.change === r.ref.change && x.value.attempt >= newest.value)) say('read in part', `run ${r.run} has an attempt ${newest.value}, and nothing of it was read`)
    if (!r.checkedOut.known) {
      const id = JSON.stringify([r.ref.change, lost(was?.value.checkedOut.known), r.checkedOut.why])
      worked.set(id, [...(worked.get(id) ?? []), f])
    }
    const jobs = sorted([...f.jobs.values()].filter((j) => j.value.ran === 'not known').map((j) => quoted(j.value.name)))
    if (jobs.length > 0) say('not known', `whether these jobs ran in ${runName(r)}, or in an attempt before it, is not known: ${jobs.join(', ')}`)
  }
  for (const [id, runs] of worked) {
    const [change, kind, why] = JSON.parse(id) as [string, string, string]
    out.push(entry(kind, change, `which commit the jobs of ${sorted(runs.map((f) => runName(f.value))).join(', ')} worked on is not known: ${why}`, { refs: runs.map((f) => f.key), urls: runs.map((f) => f.value.url) }))
  }
  return out
}

export function unknownsOf(b: Observation, a: Observation, bi: Index, ai: Index): Entry[] {
  const out = [...workUnknowns(b, a), ...runUnknowns(bi, ai)]
  for (const [id, now] of ai.scopes) out.push(...scopeUnknowns(bi.scopes.get(id), now))
  for (const [id, was] of bi.scopes) if (!ai.scopes.has(id)) out.push(entry(was.runs.known ? 'known before, not now' : 'not known', was.change, `the runs of ${of(was)} are not in the later observation: nobody read them again`, { refs: [was.key] }))
  for (const [which, o] of [['earlier', b], ['later', a]] as const) {
    for (const e of o.evidence) {
      const { change } = e.asked
      const what = `${change} at ${e.asked.revision.slice(0, 10)}`
      const key = keyOf({ kind: 'change', project: e.asked.project, change, revision: e.asked.revision })
      if (e.recorded) out.push(entry('from a recording', change, `the ${which} observation has the runs of ${what} from a recording begun at ${when(e.at)}, and not from the source: what came after that is not in it`, { refs: [key] }))
      if (o === a) for (const x of e.elsewhere) out.push(entry('of another commit', change, `run ${x.run} attempt ${x.attempt} was asked for and is filed under ${x.filedUnder.slice(0, 10)}: it says nothing about ${what}`, { refs: [key], urls: [x.url] }))
    }
  }
  return out
}
