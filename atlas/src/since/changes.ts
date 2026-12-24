// What was seen to change between two observations: only what both sides could have shown. A thing that
// is in the later one and that the earlier one could not have shown is `first seen`, and one the later
// one does not list is `not seen`. Neither is a change: both are among the unknowns. Pure.

import { quoted, word } from '../evidence/words.ts'
import { keyOf } from '../ids.ts'
import type { Holder, Offer, Ownership } from '../work/assignments.ts'
import type { StepView, View } from '../work/view.ts'
import { because, canon, entry, idText, nameOf, outcome, people, projectOf, repoId, runName, same, scopeId, short, sorted, standsText, told, unread, when } from './facts.ts'
import type { Clash, Entry, Fact, Head, Index, Pull, RunFact, Scope } from './facts.ts'
import type { Observation } from './observation.ts'

/** `between`: when the two readings that differ were made. The change came at some time in it, or its source told of it only then. */
export type Change = Entry & { between: { from: number; to: number } }
export type Found = { changes: Change[]; loose: Entry[] }

type Span = Change['between']

// ---------- the work ----------

const readAt = (v: View, source: View['sources'][number]['source']): number => v.sources.find((s) => s.source === source)?.at ?? v.at

function ownerChanges(name: string, b: Ownership, a: Ownership, say: (kind: string, text: string, records: number[]) => void): void {
  const cited = new Set<number>()
  let quiet = true
  const tell = (kind: string, text: string, records: number[]): void => {
    quiet = false
    for (const r of records) cited.add(r)
    say(kind, text, records)
  }
  const id = (h: Holder): string => canon([h.request, h.who])
  const offerId = (f: Offer): string => canon([f.request, f.to, f.by])
  const releasedNow = a.released.filter((r) => !b.released.includes(r))
  const asked = (request: string): string => `(request ${idText(request)})`
  const newIn = (xs: number[], ys: number[]): number[] => xs.filter((x) => !ys.includes(x))
  // An offer that was accepted is no offer any more, but what it named is still there with its record.
  const namedBy = (request: string): number[] => a.named.filter((n) => n.request === request).flatMap((n) => n.records)
  for (const h of a.holders) {
    const was = b.holders.find((x) => id(x) === id(h))
    if (was === undefined) tell('accepted', `${name}: ${quoted(h.who)} says they hold it now ${asked(h.request)}`, [...h.records, ...namedBy(h.request)])
    else if (newIn(h.records, was.records).length > 0) {
      const at = h.revisions.filter((r) => !was.revisions.includes(r)).map(short)
      tell('accepted again', `${name}: ${quoted(h.who)} said again that they hold it ${asked(h.request)}${at.length === 0 ? '' : `, now at commit ${at.join(' and ')}`}`, newIn(h.records, was.records))
    }
  }
  for (const request of releasedNow) {
    const held = b.holders.filter((h) => h.request === request)
    tell('released', held.length > 0 ? `${name}: ${people(held.map((h) => h.who))} gave it back ${asked(request)}` : `${name}: it was accepted and given back in between ${asked(request)}`, [...held.flatMap((h) => h.records), ...namedBy(request)])
  }
  for (const h of b.holders) {
    if (releasedNow.includes(h.request) || a.holders.some((x) => id(x) === id(h))) continue
    const gone = h.records.filter((r) => a.voided.includes(r))
    tell('no longer held', `${name}: ${quoted(h.who)} does not count as holding it any more ${asked(h.request)}${gone.length > 0 ? ': what they said was voided' : ''}`, h.records)
  }
  for (const f of a.offers) {
    const was = b.offers.find((x) => offerId(x) === offerId(f))
    if (was === undefined) tell('offered', `${name}: ${quoted(f.by)} offered it to ${quoted(f.to)} ${asked(f.request)}`, f.records)
    else if (newIn(f.records, was.records).length > 0) tell('offered again', `${name}: ${quoted(f.by)} offered it to ${quoted(f.to)} again ${asked(f.request)}`, newIn(f.records, was.records))
  }
  for (const f of b.offers) {
    if (a.offers.some((x) => offerId(x) === offerId(f)) || a.holders.some((h) => h.request === f.request && h.who === f.to) || releasedNow.includes(f.request)) continue
    tell('offer closed', `${name}: the offer to ${quoted(f.to)} is not open any more ${asked(f.request)}`, f.records)
  }
  for (const t of a.trouble) if (!b.trouble.some((x) => same(x, t))) tell('does not add up', `${name}: what was said does not add up: ${told(t.text)}`, t.records)
  for (const t of b.trouble) if (!a.trouble.some((x) => x.text === t.text)) tell('adds up again', `${name}: this is not said any more: ${told(t.text)}`, t.records)
  // Nothing that differs goes unsaid, if only by the fact.
  const all = (o: Ownership): number[] => [...o.holders, ...o.offers, ...o.named, ...o.trouble].flatMap((x) => x.records)
  const rest = newIn(all(a), all(b)).filter((r) => !cited.has(r))
  if (rest.length > 0 || (quiet && !same(b, a))) tell('statement', `${name}: something else was said of it, and nobody's hold on it changed by that`, rest)
}

