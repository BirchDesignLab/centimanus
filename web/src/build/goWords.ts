// The words and rules of starting, answering and stopping from the page. Pure: no DOM, no network, no
// clock. What a launch would be is said in the engine's words; what came of one is said as far as it is
// known, and that nothing was paid for is never said here.

import type { GoLook, GoStartAnswer, GoDecision, GoWhat, RowEngine, RunLeft, WorkLaunch, WorkStep } from '../../../server/src/types.ts'
import { list } from './words.ts'

export const LONGEST_ANSWER = 8000
export const paidCalls = (n: number): string => `${n} paid ${n === 1 ? 'call' : 'calls'}`

// ---------- what may be done ----------

/** What the page asks for before a look: what the step leaves out, or null when it is neither clear to start nor to start again. */
export type Fill = { on: boolean; cap: boolean; push: boolean; not: string | null }
export function fillOf(s: WorkStep): Fill | null {
  const launch = s.dispatch.answer === 'clear' ? s.dispatch.launch : s.dispatch.again?.launch
  return launch ? fillFrom(launch) : null
}
export function fillFrom({ missing, then }: WorkLaunch): Fill {
  const left = missing.map((m) => m.what)
  const other = left.filter((w) => w !== '--on' && w !== '--cap')
  return { on: left.includes('--on'), cap: left.includes('--cap'), push: then === null, not: other.length > 0 ? `The program leaves out ${list(other)}, so this step is not started from here. Write it into the program first.` : null }
}

/**
 * How a run of the engine's that is over, or seems to be, is settled: the one rule for the build, what waits
 * and the run's own sheet, held by a test to the server's (`runWaits`, server/src/go.ts). `says` is for
 * everybody. `show`: what it left is read and shown. Null: there is nothing to settle.
 */
export type Stop = { kind: 'cap' | 'on' | 'answer' | 'decide' | 'review' | 'gone'; says: string; show: boolean } | { kind: 'none'; says: string; show: boolean; command: string | null }

const REVIEW = 'branch-review.js'
const AGAIN = ' A review is made again in a terminal.'

/** The stop of a step whose newest run died, by the atlas's word. Over a review or finished work it is not started again. */
export function diedStop({ isReview, before }: { isReview?: true; before?: { runId: string; complete: boolean } }): Stop {
  const work = before && (before.complete ? ` Run ${before.runId} before it is complete, so the step is not started again.` : ` Whether run ${before.runId} before it is complete is not known, so the step is not started again.`)
  return { kind: 'gone', says: `The ${isReview ? 'review' : 'run'} died: it named no end, and nobody has its folder in work. See what it left first${isReview || before ? ', then give its folder back' : ''}.${isReview ? AGAIN : ''}${work ?? ''}`, show: false }
}

const WAVE = {
  parked: 'The wave left a task parked. Going on runs the tasks that are not done, and the parked one stays parked.',
  child: "One of the wave's tasks failed before it gave a result. Going on runs the tasks that are not done, that one too.",
  head: "The wave's own check of the head stopped it after a task that was complete. Going on runs the tasks that are not done, from the head as it is now.",
}

