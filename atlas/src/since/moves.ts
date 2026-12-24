// What the later view of the work says is outstanding, who has the next move, and what is clear. Only
// what a source shows: an open pull request is no decision of the developer's, and nobody is named who
// did not say it themselves or was not offered it. The work can have been read long before the rest of the
// observation, so each entry has when that was, and what was read of a pull request since counts against
// what the work says. It never adds a move, a decision or a clear. Pure.

import { keyOf } from '../ids.ts'
import type { StepView, View } from '../work/view.ts'
import { entry, idText, nameOf, people, pullText, short, sorted, standsText, told, unseen, when, workRead } from './facts.ts'
import type { Entry, Index, Pull } from './facts.ts'

/** `before`: whether the earlier observation showed it too. `read`: when the work was read that shows it. */
export type Decision = Entry & { before: 'yes' | 'no' | 'not known'; read: number }

/**
 * Whose move is next, by the assignments and the conductor's state:
 *   holder          one says they hold it, and nothing says otherwise
 *   offered         it is offered to one, who has not accepted
 *   developer       it is the developer's own step, and its needs hold
 *   run             an engine run is at it, and nobody says they hold it
 *   waits           what it needs is not there yet
 *   nobody          nobody holds it or is offered it
 *   cannot be told  what was read does not say. `who` still names those who say they hold it
 */
export type Move = 'holder' | 'offered' | 'developer' | 'run' | 'waits' | 'nobody' | 'cannot be told'
export type Next = Entry & { move: Move; who: string[]; read: number }

// ---------- decisions ----------

const REVIEWS = ['review to rule on', 'fresh review'] as const

type Asked = { id: string; step: StepView | null; entry: Entry }

// The review of the engine's that a step stands at and that did not approve it. The conductor says it of a
// stopped step. Beside an open pull request it has only words, so there it is the newest run of the step's
// own folder, if that is such a review: a run after it may have answered it.
function reviewLeft(s: StepView): { run: string; next: string; why: string | null } | null {
  const state = s.eligibility
  if (state.kind === 'stopped') return state.review !== undefined && (state.next === 'adjudicate' || state.next === 'fresh-review') ? { run: state.runId, next: state.next, why: state.review.why } : null
  if (state.kind !== 'in review' || !s.evidence.runs.known) return null
  const newest = s.evidence.runs.value.find((r) => r.folder === s.process.lookedIn[0] && r.is !== 'never began')
  return newest?.review === undefined ? null : { run: newest.run, ...newest.review }
}

function decisionsIn(view: View): Asked[] {
  const out: Asked[] = []
  const rulings = new Map<string, StepView[]>()
  for (const s of view.steps) {
    const state = s.eligibility
    const change = nameOf(s)
    const say = (kind: string, id: string[], text: string, urls: string[] = []): unknown => out.push({ id: JSON.stringify([kind, change, ...id]), step: s, entry: entry(kind, change, `${idText(change)}: ${text}`, { refs: [keyOf(s.change)], urls }) })
    if (state.kind === 'ready' && state.owner === 'developer') say('to do', [], `it is the developer's own to do: ${told(state.reason)}`)
    const left = reviewLeft(s)
    if (left !== null) {
      const said = `engine run ${idText(left.run)} is a review that did not approve it${left.why ? `: ${told(left.why)}` : ', with no reason given'}`
      if (left.next === 'adjudicate') say(REVIEWS[0], [left.run], `${said}. What becomes of its findings is to be decided`)
      else say(REVIEWS[1], [left.run], `${said}. It asks for a fresh review`)
    } else if (state.kind === 'stopped' && state.asks.length > 0) say('question', [state.runId, ...state.asks], `engine run ${idText(state.runId)} stopped and asks: ${state.asks.map(told).join(' and ')}`)
    else if (state.kind === 'stopped' && state.stopPoint !== null) say('question', [state.runId, state.stopPoint], `engine run ${idText(state.runId)} stopped at ${told(state.stopPoint)}, with no question of its own`)
    if (state.kind !== 'waits') continue
    for (const b of state.blockers) {
      if (b.on === 'ruling') rulings.set(b.ruling ?? b.need, [...(rulings.get(b.ruling ?? b.need) ?? []), s])
      if (b.on === 'pull-request') say('pull request to open', [b.runId ?? ''], `its pull request is to be opened: ${told(b.text)}`)
    }
  }
  for (const [ruling, steps] of rulings) {
    const names = sorted(steps.map(nameOf))
    const need = names.map(idText).join(', ')
    const more = steps.some((s) => s.eligibility.kind === 'waits' && s.eligibility.blockers.some((b) => b.on !== 'ruling'))
    out.push({ id: JSON.stringify(['ruling', ruling]), step: null, entry: entry('ruling', names.length === 1 ? (names[0] as string) : null, `the ruling ${told(ruling)} has not been made, and ${need} ${names.length === 1 ? 'needs' : 'need'} it${more ? ', among other things' : ''}`, { refs: steps.map((s) => keyOf(s.change)) }) })
  }
  return out
}

