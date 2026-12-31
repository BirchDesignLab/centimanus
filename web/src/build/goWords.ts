// The words and rules of starting, answering and stopping from the page. Pure: no DOM, no network, no
// clock. What a launch would be is said in the engine's words; what came of one is said as far as it is
// known, and that nothing was paid for is never said here.

import type { GoLook, GoStartAnswer, GoWhat, RowEngine, WorkEligibility, WorkStep } from '../../../server/src/types.ts'
import { list } from './words.ts'

export const LONGEST_ANSWER = 8000
export const paidCalls = (n: number): string => `${n} paid ${n === 1 ? 'call' : 'calls'}`

// ---------- what may be done ----------

/** What the page asks for before a look: what the step leaves out, or null when it is not clear to start. */
export type Fill = { on: boolean; cap: boolean; push: boolean; not: string | null }
export function fillOf(s: WorkStep): Fill | null {
  if (s.dispatch.answer !== 'clear') return null
  const { missing, then } = s.dispatch.launch
  const left = missing.map((m) => m.what)
  const other = left.filter((w) => w !== '--on' && w !== '--cap')
  return { on: left.includes('--on'), cap: left.includes('--cap'), push: then === null, not: other.length > 0 ? `The program leaves out ${list(other)}, so this step is not started from here. Write it into the program first.` : null }
}

/** Whether a stopped run takes its answer as text. A review and a fixer's round take theirs in a file. */
export const takesText = (e: WorkEligibility): boolean => e.kind === 'stopped' && e.returned && !e.died && e.next === 'answer' && e.stopPoint !== null && !/^fixer-r/.test(e.stopPoint) && !e.isReview

export const waitsForText = (e: RowEngine | null): boolean => e?.how === 'returned' && e.next === 'answer'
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
export type Typed = { text: string; on: '' | 'claude' | 'codex'; cap: string; push: boolean }

type Asked = { what: GoWhat } | { not: string }
const NOT_A_CAP = 'The cap is a whole number of 1 or more.'

export function stepAsked(step: { project: string; program: string; id: string }, fill: Fill, t: Typed): Asked {
  if (fill.not !== null) return { not: fill.not }
  const cap = capOf(t.cap)
  if (fill.on && t.on === '') return { not: 'Say who works on it first.' }
  if (fill.cap && cap === null) return { not: 'Say how many paid calls it may make at most.' }
  if (fill.cap && cap === 'not one') return { not: NOT_A_CAP }
  return { what: { step, ...(fill.on && t.on !== '' ? { on: t.on } : {}), ...(fill.cap && typeof cap === 'number' ? { cap } : {}), ...(fill.push && t.push ? { push: true } : {}) } }
}

export function answerAsked(run: string, t: Typed): Asked {
  const cap = capOf(t.cap)
  if (t.text.trim() === '') return { not: 'Write your answer first.' }
  if (t.text.length > LONGEST_ANSWER) return { not: `An answer is at most ${LONGEST_ANSWER.toLocaleString('en-US')} characters, and this is ${t.text.length.toLocaleString('en-US')}.` }
  if (cap === 'not one') return { not: NOT_A_CAP }
  return { what: { run, answer: t.text, ...(cap === null ? {} : { cap }) } }
}

// ---------- the confirm ----------

/** The button that starts it: the act and the most it may pay for. */
export const goWords = (look: GoLook, answering: boolean): string => `${answering ? 'Answer and go on' : 'Start'}, at most ${paidCalls(look.cap)}`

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
