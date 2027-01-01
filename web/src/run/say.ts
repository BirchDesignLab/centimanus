// A run in words, at a moment. Each function takes a Moment and returns plain text, no markup.
// The words say what the records say: a check "said no", never "failed"; a run whose status is
// completed "ended"; nothing is said about what comes next.

import type { Run } from '../../../server/src/types.ts'
import { clock } from '../time.ts'
import { duration, spell, tokenCount } from '../words.ts'
import { type Agent, type Kind, type Moment, endOf, taskOf, type TaskAccount, tokensOf } from './model.ts'

const cap = (s: string): string => (s ? s[0]!.toUpperCase() + s.slice(1) : s)
const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many)
const list = (xs: string[]): string => {
  const u = [...new Set(xs)]
  return u.length < 2 ? u.join('') : `${u.slice(0, -1).join(', ')} and ${u[u.length - 1]}`
}
const sum = (agents: Agent[]): number => agents.reduce((n, a) => n + tokensOf(a), 0)
export const pct = (v: number): string => (v > 0 && v < 0.005 ? '<1%' : `${Math.round(v * 100)}%`)
const isCheck = (a: Agent): boolean => a.side === 'check'
const saidNo = (a: Agent): boolean => a.state === 'returned' && a.outcome === 'fail'

// A seat the way a sentence names it: "verify head", "ruler review", "re-review".
const seatWords = (seat: string): string => seat.replace(/-/g, ' ').replace(/^re /, 're-')

// "the fixer of task 3", "the writer in Research", "an unnamed agent".
function who(m: Moment, a: Agent): string {
  const c = m.chapters[a.chapter]
  const where = c ? (c.isTask ? ` of ${c.title.toLowerCase()}` : ` in ${c.title}`) : ''
  return a.seat === 'agent' ? `an unnamed agent${where}` : `the ${seatWords(a.seat)}${where}`
}

// When an agent's record became visible.
const seenOf = (m: Moment, a: Agent): number => a.seenAt ?? a.end ?? a.start ?? m.t

const tokensSaid = (a: Agent): string => (a.usageKnown ? tokenCount(tokensOf(a)) : 'tokens not recorded')

// The tokens of a group of agents. An agent whose tokens are not recorded is never said as zero:
// with none recorded the group reads "tokens not recorded"; with some, the recorded figure and how
// many are not.
const unknownOf = (agents: Agent[]): number => agents.filter((a) => !a.usageKnown).length
const noneKnown = (agents: Agent[]): boolean => agents.length > 0 && unknownOf(agents) === agents.length
const agentsWord = (n: number): string => `${spell(n)} ${plural(n, 'agent', 'agents')}`
function tokensOver(agents: Agent[]): string {
  if (noneKnown(agents)) return 'tokens not recorded'
  const n = unknownOf(agents)
  return `${tokenCount(sum(agents))}${n ? ` with ${agentsWord(n)} not recorded` : ''}`
}

// The run part's warm line: only a run the vendor said was killed or failed.
export interface Warm {
  text: string
  since: number
}

export function needs(m: Moment): Warm[] {
  const r = m.run
  if (r.state !== 'ended' || r.endedAt === null) return []
  if (r.status === 'killed' || r.status === 'failed') return [{ text: endedLine(r), since: r.endedAt }]
  return []
}

// One line for the sheet's plate per need one of the run's agents raised that still stands. The
// plate shows the need, how long it has waited and where to answer it; this names who raised it.
export function raisedBy(m: Moment): Array<{ agentId: string; text: string }> {
  return m.stops
    .filter((s) => s.until === null)
    .sort((a, b) => a.at - b.at)
    .map((s) => {
      const a = m.agents.find((x) => x.id === s.agentId)
      return { agentId: s.agentId, text: a ? `Raised by ${who(m, a)}, in the run below.` : 'Raised by an agent in the run below.' }
    })
}

