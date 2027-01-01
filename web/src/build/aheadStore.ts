// "Run until it needs me": what is chosen and typed for each build, what was looked at, and the go-ahead there
// is or was last, as the inbox said it. Kept outside the components, as in goStore.ts. What was looked at goes
// when anything of it is changed, and the ticket is gone from the page as it is sent: one click is one yes.

import { useSyncExternalStore } from 'react'
import type { Ahead, AheadLook, AheadStep, AheadWhat, WorkView } from '../../../server/src/types.ts'
import { aheadLook, aheadStart, aheadStop, getAhead } from '../api.ts'
import { heard } from './goStore.ts'
import { capOf, fillFrom, LOST } from './goWords.ts'
import type { Fill } from './goWords.ts'
import { buildKey, stepName } from './words.ts'
import type { BuildName } from './words.ts'

// ---------- what may be chosen ----------

/** A step that is not done: what it leaves out, or why it cannot be one of them (`not`). */
export type Choice = { id: string; name: string; fill: Fill; not: string | null }
const NONE: Fill = { on: false, cap: false, push: false, not: null }

/** The steps that are not done. The look has the last word on each (`whyNot`, server/src/ahead.ts). */
export const choicesOf = (view: WorkView): Choice[] =>
  view.steps.flatMap((s) => {
    const e = s.eligibility
    if (e.kind === 'done') return []
    const is = (fill: Fill, not: string | null): Choice[] => [{ id: s.step, name: stepName(s), fill, not }]
    if (s.launch === null) return is(NONE, 'It is yours to do.')
    if (e.kind !== 'waits' && e.kind !== 'ready') return is(NONE, e.reason)
    const item = view.waiting.items.find((i) => i.step === s.step && i.kind !== 'merge' && i.kind !== 'you' && i.kind !== 'ruling')
    if (item) return is(NONE, item.text)
    const fill = fillFrom(s.launch)
    return is(fill, fill.not)
  })

export type Given = { on: '' | 'claude' | 'codex'; cap: string }
export const NOTHING: Given = { on: '', cap: '' }
// `off`: the steps that are not chosen. `given`: what is filled in for a step. `push`: for each that says nothing
// of what comes after it.
type Typed = { off: string[]; given: Record<string, Given>; push: boolean; cap: string; hours: string }

export const chosen = (c: Choice, t: Typed): boolean => c.not === null && !t.off.includes(c.id)

/** What is asked of the inbox, or what is still missing. */
export function aheadAsked(b: BuildName, choices: Choice[], t: Typed): { what: AheadWhat } | { not: string } {
  const steps: AheadStep[] = []
  for (const c of choices) {
    if (!chosen(c, t)) continue
    const g = t.given[c.id] ?? NOTHING
    const cap = capOf(g.cap)
    if (c.fill.on && g.on === '') return { not: `Say who works on ${c.name} first.` }
    if (c.fill.cap && typeof cap !== 'number') return { not: `Say how many paid calls ${c.name} may make at most: a whole number of 1 or more.` }
    steps.push({ id: c.id, ...(c.fill.on && g.on !== '' ? { on: g.on } : {}), ...(c.fill.cap && typeof cap === 'number' ? { cap } : {}), ...(c.fill.push && t.push ? { push: true } : {}) })
  }
  const [cap, hours] = [capOf(t.cap), capOf(t.hours)]
  if (steps.length === 0) return { not: 'Choose at least one step.' }
  if (typeof cap !== 'number') return { not: 'Say how many paid calls all of them may make at most: a whole number of 1 or more.' }
  if (typeof hours !== 'number' || hours > 24) return { not: 'Say for how many hours: a whole number from 1 to 24.' }
  return { what: { project: b.project, program: b.name, steps, cap, hours } }
}

// ---------- what is kept ----------

/** `open`: as the person left the fold, null until they touch it. */
export type AheadBox = Typed & {
  open: boolean | null
  busy: 'look' | 'start' | 'stop' | null
  seen: { look: AheadLook; ticket: string } | null
  error: { lead: string; words: string } | null
}
const EMPTY: AheadBox = { off: [], given: {}, push: false, cap: '', hours: '', open: null, busy: null, seen: null, error: null }
const boxes = new Map<string, AheadBox>()
// The one there is, as it was last read, and since when the inbox has not answered for it.
let read: { ahead: Ahead | null; lost: number | null } = { ahead: null, lost: null }

