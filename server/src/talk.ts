// The conversations on the page. `talk serve` has them; this file starts it as a child process when a
// page first asks, passes requests on and tells the page what comes back. It imports nothing of it and
// copies none of its rules, so a slow or broken answer cannot hold the address the hooks post to.
//
// With `CENTIMANUS_TALK` unset nobody answers, and no process is ever started. Who else answers, and
// whether Codex is let through, is the child's to say.
//
// WHEN IT GOES WRONG. Every request is answered at once by a child that is well, so one that is silent
// for ten seconds is ended. Whatever waited is refused in words, every open stream is told that there
// is no more, and the next request starts a new child. One that ends before it ever answered is not
// started again for ten seconds. Nothing here throws, and nothing of a child's standard error is read.
//
// A LOOK TAKES LONGER. The child starts two programs for it, so it has a time of its own. One that does
// not come in it is given up, and the child stays: it has the conversations. Clicks at once on one who
// answers share one.

import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import path from 'node:path'
import { ROOT } from './config.ts'

export const TALK_TIMEOUT_MS = 10_000
export const TALK_REST_MS = 10_000
/** Longer than the child gives the slower of the two programs of a look (`TIMES` in talk/src/look.ts). */
export const TALK_LOOK_MS = 60_000
/** How long the child has to write down what was under way when the server ends. */
export const TALK_LEAVE_MS = 8_000
/** More than a whole conversation in one answer (4 MB at most, and as text within text a little more). */
const MOST_OUTPUT = 24 * 1024 * 1024
/** Requests that may wait at once, and pages that may listen. */
const MOST_WAITING = 50
export const MOST_LISTENING = 50

const ENTRY = path.join(ROOT, 'talk', 'src', 'main.ts')
const DOING = ['start', 'preview', 'send', 'cancel', 'retry', 'new thread', 'direct'] as const
// What a page may say with each of them. Nothing else of a body goes further than this file.
const FIELDS = ['project', 'conversation', 'provider', 'message', 'subject', 'label', 'base', 'text', 'design', 'include', 'unseen', 'digest', 'scope', 'goOn', 'turn', 'attempt', 'hold', 'pace', 'fault', 'at', 'go'] as const

/** `code` is one short word or two for the page (`talk/README.md` has them); `error` is for the person. What else a refusal carries goes through as it is. */
export type TalkAnswer = { ok: true; [k: string]: unknown } | { ok: false; code: string; error: string }
export type TalkListener = { line(text: string): void; gone(why: string): void }
export type Talk = {
  ask(asked: Record<string, unknown>): Promise<TalkAnswer>
  /** Resolves once the lines that are kept may come. `stop` when the page has gone. */
  follow(asked: Record<string, unknown>, listener: TalkListener): Promise<{ ok: true; stop: () => void } | Extract<TalkAnswer, { ok: false }>>
  close(): Promise<void>
}

const NOBODY = 'Nobody answers here: CENTIMANUS_TALK is not set.'
/** What the state is where nobody can be asked. */
export const noState = (why: string): Extract<TalkAnswer, { ok: true }> => ({ ok: true, providers: [], first: null, provider: 'none', ready: false, why })
const FIX = 'Start the inbox with CENTIMANUS_TALK=offline for the script, CENTIMANUS_TALK=codex for Codex, or CENTIMANUS_TALK=claude for Claude.'
const DIED = 'The process that has the conversations stopped. What was said is kept. Ask again.'
const SILENT = 'The process that has the conversations did not answer, so it was ended. What was said is kept. Ask again.'
const TOO_LONG = 'The look took too long, so it was given up. Nothing was sent, and nothing was changed. Look again.'
const no = (code: string, error: string): Extract<TalkAnswer, { ok: false }> => ({ ok: false, code, error })

/** The request in a body the page posted, or why it is refused. */
export function talkInput(body: unknown): { asked: Record<string, unknown> } | { error: string } {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return { error: 'the body is an object' }
  const b = body as Record<string, unknown>
  if (!(DOING as readonly unknown[]).includes(b.do)) return { error: `"do" is one of: ${DOING.join(', ')}` }
  const asked: Record<string, unknown> = { do: b.do }
  for (const k of FIELDS) if (Object.hasOwn(b, k)) asked[k] = b[k]
  return { asked }
}

export type TalkStart = () => ChildProcess
const child = (data: string, env: NodeJS.ProcessEnv): TalkStart => () =>
  spawn(process.execPath, ['--disable-warning=ExperimentalWarning', ENTRY, 'serve', '--data', data], { cwd: ROOT, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })

type Waiting = { yes: (a: TalkAnswer) => void; timer: NodeJS.Timeout }
type Going = { process: ChildProcess; waiting: Map<number, Waiting>; listeners: Map<number, TalkListener>; answered: boolean; over: boolean; gone: Promise<void> }