export function stopOf(run: string, e: RowEngine | null | undefined): Stop | null {
  if (!e || e.followed) return null
  const is = (kind: Exclude<Stop['kind'], 'none'>, says: string, show = false): Stop => ({ kind, says, show })
  const none = (says: string, command: string | null, show = false): Stop => ({ kind: 'none', says, show, command: command && `npm run engine -- ${command}` })
  const inFile = `continue ${run} --args <file>`
  if (e.how === null) return e.notRunning ? is('gone', `Nothing was heard from this run for a while, and it named no end. Whether it died is for the engine to say: see what it left.${e.script === REVIEW ? AGAIN : ''}`) : null
  if (e.how === 'precondition') return none('It never began, so there is nothing to go on from. Put right what it says and start it again.', null)
  if (e.how === 'capped') return is('cap', 'It used its whole cap. It goes on where it was, with a new one.')
  if (e.how !== 'returned') return is('on', 'It ended before it was finished. It goes on where it was.')
  if (e.next === 'new-wave') return is('on', e.what === 'parked' ? WAVE.parked : e.stopPoint === null ? WAVE.child : WAVE.head, true)
  if (e.next === 'fresh-review') return is('review', 'It wants a fresh review, which is made from the beginning.', true)
  if (e.next === 'adjudicate') return none('The review left findings to rule on. Once they are settled, it is made again with args that name the new head, in a terminal.', inFile, true)
  if (e.next === 'rule') return none('It left its task parked, to be ruled on. That is not settled from here.', `wait ${run}`, true)
  if (e.next === 'answer') {
    if (e.script === REVIEW) return none('A review takes its answer in a file, so it is given in a terminal.', inFile)
    if (e.stopPoint === null) return none('It does not say where it stopped, so its answer goes in a file, in a terminal.', inFile)
    if (e.stopPoint === 'ruler-concerns' || e.stopPoint === 'ruler-review') return is('decide', 'It left findings for you to decide on.', true)
    if (e.stopPoint.startsWith('fixer-r')) return none('It stopped in a round of fixes. What it left does not tell what is open in that round from what was parked before, so your ruling goes in a file, in a terminal.', inFile, true)
    return is('answer', 'It waits for your answer.')
  }
  return e.next === 'nothing' ? null : none('It returned, and what it came to is not known here.', `wait ${run}`)
}

/** Whether there is something to do about it here, as far as what it left is known. A wave whose result cannot be read is not gone on from: the engine refuses it. */
export const offers = (stop: Stop, left: RunLeft | null): boolean => (stop.kind === 'decide' ? left?.known === true && left.decide.length > 0 : stop.kind === 'review' ? left?.known === true && left.asIs === true : stop.kind !== 'none' && !(stop.show && left?.known === false))

export const isLive = (e: RowEngine | null): boolean => e !== null && e.how === null && !e.notRunning

/** What is left of a run's cap, or null when it is not known. */
export const leftOf = (e: RowEngine | null | undefined): number | null => (e && e.cap !== null ? Math.max(0, e.cap - e.attempts) : null)
export const leftWords = (left: number | null): string =>
  left === null ? "Left empty, the cap is what is left of that run's." : left === 0 ? 'That run used its whole cap, so this needs a new one.' : `Left empty, the cap is what is left of that run's: ${paidCalls(left)}.`

// ---------- what is asked ----------

/** A cap as it was typed: a whole number of 1 or more, null when nothing was, or 'not one'. */
export function capOf(typed: string): number | null | 'not one' {
  const t = typed.trim()
  if (t === '') return null
  const n = Number(t)
  return /^\d{1,9}$/.test(t) && n >= 1 ? n : 'not one'
}

// What is filled in for a step, as the page keeps it.
export type Typed = { text: string; on: '' | 'claude' | 'codex'; cap: string; push: boolean; decisions: Record<string, { decision: GoDecision['decision'] | ''; reason: string }> }

type Asked = { what: GoWhat } | { not: string }
const NOT_A_CAP = 'The cap is a whole number of 1 or more.'

export function stepAsked(step: { project: string; program: string; id: string }, fill: Fill, t: Typed, after: string | null = null): Asked {
  if (fill.not !== null) return { not: fill.not }
  const cap = capOf(t.cap)
  if (fill.on && t.on === '') return { not: 'Say who works on it first.' }
  if (fill.cap && cap === null) return { not: 'Say how many paid calls it may make at most.' }
  if (fill.cap && cap === 'not one') return { not: NOT_A_CAP }
  return { what: { step, ...(fill.on && t.on !== '' ? { on: t.on } : {}), ...(fill.cap && typeof cap === 'number' ? { cap } : {}), ...(fill.push && t.push ? { push: true } : {}), ...(after === null ? {} : { after }) } }
}

export function answerAsked(run: string, t: Typed): Asked {
  const cap = capOf(t.cap)
  if (t.text.trim() === '') return { not: 'Write your answer first.' }
  if (t.text.length > LONGEST_ANSWER) return { not: `An answer is at most ${LONGEST_ANSWER.toLocaleString('en-US')} characters, and this is ${t.text.length.toLocaleString('en-US')}.` }
  if (cap === 'not one') return { not: NOT_A_CAP }
  return { what: { run, answer: t.text, ...(cap === null ? {} : { cap }) } }
}

