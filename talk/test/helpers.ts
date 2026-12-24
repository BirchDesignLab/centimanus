// What the tests of the conversations share: a folder of their own, a provider that says what the test
// tells it to, and a reader to wait on. Nothing here waits by the clock.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { TestContext } from 'node:test'
import type { CanvasEvent } from '../../atlas/src/canvas/events.ts'
import type { Line } from '../src/lines.ts'
import type { Ask, Provider, Tell } from '../src/provider.ts'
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

/** Somebody who answers when the test says so. */
export function puppet(name: 'offline' | 'codex' = 'codex') {
  const asks: { ask: Ask; tell: Tell; cancels: number; abandoned: number }[] = []
  const provider: Provider = {
    name,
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

let ids = 0
export function begun(talk: Talk, project = 'demo') {
  const { provider } = talk.ask({ do: 'state' })
  const { conversation } = talk.ask({ do: 'start', provider, project, subject: SUBJECT, label: 'Tests on #12' }) as { conversation: string }
  const where = { project, conversation }
  return {
    where,
    send: (text: string, over: object = {}) => talk.ask({ do: 'send', ...where, message: `m${++ids}`, provider, subject: SUBJECT, label: 'Tests on #12', base: 0, text, ...over }),
    cancel: (turn = 't1', attempt = 0) => talk.ask({ do: 'cancel', ...where, turn, attempt }),
    retry: (turn: string, attempt: number) => talk.ask({ do: 'retry', ...where, turn, attempt }),
  }
}

export const talkOn = (dir: string, provider: Provider | null, o: { cancelMs?: number; why?: string } = {}): Talk => createTalk({ dir, provider, ...o })

/** The code a request is refused with, or null when it is not. */
export function refused(make: () => unknown): string | null {
  try {
    make()
    return null
  } catch (e) {
    if (e instanceof Refusal) return e.code
    throw e
  }
}

export const journal = (dir: string, conversation: string): string => path.join(dir, conversation, 'journal.jsonl')
export const say = (text: string) => ({ type: 'say', text })
export const put = (id: string, text = id) => ({ type: 'propose', ops: [{ op: 'put', id, kind: 'heading', box: { x: 0, y: 0, w: 4, h: 2 }, texts: { text } }] })
