import type { Detail, Digest, Inbox, JournalEvent, RoomAnswer, RoomSetAnswer, ServedRun, TrailKind, TrailPage, WireAnswer, WorkProgramAnswer, WorkProgramsAnswer } from '../../server/src/types.ts'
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

// Changes one limit or reserve. The answer is the engine's result line, or its words for why not.
export async function setRoom(vendor: 'claude' | 'codex', key: 'five-hour' | 'weekly' | 'reserve' | 'weekly-reserve', value: number | 'default'): Promise<RoomSetAnswer> {
  const res = await fetch('/api/room/set', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ vendor, key, value }) })
  try {
    const body = (await res.json()) as { ok?: unknown; line?: unknown; error?: unknown }
    if (body.ok === true && typeof body.line === 'string') return { ok: true, line: body.line }
    return { ok: false, error: typeof body.error === 'string' ? body.error : `the inbox answered ${res.status}` }
  } catch {
    return { ok: false, error: `the inbox answered ${res.status}` }
  }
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

// The key this browser was paired with. It is kept here, sent only in the body of an answer, and
// never shown. Where storage is blocked it lasts for the visit.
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

// Answers an ask with the kept key. A refused key is forgotten.
export async function answerAsk(ask: number, text: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const key = pairedKey()
  if (!key) return { ok: false, error: 'this browser is not paired' }
  const res = await fetch('/api/wire/answer', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, ask, text }) })
  try {
    const body = (await res.json()) as { ok?: unknown; error?: unknown; key?: unknown }
    if (body.ok === true) return { ok: true }
    // Unless another tab has paired again since this was sent.
    if (body.key === true && pairedKey() === key) keepKey(null)
    return { ok: false, error: typeof body.error === 'string' ? body.error : `the inbox answered ${res.status}` }
  } catch {
    return { ok: false, error: `the inbox answered ${res.status}` }
  }
}
