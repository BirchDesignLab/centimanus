// What a first message needs, whether each thing is there, and what would put it right. For a person who
// asks before they send.
//
// IT IS FREE AND CHANGES NOTHING. Two fixed commands are started, with no shell: the program's own
// `--version`, and the engine's `room --json`, which the inbox's Room runs too. The engine starts more by that:
// it asks both programs whether the person is signed in (`codex login status`, `claude auth status`), and
// Codex's own app server for its figures. No message, no thread, no app server of ours, no hold and no mark. The rules for room are the engine's: what is said of it here is
// its own words, and no figure is weighed.
//
// IT IS NO PROMISE. `ready` is true only when every item is. What could not be learned is `not known`,
// which is neither ready nor missing. A message asks for its own hold all the same (`hold.ts`).
//
// Here is the look at Codex, and what every look has. The one at Claude is in `look-claude.ts`.

import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { CODEX_VERSION, envOf } from './codex.ts'
import type { ProviderId } from './lines.ts'
import { killTree, LEAVE_MS } from './rpc.ts'
import type { Program } from './rpc.ts'
import { scrub, WORDS } from './words.ts'

/** What the real program is asked, and nothing else. */
export const VERSION_ARGS = ['--version']
/** The engine's one command here. A test gives a stand-in for it. */
export const ROOM: Program = {
  file: process.execPath,
  args: ['--disable-warning=ExperimentalWarning', path.resolve(import.meta.dirname, '..', '..', 'engine', 'src', 'main.ts'), 'room', '--json'],
}

export const TIMES = {
  version: 10_000,
  /** The engine's own limits come first: ten seconds for a sign-in, and twenty for the windows after it. */
  room: 40_000,
}
export const MOST = { version: 4 * 1024, room: 256 * 1024 }

export type Item = {
  what: 'who answers' | 'second yes' | 'program' | 'version' | 'sign-in' | 'windows' | 'one more call'
  is: 'ready' | 'missing' | 'not known'
  words: string
  /** What would put it right, or null when nothing here can say. */
  fix: string | null
}
export type Look = { provider: ProviderId | 'none'; ready: boolean; items: Item[]; unseen: string[] }
export type Looker = {
  /** Two at once share one. It never rejects, and its answer is not kept. */
  look(): Promise<Look>
  /** Ends what a look started, and lets none start any more. */
  close(): Promise<void>
}

export type LookOptions = {
  /** Whether the second yes is given, and what is wrong with the setting for it, if anything is. */
  yes: boolean
  odd?: string | null
  /** The program with `VERSION_ARGS`, or null when it is not there. Looked for at each look. */
  program: () => Program | null
  room: Program
  /** The data folder, whose limits and calls the engine looks at. */
  data: string
  env: NodeJS.ProcessEnv
  times?: Partial<typeof TIMES>
}

/** What only a message can show. */
export const UNSEEN = [
  'How it goes with the real model on your own sign-in. This version of Codex was run with its limits, and went on with a conversation, against a made-up model only.',
]

const LEAVES = 'Each message leaves this machine, goes to OpenAI on your own Codex sign-in, and uses your Codex allowance.'
export const AGAIN = 'Look again in a moment.'
export const item = (what: Item['what'], is: Item['is'], words: string, fix: string | null = null): Item => ({ what, is, words, fix })
export const after = (what: Item['what'], why: string): Item => item(what, 'not known', `Not looked at: ${why}.`)

type Fields = Record<string, unknown>
export const record = (v: unknown): Fields => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Fields) : {})
/** The engine's words as a sentence of their own. */
export const sentence = (v: unknown): string => {
  const s = scrub(v)
  return s && `${s[0]!.toUpperCase()}${s.slice(1)}${/[.!?]$/.test(s) ? '' : '.'}`
}

export type Ran = { ok: true; text: string } | { ok: false; why: string }