// What the records hold for the developer, oldest first. Counted as the list line counts it: per
// agent, one each for questions, a stop, things marked, and a failure or no report.
export interface LookAt {
  count: number
  items: string[]
}

export function toLookAt(m: Moment): LookAt {
  const items: Array<{ at: number; text: string }> = []
  let count = 0
  const failed: Agent[] = []
  const unended: Agent[] = []
  const lost: Agent[] = []
  for (const a of m.agents) {
    const at = seenOf(m, a)
    const name = cap(who(m, a))
    if (a.asks > 0) items.push({ at, text: `${name} returned ${spell(a.asks)} ${plural(a.asks, 'question', 'questions')}.` })
    if (a.held !== null) items.push({ at, text: `${name} stopped, ${a.held === 'blocked' ? 'blocked' : 'needing context'}.` })
    if (a.wants > 0) items.push({ at, text: `${name} marked ${spell(a.wants)} ${plural(a.wants, 'thing', 'things')} for you.` })
    // A seat that was refused a tool use did not simply succeed.
    const refused = a.denials ?? 0
    if (refused > 0) items.push({ at, text: `${name} was refused ${spell(refused)} ${plural(refused, 'tool use', 'tool uses')}.` })
    count += (a.asks > 0 ? 1 : 0) + (a.held !== null ? 1 : 0) + (a.wants > 0 ? 1 : 0) + (refused > 0 ? 1 : 0)
    if (a.state === 'failed') failed.push(a)
    if (a.state === 'lost') lost.push(a)
    if (a.unended) unended.push(a)
  }
  const group = (agents: Agent[], said: string): void => {
    if (!agents.length) return
    count += agents.length
    const n = agents.length
    items.push({ at: Math.min(...agents.map((a) => seenOf(m, a))), text: `${cap(spell(n))} ${plural(n, 'agent', 'agents')} ${said}.` })
  }
  group(failed, 'failed')
  group(lost, 'never reported a result')
  if (unended.length) {
    count += unended.length
    const n = unended.length
    items.push({ at: Math.min(...unended.map((a) => seenOf(m, a))), text: `${cap(spell(n))} ${plural(n, 'agent left a process that may', 'agents left processes that may')} still be running.` })
  }
  return { count, items: items.sort((a, b) => a.at - b.at).map((i) => i.text) }
}

// How the engine said a run ended, where it said so: its own words, not the vendor's statuses.
const ENGINE_ENDED: Record<string, string> = {
  returned: 'The run ended.',
  threw: 'The script threw.',
  precondition: 'The run stopped at precondition.',
  capped: 'The run reached its cap on attempts.',
  interrupted: 'The run was ended by you.',
  broke: 'The engine broke.',
  unkept: 'The script returned, but its result could not be kept.',
}

// The first line of the reason the engine gave, cut at 200 characters, with one full stop at its end.
function reasonLine(why: string): string {
  const first = (why.split(/\r\n|\r|\n/)[0] ?? '').trim()
  let cut = first.slice(0, 200)
  while (cut.endsWith('.') || cut.endsWith(' ')) cut = cut.slice(0, -1)
  return cut
}

function endedLine(r: Run): string {
  if (r.source === 'engine' && r.how !== null) {
    if (r.how === 'interrupted' && r.endedWhy) {
      const why = reasonLine(r.endedWhy)
      return why ? `The engine ended the run: ${why}.` : 'The engine ended the run.'
    }
    if (Object.hasOwn(ENGINE_ENDED, r.how)) return ENGINE_ENDED[r.how]!
    return 'The run ended in a way this inbox does not know.'
  }
  if (r.status === 'killed') return 'The run was killed.'
  if (r.status === 'failed') return 'The run failed.'
  return 'The run ended.'
}

// The newest moment some agent was billed: the end of the latest slice given, or the run's start.
function lastBilled(m: Moment): number {
  const from = m.run.startedAt
  if (from === null) return m.t
  let last = from
  for (const a of m.agents) {
    const b = a.burn[a.burn.length - 1]
    if (b) last = Math.max(last, from + (b[0] + 1) * m.run.slice)
  }
  return last
}

