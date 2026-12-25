// The page's side of the server's addresses. `fetch` and `EventSource` are handed in, so a test can stand in
// for both. Nothing here asks twice: what goes wrong is said, and `session.ts` decides what follows.
import type { Refused } from './words.ts'

export type Where = { project: string; conversation: string }
export type Reply = ({ ok: true } & Record<string, unknown>) | Refused
export type Ears = {
  /** The server has the conversation, and what is new will come. */
  open(): void
  line(text: string): void
  /** There is no more for now, and why. */
  gone(why: string): void
  /** The connection broke, or was refused. */
  lost(): void
}
export type Client = {
  state(): Promise<Reply>
  /** What a first message to one who answers needs, and whether it is there. It starts programs, so only for a press. */
  look(leave: AbortSignal, provider?: string): Promise<Reply>
  post(body: object): Promise<Reply>
  /** Every line of a conversation, or why not: a stream cannot say that. */
  kept(where: Where): Promise<Reply>
  /** The lines after one, as they come. It ends once, by `gone`, `lost` or the returned stop. */
  follow(where: Where, after: number, ears: Ears): () => void
}

/** What is used of an `EventSource`. */
export type Source = {
  onopen: ((e: never) => void) | null
  onmessage: ((e: { data: string }) => void) | null
  onerror: ((e: never) => void) | null
  addEventListener(name: 'gone', heard: (e: { data?: unknown }) => void): void
  close(): void
}
type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

/** Longer than the server waits for its own process, so its words come first. */
const PATIENCE_MS = 20_000
const LOOK_MS = 70_000
const text = (v: unknown): string => (typeof v === 'string' ? v : '')

export function createClient(o: { fetch: Fetch; open: (url: string) => Source; base?: string; patienceMs?: number; lookMs?: number }): Client {
  const base = o.base ?? '/api/talk'
  const ask = async (url: string, body?: object, signal = AbortSignal.timeout(o.patienceMs ?? PATIENCE_MS)): Promise<Reply> => {
    try {
      const r = await o.fetch(url, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal } : { signal })
      const got = await r.json() as Record<string, unknown> | null
      if (r.ok && got?.ok === true) return got as Reply
      if (r.ok || !got) return { ok: false, code: 'unknown', error: '' }
      // Refused before the conversations were asked, by an address that has no codes.
      const { unseen, digest } = got, turns = Array.isArray(unseen) && unseen.every((t) => typeof t === 'string') ? { unseen: unseen as string[] } : {}
      return { ok: false, code: text(got.code) || (r.status >= 500 ? 'stopped' : 'bad request'), error: text(got.error), ...turns, ...(typeof digest === 'string' ? { digest } : {}) }
    } catch { return { ok: false, code: 'unknown', error: '' } }
  }
  const query = (q: Record<string, string>) => new URLSearchParams(q).toString()
  return {
    state: () => ask(base + '/state'),
    look: (leave, provider) => ask(base + '/look' + (provider === undefined ? '' : `?${query({ provider })}`), undefined, AbortSignal.any([leave, AbortSignal.timeout(o.lookMs ?? LOOK_MS)])),
    post: (body) => ask(base, body),
    kept: (where) => ask(`${base}?${query(where)}`),
    follow(where, after, ears) {
      const source = o.open(`${base}/stream?${query({ ...where, after: String(after) })}`)
      let over = false
      // A browser opens a stream again by itself, and at once. When it is asked again is the page's to say.
      const end = (tell?: () => void) => {
        if (over) return
        over = true
        source.close()
        tell?.()
      }
      source.onopen = () => { if (!over) ears.open() }
      source.onmessage = (e) => { if (!over) ears.line(e.data) }
      source.onerror = () => end(ears.lost)
      source.addEventListener('gone', (e) => end(() => {
        let why = ''
        try { why = text((JSON.parse(text(e.data)) as { why?: unknown }).why) } catch { /* said in our own words */ }
        ears.gone(why)
      }))
      return () => end()
    },
  }
}