function versionItem(ran: Ran): Item {
  const again = `See what "codex --version" says in a terminal. It has to be ${CODEX_VERSION}.`
  if (!ran.ok) return item('version', 'not known', `Which version this Codex is could not be learned: ${ran.why}.`, again)
  const version = /^codex(?:-cli)? (\d[\w.+-]{0,39})$/.exec(ran.text.trim())?.[1]
  if (!version) return item('version', 'not known', 'Which version this Codex is could not be learned: what it said is not a version of Codex.', again)
  return version === CODEX_VERSION
    ? item('version', 'ready', `This Codex is ${version}, the version this was written for.`)
    : item('version', 'missing', `This Codex is ${version}. This was written for ${CODEX_VERSION} and takes no other.`, `Install version ${CODEX_VERSION} of Codex.`)
}

/** What the engine is given: the data folder to look at, and of Codex its home. */
export const roomEnv = (o: Pick<LookOptions, 'env' | 'data'>): NodeJS.ProcessEnv => ({ ...envOf(o.env), CENTIMANUS_DATA: o.data })
/** What the engine says of one of the two, and why there is nothing to go by where there is not. */
export function roomOf(ran: Ran, vendor: 'codex' | 'claude'): { of: Fields; why: string } {
  if (!ran.ok) return { of: {}, why: ran.why }
  let of: Fields = {}
  try {
    of = record(record(record(JSON.parse(ran.text)).vendors)[vendor])
  } catch {
    // not its answer
  }
  return { of, why: 'what it said cannot be read' }
}
/** Where both windows stand, in words, or null when one is not known. */
export function bothAt(of: Fields): string | null {
  const windows = record(of.windows)
  const [five, week] = [record(windows.fiveHour).usedPercent, record(windows.weekly).usedPercent]
  return Number.isFinite(five) && Number.isFinite(week) ? `the five-hour window is at ${String(five)} percent, the weekly one at ${String(week)} percent` : null
}
/** The same of a Codex account with no five-hour window: the engine gives the weekly one alone. */
function weeklyAt(of: Fields): string | null {
  const windows = record(of.windows)
  const [five, week] = [record(windows.fiveHour).usedPercent, record(windows.weekly).usedPercent]
  return five === null && Number.isFinite(week) ? `there is no five-hour window, the weekly one is at ${String(week)} percent` : null
}
/** Whether one more call may start, by the engine's `mayStart`. `hangs` is what else has to be known for a yes and is not. */
export function callItem(may: Fields, hangs: string | null): Item {
  const refusal = may.ok === false ? sentence(may.refusal) : ''
  return refusal ? item('one more call', 'missing', refusal, 'Wait until there is room again, or change the setting it names, in the Room of the inbox.')
    : may.ok !== true ? item('one more call', 'not known', 'Whether one more call may start could not be learned from the engine.', AGAIN)
      : hangs ? after('one more call', hangs)
        : item('one more call', 'ready', 'The engine would let one more call start now. It is asked again as you send.')
}

/** The engine's answer as three items. What is not in the form it has is not known. */
function roomItems(ran: Ran): Item[] {
  let { of: codex, why } = roomOf(ran, 'codex')
  const signIn = record(codex.signIn)
  const state = signIn.state
  if (typeof state !== 'string') return [item('sign-in', 'not known', `Whether Codex is signed in could not be learned from the engine: ${why}.`, AGAIN), after('windows', 'the engine did not say'), after('one more call', 'the engine did not say')]
  if (state !== 'signed in') {
    why = 'it hangs on the sign-in'
    const signedOut = state === 'signed out'
    return [
      item('sign-in', signedOut ? 'missing' : 'not known', signedOut ? 'Codex is not signed in.' : 'Whether Codex is signed in is not known.', sentence(signIn.step) || AGAIN),
      after('windows', why), after('one more call', why),
    ]
  }

  const at = bothAt(codex) ?? weeklyAt(codex)
  const old = codex.source === 'last call' && Number.isFinite(codex.ageMinutes)
  const figures = at && codex.source === 'live'
    ? item('windows', 'ready', `Read just now: ${at}.`)
    : item('windows', 'not known', at && old ? `Codex did not give its figures now. The last ones known are ${String(codex.ageMinutes)} minutes old.` : 'Codex did not give the figures of both its windows.', AGAIN)
  return [item('sign-in', 'ready', 'Codex is signed in.'), figures, callItem(record(codex.mayStart), figures.is !== 'ready' ? 'it hangs on both windows' : null)]
}

