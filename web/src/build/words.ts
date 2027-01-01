// The build page's words and rules: what each step is drawn as, what the sentence says, what would
// follow if something were done, what may be copied, and when anything is read. Pure: no DOM, no
// network, no clock. What it says comes from the server's answer; what is not known is said as that,
// and is never drawn as done, ready or waiting.

import type { Ahead, WorkBlocker, WorkEligibility, WorkProgramAnswer, WorkProgramRow, WorkStep, WorkView, WorkWaiting } from '../../../server/src/types.ts'
import { ago, clock } from '../time.ts'

const NUMBERS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten']
const number = (n: number): string => NUMBERS[n] ?? String(n)
const small = (n: number): string => number(n).toLowerCase()
export const list = (all: string[]): string => (all.length < 2 ? all.join('') : `${all.slice(0, -1).join(', ')} and ${all[all.length - 1]}`)
const bare = (text: string): string => text.replace(/[\s.]+$/, '')
export const sinceWords = (ms: number): string => (ms < 5000 ? 'just now' : `${ago(ms)} ago`)

// ---------- the address ----------

export type BuildName = { project: string; name: string }
export const buildHash = (project: string, name: string): string => `build/${encodeURIComponent(project)}/${encodeURIComponent(name)}`

export function buildRoute(selected: string | null): BuildName | null {
  const m = /^build\/([^/]+)\/([^/]+)$/.exec(selected ?? '')
  if (!m) return null
  try {
    return { project: decodeURIComponent(m[1] as string), name: decodeURIComponent(m[2] as string) }
  } catch {
    return null
  }
}

export const buildKey = (b: BuildName): string => JSON.stringify([b.project, b.name])

/** An address to make a link of, or null. Only https becomes a link. */
export const linkOf = (url: string): string | null => (/^https:\/\/\S+$/.test(url) ? url : null)

// ---------- when anything is read ----------

export const LIST_MS = 60_000
export const VIEW_MS = 60_000
// A row's view asks GitHub, so it is read far less often than the one that is open.
export const ROW_MS = 5 * 60_000
export const ROWS_READ = 8

/** Whether what was last asked for at `last` is to be asked for again. A timer may fire a moment early. */
export const due = (last: number | null, every: number, now: number): boolean => last === null || now - last >= every - 2000

/** The programs whose views are read for their rows: the ones written last, of those that can be read. */
export const viewsToRead = (rows: WorkProgramRow[]): WorkProgramRow[] =>
  rows
    .filter((r) => r.trouble?.is !== 'unreadable')
    .sort((a, b) => b.written - a.written)
    .slice(0, ROWS_READ)

// What the page holds of one program. `away`: since when the inbox has not answered, or null.
export type Held = { answer: WorkProgramAnswer | null; away: number | null }
// The facts shown are older than they should be. `at`: since when. `read`: when they were read.
export type Stale = { at: number; read: number; why: string; away: boolean }

export function staleOf(held: Held): Stale | null {
  const a = held.answer
  if (!a || !a.known) return null
  if (held.away !== null) return { at: held.away, read: a.at, why: '', away: true }
  return a.failed ? { at: a.failed.at, read: a.at, why: a.failed.reason, away: false } : null
}

/** A new answer beside the one held: one that knows nothing does not take a good one's place. */
export const readFailed = (old: WorkProgramAnswer | null, next: WorkProgramAnswer): WorkProgramAnswer =>
  old?.known && !next.known ? { ...old, failed: { at: next.at, reason: next.reason } } : next

// ---------- the steps ----------

export const LONGEST_NAME = 28

/** What it is, when that is short enough to draw, else its id. */
export const stepName = (s: Pick<WorkStep, 'step' | 'what'>): string => (s.what !== null && s.what.length <= LONGEST_NAME ? s.what : s.step)

const named = (view: WorkView, id: string): string => {
  const s = view.steps.find((x) => x.step === id)
  return s ? stepName(s) : id
}

export type Is = 'done' | 'running' | 'review' | 'stopped' | 'ready' | 'held' | 'waits' | 'yours' | 'unknown'
export type Look = { is: Is; says: string; name: string }

