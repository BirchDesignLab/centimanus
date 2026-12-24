// What the later view of the work says is outstanding, who has the next move, and what is clear. Only
// what a source shows: an open pull request is no decision of the developer's, and nobody is named who
// did not say it themselves or was not offered it. Pure.

import { keyOf } from '../ids.ts'
import type { StepView, View } from '../work/view.ts'
import { entry, nameOf, sorted } from './facts.ts'
import type { Entry } from './facts.ts'

/** `before`: whether the earlier observation showed it too. */
export type Decision = Entry & { before: 'yes' | 'no' | 'not known' }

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
export type Next = Entry & { move: Move; who: string[] }

// ---------- decisions ----------

type Asked = { id: string; entry: Entry }

function decisionsIn(view: View): Asked[] {
  const out: Asked[] = []
  const rulings = new Map<string, StepView[]>()
  for (const s of view.steps) {
    const state = s.eligibility
    const name = nameOf(s)
    const say = (kind: string, id: string[], text: string, urls: string[] = []): unknown => out.push({ id: JSON.stringify([kind, name, ...id]), entry: entry(kind, name, `${name}: ${text}`, { refs: [keyOf(s.change)], urls }) })
    if (state.kind === 'ready' && state.owner === 'developer') say('to do', [], `it is the developer's own to do: ${state.reason}`)
    if (state.kind === 'stopped' && state.asks.length > 0) say('question', [state.runId, ...state.asks], `engine run ${state.runId} stopped and asks: ${state.asks.join(' | ')}`)
    else if (state.kind === 'stopped' && state.stopPoint !== null) say('question', [state.runId, state.stopPoint], `engine run ${state.runId} stopped at "${state.stopPoint}", with no question of its own`)
    if (state.kind !== 'waits') continue
    for (const b of state.blockers) {
      if (b.on === 'ruling') rulings.set(b.ruling ?? b.need, [...(rulings.get(b.ruling ?? b.need) ?? []), s])
      if (b.on === 'pull-request') say('pull request to open', [b.runId ?? ''], b.text)
    }
  }
  for (const [ruling, steps] of rulings) {
    const names = sorted(steps.map(nameOf))
    const more = steps.some((s) => s.eligibility.kind === 'waits' && s.eligibility.blockers.some((b) => b.on !== 'ruling'))
    out.push({ id: JSON.stringify(['ruling', ruling]), entry: entry('ruling', names.length === 1 ? (names[0] as string) : null, `the ruling "${ruling}" has not been made, and ${names.join(', ')} ${names.length === 1 ? 'needs' : 'need'} it${more ? ', among other things' : ''}`, { refs: steps.map((s) => keyOf(s.change)) }) })
  }
  return out
}

export function decisionsOf(b: View | null, a: View): Decision[] {
  const before = new Set(b === null ? [] : decisionsIn(b).map((d) => d.id))
  // Where a step stood was not known: whether this was outstanding then is not known either.
  const dim = new Set(b === null ? [] : b.steps.filter((s) => s.eligibility.kind === 'not known').map((s) => keyOf(s.change)))
  return decisionsIn(a).map(({ id, entry: e }) => ({ ...e, before: before.has(id) ? 'yes' : b === null || e.refs.some((r) => dim.has(r)) ? 'not known' : 'no' }))
}

// ---------- the next move ----------

const REVIEW = 'Nothing read says who reviews it, or whether anybody approved it'