// Which task and which step, as sayLive's first sentence.
function stepLine(m: Moment): string {
  const live = m.agents.filter((a) => a.state === 'running')
  const working = new Set(live.map((a) => a.chapter))
  const active = m.chapters.filter((c) => working.has(c.k))
  if (active.length > 1 && active.every((c) => c.isTask)) {
    const counts = new Map<string, number>()
    for (const c of active) counts.set(c.title, (counts.get(c.title) ?? 0) + 1)
    const names = [...counts].map(([name, n]) => n === 1 ? name : `${spell(n)} runs of ${name}`)
    return `${cap(list(names))} are under way.`
  }
  const ch = live.length ? active.at(-1) : m.chapters.findLast((c) => c.start <= m.t && !taskOf(m, c.k).ended)
  if (ch && ch.isTask) {
    const T = ch.title
    const here = live.filter((a) => a.chapter === ch.k)
    const mk = here.filter((a) => !isCheck(a))
    const ck = here.filter(isCheck)
    const { rounds } = taskOf(m, ch.k)
    const cur = here.length ? here[here.length - 1]!.round : 0
    const nth = (r: number): string => spell(rounds.indexOf(r) + 1)
    const noes = (r: number | 'pre'): string[] => ch.agents.filter((a) => isCheck(a) && saidNo(a) && a.round === r).map((a) => seatWords(a.seat))
    if (mk.length && cur === 0) return `${T} is being built.`
    if (mk.length && cur === 'pre') return `${T}: a fixer is at work before the checks begin.`
    if (mk.length && typeof cur === 'number') {
      const i = rounds.indexOf(cur)
      const said = noes(i > 0 ? rounds[i - 1]! : 0)
      return `${T}, fix round ${nth(cur)}. ${said.length ? `The ${list(said)} said no; a` : 'A'} fixer is on it.`
    }
    if (ck.length) {
      const said = noes(cur)
      const checking = ck.length === 1 ? `The ${seatWords(ck[0]!.seat)} is` : `${cap(spell(ck.length))} are`
      const together = ck.length > 1 ? ' at once' : ''
      let s = typeof cur === 'number' && cur > 0 ? `${T}, fix round ${nth(cur)}. ${checking} checking the fix${together}.` : `${T} is built. ${checking} checking it${together}.`
      if (said.length) s += ` The ${list(said)} ${new Set(said).size > 1 ? 'have' : 'has'} already said no.`
      return s
    }
    return `${T}: between steps.`
  }
  if (!live.length) return `${ch ? `${ch.title}: b` : 'B'}etween steps.`
  const mk = live.filter((a) => a.side === 'make').length
  const ck = live.filter(isCheck).length
  let s = `${ch ? `${ch.title}. ` : ''}${cap(spell(live.length))} at work${live.length > 1 ? ' at once' : ''}`
  s += m.named && live.length > 1 ? `: ${spell(mk)} making, ${spell(ck)} checking.` : '.'
  return s
}

// The finished agents of a seat, before the moment, and how long each took.
function before(m: Moment, a: Agent): number[] {
  return m.agents.filter((b) => b !== a && b.seat === a.seat && b.state !== 'running' && b.start !== null && b.end !== null).map((b) => b.end! - b.start!)
}