// Whether the view's answer about a start hangs on something it could not read.
function hangs(view: View, s: StepView): boolean {
  if (s.eligibility.kind === 'not known' || !s.ownership.known || unread(s).length > 0) return true
  // What another step does is a reason only when no more may run at once.
  return s.eligibility.kind === 'ready' && s.dispatch.reasons.some((r) => r.source === 'conductor') && view.steps.some((x) => x.eligibility.kind === 'not known' || unread(x).length > 0)
}

function headChange(s: StepView, was: Head, now: Head, out: Found): void {
  const name = idText(nameOf(s))
  const from = { refs: [keyOf(s.change), ...[was.id, now.id].map((revision) => keyOf({ ...s.change, revision }))], urls: [now.url] }
  if (now.read <= was.read) return void out.loose.push(entry('older reading', nameOf(s), `${name}: the later observation has its head as ${short(now.id)}, read ${when(now.read)}, and the earlier one as ${short(was.id)}, read ${when(was.read)}, so this is not told as a change`, from))
  out.changes.push({ ...entry('head moved', nameOf(s), `${name}: its head is ${short(now.id)} (pull request #${now.pull}), and was ${short(was.id)}${was.pull === now.pull ? '' : ` (#${was.pull})`}`, from), between: { from: was.read, to: now.read } })
}

function stepChanges(views: { b: View; a: View }, b: StepView, a: StepView, spans: Record<'records' | 'pulls' | 'runs' | 'all', Span>, out: Found): void {
  const name = idText(nameOf(a))
  const change = keyOf(a.change)
  const say = (between: Span, kind: string, text: string, from: Parameters<typeof entry>[3] = {}): unknown => out.changes.push({ ...entry(kind, nameOf(a), `${name}: ${text}`, { ...from, refs: [change, ...(from.refs ?? [])] }), between })

  const on = (s: StepView): string => (s.branch === null ? 'no branch' : idText(s.branch))
  if (b.branch !== a.branch || b.kind !== a.kind) say(spans.all, 'program', `the program has it as ${word(a.kind)} on ${on(a)} now, and had it as ${word(b.kind)} on ${on(b)}`)
  if (b.ownership.known && a.ownership.known) ownerChanges(name, b.ownership.value, a.ownership.value, (kind, text, records) => out.changes.push({ ...entry(kind, nameOf(a), text, { refs: [change], records }), between: spans.records }))

  if (b.evidence.pulls.known && a.evidence.pulls.known) {
    for (const p of a.evidence.pulls.value) {
      const was = b.evidence.pulls.value.find((x) => x.url === p.url)
      if (was !== undefined && was.base !== p.base) say(spans.pulls, 'base moved', `pull request #${p.number} goes into ${idText(p.base)}, and went into ${idText(was.base)}`, { urls: [p.url] })
    }
  }

  if (b.evidence.runs.known && a.evidence.runs.known) {
    const id = (r: { run: string; folder: string }): string => canon([r.run, r.folder])
    for (const r of a.evidence.runs.value) {
      const was = b.evidence.runs.value.find((x) => id(x) === id(r))
      const is = `${r.is}${r.how === null ? '' : ` (${word(r.how)})`}${r.cameTo === null ? '' : `, reported ${word(r.cameTo)}`}`
      if (was === undefined) {
        if (b.process.lookedIn.includes(r.folder)) say(spans.runs, 'engine run', `engine run ${idText(r.run)} is new: ${is}`)
        else out.loose.push(entry('first seen', nameOf(a), `${name}: engine run ${idText(r.run)} is ${is} in a folder the earlier observation did not look in, so whether it is new is not known`, { refs: [change] }))
      } else if (r.is !== 'not known' && was.is !== 'not known' && !same([was.is, was.how, was.cameTo], [r.is, r.how, r.cameTo])) say(spans.runs, 'engine run', `engine run ${idText(r.run)} is ${is}, and was ${was.is}`)
    }
    for (const r of b.evidence.runs.value) if (!a.evidence.runs.value.some((x) => id(x) === id(r))) out.loose.push(entry('not seen', nameOf(a), `${name}: engine run ${idText(r.run)} was ${r.is} and is not in the later reading, which does not say what became of it`, { refs: [change] }))
  }

  const [was, now] = [b.eligibility, a.eligibility]
  if (was.kind !== 'not known' && now.kind !== 'not known' && !same(was, now)) {
    if (was.kind !== now.kind) say(spans.all, 'state', `${standsText(now)}. Before, ${was.kind === 'waits' ? 'it waited' : `it was ${was.kind}`}`)
    else if (was.reason !== now.reason || now.kind === 'stopped') say(spans.all, 'state', `${standsText(now)}. Before, that was for another reason`)
  }
  // An answer that hangs on what was not read is no change: the unknowns say what was not read.
  if (b.dispatch.answer === a.dispatch.answer) return
  if (hangs(views.a, a)) return
  if (hangs(views.b, b)) {
    // Where the step or its holder was not known, that is said already.
    if (b.eligibility.kind !== 'not known' && b.ownership.known) out.loose.push(entry('known again', nameOf(a), `${name}: a start of it was withheld, since something was not read: ${sorted(b.dispatch.reasons.map((r) => told(r.text))).join('; ')}. That is not so any more, and what of it is new cannot be told`, { refs: [change] }))
    return
  }
  say(spans.all, 'dispatch', a.dispatch.answer === 'clear' ? 'a start is clear now, and was withheld' : `a start is withheld now, and was clear: ${sorted(a.dispatch.reasons.map((r) => `${r.source}: ${told(r.text)}`)).join('; ')}`, { records: a.dispatch.reasons.flatMap((r) => r.records ?? []) })
}

function workChanges(b: View, a: View, bi: Index, ai: Index, out: Found): void {
  const span = (source: View['sources'][number]['source']): Span => ({ from: readAt(b, source), to: readAt(a, source) })
  const spans = { records: span('records'), pulls: span('pull requests'), runs: span('engine runs'), all: { from: b.at, to: a.at } }
  const say = (kind: string, change: string | null, text: string, from: Parameters<typeof entry>[3]): unknown => out.changes.push({ ...entry(kind, change, text, from), between: spans.records })
  for (const s of a.steps) {
    const was = b.steps.find((x) => x.step === s.step)
    if (was !== undefined) stepChanges({ b, a }, was, s, spans, out)
    else say('program', nameOf(s), `${idText(nameOf(s))}: the program has this step now, and had not`, { refs: [keyOf(s.change)] })
  }
  for (const s of a.steps) {
    const [was, now] = [bi.heads.get(nameOf(s)), ai.heads.get(nameOf(s))]
    if (was?.known && now?.known && was.value.id !== now.value.id) headChange(s, was.value, now.value, out)
  }
  for (const s of b.steps) if (!a.steps.some((x) => x.step === s.step)) say('program', nameOf(s), `${idText(nameOf(s))}: the program had this step, and has it no more`, { refs: [keyOf(s.change)] })
  if (b.atOnce !== a.atOnce) say('program', null, `the program runs ${a.atOnce} at once, and ran ${b.atOnce}`, {})
  for (const p of a.problems) if (!b.problems.some((x) => same(x, p))) say('problem', null, `something is wrong with the program as a whole: ${p.source}: ${told(p.text)}`, { records: p.records ?? [] })
  for (const p of b.problems) if (!a.problems.some((x) => x.text === p.text)) say('problem gone', null, `this is not said any more: ${p.source}: ${told(p.text)}`, { records: p.records ?? [] })
}

// ---------- after readings that could not be put in order ----------

// The earlier observation has several values of one thing. A later one that is none of them is a change all
// the same. Else that cannot be told, and it is said, so that a move is never passed over in silence.
function afterClash(c: Clash, now: { value: string; read: number } | null, change: string | null, kind: string, [what, is]: [string, string], from: Parameters<typeof entry>[3], out: Found): void {
  const show = c.of === 'head' ? short : word
  if (now !== null && now.read > c.read && !c.values.includes(now.value)) out.changes.push({ ...entry(kind, change, `${what} ${is} ${show(now.value)}, and was ${c.told.join(' or ')}`, from), between: { from: c.read, to: now.read } })
  else out.loose.push(entry('not known', change, `${what}: the earlier observation has it as ${c.told.join(' and ')}, and which of them held cannot be told.${now === null ? '' : ` The later one has it as ${show(now.value)}, read ${when(now.read)}.`} So whether it changed cannot be told`, from))
}

function headsAfterClash(b: Observation, a: Observation, bi: Index, ai: Index, out: Found): void {
  const project = projectOf(a) ?? projectOf(b) ?? ''
  for (const [change, was] of bi.heads) {
    const now = ai.heads.get(change)
    if (was.known || was.clash === null || (now?.known === false && same(was.clash, now.clash))) continue
    const value = now?.known === true ? { value: now.value.id, read: now.value.read } : null
    afterClash(was.clash, value, change, 'head moved', [`${idText(change)}: its head`, 'is'], { refs: [keyOf({ kind: 'change', project, change })], urls: now?.known === true ? [now.value.url] : [] }, out)
  }
}

// ---------- the pull requests ----------

// Whether the earlier observation would have shown this pull request, had it been there, and when that
// was read: by the branch it is from, or by the commit it is tied to.
function wouldShow(url: string, b: Observation, a: Observation, bi: Index, ai: Index): { by: 'branch' | 'commit'; read: number } | null {
  for (const s of a.work.known ? a.work.value.steps : []) {
    const p = s.evidence.pulls.known ? s.evidence.pulls.value.find((x) => x.url === url) : undefined
    const was = b.work.known ? b.work.value.steps.find((x) => x.step === s.step) : undefined
    if (p === undefined || was === undefined || !was.evidence.pulls.known) continue
    if (was.branch === p.branch || (was.ownership.known && was.ownership.value.named.some((n) => n.what === 'branch' && n.name === p.branch))) return { by: 'branch', read: b.work.known ? readAt(b.work.value, 'pull requests') : b.at }
  }
  for (const [id, s] of ai.scopes) {
    const was = bi.scopes.get(id)
    if (was?.pulls.known && s.pulls.known && s.pulls.value.some((p) => p.url === url)) return { by: 'commit', read: was.pullsRead }
  }
  return null
}

const stateOf = (p: Pull): string => (p.state === null ? 'in a state that is not known' : word(p.state))

function pullChanges(b: Observation, a: Observation, bi: Index, ai: Index, out: Found): void {
  // A head that was set side by side as a change's own is not told again as its pull request's.
  const told = new Set([...ai.heads].flatMap(([change, h]) => (h.known && (bi.heads.get(change)?.known || out.changes.some((c) => c.kind === 'head moved' && c.change === change)) ? [h.value.url] : [])))
  const refs = (p: Pull, project: string): string[] => p.changes.map((change) => keyOf({ kind: 'change', project, change }))
  const project = projectOf(a) ?? projectOf(b) ?? ''
  for (const [url, now] of ai.pulls) {
    const p = now.value
    const what = `pull request #${p.number}`
    const change = p.changes[0] ?? null
    const from = { refs: refs(p, project), urls: [url] }
    const was = bi.pulls.get(url)
    if (was === undefined) {
      const how = wouldShow(url, b, a, bi, ai)
      if (how === null || now.read <= how.read) out.loose.push(entry('first seen', change, `${what} is ${stateOf(p)}; the earlier observation could not have shown it, so whether it is new is not known`, from))
      else out.changes.push({ ...entry(`pull request ${p.state === 'open' ? 'opened' : (p.state ?? 'is new')}`, change, how.by === 'branch' ? `${what} is new, and is ${stateOf(p)}` : `${what} is tied to a commit it was not tied to, and is ${stateOf(p)}: it was opened since, or came to hold that commit since`, from), between: { from: how.read, to: now.read } })
      continue
    }
    // Where the readings of the later side cannot be put in order, the unknowns say so.
    const state = (f: Fact<Pull>): Fact<string | null> => ({ ...f, value: f.value.state })
    if (p.state !== null && was.value.state !== null && !outOfOrder(state(was), state(now), change, what, from, out) && was.value.state !== p.state) out.changes.push({ ...entry(`pull request ${p.state === 'open' ? 'opened again' : p.state}`, change, `${what} is ${stateOf(p)}, and was ${stateOf(was.value)}`, from), between: { from: was.read, to: now.read } })
    const head = (f: Fact<Pull>): Fact<string | null> => ({ ...f, read: f.value.headRead, value: f.value.head })
    if (p.head !== null && was.value.head !== null && !told.has(url) && !outOfOrder(head(was), head(now), change, `the head of ${what}`, from, out) && was.value.head !== p.head) out.changes.push({ ...entry('head moved', change, `the head of ${what} is ${short(p.head)}, and was ${short(was.value.head)}`, from), between: { from: was.value.headRead, to: p.headRead } })
  }
  for (const [url, { value: was }] of bi.pulls) {
    const now = ai.pulls.get(url)?.value
    for (const c of was.clash) {
      // What the later observation has just so is among its own unknowns, and a change's own move is told already.
      if (now?.clash.some((x) => same(x, c)) || (c.of === 'head' && out.changes.some((x) => x.kind === 'head moved' && x.urls.includes(url)))) continue
      const [value, read] = c.of === 'head' ? [now?.head, now?.headRead] : [now?.state, ai.pulls.get(url)?.read]
      const what = `pull request #${was.number}`
      afterClash(c, value == null || read === undefined ? null : { value, read }, was.changes[0] ?? null, c.of === 'head' ? 'head moved' : `pull request ${value}`, [c.of === 'head' ? `the head of ${what}` : what, 'is'], { refs: refs(was, project), urls: [url] }, out)
    }
  }
  for (const [url, was] of bi.pulls) {
    if (ai.pulls.has(url)) continue
    // Where nothing was read that could have listed it, that is said once, by its source.
    const looked = (a.work.known && a.work.value.steps.some((s) => was.value.changes.includes(nameOf(s)) && s.evidence.pulls.known)) || [...ai.scopes.values()].some((s) => was.value.changes.includes(s.change) && s.pulls.known)
    if (looked) out.loose.push(entry('not seen', was.value.changes[0] ?? null, `pull request #${was.value.number} was ${stateOf(was.value)} and is not in the later reading, which does not say that it is gone`, { refs: refs(was.value, project), urls: [url] }))
  }
}

// A later observation can hold an older reading, from a recording above all. What it says is no news.
function outOfOrder<T>(was: Fact<T>, now: Fact<T>, change: string | null, what: string, from: Parameters<typeof entry>[3], out: Found): boolean {
  if (now.read > was.read) return false
  const why = now.recorded
    ? `the later observation has it from a recording begun ${when(now.read)}, and the earlier one read it ${when(was.read)}, so which of the two came later cannot be told`
    : `the later observation holds a reading of ${when(now.read)}, which is no later than the earlier one's of ${when(was.read)}`
  if (!same(was.value, now.value)) out.loose.push(entry('older reading', change, `${what}: ${why}. What differs is not told as a change`, from))
  return true
}

// ---------- the runs and their jobs ----------

const mine = (f: RunFact): string => JSON.stringify([repoId(f.repo), f.value.ref.change, f.value.ref.revision, f.value.run])
// What was asked about the commit of a run, in its own repository: another one's runs are others.
const scopeOf = (f: RunFact, i: Index): Scope | undefined => i.scopes.get(scopeId(f.repo, keyOf({ kind: 'change', project: f.value.ref.project, change: f.value.ref.change, revision: f.value.ref.revision })))
const from = (x: { value: { ref: Parameters<typeof keyOf>[0]; url: string } }): { refs: string[]; urls: string[] } => ({ refs: [keyOf(x.value.ref)], urls: [x.value.url] })

function newRunText(f: RunFact): string {
  const r = f.value
  const of = (ran: string): string => sorted([...f.jobs.values()].filter((j) => j.value.ran === ran).map((j) => `${word(j.value.conclusion ?? j.value.status)} ${quoted(j.value.name)}${j.read < f.read ? `, read ${when(j.read)} and not again with the run` : ''}`)).join(', ')
  const parts = [
    ['ran in this attempt', of('in this attempt')],
    ['listed again and not run again', of('in an earlier attempt')],
    ['not started', of('not started')],
    ['not known whether they ran in it', of('not known')],
  ].filter(([, jobs]) => jobs !== '')
  return `${runName(r)} at ${short(r.ref.revision)}: ${outcome(r)}${parts.map(([how, jobs]) => `; ${how}: ${jobs}`).join('')}${f.whole !== null ? '' : `; these are not all its jobs: ${because(f.short)}`}; the workflow is ${quoted(r.workflow.name)}`
}

// Why a run that is only in the later observation is new, or null when that cannot be told.
function whyNew(f: RunFact, b: Observation, bi: Index, scope: Scope | undefined): string | null {
  const r = f.value
  const earlier = [...bi.runs.values()].filter((x) => mine(x) === mine(f))
  const newest = earlier.flatMap((x) => (x.value.newestAttempt.known ? [x.value.newestAttempt.value] : []))
  if (newest.length > 0) {
    if (r.attempt > Math.max(...newest)) return `the newest attempt was ${Math.max(...newest)}`
  } else if (earlier.length === 0 && scope?.runs.whole === true && f.read > scope.runs.read) return 'the earlier reading had every run of that commit, and not this one'
  const began = r.startedAt ?? r.createdAt
  return Date.parse(began) > b.at ? `by the source's own time it ${r.startedAt === null ? 'was made' : 'began'} at ${when(Date.parse(began))}, after the earlier observation` : null
}

function outcomeChange(was: { status: string; conclusion: string | null }, now: { status: string; conclusion: string | null }): [string, string] | null {
  if (was.conclusion !== now.conclusion) return [now.conclusion === null ? 'status' : 'conclusion', was.conclusion === null ? `came to ${outcome(now)}` : `is ${outcome(now)}, and was ${word(was.conclusion)}`]
  return was.status === now.status ? null : ['status', `is ${word(now.status)}, and was ${word(was.status)}`]
}

function runChanges(b: Observation, bi: Index, ai: Index, out: Found): void {
  for (const [key, now] of ai.runs) {
    const r = now.value
    const { change } = r.ref
    const was = bi.runs.get(key)
    if (was === undefined) {
      const scope = scopeOf(now, bi)
      const why = whyNew(now, b, bi, scope)
      const about = { refs: [key, ...now.jobs.keys()], urls: [r.url] }
      if (why === null) out.loose.push(entry('first seen', change, `${newRunText(now)}. The earlier observation did not read it, so whether it is new is not known`, about))
      else out.changes.push({ ...entry(r.attempt > 1 ? 'new attempt' : 'new run', change, `${newRunText(now)}. It is new: ${why}`, about), between: { from: scope?.runs.read ?? b.at, to: now.read } })
      continue
    }
    if (!outOfOrder({ ...was, value: { status: was.value.status, conclusion: was.value.conclusion } }, { ...now, value: { status: r.status, conclusion: r.conclusion } }, change, runName(r), from(now), out)) {
      const changed = outcomeChange(was.value, r)
      if (changed !== null) out.changes.push({ ...entry(changed[0], change, `${runName(r)} ${changed[1]}`, from(now)), between: { from: was.read, to: now.read } })
    }
    for (const [jobKey, job] of now.jobs) {
      const j = job.value
      const what = `job ${idText(j.job)} of ${runName(r)}`
      const named = `: ${quoted(j.name)}`
      const wasJob = was.jobs.get(jobKey)
      if (wasJob === undefined) {
        const isNew = (was.whole !== null && job.read > was.whole) || (j.startedAt !== null && Date.parse(j.startedAt) > b.at)
        if (isNew) out.changes.push({ ...entry('new job', change, `${what} is new, and is ${outcome(j)}${named}`, from(job)), between: { from: was.whole ?? was.read, to: job.read } })
        else out.loose.push(entry('first seen', change, `${what} is ${outcome(j)}; the earlier observation did not have every job of the run, so whether it is new is not known${named}`, from(job)))
      } else if (!outOfOrder({ ...wasJob, value: { status: wasJob.value.status, conclusion: wasJob.value.conclusion } }, { ...job, value: { status: j.status, conclusion: j.conclusion } }, change, what, from(job), out)) {
        const changed = outcomeChange(wasJob.value, j)
        if (changed !== null) out.changes.push({ ...entry(changed[0], change, `${what} ${changed[1]}${named}`, from(job)), between: { from: wasJob.read, to: job.read } })
      }
    }
    // With no job read at all, that is said once, of the run.
    if (now.jobs.size > 0) for (const [jobKey, j] of was.jobs) if (!now.jobs.has(jobKey)) out.loose.push(entry('not seen', change, `job ${idText(j.value.job)} of ${runName(r)} was ${outcome(j.value)} and is not in the later reading${now.whole !== null ? '' : `, which has not every job (${because(now.short)})`}. That does not say it is gone: ${quoted(j.value.name)}`, from(j)))
  }

  for (const [key, was] of bi.runs) {
    if (ai.runs.has(key)) continue
    const r = was.value
    const scope = scopeOf(was, ai)
    if (scope === undefined || !scope.runs.known) continue
    const others = [...ai.runs.values()].filter((x) => mine(x) === mine(was)).map((x) => x.value.attempt).sort((x, y) => x - y)
    out.loose.push(entry('not seen', r.ref.change, `${runName(r)} was ${outcome(r)} and is not in the later reading${others.length > 0 ? `, which read attempt ${others.join(' and ')} of it` : scope.runs.whole ? '' : `, which has not every run (${because(scope.runs.why)})`}. That does not say it is gone`, from(was)))
  }

  // An attempt that is known to be there, with nothing read of it.
  const newestOf = (i: Index): Map<string, { attempt: number; at: RunFact }> => {
    const out = new Map<string, { attempt: number; at: RunFact }>()
    for (const f of i.runs.values()) {
      const n = f.value.newestAttempt
      const held = out.get(mine(f))
      if (n.known && (held === undefined || n.value > held.attempt || (n.value === held.attempt && f.value.attempt > held.at.value.attempt))) out.set(mine(f), { attempt: n.value, at: f })
    }
    return out
  }
  const before = newestOf(bi)
  for (const [id, { attempt, at }] of newestOf(ai)) {
    const was = before.get(id)
    if (was === undefined || attempt <= was.attempt || at.read <= was.at.read || [...ai.runs.values()].some((f) => mine(f) === id && f.value.attempt === attempt)) continue
    out.changes.push({ ...entry('new attempt', at.value.ref.change, `run ${idText(at.value.run)} at ${short(at.value.ref.revision)} has an attempt ${attempt} now, and nothing of it was read`, from(at)), between: { from: was.at.read, to: at.read } })
  }
}

export function found(b: Observation, a: Observation, bi: Index, ai: Index): Found {
  const out: Found = { changes: [], loose: [] }
  if (b.work.known && a.work.known) workChanges(b.work.value, a.work.value, bi, ai, out)
  headsAfterClash(b, a, bi, ai, out)
  pullChanges(b, a, bi, ai, out)
  runChanges(b, bi, ai, out)
  return out
}