/** What keeps an open pull request from being merged, in a few words, or null. */
export function redWords(e: WorkEligibility): string | null {
  if (e.kind !== 'in review' || !e.standing) return null
  const failed = e.standing.checks.is === 'failed'
  if (e.standing.conflicts === 'yes') return failed ? 'has conflicts, and its checks failed' : 'has conflicts'
  return failed ? 'failed its checks' : null
}

function lookOf(view: WorkView, s: WorkStep, old: boolean): Look {
  const is = (state: Is, says: string): Look => ({ is: state, says, name: stepName(s) })
  const e = s.eligibility
  if (e.kind === 'done') return is('done', e.pr ? `#${e.pr.number} is merged` : 'said done')
  if (e.kind === 'running') return is('running', 'running')
  if (e.kind === 'stopped') return is('stopped', e.asks.length > 0 ? 'stopped, asks you' : e.died ? 'the run died' : e.review ? 'review not approved' : 'stopped')
  if (e.kind === 'in review') {
    const red = redWords(e)
    if (red) return is('stopped', `#${e.pr.number} ${red}`)
    return is('review', e.standing?.checks.is === 'running' ? `#${e.pr.number} runs its checks` : `#${e.pr.number} waits for your merge`)
  }
  if (e.kind === 'not known') return is('unknown', s.process.seen === 'live' ? 'not known, a run is live' : 'not known')
  // It waits or is ready: who says they have it comes first.
  if (!s.ownership.known) return is('unknown', 'who has it is not known')
  const { holders, offers } = s.ownership.value
  if (holders.length > 1) return is('held', `${small(holders.length)} say they have it`)
  if (holders[0]) return is('held', `${holders[0].who} has it`)
  if (offers[0]) return is('held', `offered to ${offers[0].to}`)
  if (e.kind === 'waits') {
    if (e.blockers.some((b) => b.on === 'pull-request')) return is('yours', 'needs a pull request')
    const one = e.blockers.length === 1 ? (e.blockers[0] as WorkBlocker) : null
    if (!one) return is('waits', `waits for ${small(e.blockers.length)}`)
    return is('waits', one.on === 'ruling' ? 'waits for your ruling' : `waits for ${named(view, one.step ?? one.need)}`)
  }
  if (e.owner === 'developer') return is('yours', 'yours to do')
  return s.dispatch.answer === 'clear' ? is('ready', old ? 'could start when read' : 'may start now') : is('held', 'ready, held back')
}

export const looksOf = (view: WorkView, stale: Stale | null = null): Map<string, Look> => new Map(view.steps.map((s) => [s.step, lookOf(view, s, stale !== null)]))

const RANK: Partial<Record<Is, number>> = { done: 0, running: 1, held: 2, review: 3, stopped: 4 }
/** The states of the steps, the furthest along first: the row's small bar. */
export const barOf = (view: WorkView): Is[] => [...looksOf(view).values()].map((l) => l.is).sort((a, b) => (RANK[a] ?? 9) - (RANK[b] ?? 9))

export function doneWords(view: WorkView): string {
  if (view.steps.some((s) => s.eligibility.kind === 'not known')) return 'what is done is not all known'
  return `${view.steps.filter((s) => s.eligibility.kind === 'done').length} of ${view.steps.length} done`
}

// ---------- what waits ----------

export const itemKey = (w: WorkWaiting): string => `${w.kind}:${w.ruling ?? w.step ?? ''}`
export const tickable = (w: WorkWaiting): boolean => w.kind === 'merge' || w.kind === 'you' || w.kind === 'ruling'

/** The steps an entry's thread goes to: its own, or for a ruling each one that needs it. */
export function itemTargets(view: WorkView, w: WorkWaiting): string[] {
  if (w.kind !== 'ruling') return w.step === null ? [] : [w.step]
  return view.steps.filter((s) => s.eligibility.kind !== 'done' && s.needs.some((n) => n.kind === 'ruled' && n.name === w.ruling)).map((s) => s.step)
}

