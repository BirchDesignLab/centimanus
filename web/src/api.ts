import type { Ahead, AheadLookAnswer, AheadWhat, Detail, Digest, GoActAnswer, GoLookAnswer, GoStartAnswer, GoWhat, Inbox, JournalEvent, PlanKeepAnswer, PlanLookAnswer, PlanWhat, RoomAnswer, RoomSetAnswer, RunLeft, ServedRun, TrailKind, TrailPage, WireAnswer, WorkProgramAnswer, WorkProgramsAnswer } from '../../server/src/types.ts'
import { KEY_SHAPE } from './wireWords.ts'

// A page of a session's trail, newest first. No kinds means every kind.
export async function getTrail(id: string, o: { kinds: readonly TrailKind[] | null; limit: number }, signal?: AbortSignal): Promise<TrailPage> {
  const q = new URLSearchParams({ limit: String(o.limit) })
  if (o.kinds) q.set('kinds', o.kinds.join(','))
  const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/trail?${q}`, { signal })
  if (!res.ok) throw new Error(`trail ${res.status}`)
  return (await res.json()) as TrailPage
}

// One journaled event, whole.
export async function getEvent(id: number): Promise<JournalEvent> {
  const res = await fetch(`/api/events/${id}`)
  if (!res.ok) throw new Error(`event ${res.status}`)
  return (await res.json()) as JournalEvent
}

export async function getInbox(signal?: AbortSignal): Promise<Inbox> {
  const res = await fetch('/api/inbox', { signal })
  if (!res.ok) throw new Error(`inbox ${res.status}`)
  return (await res.json()) as Inbox
}

export async function getDetail(id: string, signal?: AbortSignal): Promise<Detail | null> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(id)}`, { signal })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`session ${res.status}`)
  return (await res.json()) as Detail
}

// One of a session's workflow runs, as far as its files have been read. Null when it is not there.
export async function getRun(id: string, run: string, signal?: AbortSignal): Promise<ServedRun | null> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/runs/${encodeURIComponent(run)}`, { signal })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`run ${res.status}`)
  return (await res.json()) as ServedRun
}

// What an engine run left to be ruled on, read from its own folder now.
export async function getLeft(id: string): Promise<RunLeft> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/left`)
  if (!res.ok) throw new Error(`left ${res.status}`)
  return (await res.json()) as RunLeft
}

export type Action = 'seen' | 'unseen' | 'snooze' | 'forget'

export async function act(id: string, action: Action, body: Record<string, unknown> = {}): Promise<void> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`${action} ${res.status}`)
}

export async function getSince(signal?: AbortSignal): Promise<Digest> {
  const res = await fetch('/api/since', { signal })
  if (!res.ok) throw new Error(`since ${res.status}`)
  return (await res.json()) as Digest
}

// Says the page was looked at. Kept alive so it survives the tab closing.
export async function postLooked(): Promise<void> {
  await fetch('/api/looked', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', keepalive: true })
}

// What the engine says of each vendor's sign-in, windows, limits and reserves. A room that is not known is an answer.
export async function getRoom(signal?: AbortSignal): Promise<RoomAnswer> {
  const res = await fetch('/api/room', { signal })
  if (!res.ok) throw new Error(`room ${res.status}`)
  return (await res.json()) as RoomAnswer
}

// What is on the wire, as the server last read it. A wire that is not known is an answer.
export async function getWire(signal?: AbortSignal): Promise<WireAnswer> {
  const res = await fetch('/api/wire', { signal })
  if (!res.ok) throw new Error(`wire ${res.status}`)
  return (await res.json()) as WireAnswer
}

// The programs the records keep. Read only, as the program's view below: nothing is started by either.
export async function getBuilds(signal?: AbortSignal): Promise<WorkProgramsAnswer> {
  const res = await fetch('/api/work', { signal })
  if (!res.ok) throw new Error(`work ${res.status}`)
  return (await res.json()) as WorkProgramsAnswer
}

// Where each step of one program stands. `fresh` asks the server to read again now.
export async function getBuild(b: { project: string; name: string }, fresh: boolean, signal?: AbortSignal): Promise<WorkProgramAnswer> {
  const q = new URLSearchParams({ project: b.project, name: b.name })
  if (fresh) q.set('fresh', '1')
  const res = await fetch(`/api/work/program?${q}`, { signal })
  if (!res.ok) throw new Error(`build ${res.status}`)
  return (await res.json()) as WorkProgramAnswer
}

// ---------- the pairing key ----------

// The key this browser was paired with. It is kept here, sent only in the body of what a paired browser
// may do (withKey), and never shown. Where storage is blocked it lasts for the visit.
const PAIRING = 'inbox.pairing'
let visitKey: string | null = null
const listeners = new Set<() => void>()

function pairedKey(): string | null {
  try {
    const kept = localStorage.getItem(PAIRING)
    if (kept && KEY_SHAPE.test(kept)) return kept
    // Something else under this name is not a key: it is forgotten, and never sent.
    if (kept) localStorage.removeItem(PAIRING)
  } catch {
    // blocked storage: the visit's key, if there is one
  }
  return visitKey
}

export const isPaired = (): boolean => pairedKey() !== null

function keepKey(key: string | null): void {
  visitKey = key
  try {
    if (key) localStorage.setItem(PAIRING, key)
    else localStorage.removeItem(PAIRING)
  } catch {
    // kept for this visit
  }
  for (const changed of listeners) changed()
}

/** Keeps what was pasted when it has a key's shape, and says whether it did. */
export function pairWith(pasted: string): boolean {
  const key = pasted.trim()
  if (!KEY_SHAPE.test(key)) return false
  keepKey(key)
  return true
}

// Says when this browser is paired or forgets its key, in this tab or another.
export function onPairing(changed: () => void): () => void {
  listeners.add(changed)
  window.addEventListener('storage', changed)
  return () => {
    listeners.delete(changed)
    window.removeEventListener('storage', changed)
  }
}

// Posts with the kept key what only a paired browser may do. A refused key is forgotten. Throws only when
// the inbox was not reached, or was lost before it answered.
async function withKey<A extends { ok: true }, N extends { ok: false; error: string; key: boolean }>(url: string, body: object, more: Omit<N, 'ok' | 'error' | 'key'>, field = 'key'): Promise<A | N> {
  const not = (error: string, refused = false): N => ({ ...more, ok: false, error, key: refused }) as unknown as N
  const key = pairedKey()
  if (!key) return not('this browser is not paired', true)
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ [field]: key, ...body }) })
  let said: { ok?: unknown; error?: unknown; key?: unknown }
  try {
    said = (await res.json()) as typeof said
  } catch {
    return not(`the inbox answered ${res.status}`)
  }
  if (said.ok === true) return said as A
  // Unless another tab has paired again since this was sent.
  if (said.key === true && pairedKey() === key) keepKey(null)
  return { ...not(`the inbox answered ${res.status}`), ...said, ...(typeof said.error === 'string' ? {} : { error: `the inbox answered ${res.status}` }) } as N
}