// The longest-running seat at work, against the same seat earlier in this run.
function longestLine(m: Moment): string | null {
  const a = m.agents.filter((x) => x.state === 'running' && x.start !== null).sort((x, y) => x.start! - y.start!)[0]
  if (!a || a.start === null) return null
  const ran = m.t - a.start
  const name = a.seat === 'agent' ? 'longest-running agent' : seatWords(a.seat)
  let s = a.usageKnown ? `The ${name} has run ${duration(ran)} and used ${tokenCount(tokensOf(a))}.` : `The ${name} has run ${duration(ran)}; its tokens are not recorded.`
  if (a.seat === 'agent') return s
  const prev = before(m, a)
  if (prev.length >= 2) {
    const most = Math.max(...prev)
    const least = Math.min(...prev)
    if (ran > most) s += ` No ${seatWords(a.seat)} before it in this run took longer than ${duration(most)}.`
    else if (duration(least) === duration(most)) s += ` The ${spell(prev.length)} before it each took ${duration(most)}.`
    else s += ` The ${spell(prev.length)} before it took ${duration(least)} to ${duration(most)}.`
  } else if (prev.length === 1) s += ` The one before it took ${duration(prev[0]!)}.`
  return s
}

// What is happening now, as sayLive: the task and step, then the longest-running seat.
export function sayNow(m: Moment): string[] {
  const r = m.run
  if (r.state === 'ended') return [endedLine(r)]
  if (r.state === 'unconfirmed') {
    // For an engine run, the moment it was found not running stands where a session's end would.
    const out =
      r.unconfirmedWhy === 'session ended' && r.sessionEndedAt !== null
        ? r.source === 'engine'
          ? [`Not running since ${clock(r.sessionEndedAt)}: the engine stopped without ending this run.`, 'Its seats may still be running.']
          : [`Its session ended at ${clock(r.sessionEndedAt)}.`, "The run's end was not reported."]
        : [`No word of this run for ${duration(m.t - (r.lastWordAt ?? r.startedAt ?? m.t))}.`, 'Its end was not reported.']
    const open = m.agents.filter((a) => a.state === 'running')
    if (open.length === 1) out.push(`${cap(who(m, open[0]!))} had not returned when the record stops.`)
    else if (open.length > 1) out.push(`${cap(spell(open.length))} agents had not returned when the record stops.`)
    return out
  }
  if (!m.agents.length) return ['The run has been launched.', 'No agent has started.']
  const out = [stepLine(m)]
  const longest = longestLine(m)
  if (longest) out.push(longest)
  const quiet = m.t - lastBilled(m)
  if (quiet >= 5 * 60_000) out.push(`Nothing billed has been seen for ${duration(quiet)}.`)
  return out
}

// How a task's ending is counted, in the order the counts are said.
function endingWords(acc: TaskAccount): { order: number; words: string } {
  if (acc.ending === 'clean') return { order: 0, words: 'needed no fix' }
  if (acc.ending === 'fixed') {
    const n = acc.rounds.length
    return { order: n, words: `needed ${spell(n)} fix ${plural(n, 'round', 'rounds')}` }
  }
  if (acc.ending === 'no') return { order: 1000, words: 'ended on a no' }
  if (acc.ending === 'stopped') return { order: 1001, words: 'stopped' }
  if (acc.ending === 'no verdict') return { order: 1002, words: 'ended with no verdict' }
  return { order: 1003, words: 'under way' }
}

// The span of the run so far: to its end when it ended, to its last word when that was not reported.
function spanOf(m: Moment): number {
  const r = m.run
  const to = r.state === 'ended' && r.endedAt !== null ? r.endedAt : r.state === 'unconfirmed' ? (r.lastWordAt ?? m.t) : m.t
  return r.startedAt === null ? 0 : to - r.startedAt
}

// Most agents at work at once.
function peakOf(m: Moment): number {
  const ev: Array<[number, number]> = []
  for (const a of m.agents) {
    const end = endOf(a, m.t)
    if (a.start === null || end === null) continue
    ev.push([a.start, 1], [end, -1])
  }
  ev.sort((p, q) => p[0] - q[0] || p[1] - q[1])
  let c = 0
  let peak = 0
  for (const [, d] of ev) peak = Math.max(peak, (c += d))
  return peak
}