export function itemTitle(view: WorkView, w: WorkWaiting): string {
  if (w.kind === 'ruling') return `Rule on ${w.ruling}`
  const name = named(view, w.step ?? '')
  if (w.kind === 'merge') return `Merge ${name}`
  if (w.kind === 'red') return `Mend ${name}`
  if (w.kind === 'answer') return w.asks.length > 0 ? `Answer ${name}` : `${name} stopped`
  if (w.kind === 'look') return `Look at ${name}`
  if (w.kind === 'pull-request') return `Open a pull request for ${name}`
  return name
}

// Whether an entry supposed done answers a blocker, as the conductor gave the blocker.
const answers = (w: WorkWaiting, b: WorkBlocker): boolean =>
  (b.on === 'merge' && w.kind === 'merge' && w.step === b.step) || (b.on === 'developer' && w.kind === 'you' && w.step === b.step) || (b.on === 'ruling' && w.kind === 'ruling' && w.ruling === b.ruling)

const supposedItems = (view: WorkView, supposed: ReadonlySet<string>): WorkWaiting[] => view.waiting.items.filter((w) => tickable(w) && supposed.has(itemKey(w)))

/**
 * What could start if the supposed entries were done: each step that waits and whose every blocker one
 * of them answers. One step deep; no state is worked out again. A step of the developer's own is theirs
 * to do then, and does not start.
 */
export function freed(view: WorkView, supposed: ReadonlySet<string>): { start: string[]; yours: string[] } {
  const items = supposedItems(view, supposed)
  const free = view.steps.filter((s) => s.eligibility.kind === 'waits' && s.eligibility.blockers.length > 0 && s.eligibility.blockers.every((b) => items.some((w) => answers(w, b))))
  return { start: free.filter((s) => s.kind !== 'you').map((s) => s.step), yours: free.filter((s) => s.kind === 'you').map((s) => s.step) }
}

export function freeWords(view: WorkView, w: WorkWaiting, stale: Stale | null): string {
  if (w.kind === 'answer') return 'It goes on from there'
  if (w.kind === 'look') return 'Its run ended; what it came to is not known'
  if (w.kind === 'red') {
    const e = view.steps.find((s) => s.step === w.step)?.eligibility
    return `Its pull request ${(e && redWords(e)) ?? 'cannot be merged'}`
  }
  if (w.kind === 'pull-request') return 'Its run finished with no pull request'
  const { start, yours } = freed(view, new Set([itemKey(w)]))
  const alone = [...start, ...yours].map((id) => named(view, id))
  const part = view.steps.filter((s) => s.eligibility.kind === 'waits' && s.eligibility.blockers.some((b) => answers(w, b))).map((s) => stepName(s))
  const says = alone.length > 0 ? `Frees ${list(alone)}` : part.length > 0 ? `Frees ${list(part)}, once the rest is in` : 'Frees nothing by itself'
  return stale ? `${says}, as it was read` : says
}

/** How many places are free, from the view. */
export function placesWords(view: WorkView): string {
  const { free, atOnce } = view
  if (free === 0) return 'No place is free'
  if (atOnce === 1) return 'The one place is free'
  if (free === atOnce) return `All ${atOnce} places are free`
  return `${number(free)} of ${atOnce} places ${free === 1 ? 'is' : 'are'} free`
}

/** Said over the list of why more may wait than is listed. */
export function unsureWords(view: WorkView): string {
  const n = view.waiting.unsure.length
  return `${view.waiting.items.length > 0 ? 'And maybe more' : 'There may be some'}: ${small(n)} ${n === 1 ? 'thing is' : 'things are'} not known`
}

// ---------- the sentence ----------

// Drawn as lead, then `warm` marked, then rest.
export type Sentence = { lead: string; warm: string; rest: string; under: string; supposing: boolean }

const unsureOf = (view: WorkView): boolean => view.waiting.unsure.length > 0 || view.problems.length > 0
const things = (n: number): string => `${number(n)} ${n === 1 ? 'thing' : 'things'}`