export function createTalk(o: { data: string; env?: NodeJS.ProcessEnv; start?: TalkStart; now?: () => number; timeoutMs?: number; lookMs?: number; leaveMs?: number }): Talk {
  const env = o.env ?? process.env
  const now = o.now ?? (() => Date.now())
  const start = o.start ?? child(o.data, env)
  let going: Going | null = null
  let ids = 0
  let closed = false
  // No new child before this time.
  let rest = 0
  /** The looks that are out, by whom they are at. */
  const looking = new Map<unknown, Promise<TalkAnswer>>()

  // The child is over for us, whether it has gone yet or not.
  const drop = (g: Going, why: string): void => {
    if (g.over) return
    g.over = true
    if (going === g) going = null
    if (!g.answered) rest = now() + TALK_REST_MS
    for (const w of g.waiting.values()) {
      clearTimeout(w.timer)
      w.yes(no('stopped', why))
    }
    g.waiting.clear()
    for (const l of g.listeners.values()) l.gone(why)
    g.listeners.clear()
  }
  // Its own children end when it does: their input closes with it.
  const endNow = (g: Going, why: string): void => {
    drop(g, why)
    g.process.kill()
  }

  const heard = (g: Going, text: string): void => {
    if (g.over) return
    let m: Record<string, unknown> | null = null
    try {
      m = JSON.parse(text) as Record<string, unknown> | null
    } catch {
      // not a line of ours
    }
    if (!m || typeof m !== 'object') return endNow(g, DIED)
    if (typeof m.of === 'number') {
      const l = g.listeners.get(m.of)
      if (typeof m.line === 'string') l?.line(m.line)
      else if (l) {
        g.listeners.delete(m.of)
        l.gone(typeof m.gone === 'string' ? m.gone : DIED)
      }
      return
    }
    const w = typeof m.id === 'number' ? g.waiting.get(m.id) : undefined
    if (!w) return
    g.answered = true
    g.waiting.delete(m.id as number)
    clearTimeout(w.timer)
    const { id: _, ...answer } = m
    w.yes(answer.ok === true || (typeof answer.error === 'string' && typeof answer.code === 'string') ? (answer as TalkAnswer) : no('stopped', DIED))
  }

  const begin = (): Going | null => {
    let p: ChildProcess
    try {
      p = start()
    } catch {
      return null
    }
    let resolve = (): void => {}
    const gone = new Promise<void>((done) => { resolve = done })
    const g: Going = { process: p, waiting: new Map(), listeners: new Map(), answered: false, over: false, gone }
    p.on('error', () => {
      drop(g, DIED)
      if (p.pid === undefined) resolve()
    })
    p.on('exit', () => {
      drop(g, DIED)
      resolve()
    })
    p.stdin?.on('error', () => {})
    let parts: string[] = []
    let size = 0
    p.stdout?.setEncoding('utf8')
    p.stdout?.on('data', (d: string) => {
      const rows = d.split('\n')
      for (const [i, row] of rows.entries()) {
        parts.push(row)
        size += row.length
        if (i === rows.length - 1) break
        const text = parts.join('')
        parts = []
        size = 0
        heard(g, text)
      }
      if (size > MOST_OUTPUT) endNow(g, DIED)
    })
    return g
  }

  const pass = (asked: Record<string, unknown>, listener?: TalkListener): Promise<{ answer: TalkAnswer; g: Going | null; id: number }> => {
    const refused = (code: string, error: string) => Promise.resolve({ answer: no(code, error), g: null, id: 0 })
    if (closed) return refused('stopped', 'The inbox is closing.')
    if (!env.CENTIMANUS_TALK) return refused('nobody', NOBODY)
    if (!going && now() < rest) return refused('stopped', 'The process that has the conversations could not be started. Ask again in a moment.')
    const g = (going ??= begin())
    if (!g) {
      rest = now() + TALK_REST_MS
      return refused('stopped', 'The process that has the conversations could not be started. Ask again in a moment.')
    }
    if (g.waiting.size >= MOST_WAITING) return refused('stopped', 'Too much is being asked at once. Ask again in a moment.')
    const id = ++ids
    // Before the answer, so that no line that comes with it is missed.
    if (listener) g.listeners.set(id, listener)
    return new Promise((resolve) => {
      const look = asked.do === 'look'
      const giveUp = (): void => {
        g.waiting.delete(id)
        resolve({ answer: no('stopped', TOO_LONG), g, id })
      }
      const timer = setTimeout(() => (look ? giveUp() : endNow(g, SILENT)), look ? (o.lookMs ?? TALK_LOOK_MS) : (o.timeoutMs ?? TALK_TIMEOUT_MS))
      timer.unref()
      g.waiting.set(id, { timer, yes: (answer) => resolve({ answer, g, id }) })
      g.process.stdin?.write(`${JSON.stringify({ ...asked, id })}\n`)
    })
  }

  return {
    async ask(asked) {
      if (asked.do === 'state' && !env.CENTIMANUS_TALK && !closed) return noState(NOBODY)
      if (asked.do !== 'look') return (await pass(asked)).answer
      // As the child says it where it is asked (`talk/src/look.ts`).
      if (!env.CENTIMANUS_TALK && !closed) return { ok: true, provider: 'none', ready: false, items: [{ what: 'who answers', is: 'missing', words: NOBODY, fix: FIX }], unseen: [] }
      const { provider } = asked
      const out = looking.get(provider) ?? pass(asked).then((r) => r.answer).finally(() => void looking.delete(provider))
      looking.set(provider, out)
      return out
    },
    async follow(asked, listener) {
      if (going && going.listeners.size >= MOST_LISTENING) return no('stopped', 'Too many pages are listening.')
      const { answer, g, id } = await pass({ ...asked, do: 'follow' }, listener)
      if (!answer.ok) {
        g?.listeners.delete(id)
        return answer
      }
      return {
        ok: true,
        stop() {
          if (g?.listeners.delete(id) && !g.over) g.process.stdin?.write(`${JSON.stringify({ id: ++ids, do: 'unfollow', of: id })}\n`)
        },
      }
    },
    async close() {
      closed = true
      const g = going
      if (!g) return
      drop(g, 'The inbox is closing.')
      g.process.stdin?.end()
      const timer = setTimeout(() => g.process.kill(), o.leaveMs ?? TALK_LEAVE_MS)
      await g.gone
      clearTimeout(timer)
    },
  }
}