export function decisionsOf(b: View | null, a: View, index: Index): { decisions: Decision[]; against: Entry[] } {
  const before = new Set(b === null ? [] : decisionsIn(b).map((d) => d.id))
  // Where a step stood was not known: whether this was outstanding then is not known either.
  const dim = new Set(b === null ? [] : b.steps.filter((s) => s.eligibility.kind === 'not known').map((s) => keyOf(s.change)))
  const read = workRead(a)
  const out: { decisions: Decision[]; against: Entry[] } = { decisions: [], against: [] }
  for (const { id, step, entry: e } of decisionsIn(a)) {
    const later = step === null ? [] : unseen(step, index)
    const toOpen = e.kind === 'pull request to open' ? later : []
    // One merged or closed since may have ended it. One opened does not.
    const review = REVIEWS.some((k) => k === e.kind) ? later.filter((p) => p.state !== 'open') : []
    if (step !== null && toOpen.length > 0) out.against.push(against(step, toOpen, index, read, 'has its pull request still to be opened', 'whether one is still to be opened'))
    else if (step !== null && review.length > 0) out.against.push(against(step, review, index, read, 'has a review of it to be answered', 'whether that still waits'))
    else out.decisions.push({ ...e, before: before.has(id) ? 'yes' : b === null || e.refs.some((r) => dim.has(r)) ? 'not known' : 'no', read })
  }
  return out
}

const pullsText = (pulls: Pull[], index: Index): string => sorted(pulls.map((p) => pullText(index.pulls.get(p.url)))).join(' and ')

// Something the work view says, and what else was read that stands against it.
const against = (s: StepView, pulls: Pull[], index: Index, read: number, has: string, unknown: string): Entry =>
  entry('not as the work has it', nameOf(s), `${idText(nameOf(s))}: the work, read ${when(read)}, ${has}, but ${pullsText(pulls, index)}. So ${unknown} is not known`, { refs: [keyOf(s.change)], urls: pulls.map((p) => p.url) })

// ---------- the next move ----------

const REVIEW = "GitHub's reviews are not read, so nothing says who reviews it, or whether anybody approved it there"

