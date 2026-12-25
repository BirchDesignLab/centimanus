// A program spoken to in JSON lines over its standard input and output, as `codex app-server` is. Both
// sides ask and both answer, so a line is an answer to us (`id`, no `method`), something asked of us
// (`id` and `method`), or something told (`method`, no `id`).
//
// `connect` speaks like that. `open` is for any program that speaks in lines of JSON.
//
// It is started with no shell. Closing its input is the orderly way to end it. One that does not go is
// ended by its tree, through its own handle and only while it is known to be running.

import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { splitter } from './rows.ts'

export type Program = { file: string; args: string[] }

/** The only things ever asked of the program. No page and no provider names a method. */
export type Method = 'initialize' | 'account/read' | 'account/rateLimits/read' | 'config/read' | 'thread/start' | 'thread/resume' | 'thread/turns/list' | 'turn/start' | 'turn/interrupt'

/** The program answered with an error. */
export class Answered extends Error {}
/** No answer: it was too slow, or it has gone. */
export class Silent extends Error {}

export type Ears = {
  told(method: string, params: Record<string, unknown>): void
  asked(id: string | number, method: string, params: Record<string, unknown>): void
  /** It has gone, or never came. `started` is false when it could not be started at all, `flooded` true when we ended it for a line that is too long. */
  gone(started: boolean, flooded: boolean): void
}

export type Line = {
  ask(method: Method, params: unknown, ms: number): Promise<Record<string, unknown>>
  tell(method: 'initialized'): void
  answer(id: string | number, result: unknown): void
  refuse(id: string | number, message: string): void
} & Omit<Pipe, 'put'>

export const LEAVE_MS = 5_000
/** How long after a program's end what it said last is waited for. */
const LAST_WORDS_MS = 500
const LONGEST_LINE = 8 * 1024 * 1024

/** Ends a process we started and everything it started. Does nothing for one that has gone. */
export function killTree(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform !== 'win32') return void child.kill('SIGKILL')
  try {
    const helper = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    helper.on('error', () => void child.kill())
    helper.on('close', (code) => {
      if (code !== 0 && child.exitCode === null && child.signalCode === null) child.kill()
    })
  } catch {
    child.kill()
  }
}

/** What a program we start is given of our environment: all but the names of an agent or its vendor, less one that is named (`but`). */
export function lessAgents(from: NodeJS.ProcessEnv, but?: string): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(from).filter(([k]) => k.toUpperCase() === but || !/^(CLAUDE|ANTHROPIC|OPENAI|CODEX|CENTIMANUS|ONETOOL)/i.test(k)))
}

export const within = (p: Promise<unknown>, ms: number): Promise<boolean> =>
  new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), ms)
    void p.then(() => { clearTimeout(t); resolve(true) })
  })

/** Ends all of these: in a second by themselves, or by force. */
export async function endAll(these: Iterable<Omit<Pipe, 'put'>>): Promise<void> {
  const all = [...these]
  const gone = Promise.all(all.map((one) => one.gone))
  for (const one of all) one.end()
  if (await within(gone, 1_000)) return
  for (const one of all) one.kill()
  await within(gone, LEAVE_MS)
}

const record = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/** A program that is running. */
export type Pipe = {
  put(line: unknown): void
  /** Closes its input, and ends it by force when it has not gone in time. */
  end(): void
  /** Ends it and what it started, now. */
  kill(): void
  /** Settles once it has gone. */
  gone: Promise<void>
}

/** Starts a program. `line` is told every line of JSON it says, and `gone` is as in `Ears`. */
export function open(program: Program, o: { cwd: string; env: NodeJS.ProcessEnv }, ears: { line(m: Record<string, unknown>): void; gone: Ears['gone'] }): Pipe {
  let left = false
  let flooded = false
  let leaving: NodeJS.Timeout | null = null
  let late: NodeJS.Timeout | null = null
  const { promise: gone, resolve: isGone } = Promise.withResolvers<void>()

  const leave = (started: boolean): void => {
    if (left) return
    left = true
    if (leaving) clearTimeout(leaving)
    if (late) clearTimeout(late)
    isGone()
    ears.gone(started, flooded)
  }

  let child: ChildProcess
  try {
    child = spawn(program.file, program.args, { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, shell: false })
  } catch {
    queueMicrotask(() => leave(false))
    return { put() {}, end() {}, kill() {}, gone }
  }
  const kill = (): void => {
    if (!left) killTree(child)
  }
  // `spawn` failing comes as an error with no process; an error later does not mean that it has gone.
  child.on('error', () => {
    if (child.pid === undefined) leave(false)
  })
  // What it said last may come after its end, as why it ended. Something it started may keep its output open.
  child.on('exit', () => {
    late = setTimeout(() => leave(true), LAST_WORDS_MS)
  })
  child.on('close', () => leave(true))
  child.stdin?.on('error', () => {})
  child.stdout?.on('data', splitter(LONGEST_LINE, (row) => {
    if (left) return
    let m: unknown
    try {
      m = JSON.parse(row)
    } catch {
      return // not of the protocol
    }
    ears.line(record(m))
  }, () => {
    flooded = true
    kill()
  }))

  return {
    put(line) {
      if (!left && child.stdin?.writable) child.stdin.write(`${JSON.stringify(line)}\n`)
    },
    end() {
      if (left || leaving) return
      child.stdin?.end()
      leaving = setTimeout(kill, LEAVE_MS)
    },
    kill,
    gone,
  }
}

export function connect(program: Program, o: { cwd: string; env: NodeJS.ProcessEnv }, ears: Ears): Line {
  const waiting = new Map<number, { yes: (v: Record<string, unknown>) => void; no: (e: Error) => void }>()
  let ids = 0
  let left = false
  const { put, end, kill, gone } = open(program, o, {
    line(m) {
      const { id, method } = m
      if (typeof method === 'string') {
        if (typeof id === 'string' || typeof id === 'number') ears.asked(id, method, record(m.params))
        else ears.told(method, record(m.params))
        return
      }
      const w = typeof id === 'number' ? waiting.get(id) : undefined
      if (!w) return
      waiting.delete(id as number)
      if (m.error !== undefined && m.error !== null) {
        const e = record(m.error)
        w.no(new Answered(typeof e.message === 'string' ? e.message : ''))
      } else w.yes(record(m.result))
    },
    gone(started, flooded) {
      left = true
      for (const w of waiting.values()) w.no(new Silent('it has gone'))
      waiting.clear()
      ears.gone(started, flooded)
    },
  })

  return {
    ask(method, params, ms) {
      if (left) return Promise.reject(new Silent('it has gone'))
      const id = ++ids
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(id)
          reject(new Silent('it did not answer in time'))
        }, ms)
        waiting.set(id, {
          yes: (v) => { clearTimeout(timer); resolve(v) },
          no: (e) => { clearTimeout(timer); reject(e) },
        })
        put({ id, method, params })
      })
    },
    tell: (method) => put({ method }),
    answer: (id, result) => put({ id, result }),
    refuse: (id, message) => put({ id, error: { code: -32600, message } }),
    end, kill, gone,
  }
}