/** Going on as it is. `must`: that run has no call left, so a cap is typed. */
export function onAsked(run: string, t: Typed, must: boolean): Asked {
  const cap = capOf(t.cap)
  if (cap === 'not one') return { not: NOT_A_CAP }
  if (must && cap === null) return { not: 'Say how many paid calls it may make at most.' }
  return { what: { run, ...(cap === null ? {} : { cap }) } }
}

/** A decision and a reason for each thing it left, all of them. */
export function decisionsAsked(run: string, items: string[], t: Typed): Asked {
  const decisions: GoDecision[] = []
  for (const item of items) {
    const d = t.decisions[item]
    if (!d || d.decision === '') return { not: `Decide on ${item} first.` }
    if (d.reason.trim() === '') return { not: `Give a reason for ${item} first.` }
    decisions.push({ item, decision: d.decision, reason: d.reason })
  }
  const n = decisions.reduce((sum, d) => sum + d.item.length + d.reason.length, 0)
  if (n > LONGEST_ANSWER) return { not: `All reasons together are at most ${LONGEST_ANSWER.toLocaleString('en-US')} characters, and these are ${n.toLocaleString('en-US')}.` }
  const cap = capOf(t.cap)
  return cap === 'not one' ? { not: NOT_A_CAP } : { what: { run, decisions, ...(cap === null ? {} : { cap }) } }
}

// ---------- the confirm ----------

/** The button that starts it: the act and the most it may pay for. */
export const goWords = (look: GoLook, act: string): string => `${act}, at most ${paidCalls(look.cap)}`

const THEN: Record<string, string> = { pr: 'When it is complete, its branch is pushed and a pull request is opened', push: 'When it is complete, its branch is pushed' }

/** What would be started, a name and its lines. */
export function lookRows(look: GoLook): [string, string[]][] {
  const rows: [string, string[]][] = [
    ['Folder', [look.repo, ...(look.folder ? [look.folder.made ? `Made now${look.folder.from ? `, from ${look.folder.from}` : ''}. It stays if you do not start.` : 'It was there already.'] : [])]],
    ['Branch', [`${look.branch ?? 'none'} at ${look.head?.slice(0, 12) ?? 'no commit'}`]],
    ['Seats', look.seats],
    ['At most', [paidCalls(look.cap)]],
  ]
  if (look.follows) rows.push(['Goes on from', [`${look.follows.run}. Of its calls at most ${look.follows.answered} ${look.follows.answered === 1 ? 'is' : 'are'} answered from it and not made again`]])
  rows.push(['Then', [look.then === null ? 'Nothing is pushed' : (THEN[look.then] ?? look.then)]])
  if (look.wait) rows.push(['Waits', ['It starts also when a window has no room, and waits for it']])
  if (look.notes.length > 0) rows.push(['Notes', look.notes])
  if (look.notChecked.length > 0) rows.push(['Not checked yet', look.notChecked])
  return rows
}

export const busyWords = (busy: 'look' | 'start' | 'act', step: boolean): string =>
  busy === 'look' ? (step ? 'Looking. The folder is made first, which can take a minute or more.' : 'Looking. This can take a minute.') : busy === 'start' ? 'Starting. This can take a minute. Leave it be.' : 'On its way.'

// ---------- what came of it ----------

/** What is known of a start that gave no run: a sentence of ours, and the words that came with it. */
export function notStarted(a: Extract<GoStartAnswer, { ok: false }>): { lead: string; words: string } {
  if (a.began === 'no') return { lead: 'The engine was not started.', words: a.error }
  if (a.began === 'ended') return { lead: 'The engine ended before it named a run. What it said:', words: a.error }
  return { lead: 'Whether it runs is not known.', words: a.error }
}
// The page itself lost the inbox while a start was out.
export const LOST_START = 'The inbox did not answer, so whether it runs is not known. Look at the inbox before you try again.'
export const LOST = 'The inbox did not answer.'