/** Runs commands that say something and end, and ends those that are left when it is closed. */
export function runner() {
  const running = new Map<ChildProcess, Promise<void>>()
  let closed = false

  /** What a command says before it ends by itself, well and in time, or why there is nothing to go by. */
  function run(program: Program, env: NodeJS.ProcessEnv, ms: number, most: number): Promise<Ran> {
    if (closed) return Promise.resolve({ ok: false, why: 'the inbox is closing' })
    const { promise, resolve } = Promise.withResolvers<Ran>()
    const no = (why: string): void => resolve({ ok: false, why })
    let child: ChildProcess
    try {
      // Not in the checkout or the data folder: a program may read the settings of the folder it is in.
      child = spawn(program.file, program.args, { cwd: os.tmpdir(), env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, shell: false })
    } catch {
      no('it could not be started')
      return promise
    }
    const { promise: gone, resolve: isGone } = Promise.withResolvers<void>()
    running.set(child, gone)
    const left = (): void => {
      running.delete(child)
      isGone()
    }
    const slow = setTimeout(() => {
      no('it did not answer in time')
      killTree(child)
    }, ms)
    const parts: Buffer[] = []
    let size = 0
    child.stdout?.on('data', (d: Buffer) => {
      if (size > most) return
      size += d.length
      if (size <= most) return void parts.push(d)
      no('it said more than is taken')
      killTree(child)
    })
    // `spawn` failing comes as an error with no process; an error later does not mean that it has gone.
    child.on('error', () => {
      if (child.pid !== undefined) return
      clearTimeout(slow)
      no('it could not be started')
      left()
    })
    child.on('exit', left)
    child.on('close', (code) => {
      clearTimeout(slow)
      if (code === 0) resolve({ ok: true, text: Buffer.concat(parts).toString('utf8') })
      else no('it failed')
    })
    return promise
  }

  return {
    run,
    async close() {
      closed = true
      const all = [...running]
      for (const [child] of all) killTree(child)
      const late = Promise.withResolvers<void>()
      const timer = setTimeout(late.resolve, LEAVE_MS)
      await Promise.race([Promise.all(all.map(([, gone]) => gone)), late.promise])
      clearTimeout(timer)
    },
  }
}

/** A look where there is one thing to say and nothing to start. */
export const oneLine = (provider: ProviderId | 'none', only: Item): Looker => ({
  look: async () => ({ provider, ready: only.is === 'ready', items: [only], unseen: [] }), close: async () => {},
})

/** A look whose items are learned anew each time, by commands that it may run. */
export function looker(provider: ProviderId, unseen: string[], items: (run: ReturnType<typeof runner>['run']) => Promise<Item[]>): Looker {
  const { run, close } = runner()
  let going: Promise<Look> | null = null
  const look = async (): Promise<Look> => {
    const all = await items(run)
    return { provider, ready: all.every((i) => i.is === 'ready'), items: all, unseen }
  }
  return {
    look: () => (going ??= look().finally(() => { going = null })),
    close,
  }
}

/** The look at Codex. */
export function createLook(o: LookOptions): Looker {
  const times = { ...TIMES, ...o.times }
  return looker('codex', UNSEEN, async (run) => {
    const yes = o.yes ? item('second yes', 'ready', `The second yes is given. ${LEAVES}`)
      : item('second yes', 'missing', `The second yes is not given. ${o.odd ? `${o.odd} ` : ''}It is yours to give and nobody else's. ${LEAVES}`, 'Start the inbox with CENTIMANUS_TALK_LIVE=yes set as well.')
    const found = o.program()
    if (!found) {
      const why = 'Codex was not found'
      return [
        yes, item('program', 'missing', WORDS['not found'], `Install version ${CODEX_VERSION} of Codex, with its program in a folder on PATH (on Windows codex.exe, not a .cmd), and start the inbox again.`),
        after('version', why), after('sign-in', why), after('windows', why), after('one more call', why),
      ]
    }
    const [version, room] = await Promise.all([run(found, envOf(o.env), times.version, MOST.version), run(o.room, roomEnv(o), times.room, MOST.room)])
    return [yes, item('program', 'ready', 'Codex is on this machine.'), versionItem(version), ...roomItems(room)]
  })
}
