// The engine's word that one more paid call may go out, and its mark for as long as that call is out.
//
// The limits, the reserves and what counts as a call that is out are the engine's, and nothing of them
// is here. One fixed command is started for each vendor, with no shell: it reads that vendor's windows, says
// yes or no in one line of JSON, and after a yes stays, with the call counted, until its input closes.
// Whatever is not a plain yes from a process that is still there is a no. What it says of figures that are
// old goes to the person as it is, and what a call shows of the windows goes back to it unread (`put`).

import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import path from 'node:path'
import { splitter } from './rows.ts'
import { killTree, LEAVE_MS } from './rpc.ts'
import type { Program } from './rpc.ts'
import { roomAgain } from './words.ts'

const command = (vendor: 'codex' | 'claude'): Program => ({
  file: process.execPath,
  args: ['--disable-warning=ExperimentalWarning', path.resolve(import.meta.dirname, '..', '..', 'engine', 'src', 'main.ts'), 'room', '--hold', vendor],
})
/** All that this starts, one for each. A test gives the adapter a stand-in for it. */
export const HOLD = command('codex')
export const CLAUDE_HOLD = command('claude')

const LONGEST_LINE = 64 * 1024
const MOST_WORDS = 500

/** `old`: what is said to a person of figures that the yes was given on, or null when there is nothing to say. */
type May = { ok: true; old: string | null } | { ok: false; words: string }
export type Hold = {
  /** Whether the message may go out, or the words for why not. It never rejects. */
  may: Promise<May>
  /** Hands over one line of what the call says, for the engine to keep what it knows in it. */
  put(line: unknown): void
  /** Lets it go by closing its input, and ends it by force when it has not gone in time. */
  end(ms?: number): void
  kill(): void
  /** Settles once it has gone, and its mark with it. */
  gone: Promise<void>
}

/** A hold that went before the message did, or was never there. */
export const unasked = (why: string): string => `Whether there is room for one more call could not be learned from the engine, so nothing was sent: ${why}.`

/** The engine's words on one line, and not too many. */
const plainly = (said: string): string => said.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, MOST_WORDS).toWellFormed()

/** The words of a refusal: the engine's own, and when there is room again. Null when the line is not one. */
function refusal(v: Record<string, unknown>, now: number): string | null {
  if (v.ok !== false || typeof v.plain !== 'string' || !v.plain.trim() || typeof v.fix !== 'string') return null
  return `${plainly(`${v.plain} ${v.fix}`)}.${roomAgain(typeof v.until === 'number' ? v.until : 0, now)}`
}

export function askHold(program: Program, o: { cwd: string; env: NodeJS.ProcessEnv; ms: number; now: () => number }): Hold {
  const { promise: gone, resolve: isGone } = Promise.withResolvers<void>()
  const { promise: may, resolve } = Promise.withResolvers<May>()
  let left = false
  let said = false
  let leaving: NodeJS.Timeout | null = null

  let child: ChildProcess
  try {
    child = spawn(program.file, program.args, { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, shell: false })
  } catch {
    isGone()
    return { may: Promise.resolve({ ok: false, words: unasked('it could not be started') }), put() {}, end() {}, kill() {}, gone }
  }
  const kill = (): void => {
    if (!left) killTree(child)
  }
  const end = (ms = LEAVE_MS): void => {
    if (left || leaving) return
    child.stdin?.end()
    leaving = setTimeout(kill, ms)
  }
  const tell = (v: May): void => {
    if (said) return
    said = true
    clearTimeout(slow)
    resolve(v)
    if (!v.ok) end()
  }
  const no = (why: string): void => tell({ ok: false, words: unasked(why) })
  const slow = setTimeout(() => {
    no('it did not answer in time')
    kill()
  }, o.ms)

  const leave = (): void => {
    if (left) return
    left = true
    if (leaving) clearTimeout(leaving)
    isGone()
  }
  // `spawn` failing comes as an error with no process; an error later does not mean that it has gone.
  child.on('error', () => {
    if (child.pid !== undefined) return
    no('it could not be started')
    leave()
  })
  child.on('exit', leave)
  // What it said last may come after it has gone, but never after this.
  child.on('close', () => no('it ended without an answer'))
  child.stdin?.on('error', () => {})
  child.stdout?.on('data', splitter(LONGEST_LINE, (row) => {
    if (said) return
    let v: Record<string, unknown> = {}
    try {
      v = Object(JSON.parse(row)) as Record<string, unknown>
    } catch {
      // not its line
    }
    // A yes counts only while the mark is there, and the mark is there only while the process is.
    if (v.ok === true) return left ? no('it ended as it answered') : tell({ ok: true, old: (typeof v.old === 'string' && plainly(v.old)) || null })
    const words = refusal(v, o.now())
    if (words) tell({ ok: false, words })
    else no('what it said is not an answer')
  }, () => {
    no('what it said is not an answer')
    kill()
  }))

  return {
    may, end, kill, gone,
    put(line) {
      if (!left && child.stdin?.writable) child.stdin.write(`${JSON.stringify(line)}\n`)
    },
  }
}
