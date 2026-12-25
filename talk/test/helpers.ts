// What the tests of the conversations share: a folder of their own, a provider that says what the test
// tells it to, and a reader to wait on. Nothing here waits by the clock.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { TestContext } from 'node:test'
import type { CanvasEvent } from '../../atlas/src/canvas/events.ts'
import type { Line } from '../src/lines.ts'
import type { About, Ask, Provider, Tell } from '../src/provider.ts'
import { createTalk, Refusal } from '../src/talk.ts'
import type { Talk } from '../src/talk.ts'

// What a test has to close before its folder can go, the last made first.
const closers = new WeakMap<TestContext, (() => Promise<unknown> | void)[]>()

export function folder(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-'))
  const mine: (() => Promise<unknown> | void)[] = closers.get(t) ?? []
  closers.set(t, mine)
  t.after(async () => {
    for (let close = mine.pop(); close; close = mine.pop()) await close()
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 })
  })
  return dir
}
/** Has this closed before the folder of the test is removed. The folder is made first. */
export const closing = (t: TestContext, close: () => Promise<unknown> | void): void => void closers.get(t)!.push(close)

export const SUBJECT = 'p/demo/c/12@a1b2c3d4e5f60718293a4b5c6d7e8f9001122334/r/77/o/tests'
export const FIRST = 'When I come back, show me the last result I inspected and give me a way back to the whole project.'
export const SECOND = 'Keep that where I put it. Put the newer result beside the original and show me which revision each covers.'

const ALL = { propose: true, stop: true, resume: true }
/** Made up, for the names the tests use. Any other id is a model of that name. */
const about = (id: string): About => (id === 'offline'
  ? { id, name: 'Offline script', kind: 'script', at: 'this machine', model: null, goes: 'It stays here.', can: ALL }
  : { id, name: id[0]!.toUpperCase() + id.slice(1), kind: 'model', at: 'Somewhere', model: `${id}-1`, goes: `It goes to ${id}.`, can: ALL })

/** Somebody who answers when the test says so. */
export function puppet(id = 'codex', over: Partial<About> = {}) {
  const asks: { ask: Ask; tell: Tell; cancels: number; abandoned: number }[] = []
  const provider: Provider = {
    ...about(id), ...over,
    ready: () => ({ ready: true }),
    send(ask, tell) {
      const mine = { ask, tell, cancels: 0, abandoned: 0 }
      asks.push(mine)
      return { cancel: () => void mine.cancels++, abandon: () => void mine.abandoned++ }
    },
    close: async () => {},
  }
  return { provider, asks, last: () => asks.at(-1)! }
}

/** The lines of a conversation as a reader is told them, and a way to wait for one. */
export function reading(talk: Talk, where: { project: string; conversation: string }, after = 0) {
  const lines: Line[] = []
  const gone: string[] = []
  const waits = new Set<() => void>()
  const stop = talk.follow({ ...where, after }, {
    line(text) {
      lines.push(JSON.parse(text) as Line)
      for (const w of [...waits]) w()
    },
    gone: (why) => void gone.push(why),
  })
  const until = (is: (l: Line) => boolean, from = 0): Promise<Line> =>
    new Promise((resolve) => {
      const look = (): void => {
        const found = lines.slice(from).find(is)
        if (!found) return
        waits.delete(look)
        resolve(found)
      }
      waits.add(look)
      look()
    })
  return { lines, gone, stop, until, ended: (from = 0) => until((l) => l.kind === 'ended', from) as Promise<Extract<Line, { kind: 'ended' }>> }
}

export const eventsIn = (lines: Line[]): CanvasEvent[] => lines.flatMap((l) => (l.kind === 'event' ? [l.event] : []))
export const kindsIn = (lines: Line[]): string[] => lines.map((l) => (l.kind === 'event' ? l.event.type : l.kind))

/** Where a message to one goes, as a page is told it. */
export const scopeOf = (talk: Talk, id: string): string => (talk.ask({ do: 'state' }).providers as { id: string; scope: string }[]).find((p) => p.id === id)!.scope
/** The one form of what a yes is for, made by hand: who gets it, where that is, and the bytes of the text. */
export function digestFor(talk: Talk, id: string, shared: string): string {
  const p = (talk.ask({ do: 'state' }).providers as { id: string; at: string; scope: string }[]).find((x) => x.id === id)!
  return crypto.createHash('sha256').update(`${JSON.stringify([p.id, p.at, p.scope])}\n${shared}`).digest('hex')
}

/** What a preview of these fields says to be told of: the turns that were not seen, and the text by its digest. */
export function told(talk: Talk, asked: Record<string, unknown>): { unseen: unknown; digest: unknown } {
  const { unseen, digest } = talk.ask({ ...asked, do: 'preview' })
  return { unseen, digest }
}
/** A message by its fields, from somebody who was told all of that. */
export const knowing = <T extends Record<string, unknown>>(talk: Talk, asked: T) => ({ ...asked, ...told(talk, asked) })

let ids = 0
export function begun(talk: Talk, project = 'demo', provider = talk.ask({ do: 'state' }).provider) {
  const { conversation } = talk.ask({ do: 'start', provider, project, subject: SUBJECT, label: 'Tests on #12' }) as { conversation: string }
  const where = { project, conversation }
  return {
    where,
    /** With `include`, it says what a preview of the same says now, unless it is told otherwise: the person saw that very text. */
    send(text: string, over: { provider?: unknown; include?: unknown; unseen?: unknown; digest?: unknown; [k: string]: unknown } = {}) {
      const asked = { ...where, message: `m${++ids}`, provider, subject: SUBJECT, label: 'Tests on #12', base: 0, text, ...over }
      return talk.ask({ do: 'send', ...('include' in over && !('unseen' in over && 'digest' in over) ? told(talk, asked) : {}), ...asked })
    },
    cancel: (turn = 't1', attempt = 0) => talk.ask({ do: 'cancel', ...where, turn, attempt }),
    retry: (turn: string, attempt: number) => talk.ask({ do: 'retry', ...where, provider, turn, attempt }),
    /** A new thread, of who began it or of somebody else. */
    fresh: (who: unknown = provider) => talk.ask({ do: 'new thread', ...where, provider: who }),
  }
}

export const talkOn = (dir: string, who: Provider | Provider[] | null, o: { cancelMs?: number; why?: string } = {}): Talk =>
  createTalk({ dir, providers: Array.isArray(who) ? who : who ? [who] : [], ...o })

/** How a request is refused, or null when it is not. */
export function refusal(make: () => unknown): Refusal | null {
  try {
    make()
    return null
  } catch (e) {
    if (e instanceof Refusal) return e
    throw e
  }
}
/** The code of that alone. */
export const refused = (make: () => unknown): string | null => refusal(make)?.code ?? null

export const journal = (dir: string, conversation: string): string => path.join(dir, conversation, 'journal.jsonl')
export const say = (text: string) => ({ type: 'say', text })
export const put = (id: string, text = id) => ({ type: 'propose', ops: [{ op: 'put', id, kind: 'heading', box: { x: 0, y: 0, w: 4, h: 2 }, texts: { text } }] })