// Of an agent's time, the share of slices in which nothing of it was billed.
function idleOf(m: Moment, a: Agent): number {
  const end = endOf(a, m.t)
  const from = m.run.startedAt
  if (a.start === null || end === null || from === null) return 0
  const first = Math.floor((a.start - from) / m.run.slice)
  const last = Math.ceil((end - from) / m.run.slice) - 1
  const n = last - first + 1
  return n > 0 ? Math.max(0, 1 - a.burn.length / n) : 0
}

// The finished account, as sayDone: tasks and how they ended, making against checking, the standout.
export function sayDone(m: Moment): string[] {
  const A = m.agents
  if (!A.length) return ['No agent started.']
  const side = (g: Agent[], word: string): string => (noneKnown(g) ? `none recorded for ${word}` : `${tokenCount(sum(g))} ${word}`)
  const making = side(A.filter((a) => a.side === 'make'), 'making')
  const split = noneKnown(A) ? 'Tokens not recorded.' : `${tokensOver(A)}: ${making}, ${side(A.filter(isCheck), 'checking')}.`
  const span = duration(spanOf(m))
  const out: string[] = []
  const extra: string[] = []
  if (m.taskRun) {
    const n = m.chapters.length
    const counts = new Map<string, { order: number; words: string; n: number }>()
    for (const c of m.chapters) {
      const w = endingWords(taskOf(m, c.k))
      counts.set(w.words, { ...w, n: (counts.get(w.words)?.n ?? 0) + 1 })
    }
    const parts = [...counts.values()].sort((a, b) => a.order - b.order).map((w) => `${spell(w.n)} ${w.words}`)
    out.push(`${cap(spell(n))} ${plural(n, 'task', 'tasks')} in ${span}. ${cap(list(parts))}. ${split}`)

    // A check seat that said no in half the tasks or more.
    if (n >= 3) {
      const noes = new Map<string, Set<number>>()
      for (const a of A) if (isCheck(a) && saidNo(a) && a.chapter >= 0) noes.set(a.seat, (noes.get(a.seat) ?? new Set()).add(a.chapter))
      const top = [...noes.entries()].sort((a, b) => b[1].size - a[1].size)[0]
      if (top && top[1].size * 2 >= n) extra.push(`The ${seatWords(top[0])} said no in ${spell(top[1].size)} of ${spell(n)} tasks.`)
    }

    // A task whose checks took far longer than its building.
    let best: { score: number; s: string } | null = null
    for (const c of m.chapters) {
      const b = c.agents.find((a) => a.side === 'make' && a.round === 0 && a.state !== 'running' && a.start !== null && a.end !== null)
      if (!b) continue
      const built = b.end! - b.start!
      const rest = c.end - b.end!
      if (built > 0 && rest > 300_000 && rest >= 3 * built && (!best || rest / built > best.score)) {
        best = { score: rest / built, s: `${c.title} took ${duration(built)} to build and another ${duration(rest)} to get through its checks.` }
      }
    }
    if (best) extra.push(best.s)
  } else {
    const peak = peakOf(m)
    const lead = `${cap(spell(A.length))} ${plural(A.length, 'agent', 'agents')} in ${span}${peak > 1 ? `, as many as ${spell(peak)} at once` : ''}.`
    out.push(`${lead} ${m.named ? split : `${cap(tokensOver(A))}. This run did not name its seats, so nothing is sorted into making and checking.`}`)
  }

  // An agent that ran long and billed little of the time.
  const quiet = A.map((a) => ({ a, ran: (endOf(a, m.t) ?? 0) - (a.start ?? 0), idle: idleOf(m, a) }))
    .filter((x) => x.a.start !== null && x.a.usageKnown && x.ran >= 600_000 && x.idle >= 0.6)
    .sort((x, y) => y.ran - x.ran)[0]
  if (quiet) {
    const c = m.chapters[quiet.a.chapter]
    extra.push(`${c ? `${c.title}'s` : 'One'} ${seatWords(quiet.a.seat)} ran ${duration(quiet.ran)} and billed nothing for ${Math.round(quiet.idle * 100)}% of it.`)
  }
  if (!extra.length) {
    const big = A.filter((a) => a.usageKnown && a.start !== null).sort((a, b) => tokensOf(b) - tokensOf(a))[0]
    if (big && big.start !== null) {
      extra.push(`The largest single agent${big.seat !== 'agent' ? `, the ${seatWords(big.seat)},` : ''} used ${tokenCount(tokensOf(big))} in ${duration((endOf(big, m.t) ?? big.start) - big.start)}.`)
    }
  }
  return [...out, ...extra]
}

// One task's account, as sayChapter.
export function sayTask(m: Moment, k: number): string[] {
  const c = m.chapters[k]
  if (!c) return []
  const acc = taskOf(m, k)
  const As = c.agents
  const span = duration(c.end - c.start)
  if (!c.isTask) return [`${c.title}. ${cap(agentsWord(As.length))}, ${tokensOver(As)}, ${span}${acc.ended ? '' : ' so far'}.`]
  let one = `${c.title}.`
  const tail: string[] = []
  for (const r of [...new Set(As.map((a) => a.round))]) {
    const g = As.filter((a) => a.round === r)
    const mk = g.find((a) => a.side === 'make')
    const ck = g.filter(isCheck)
    const running = ck.filter((a) => a.state === 'running').length
    const noes = ck.filter(saidNo).map((a) => seatWords(a.seat))
    const took = mk && mk.start !== null ? duration((endOf(mk, m.t) ?? mk.start) - mk.start) : ''
    const on = mk ? (mk.usageKnown ? ` on ${tokenCount(tokensOf(mk))}` : ', tokens not recorded') : ''
    if (r === 0) {
      if (mk && mk.state === 'running') one += ` Building for ${took} so far, ${tokensSaid(mk)}.`
      else if (mk && mk.state === 'returned') one += ` Built in ${took}${on}.`
      else if (mk) one += ` The ${seatWords(mk.seat)} ran ${took}${on} and ${mk.state === 'failed' ? 'failed' : 'never reported a result'}.`
      if (ck.length) {
        // Those still checking are said as at work; those done are not said to have run at once.
        one += running ? ` ${cap(spell(running))} ${running > 1 ? 'are' : 'is'} checking it${running > 1 ? ' at once' : ''}` : ` ${cap(spell(ck.length))} checked it`
        one += noes.length ? `; the ${list(noes)} said no.` : running ? '.' : '; none said no.'
      }
    } else {
      const nth = typeof r === 'number' ? spell(acc.rounds.indexOf(r) + 1) : ''
      let q =
        r === 'pre'
          ? mk
            ? `A fix before the checks took ${took}${on}`
            : 'A fix before the checks'
          : mk
            ? mk.state === 'running'
              ? `Fix round ${nth} has run ${took}`
              : `Fix round ${nth} took ${took}${on}`
            : `Fix round ${nth}`
      if (noes.length) q += `; the ${list(noes)} said no`
      else if (running) q += `; ${spell(running)} still checking`
      tail.push(`${q}.`)
    }
  }
  if (acc.ended) tail.push(`Ended after ${span}${noneKnown(As) ? '; tokens not recorded' : ` on ${tokensOver(As)}`}.`)
  return [one, ...tail]
}

const KINDS: Kind[] = ['build', 'other', 'check', 'fix', 'recheck']
const KIND_WORD: Record<Kind, string> = { build: 'building', other: 'unnamed work', check: 'checking', fix: 'fixing', recheck: 'checking again' }

// How the tasks went, for the section's sentence.
function wentLine(m: Moment, again: boolean): string {
  const sofar = m.run.state !== 'ended'
  if (m.taskRun) {
    const accounts = m.chapters.map((c) => taskOf(m, c.k))
    const n = accounts.length
    const count = (f: (a: TaskAccount) => boolean): number => accounts.filter(f).length
    const bits: Array<[number, string]> = [
      [count((a) => a.ending === 'clean'), 'needed no fix'],
      [count((a) => a.ending === 'fixed' && a.rounds.length === 1), 'went back once'],
      [count((a) => a.ending === 'fixed' && a.rounds.length > 1), 'went back twice or more'],
      [count((a) => a.ending === 'no'), 'ended on a no'],
      [count((a) => a.ending === 'stopped'), 'stopped'],
      [count((a) => a.ending === 'no verdict'), 'ended with no verdict'],
    ]
    const said = bits.filter(([k]) => k > 0).map(([k, w]) => `${spell(k)} ${w}`)
    const under = count((a) => a.ending === 'under way')
    return `${cap(spell(n))} ${plural(n, 'task', 'tasks')}${sofar ? ' begun' : ''}${said.length ? `: ${said.join(', ')}` : ''}${under ? `; ${spell(under)} under way` : ''}.`
  }
  const n = m.chapters.length
  if (!n) return ''
  return `${cap(spell(n))} ${plural(n, 'phase', 'phases')}${again ? '' : ', no fix rounds named'}.`
}

// The section's figure and sentence, as lede: the share that went to rework, how the tasks went,
// and the rework split into fixing and checking the fix. A fix before review is building.
export interface Cost {
  figure: string
  line: string
  detail: string
}

export function sayCost(m: Moment): Cost {
  const sofar = m.run.state !== 'ended'
  const by: Record<Kind, number> = { build: 0, other: 0, check: 0, fix: 0, recheck: 0 }
  for (const a of m.agents) by[a.kind] += tokensOf(a)
  const total = sum(m.agents)
  const unknown = unknownOf(m.agents)
  // With no agent's tokens recorded there is no figure to give, only how many agents.
  const notRecorded = noneKnown(m.agents) ? 'tokens not recorded' : null
  const forAll = `for ${agentsWord(m.agents.length)}${sofar ? ' so far' : ''}`
  if (!m.named) {
    return {
      figure: notRecorded ?? tokenCount(total),
      line: notRecorded ? `${forAll}, and no seat is named.` : `${sofar ? 'so far, ' : ''}${unknown ? `with ${agentsWord(unknown)} not recorded, ` : ''}and no seat is named.`,
      detail: 'Without labels the run cannot be divided into building, checking and rework.',
    }
  }
  const rework = by.fix + by.recheck
  const went = wentLine(m, rework > 0)
  if (notRecorded) return { figure: notRecorded, line: `${forAll}.`, detail: went }
  if (total <= 0 && unknown) return { figure: tokenCount(total), line: `with ${agentsWord(unknown)} not recorded.`, detail: went }
  if (total <= 0) return { figure: '0%', line: 'Nothing has been billed.', detail: went }
  const pre = sum(m.agents.filter((a) => a.round === 'pre'))
  const preLine = pre > 0 ? ` A fix made before review took ${pct(pre / total)} and is counted as building.` : ''
  const leftOut = unknown ? ` The tokens of ${agentsWord(unknown)} are not recorded and are left out.` : ''
  const gone = sofar ? 'so far have gone' : 'went'
  if (rework <= 0) {
    // With no verdict on any task, a share of building says nothing: lead with what was billed.
    if (!sofar && m.taskRun && m.chapters.length > 0 && m.chapters.every((c) => taskOf(m, c.k).ending === 'no verdict')) {
      return { figure: tokenCount(total), line: 'and no check gave a verdict.', detail: `${went}${preLine}${leftOut}`.trim() }
    }
    const top = KINDS.map((k): [Kind, number] => [k, by[k]]).sort((a, b) => b[1] - a[1])[0]!
    return { figure: pct(top[1] / total), line: `of the tokens ${gone} to ${KIND_WORD[top[0]]}; nothing ${sofar ? 'has gone' : 'went'} round again.`, detail: `${went}${preLine}${leftOut}`.trim() }
  }
  const fixShare = by.fix / rework
  return {
    figure: pct(rework / total),
    line: `of the tokens ${gone} to rework.`,
    detail: `${went} Of the rework, ${pct(fixShare)} was the fixing and ${pct(1 - fixShare)} was checking the fix.${preLine}${leftOut}`.trim(),
  }
}

// One agent in words, as describe, with its four token counts apart. Null for an agent not yet
// started at the moment.
export interface Readout {
  title: string
  parts: string[]
  tokens: Array<{ label: string; value: string }> | null
}

function verdictOf(m: Moment, a: Agent): string {
  if (a.state === 'running') return m.run.state === 'running' ? 'still running' : 'had not returned when the record stops'
  if (a.state === 'lost') return 'never reported a result'
  if (a.state === 'failed') return 'failed'
  if (a.held !== null) return `stopped, ${a.held === 'blocked' ? 'blocked' : 'needing context'}`
  if (a.outcome === 'fail') {
    if (!a.fails || a.of === null || a.what === null) return 'said no'
    return a.what === 'findings' ? `said no, ${spell(a.fails)} of ${spell(a.of)} findings not addressed` : `said no, ${spell(a.fails)} of ${spell(a.of)} ${a.what} did not pass`
  }
  if (a.outcome === 'pass') return 'said yes'
  if (a.outcome === 'concerns') return 'finished with concerns'
  return 'finished, no verdict recorded'
}

export function readout(m: Moment, agent: { id: string }): Readout | null {
  const a = m.agents.find((x) => x.id === agent.id)
  if (!a) return null
  const c = m.chapters[a.chapter]
  const end = endOf(a, m.t)
  const from = m.run.startedAt
  const began = a.start !== null && end !== null && from !== null ? `began ${duration(a.start - from)} in, ${a.state === 'running' ? 'running' : 'ran'} ${duration(end - a.start)}` : 'no time recorded'
  // An engine run says whose CLI ran each seat, at what effort, which try it was, and what it was refused.
  const engine = m.run.source === 'engine'
  const seat = engine ? [a.vendor, a.model, a.effort].filter((x): x is string => Boolean(x)).join(' ') || 'seat not recorded' : a.model
  const parts = [
    c ? c.title.toLowerCase() : null,
    seat,
    engine && a.attempt > 1 ? `try ${spell(a.attempt)}` : null,
    began,
    tokensSaid(a),
    verdictOf(m, a),
    engine && a.denials !== null && a.denials > 0 ? `refused ${spell(a.denials)} ${plural(a.denials, 'tool use', 'tool uses')}` : null,
    a.unended ? 'its process may still be running' : null,
    a.asks > 0 ? `returned ${spell(a.asks)} ${plural(a.asks, 'question', 'questions')}` : null,
    a.wants > 0 ? `marked ${spell(a.wants)} ${plural(a.wants, 'thing', 'things')} for you` : null,
  ].filter((p): p is string => p !== null)
  const t = a.tokens
  return {
    title: a.label || 'unnamed agent',
    parts,
    tokens: a.usageKnown
      ? [
          { label: 'input', value: tokenCount(t.input) },
          { label: 'output', value: tokenCount(t.output) },
          { label: 'cache read', value: tokenCount(t.cacheRead) },
          { label: 'cache write', value: tokenCount(t.cacheWrite) },
        ]
      : null,
  }
}

// For each seat at work with the same seat finished before it in this run, when it would end if it
// took the median of those. The run's own past, never a forecast in words.
export function usual(m: Moment): Array<{ agentId: string; at: number }> {
  if (m.run.state !== 'running') return []
  const out: Array<{ agentId: string; at: number }> = []
  for (const a of m.agents) {
    if (a.state !== 'running' || a.start === null || a.seat === 'agent') continue
    const prev = before(m, a).sort((x, y) => x - y)
    if (!prev.length) continue
    const at = a.start + prev[Math.floor(prev.length / 2)]!
    if (at > m.t) out.push({ agentId: a.id, at })
  }
  return out.sort((x, y) => x.at - y.at)
}