const watching = new Set<() => void>()
const tellAll = (): void => {
  for (const tell of watching) tell()
}
const watch = (tell: () => void): (() => void) => {
  watching.add(tell)
  return () => watching.delete(tell)
}
const get = (key: string): AheadBox => boxes.get(key) ?? EMPTY
function set(key: string, change: Partial<AheadBox>): void {
  boxes.set(key, { ...get(key), ...change })
  tellAll()
}
export const useAheadBox = (key: string): AheadBox => useSyncExternalStore(watch, () => get(key), () => get(key))
export const useAhead = (): typeof read => useSyncExternalStore(watch, () => read, () => read)

let asked = 0
/** Asks nobody but the inbox, which has it in memory. */
export async function readAhead(): Promise<void> {
  const mine = ++asked
  const next = await getAhead().then(
    (ahead) => ({ ahead, lost: null }),
    () => null,
  )
  if (mine !== asked) return
  read = next ?? { ...read, lost: read.lost ?? Date.now() }
  tellAll()
}

export const openAhead = (key: string, open: boolean): void => set(key, { open })
export const typeAhead = (key: string, change: Partial<Typed>): void => {
  if (get(key).busy === null) set(key, { ...change, seen: null, error: null })
}

/** What it has paid for, and what counts whole: each run that is out, or that nobody can read. */
export function usedBy(a: Ahead): { paid: number; held: number; left: number } {
  const paid = a.started.reduce((n, r) => n + (r.spent ?? 0), 0)
  const held = a.started.reduce((n, r) => n + (r.spent === null ? r.most : 0), 0)
  return { paid, held, left: Math.max(0, a.look.cap - paid - held) }
}

/** The form as the last go-ahead was, with the steps it left. It looks at nothing by itself. */
export function takeRest(a: Ahead, choices: Choice[]): void {
  const { left } = usedBy(a)
  typeAhead(buildKey({ project: a.project, name: a.program }), {
    off: choices.filter((c) => !a.left.includes(c.id)).map((c) => c.id),
    given: Object.fromEntries(a.asked.map((s) => [s.id, { on: s.on ?? '', cap: s.cap === undefined ? '' : String(s.cap) }])),
    push: a.asked.some((s) => s.push === true),
    cap: left === 0 ? '' : String(left),
    hours: String(a.look.hours),
  })
}

// ---------- the three acts ----------

const why = (lead: string, words = ''): Pick<AheadBox, 'error'> => ({ error: { lead, words } })

export async function lookAhead(key: string, asks: ReturnType<typeof aheadAsked>): Promise<void> {
  if (get(key).busy !== null) return
  if ('not' in asks) return set(key, { seen: null, ...why(asks.not) })
  set(key, { busy: 'look', seen: null, error: null })
  try {
    const a = await aheadLook(asks.what)
    heard(a)
    set(key, a.ok ? { busy: null, seen: { look: a.look, ticket: a.ticket } } : { busy: null, ...(a.key ? {} : why('It cannot go ahead like this:', a.error)) })
  } catch {
    set(key, { busy: null, ...why(LOST) })
  }
}

/** Once, for one click. */
export async function goAhead(key: string): Promise<void> {
  const { busy, seen } = get(key)
  if (busy !== null || !seen) return
  set(key, { busy: 'start', seen: null, error: null })
  try {
    const a = await aheadStart(seen.ticket)
    heard(a)
    set(key, a.ok ? { ...EMPTY, open: true } : { busy: null, ...(a.key ? {} : why('It did not go ahead.', a.error)) })
  } catch {
    set(key, { busy: null, ...why(`${LOST} Whether it went ahead is not known: it is said here once the inbox answers.`) })
  }
  await readAhead()
}

export async function endAhead(key: string): Promise<void> {
  if (get(key).busy !== null) return
  set(key, { busy: 'stop', error: null, open: true })
  try {
    const a = await aheadStop()
    heard(a)
    set(key, { busy: null, ...(a.ok || a.key ? {} : why('It was not ended.', a.error)) })
  } catch {
    set(key, { busy: null, ...why(`${LOST} Whether it was ended is not known.`) })
  }
  await readAhead()
}
