// Who can answer, and who does by two settings. `KNOWN` has everybody there is: another one needs its
// adapter and an entry here, and nothing else in this folder or on the page.
//
// `CENTIMANUS_TALK` names who answers, with commas between several. The first is whom a new conversation
// starts with. Unset, nobody answers. `CENTIMANUS_TALK_LIVE` is a second yes, by name, for those whose
// messages leave this machine and are paid for; `yes` alone is Codex and nobody else, as it was when there
// was no other. Without that yes there is no program to start for a message, so nothing can start one, and
// the engine is not asked to hold a call either. A name that nobody has, in either, is said and starts
// nothing: a slip of the hand is never taken for somebody else. A look at what is missing (`look.ts`) is
// free and goes past the second yes: it asks the program for its version, and never more.

import fs from 'node:fs'
import path from 'node:path'
import { createClaude } from './claude.ts'
import { ARGS, createCodex } from './codex.ts'
import type { CodexOptions } from './codex.ts'
import { CLAUDE_HOLD, HOLD } from './hold.ts'
import { isProvider } from './lines.ts'
import type { ProviderId } from './lines.ts'
import { createClaudeLook } from './look-claude.ts'
import { createLook, oneLine, ROOM, VERSION_ARGS } from './look.ts'
import type { Look, Looker } from './look.ts'
import { createOffline } from './offline.ts'
import type { Provider } from './provider.ts'
import { Refusal } from './talk.ts'
import { called, CLAUDE_WORDS, notThrough, WORDS } from './words.ts'

type Env = Record<string, string | undefined>