// Answers an ask with the kept key.
export async function answerAsk(ask: number, text: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const a = await withKey<{ ok: true }, { ok: false; error: string; key: boolean }>('/api/wire/answer', { ask, text }, {})
  return a.ok ? { ok: true } : { ok: false, error: a.error }
}

type Of<T, Ok extends boolean> = Extract<T, { ok: Ok }>
// What a start or an answer would be. It pays for nothing.
export const goLook = (what: GoWhat): Promise<GoLookAnswer> => withKey<Of<GoLookAnswer, true>, Of<GoLookAnswer, false>>('/api/go/look', { what }, {})
// Starts what was looked at. It is paid for. An answer that cannot be read leaves it not known whether it runs.
export const goStart = async (ticket: string): Promise<GoStartAnswer> =>
  !isPaired() ? { ok: false, error: 'this browser is not paired', key: true, began: 'no' } : withKey<Of<GoStartAnswer, true>, Of<GoStartAnswer, false>>('/api/go/start', { ticket }, { began: 'not known' })
const own = (url: string, body: object): Promise<GoActAnswer> => withKey<Of<GoActAnswer, true>, Of<GoActAnswer, false>>(url, body, {})
// Changes one limit or reserve, of which `key` is the name: the browser's own goes as `pairing`. The answer is
// the engine's result line, or its words for why not.
export const setRoom = (vendor: 'claude' | 'codex', key: 'five-hour' | 'weekly' | 'reserve' | 'weekly-reserve', value: number | 'default'): Promise<RoomSetAnswer> => withKey<Of<RoomSetAnswer, true>, Of<RoomSetAnswer, false>>('/api/room/set', { vendor, key, value }, {}, 'pairing')
export const goStop = (run: string): Promise<GoActAnswer> => own('/api/go/stop', { run })
// What a run that died left; with `release`, its folder is given back.
export const goClear = (run: string, release: boolean): Promise<GoActAnswer> => own('/api/go/clear', { run, release })
// One yes to several steps (server/src/ahead.ts): where it stands, which is read with no key; what it would
// be; the yes; and its end.
export async function getAhead(): Promise<Ahead | null> {
  const res = await fetch('/api/ahead')
  if (!res.ok) throw new Error(`go-ahead ${res.status}`)
  return ((await res.json()) as { ahead: Ahead | null }).ahead
}
export const aheadLook = (what: AheadWhat): Promise<AheadLookAnswer> => withKey<Of<AheadLookAnswer, true>, Of<AheadLookAnswer, false>>('/api/ahead/look', { what }, {})
export const aheadStart = (ticket: string): Promise<GoActAnswer> => own('/api/ahead/start', { ticket })
export const aheadStop = (): Promise<GoActAnswer> => own('/api/ahead/stop', {})

// What a plan would make of the records. It reads the plan's file and keeps nothing.
export const planLook = (what: PlanWhat): Promise<PlanLookAnswer> => withKey<Of<PlanLookAnswer, true>, Of<PlanLookAnswer, false>>('/api/plan/look', what, {})
// Keeps what was looked at. An answer that cannot be read leaves it not known whether it was.
export const planKeep = async (what: PlanWhat & { digest: string }): Promise<PlanKeepAnswer> =>
  !isPaired() ? { ok: false, error: 'this browser is not paired', key: true, kept: 'no' } : withKey<Of<PlanKeepAnswer, true>, Of<PlanKeepAnswer, false>>('/api/plan/keep', what, { kept: 'not known' })
type InProgram = { project: string; program: string }
export const sayDone = (at: InProgram, step: string): Promise<GoActAnswer> => own('/api/work/done', { ...at, step })
export const sayRule = (at: InProgram, ruling: string, text: string): Promise<GoActAnswer> => own('/api/work/rule', { ...at, ruling, text })