function nextOf(s: StepView, view: View): Next | null {
  const state = s.eligibility
  if (state.kind === 'done') return null
  const name = nameOf(s)
  const is = (move: Move, who: string[], text: string, records: number[] = [], urls: string[] = []): Next => ({ ...entry('next', name, `${name}: ${text}`, { refs: [keyOf(s.change)], records, urls }), move, who: sorted(who) })
  const stands = state.kind === 'not known' ? `where it stands is ${state.reason}` : `it is ${state.kind} by the conductor's rules`
  if (!s.ownership.known) return is('cannot be told', [], `who holds it is not known: ${s.ownership.why}`)

  const o = s.ownership.value
  const who = o.holders.map((h) => h.who)
  const records = [...o.holders, ...o.offers].flatMap((x) => x.records)
  // A word about another commit says nothing about this one, and its sayer still holds the work.
  const stale = s.freshness.statements.some((t) => t.says === 'accept' && t.about === 'another revision') ? ', said of another commit than its head now and so no word about this one' : ''
  const holds = o.holders.length === 0 ? 'nobody says they hold it' : `${sorted(who).join(' and ')} ${new Set(who).size === 1 ? 'says' : 'say'} they hold it (request ${sorted(o.holders.map((h) => h.request)).join(', ')}${stale})`
  const waits = state.reason.replace(/^waits: /, 'it waits: ')
  const urls = s.evidence.pulls.known ? s.evidence.pulls.value.filter((p) => p.state === 'OPEN').map((p) => p.url) : []

  const doubts = [...o.trouble, ...view.problems]
  if (doubts.length > 0) return is('cannot be told', who, `${holds}, and what was said does not add up: ${sorted(doubts.map((t) => t.text)).join('; ')}`, [...records, ...doubts.flatMap((t) => t.records ?? [])])
  if (state.kind === 'not known') return is('cannot be told', who, `${holds}, and ${stands}`, records)
  if (urls.length > 0) return is('cannot be told', who, `${holds}, and a pull request is open. ${REVIEW}, so whose move is next cannot be told`, records, urls)

  if (o.holders.length > 0) {
    if (o.offers.length > 0) return is('cannot be told', who, `${holds}, and it is offered to ${sorted(o.offers.map((f) => f.to)).join(' and ')} as well`, records)
    if (state.kind === 'waits') return is('waits', who, `${holds}, and ${waits}`, records)
    return is('holder', who, `${holds}, by their own word; ${stands}`, records)
  }
  if (s.process.seen === 'live' || s.process.seen === 'not known') {
    const back = o.released.length > 0
    const offered = o.offers.length === 0 ? '' : `, and it is offered to ${sorted(o.offers.map((f) => f.to)).join(' and ')}`
    return is(back || offered !== '' || s.process.seen === 'not known' ? 'cannot be told' : 'run', [], `${back ? `it was given back (request ${sorted(o.released).join(', ')}), and yet` : `${holds}, and`} ${s.process.text}${offered}`, [...records, ...o.named.flatMap((n) => n.records)])
  }
  if (o.offers.length > 0) {
    const to = sorted(o.offers.map((f) => f.to))
    return is(to.length === 1 ? 'offered' : 'cannot be told', to, `it is offered to ${to.join(' and ')} (request ${sorted(o.offers.map((f) => f.request)).join(', ')}), who ${to.length === 1 ? 'has' : 'have'} not accepted; ${stands}`, records)
  }
  if (state.kind === 'ready' && state.owner === 'developer') return is('developer', [], `it is the developer's own to do: ${state.reason}`)
  if (state.kind === 'waits') return is('waits', [], `${holds}, and ${waits}`)
  if (state.kind === 'running') return is('run', [], `${holds}, and ${state.reason}`)
  if (state.kind === 'stopped') return is('cannot be told', [], `${holds}, and ${state.reason}. Nothing says who goes on with it`)
  // Ready: the view says whether a start is clear, and if not, why.
  return is('nobody', [], `${holds}, and ${s.dispatch.answer === 'clear' ? 'a start of it is clear' : `a start of it is withheld: ${sorted(s.dispatch.reasons.map((r) => `${r.source}: ${r.text}`)).join('; ')}`}`, s.dispatch.reasons.flatMap((r) => r.records ?? []))
}

export const nextIn = (view: View): Next[] => view.steps.flatMap((s) => nextOf(s, view) ?? [])

// ---------- what may go on by itself ----------

/** The steps the view itself says are clear. No command is given: `atlas work` is read again before a start. */
export const clearIn = (view: View): Entry[] =>
  view.steps.flatMap((s) => (s.dispatch.answer === 'clear' ? [entry('clear', nameOf(s), `${nameOf(s)}: ${s.eligibility.reason}, nobody holds it or is offered it, and nothing read stands against it`, { refs: [keyOf(s.change)] })] : []))