/** A program by its name on PATH. On Windows only an .exe: nothing here is started through a shell. */
function which(name: string, env: Env): string | null {
  const file = process.platform === 'win32' ? `${name}.exe` : name
  for (const dir of (env.PATH ?? env.Path ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue
    const full = path.join(dir, file)
    if (fs.statSync(full, { throwIfNoEntry: false })?.isFile()) return full
  }
  return null
}

/** What an entry is given. `data` is the data folder: the conversations are in it, and so is what the engine keeps of the calls that are out. */
export type At = {
  env: Env
  data: string
  /** Whether the second yes is given for this one. */
  yes: boolean
  /** What is wrong with the setting for it, or null. Then it is given for nobody. */
  odd: string | null
}
export type Entry = {
  id: ProviderId
  /** Whether a message to it leaves this machine, so that it takes the second yes. */
  live: boolean
  /** Makes it, and starts nothing. */
  make(at: At): Provider
  /** What a first message to it needs. */
  look(at: At): Looker
}

type Given = Pick<At, 'env' | 'yes' | 'odd'>
type Found = ReturnType<CodexOptions['program']>
function real(name: string, closed: string, { env, yes, odd }: Given, args: string[]): Found {
  if (!yes) return { ok: false, problem: 'closed', ...(odd ? { words: `${closed} ${odd}` } : {}) }
  const file = which(name, env)
  return file ? { ok: true, program: { file, args } } : { ok: false, problem: 'not found' }
}
/** The real Codex and the real Claude Code, or why one is not to be started. This file is the only place that names them. */
export const codexProgram = (at: Given, args: string[]): Found => real('codex', WORDS.closed, at, args)
export const claudeProgram = (at: Given, args: string[]): Found => real('claude', CLAUDE_WORDS.closed, at, args)
/** The same for a look, which goes past the second yes: it asks for the version and never more. */
const forLook = (name: string, env: Env) => () => {
  const file = which(name, env)
  return file ? { file, args: VERSION_ARGS } : null
}

export const KNOWN: readonly Entry[] = [
  {
    id: 'offline', live: false,
    make({ env }) {
      const pace = Number(env.CENTIMANUS_TALK_PACE || NaN)
      return createOffline(Number.isSafeInteger(pace) && pace >= 0 && pace <= 60_000 ? { pace } : {})
    },
    look: () => oneLine('offline', { what: 'who answers', is: 'ready', words: 'The offline script answers. It asks no model, and nothing leaves this machine.', fix: null }),
  },
  {
    id: 'codex', live: true,
    make: (at) => createCodex({ program: () => codexProgram(at, ARGS), folder: path.join(at.data, 'talk', 'empty'), data: at.data, hold: HOLD, env: at.env }),
    look: ({ env, data, yes, odd }) => createLook({ yes, odd, data, env, room: ROOM, program: forLook('codex', env) }),
  },
  {
    id: 'claude', live: true,
    make: (at) => createClaude({ program: (args) => claudeProgram(at, args), folder: path.join(at.data, 'talk', 'empty'), data: at.data, hold: CLAUDE_HOLD, env: at.env }),
    look: ({ env, data, yes, odd }) => createClaudeLook({ yes, odd, data, env, room: ROOM, program: forLook('claude', env) }),
  },
]

/** The names in a setting, or the first of them that nobody has. */
function names(value: string, known: readonly Entry[]): { ids: string[] } | { odd: string } {
  const ids = [...new Set(value.split(','))], odd = ids.find((id) => !known.some((e) => e.id === id))
  return odd === undefined ? { ids } : { odd: JSON.stringify(odd.slice(0, 40)) }
}
const listOf = (known: readonly Entry[]): string => known.map((e) => `"${e.id}"`).join(', ')

/** Those the second yes is given for. */
export function letThrough(env: Env, known: readonly Entry[] = KNOWN): { ids: string[]; odd: string | null } {
  const value = env.CENTIMANUS_TALK_LIVE ?? ''
  if (!value) return { ids: [], odd: null }
  if (value === 'yes') return { ids: ['codex'], odd: null }
  const said = names(value, known)
  return 'ids' in said ? { ...said, odd: null }
    : { ids: [], odd: `CENTIMANUS_TALK_LIVE says ${said.odd}, and nobody of that name is known, so nobody is let through. It takes "yes" for Codex alone, or names with commas and no spaces between them: ${listOf(known.filter((e) => e.live))}.` }
}

/** Those who answer, in their order, each with what it is given, or why nobody does. */
function named(env: Env, data: string, known: readonly Entry[]): { all: { entry: Entry; at: At }[]; why?: string } {
  const value = env.CENTIMANUS_TALK ?? ''
  if (!value) return { all: [], why: 'Nobody answers here: CENTIMANUS_TALK is not set.' }
  const said = names(value, known)
  if ('odd' in said) return { all: [], why: `Nobody answers here: CENTIMANUS_TALK says ${said.odd}, and nobody of that name is known. It takes names with commas and no spaces between them: ${listOf(known)}.` }
  const live = letThrough(env, known)
  return { all: said.ids.map((id) => ({ entry: known.find((e) => e.id === id)!, at: { env, data, yes: live.ids.includes(id), odd: live.odd } })) }
}

/**
 * One that has no second yes: it says who it is, is not ready, and sends nothing. The yes is held here, for
 * whoever is live, so that an adapter that does not look at it starts nothing either.
 */
function shut(p: Provider, odd: string | null): Provider {
  const { id, name, kind, at, model, goes, can, scope } = p, why = notThrough(called(p, true)) + (odd ? ` ${odd}` : '')
  return {
    id, name, kind, at, model, goes, can, ...(scope === undefined ? {} : { scope }),
    ready: () => ({ ready: false, why }),
    send(_, tell) {
      tell.ended({ how: 'failed', problem: 'closed', words: why })
      return { cancel() {}, abandon() {} }
    },
    close: () => p.close(),
  }
}

/** Those who answer by these settings, made and not started. `live` has those of them whose messages leave this machine, by their entries. */
export function providersOf(env: Env, data: string, known: readonly Entry[] = KNOWN): { providers: Provider[]; live: ProviderId[]; why?: string } {
  const { all, why } = named(env, data, known)
  const made = ({ entry, at }: (typeof all)[number]): Provider => (entry.live && !at.yes ? shut(entry.make(at), at.odd) : entry.make(at))
  return { providers: all.map(made), live: all.filter((a) => a.entry.live).map((a) => a.entry.id), ...(why ? { why } : {}) }
}

export type Looks = {
  /** What a first message to one of them needs, or to the first. Throws a `Refusal` for who is not among them. Nothing is looked at before it is asked. */
  look(id?: unknown): Promise<Look>
  close(): Promise<void>
}
export function lookOf(env: Env, data: string, known: readonly Entry[] = KNOWN): Looks {
  const { all, why } = named(env, data, known), made = new Map<ProviderId, Looker>()
  return {
    look(id = all[0]?.entry.id) {
      if (!all.length) return oneLine('none', { what: 'who answers', is: 'missing', words: why!, fix: 'Start the inbox with CENTIMANUS_TALK=offline for the script, CENTIMANUS_TALK=codex for Codex, or CENTIMANUS_TALK=claude for Claude.' }).look()
      if (!isProvider(id)) throw new Refusal('bad request', 'who to look at is not a name')
      const one = all.find((a) => a.entry.id === id)
      if (!one) throw new Refusal('other provider', `Nobody called "${id}" answers here.`)
      const looker = made.get(id) ?? one.entry.look(one.at)
      made.set(id, looker)
      return looker.look()
    },
    async close() {
      await Promise.all([...made.values()].map((l) => l.close()))
    },
  }
}