function nextOf(s: StepView, view: View, index: Index): Next | null {
  const state = s.eligibility
  if (state.kind === 'done') return null
  const read = workRead(view)
  const is = (move: Move, who: string[], text: string, records: number[] = [], urls: string[] = []): Next => ({ ...entry('next', nameOf(s), `${idText(nameOf(s))}: ${text}`, { refs: [keyOf(s.change)], records, urls }), move, who: sorted(who), read })
  const stands = standsText(state)
  if (!s.ownership.known) return is('cannot be told', [], `who holds it is not known: ${told(s.ownership.why)}`)

  const o = s.ownership.value
  const who = o.holders.map((h) => h.who)
  const records = [...o.holders, ...o.offers].flatMap((x) => x.records)
  // A word about another commit says nothing about this one, and its sayer still holds the work.
  const head = index.heads.get(nameOf(s))
  const of = sorted(o.holders.flatMap((h) => h.revisions))
  const about = of.length === 0 || head === undefined || (head.known && o.holders.every((h) => h.revisions.length === 0 || h.revisions.includes(head.value.id)))
    ? ''
    : head.known ? `, said of another commit than its head, ${short(head.value.id)} as read ${when(head.value.read)}, and so no word about that one` : `, said of ${of.map(short).join(' and ')}, and whether that is its head is not known`
  const requests = (xs: { request: string }[]): string => sorted(xs.map((x) => idText(x.request))).join(', ')
  const holds = o.holders.length === 0 ? 'nobody says they hold it' : `${people(who)} ${new Set(who).size === 1 ? 'says' : 'say'} they hold it (request ${requests(o.holders)}${about})`

  const doubts = [...o.trouble, ...view.problems]
  if (doubts.length > 0) return is('cannot be told', who, `${holds}, and what was said does not add up: ${sorted(doubts.map((t) => told(t.text))).join('; ')}`, [...records, ...doubts.flatMap((t) => t.records ?? [])])
  const pulls = unseen(s, index)
  if (pulls.length > 0) return is('cannot be told', who, `${holds}, and ${pullsText(pulls, index)}, which is not as the work has it. So whose move is next cannot be told`, records, pulls.map((p) => p.url))
  if (state.kind === 'not known') return is('cannot be told', who, `${holds}, and ${stands}`, records)
  const urls = s.evidence.pulls.known ? s.evidence.pulls.value.filter((p) => p.state === 'OPEN').map((p) => p.url) : []
  // The conductor's words beside the merge, which begin as the end of its sentence.
  const own = state.kind === 'in review' && state.note !== undefined ? ` The conductor says of the engine's own review: ${told(state.note.replace(/^[;, ]+/, ''))}.` : ''
  if (urls.length > 0) return is('cannot be told', who, `${holds}, and a pull request is open.${own} ${REVIEW}. So whose move is next cannot be told`, records, urls)

  const offeredTo = o.offers.length === 0 ? '' : `it is offered to ${people(o.offers.map((f) => f.to))}`
  if (o.holders.length > 0) {
    if (offeredTo !== '') return is('cannot be told', who, `${holds}, and ${offeredTo} as well`, records)
    return is(state.kind === 'waits' ? 'waits' : 'holder', who, `${holds}, by their own word; ${stands}`, records)
  }
  if (s.process.seen === 'live' || s.process.seen === 'not known') {
    const back = o.released.length > 0
    return is(back || offeredTo !== '' || s.process.seen === 'not known' ? 'cannot be told' : 'run', [], `${back ? `it was given back (request ${sorted(o.released.map(idText)).join(', ')}), and yet something may be at it` : `${holds}, and something may be at it`}: ${told(s.process.text)}${offeredTo === '' ? '' : `. And ${offeredTo}`}`, [...records, ...o.named.flatMap((n) => n.records)])
  }
  if (offeredTo !== '') {
    const to = sorted(o.offers.map((f) => f.to))
    return is(to.length === 1 ? 'offered' : 'cannot be told', to, `${offeredTo} (request ${requests(o.offers)}), who ${to.length === 1 ? 'has' : 'have'} not accepted; ${stands}`, records)
  }
  if (state.kind === 'ready' && state.owner === 'developer') return is('developer', [], `it is the developer's own to do: ${told(state.reason)}`)
  if (state.kind === 'waits') return is('waits', [], `${holds}, and ${stands}`)
  if (state.kind === 'running') return is('run', [], `${holds}, and ${stands}`)
  if (state.kind === 'stopped') return is('cannot be told', [], `${holds}, and ${stands}. Nothing says who goes on with it`)
  // Ready: the view says whether a start is clear, and if not, why.
  return is('nobody', [], `${holds}, and ${s.dispatch.answer === 'clear' ? 'a start of it is clear' : `a start of it is withheld: ${sorted(s.dispatch.reasons.map((r) => `${r.source}: ${told(r.text)}`)).join('; ')}`}`, s.dispatch.reasons.flatMap((r) => r.records ?? []))
}

export const nextIn = (view: View, index: Index): Next[] => view.steps.flatMap((s) => nextOf(s, view, index) ?? [])

// ---------- what may go on by itself ----------

/**
 * The steps the view itself says are clear, but for those that something else in the observation stands
 * against. No command is given: `atlas work` is read again before a start.
 */
export function clearIn(view: View, index: Index): { clear: Entry[]; against: Entry[] } {
  const read = workRead(view)
  const out: { clear: Entry[]; against: Entry[] } = { clear: [], against: [] }
  for (const s of view.steps) {
    if (s.dispatch.answer !== 'clear') continue
    const pulls = unseen(s, index)
    if (pulls.length > 0) out.against.push(against(s, pulls, index, read, 'has a start of it clear', 'whether a start is clear'))
    else out.clear.push(entry('clear', nameOf(s), `${idText(nameOf(s))}: clear as the work was read ${when(read)}: nobody held it or was offered it, and nothing the work shows stood against a start`, { refs: [keyOf(s.change)] }))
  }
  return out
}