/** `more`: what waits on you beside the items of the view. */
export function sentence(view: WorkView, supposed: ReadonlySet<string>, stale: Stale | null, more = 0): Sentence {
  if (supposedItems(view, supposed).length > 0) {
    const { start, yours } = freed(view, supposed)
    const starts = list(start.map((id) => named(view, id)))
    const mine = list(yours.map((id) => named(view, id)))
    const one = start.length > view.free && view.free > 0 ? `, so ${small(view.free)} of them at a time` : ''
    const under = `Supposed only: nothing was changed. ${placesWords(view)}${one}.`
    if (!starts && !mine) return { lead: '', warm: '', rest: 'Then nothing more could start yet.', under, supposing: true }
    const rest = starts ? (mine ? ` could start, and ${mine} would be yours to do.` : ' could start.') : ' would be yours to do.'
    return { lead: 'Then ', warm: starts || mine, rest, under, supposing: true }
  }

  const n = view.waiting.items.length + more
  const unsure = unsureOf(view)
  const blind = unsure || view.sources.some((s) => !s.known)
  const allDone = !blind && view.steps.every((s) => s.eligibility.kind === 'done')
  const clear = view.steps.filter((s) => s.dispatch.answer === 'clear').length

  let warm: string
  if (stale) warm = n > 0 ? `${things(n)} waited on you when this was read.` : unsure ? 'What waited on you was not all known.' : 'Nothing waited on you when this was read.'
  else if (n > 0) warm = `${things(n)} ${n === 1 ? 'waits' : 'wait'} on you${unsure ? ', and maybe more' : ''}.`
  else warm = unsure ? 'What waits on you is not all known.' : 'Nothing waits on you.'

  let rest: string
  if (allDone) {
    if (n === 0) warm = ''
    rest = stale ? 'Every step was done when this was read.' : 'Every step is done.'
  } else if (stale) rest = 'No start is offered from it.'
  else if (clear > 0) rest = `${number(clear)} ${clear === 1 ? 'step' : 'steps'} may start.`
  else rest = blind ? 'Nothing is offered to start.' : 'Nothing may start now.'

  let under = ''
  if (blind) under = 'What may start hangs on what could not be read.'
  else if (!stale && clear > 1 && view.free < clear) under = `${placesWords(view)}, so ${small(Math.max(view.free, 1))} of them at a time.`
  return { lead: '', warm, rest, under, supposing: false }
}

// ---------- the chosen step ----------

/** A start to copy: only when the atlas says it is clear, and the reading it says it in is current. */
export function offerOf(_view: WorkView, s: WorkStep, stale: Stale | null): { command: string; folder: string | null; branch: string } | null {
  if (stale || s.dispatch.answer !== 'clear') return null
  return { command: s.dispatch.command, folder: s.process.lookedIn[0] ?? null, branch: s.branch ?? s.step }
}

/** Why a start is withheld, beside the conductor's own reason, which is said above it already. */
export function withheld(s: WorkStep): string[] {
  if (s.dispatch.answer === 'clear' || s.eligibility.kind === 'done') return []
  return s.dispatch.reasons.filter((r) => !(r.source === 'conductor' && r.text.endsWith(s.eligibility.reason))).map((r) => `${r.source}: ${r.text}`)
}

/**
 * The commands of a thing that waits, or why none is offered. A step that somebody else holds has none,
 * and the paid ones, that go on from a run or mend a pull request, are not copied from a reading that is old.
 * The address of a check (`# see`) is no command: the step's own part has it as a link.
 */
export function waitingCommands(view: WorkView, w: WorkWaiting, stale: Stale | null): { commands: string[]; why: string | null } {
  const none = (why: string): { commands: string[]; why: string } => ({ commands: [], why })
  const s = w.kind === 'ruling' ? undefined : view.steps.find((x) => x.step === w.step)
  if (s?.ownership.known) {
    const { holders, offers } = s.ownership.value
    if (holders.length > 0) return none(`${list(holders.map((h) => h.who))} ${holders.length === 1 ? 'says they hold' : 'say they hold'} this step, so no command is offered.`)
    if (offers[0]) return none(`This step is offered to ${offers[0].to}, so no command is offered.`)
  }
  if (w.kind === 'answer' || w.kind === 'red') {
    if (s && !s.ownership.known) return none('Who holds this step is not known, so no command is offered.')
    if (stale) return none(`This is from an older reading. Read again before you ${w.kind === 'red' ? 'mend it' : 'go on with the run'}.`)
  }
  return { commands: w.commands.filter((c) => !c.startsWith('# see ')), why: null }
}

