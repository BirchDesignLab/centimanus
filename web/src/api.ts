import type { Detail, Digest, Inbox, JournalEvent, ServedRun, TrailKind, TrailPage } from '../../server/src/types.ts'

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
