// What is typed, looked at and on its way, for each step, run and ruling. Kept outside the components, so
// that it is there after a new reading, a look at another step and the way from the build to the run's own
// sheet. What was looked at goes when anything of it is changed: a start is of what the page shows.

import { useSyncExternalStore } from 'react'
import type { GoActAnswer, GoLook, GoWhat, RunLeft } from '../../../server/src/types.ts'
import { getLeft, goLook, goStart } from '../api.ts'
import { ASKS_WHO, LOST, LOST_START, notStarted } from './goWords.ts'
import type { Typed } from './goWords.ts'

export type Box = Typed & {
  busy: 'look' | 'start' | 'act' | null
  seen: { look: GoLook; ticket: string | null } | null
  // `words`: somebody else's, as they said them.
  error: { lead: string; words: string } | null
  // The run it was started as, and what an act that is done said.
  run: string | null
  done: string | null
  // The look said that the person is to say who does it. It stays until the run has started.
  asks: boolean
}
const EMPTY: Box = { text: '', on: '', cap: '', push: null, decisions: {}, busy: null, seen: null, error: null, run: null, done: null, asks: false }

const boxes = new Map<string, Box>()
const watching = new Set<() => void>()
// Why the key was refused: said where the page asks for another one.
let refusedKey: string | null = null

const watch = (tell: () => void): (() => void) => {
  watching.add(tell)
  return () => watching.delete(tell)
}
const get = (key: string): Box => boxes.get(key) ?? EMPTY
function set(key: string, change: Partial<Box>): void {
  boxes.set(key, { ...get(key), ...change })
  for (const tell of watching) tell()
}

export const useBox = (key: string): Box => {
  const read = (): Box => get(key)
  return useSyncExternalStore(watch, read, read)
}
export const useRefusedKey = (): string | null => useSyncExternalStore(watch, () => refusedKey, () => refusedKey)

export const type = (key: string, change: Partial<Typed>): void => {
  if (get(key).busy === null) set(key, { ...change, seen: null, error: null })
}

const why = (lead: string, words = ''): Pick<Box, 'error'> => ({ error: { lead, words } })
/** What an answer says of the key. */
export const heard = (a: { ok: boolean; key?: boolean; error?: string }): void => {
  refusedKey = a.ok ? null : a.key ? (a.error ?? null) : refusedKey
}

// What each run left, as it was last read.
let lefts: ReadonlyMap<string, RunLeft> = new Map()
export const useLefts = (): ReadonlyMap<string, RunLeft> => useSyncExternalStore(watch, () => lefts, () => lefts)
const readingLeft = new Set<string>()
/** `again`: only if it was read before and could not be. */
export async function readLeft(run: string, again = false): Promise<void> {
  if (readingLeft.has(run) || (again && lefts.get(run)?.known !== false)) return
  readingLeft.add(run)
  const left = await getLeft(run).catch((): RunLeft => ({ known: false, why: LOST }))
  readingLeft.delete(run)
  lefts = new Map(lefts).set(run, left)
  for (const tell of watching) tell()
}

export async function lookAt(key: string, asked: { what: GoWhat } | { not: string }): Promise<void> {
  if (get(key).busy !== null) return
  if ('not' in asked) return set(key, { seen: null, ...why(asked.not) })
  set(key, { busy: 'look', seen: null, error: null, run: null })
  try {
    const a = await goLook(asked.what)
    heard(a)
    set(key, a.ok ? { busy: null, seen: { look: a.look, ticket: a.ticket } } : { busy: null, ...(a.key ? {} : a.asks ? { asks: true, ...why(ASKS_WHO, a.error) } : why('The look did not work.', a.error)) })
  } catch {
    set(key, { busy: null, ...why(LOST) })
  }
}

/** Once, for one click: the ticket is gone from the page as it is sent. */
export async function goOn(key: string, onStarted: () => void): Promise<void> {
  const { busy, seen } = get(key)
  if (busy !== null || !seen?.ticket) return
  set(key, { busy: 'start', seen: { ...seen, ticket: null }, error: null })
  try {
    const a = await goStart(seen.ticket)
    heard(a)
    // What was typed is kept until the run has started.
    set(key, a.ok ? { ...EMPTY, run: a.run } : { busy: null, seen: null, error: a.key ? null : notStarted(a) })
  } catch {
    set(key, { busy: null, seen: null, ...why(LOST_START) })
  }
  onStarted()
}

export async function doAct(key: string, act: () => Promise<GoActAnswer>, onDone: () => void): Promise<void> {
  if (get(key).busy !== null) return
  set(key, { busy: 'act', error: null, done: null })
  try {
    const a = await act()
    heard(a)
    set(key, a.ok ? { ...EMPTY, done: a.line } : { busy: null, ...(a.key ? {} : why('It was not done.', a.error)) })
  } catch {
    set(key, { busy: null, ...why(LOST) })
  }
  onDone()
}