/** One of the conductor's lines as what is copied, and what it says beside that. */
export function commandLine(line: string): { command: string; note: string | null } {
  const again = /^then start it again: (.+)$/.exec(line)
  if (again) return { command: again[1] as string, note: 'Then start it again:' }
  const noted = /^(.*?)\s{3,}(?:\((.*)\)|# (.*))$/.exec(line)
  return noted ? { command: noted[1] as string, note: (noted[2] ?? noted[3]) as string } : { command: line, note: null }
}

export const needsWords = (view: WorkView, s: WorkStep): string => (s.needs.length === 0 ? 'nothing' : list(s.needs.map((n) => (n.kind === 'ruled' ? `the ruling ${n.name}` : named(view, n.name)))))

export function thenWords(view: WorkView, s: WorkStep): string {
  const next = view.steps.filter((x) => x.needs.some((n) => n.kind !== 'ruled' && n.name === s.step)).map(stepName)
  return next.length === 0 ? 'nothing after it' : list(next)
}

/** Who says they have it. It is what somebody said, never proof that anything runs. */
export function whoLines(view: WorkView, s: WorkStep, now: number): string[] {
  if (!s.ownership.known) return [`Not known: ${s.ownership.why}`]
  const o = s.ownership.value
  const said = (at: number): string => `${sinceWords(now - at)}${now - at > view.oldAfter ? ', which is old and still counts' : ''}`
  const words = (w: string): string => (w.trim() === '' ? '' : `\n${w}`)
  const out = [
    ...o.holders.map((h) => `${h.who} says they have it, said ${said(h.at)}${words(h.words)}`),
    ...o.offers.map((f) => `Offered to ${f.to} by ${f.by} ${said(f.at)}, not accepted${words(f.words)}`),
    ...o.trouble.map((t) => t.text),
  ]
  return out.length > 0 ? out : ['Nobody says they hold it']
}

const SOURCES = { records: 'the records', 'pull requests': 'GitHub', 'engine runs': 'the engine runs' } as const

/** When each source was read, and which could not be. */
export const readWords = (view: WorkView, now: number): string => view.sources.map((s) => `${SOURCES[s.source].replace(/^the /, '')} ${s.known ? '' : 'not known, asked '}${sinceWords(now - s.at)}`).join(', ')

/** What is not known, since when, and what is still current. */
export function notes(view: WorkView, stale: Stale | null, now: number): string[] {
  const out: string[] = []
  if (stale) {
    const kept = `What is shown was read ${sinceWords(now - stale.read)}, and no start is offered from it.`
    if (stale.away) out.push(`The inbox ${now - stale.at < 5000 ? 'stopped answering just now' : `has not answered for ${ago(now - stale.at)}`}. ${kept}`)
    else out.push(`The last reading failed ${sinceWords(now - stale.at)}: ${bare(stale.why)}. ${kept}`)
  }
  const current = view.sources.filter((s) => s.known).map((s) => SOURCES[s.source])
  // Said in one order, however the view lists them.
  current.sort((a, b) => [SOURCES['engine runs'], SOURCES.records, SOURCES['pull requests']].indexOf(a) - [SOURCES['engine runs'], SOURCES.records, SOURCES['pull requests']].indexOf(b))
  const still = current.length === 0 ? '' : ` ${list(current).replace(/^./, (c) => c.toUpperCase())} ${current.length === 1 && current[0] === 'GitHub' ? 'is' : 'are'} current.`
  for (const s of view.sources) {
    if (s.known) {
      if (s.cut) out.push('The pull request list is cut at its limit, so a branch that was not asked for by name may have more.')
      continue
    }
    const asked = sinceWords(now - s.at)
    const why = bare(s.why ?? 'no reason is given')
    if (s.source === 'pull requests') out.push(`GitHub did not answer ${asked}, so what has landed is not known: ${why}.${still}`)
    else if (s.source === 'engine runs') out.push(`Not all engine runs could be read ${asked}: ${why}.${still}`)
    else out.push(`Not all of the records could be read ${asked}: ${why}.${still}`)
  }
  return [...out, ...view.problems.map((p) => p.text)]
}

/** The entry of the page's address or click that stays chosen: 'step:<id>' or 'item:<key>'. */
export function pickOf(view: WorkView, chosen: string | null): string | null {
  if (chosen !== null) {
    if (view.steps.some((s) => `step:${s.step}` === chosen)) return chosen
    if (view.waiting.items.some((w) => `item:${itemKey(w)}` === chosen)) return chosen
  }
  const looks = looksOf(view)
  const first = (is: Is): string | undefined => view.steps.find((s) => looks.get(s.step)?.is === is)?.step
  const needing = first('stopped') ?? first('review') ?? first('running')
  if (needing !== undefined) return `step:${needing}`
  const w = view.waiting.items[0]
  if (w) return w.step === null ? `item:${itemKey(w)}` : `step:${w.step}`
  const step = first('ready') ?? view.steps[0]?.step
  return step === undefined ? null : `step:${step}`
}

// ---------- the rows ----------

/** The go-ahead there is or was last, where it is this build's. */
export const aheadOf = (a: Ahead | null, b: BuildName): Ahead | null => (a !== null && a.project === b.project && a.program === b.name ? a : null)

/** Whether one that is over left a step that is not done. */
export const leftOver = ({ live, left }: Ahead, view: WorkView | null): boolean => !live && (view === null ? left.length > 0 : view.steps.some((s) => left.includes(s.step) && s.eligibility.kind !== 'done'))
/** Whether it waits on you then: it stopped, or a start of the inbox ended it. That it was given so long, or that you ended it, you know. */
export const stopWaits = (a: Ahead, view: WorkView | null): boolean => (a.ended?.how === 'stop' || a.ended?.how === 'restart') && leftOver(a, view)

export type RowWords = { text: string; tone: 'plain' | 'warm' | 'clay' }

/** What a row says: what waits, or until its view is read how many steps the program has. Before it, a go-ahead that is live or stopped. */
export function rowWords(row: WorkProgramRow, held: Held | undefined, ahead: Ahead | null = null): RowWords {
  const mine = aheadOf(ahead, row)
  const stopped = mine !== null && stopWaits(mine, held?.answer?.known ? held.answer.view : null)
  const { text, tone } = plainWords(row, held, stopped ? 1 : 0)
  if (mine?.live) return { text: `Go-ahead until ${clock(mine.look.until)} · ${text}`, tone }
  return stopped ? { text: `Go-ahead stopped · ${text}`, tone: tone === 'plain' ? 'warm' : tone } : { text, tone }
}
function plainWords(row: WorkProgramRow, held: Held | undefined, more: number): RowWords {
  if (row.trouble?.is === 'unreadable') return { text: 'Cannot be read', tone: 'clay' }
  if (row.trouble?.is === 'split') return { text: 'In two versions', tone: 'clay' }
  const a = held?.answer
  if (!held || !a) return { text: row.steps === null ? 'Not known' : `${row.steps} ${row.steps === 1 ? 'step' : 'steps'}`, tone: 'plain' }
  if (!a.known) return { text: 'Not known', tone: 'clay' }
  const n = a.view.waiting.items.length + more
  const unsure = unsureOf(a.view)
  const stale = staleOf(held) !== null
  const red = a.view.waiting.items.filter((w) => w.kind === 'red').length
  const mend = red === 0 ? '' : `, ${small(red)} to mend`
  if (n > 0) return { text: `${things(n)} ${stale ? 'waited' : n === 1 ? 'waits' : 'wait'} on you${mend}${unsure ? ', maybe more' : ''}`, tone: 'warm' }
  if (unsure) return { text: 'Not all is known', tone: 'clay' }
  return { text: stale ? 'Nothing waited on you' : 'Nothing waits on you', tone: 'plain' }
}
