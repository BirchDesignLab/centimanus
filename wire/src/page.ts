// The wire and the inbox page: what the page is given, and the key a browser is paired with.
//
// THE PAGE'S STATE is `state` cut to what a page can hold: of the last 24 hours at most 100
// messages, 50 refusals and 20 answered asks, and 50 open asks, with how many were left out. It
// reads only: no hand is marked and no mail is taken.
//
// THE KEY proves that a browser is the developer's. `pair` makes 24 random bytes, writes only their
// SHA-256 to <data>/page-key.json and shows the key once, in a terminal. An act from the page (an
// answer to an ask) hands the key in on standard input, and it is checked here, in constant time,
// before the records file is opened. The file's shape is fixed, since other parts may check the
// same pairing: { "sha256": "<hex>", "made": <ms> }.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Readable } from 'node:stream'
import { open } from '../../records/src/db.ts'
import { passing, pause } from './hands.ts'
import { inbox, WIRE } from './log.ts'
import type { Sent, Standing } from './log.ts'
import { clashes } from './things.ts'
import { answer, claimView, handViews, liveHands, load, nameOf } from './wire.ts'
import type { At, ClaimView, HandView, Named } from './wire.ts'

export const KEY_FILE = 'page-key.json'
export const MAX_MESSAGES = 100
export const MAX_REFUSALS = 50
export const MAX_ANSWERED = 20
export const MAX_ASKS = 50
const DAY_MS = 24 * 60 * 60_000
const MAX_INPUT = 1024 * 1024
const TRIES = 5
// The installer's own mark of a Claude Code session's shell (install.ts). A test holds the two the same.
const MARKERS = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT']

// ---------- what the page is given ----------

export type PageHand = Pick<HandView, 'hand' | 'handle' | 'vendor' | 'project' | 'worktree' | 'doing' | 'claims'>
// `claim`: the claim that caused it, while it stands.
export type PageRefusal = Named & { thing: string; show: string; by: Named; at: number; times: number; claim: number | null }
export type PageAsk = Named & { id: number; at: number; text: string; options: string[]; here: boolean }
// Named is who asked. `at`: when it was answered. `heard`: whether the asker has been shown it.
export type PageReply = Named & { ask: number; question: string; text: string; at: number; heard: boolean; noTerminal?: true }
export type PageMessage = Pick<Sent, 'id' | 'at' | 'said' | 'text' | 'blocking' | 're' | 'files' | 'noTerminal'> & { from: Named; to: (Named & { state: Standing; reply: number | null })[] }
export type PageMore = { messages: number; refusals: number; asks: number; answered: number }

export type PageState =
  | { ok: true; now: number; hands: PageHand[]; claims: ClaimView[]; refusals: PageRefusal[]; asks: PageAsk[]; answered: PageReply[]; messages: PageMessage[]; more: PageMore }
  | { ok: false; refused: string }

// A message somebody still waits on: a receiver has not heard it, or left before it did, or it is
// blocking and has no done or refused.
const unsettled = (m: Sent): boolean =>
  m.to.some((t) => {
    const at = t.state
    return at === 'open' || at === 'gone' || (m.blocking && (at === 'heard' || at === 'answered'))
  })

export function pageState(at: At): PageState {
  try {
    const s = load(at)
    const live = liveHands(at)
    const among = live.map((h) => h.hand)
    const name = (hand: string): Named => (hand === WIRE ? { hand, handle: 'the wire' } : nameOf(hand, among))
    const recent = (when: number): boolean => at.now - when <= DAY_MS

    // Unsettled before settled, blocking first among them, then the newest.
    const rank = (m: Sent): number => (unsettled(m) ? (m.blocking ? 0 : 1) : 2)
    const sent = s.sent
      .filter((m) => recent(m.at))
      .map((m) => ({ m, rank: rank(m) }))
      .sort((a, b) => a.rank - b.rank || b.m.id - a.m.id)
    const messages: PageMessage[] = sent.slice(0, MAX_MESSAGES).map(({ m: { id, at: when, from, said, text, blocking, re, files, noTerminal, to } }) => ({
      id,
      at: when,
      from: name(from),
      said,
      text,
      blocking,
      re,
      files,
      to: to.map((t) => ({ ...name(t.hand), state: t.state, reply: t.reply })),
      ...(noTerminal ? { noTerminal } : {}),
    }))

    // One line per hand, thing and holder.
    const turned = new Map<string, { id: number; at: number; hand: string; thing: string; show: string; by: string; times: number }>()
    for (const r of s.refusals) {
      if (!recent(r.at)) continue
      const key = JSON.stringify([r.hand, r.thing, r.by])
      turned.set(key, { ...r, times: (turned.get(key)?.times ?? 0) + 1 })
    }
    const lines = [...turned.values()].sort((a, b) => b.at - a.at || b.id - a.id)
    const refusals: PageRefusal[] = lines.slice(0, MAX_REFUSALS).map(({ id, at: when, hand, thing, show, by, times }) => {
      // The holder's claim that was there to clash with: one made since did not turn anybody away.
      const cause = s.claims.filter((c) => c.hand === by && c.id < id && clashes(c.thing, thing)).sort((a, b) => a.id - b.id)[0]
      return { ...name(hand), thing, show, by: name(by), at: when, times, claim: cause?.id ?? null }
    })

    // An ask nobody is left to hear after a day goes last, so it is the first left out.
    const open = s.asks
      .map((a) => ({ a, here: among.includes(a.hand) }))
      .map((x) => ({ ...x, stale: !x.here && !recent(x.a.at) }))
      .sort((x, y) => Number(x.stale) - Number(y.stale) || y.a.id - x.a.id)
    const asks: PageAsk[] = open.slice(0, MAX_ASKS).map(({ a, here }) => ({ ...name(a.hand), id: a.id, at: a.at, text: a.text, options: a.options, here }))

    const done = s.answered.filter((a) => recent(a.answer.at)).sort((a, b) => b.answer.id - a.answer.id)
    const answered: PageReply[] = done.slice(0, MAX_ANSWERED).map((a) => ({
      ...name(a.hand),
      ask: a.id,
      question: a.text,
      text: a.answer.text,
      at: a.answer.at,
      heard: inbox(s.heard, a.hand).some((m) => m.id === a.answer.id),
      ...(a.answer.noTerminal ? { noTerminal: a.answer.noTerminal } : {}),
    }))

    // A command line makes a `human:` hand for half a minute: its claims and messages show, it does not.
    const hands: PageHand[] = handViews(live, s, null)
      .filter((h) => h.vendor !== 'human')
      .map(({ hand, handle, vendor, project, worktree, doing, claims }) => ({ hand, handle, vendor, project, worktree, doing, claims }))

    const left = (all: number, max: number): number => Math.max(0, all - max)
    const more = { messages: left(sent.length, MAX_MESSAGES), refusals: left(lines.length, MAX_REFUSALS), asks: left(open.length, MAX_ASKS), answered: left(done.length, MAX_ANSWERED) }
    return { ok: true, now: at.now, hands, claims: s.claims.map((c) => claimView(c, among)), refusals, asks, answered, messages, more }
  } catch (e) {
    return { ok: false, refused: `the wire log could not be read: ${e instanceof Error ? e.message : String(e)}` }
  }
}

// ---------- the key ----------

const keyFile = (data: string): string => path.join(data, KEY_FILE)
const sha256 = (text: string): Buffer => crypto.createHash('sha256').update(text, 'utf8').digest()

/** Why `pair` may not run here, or null: the installer's own check. */
export function pairRefusal(tty: { input: boolean; output: boolean }, env: Record<string, string | undefined>): string | null {
  if (!(tty.input && tty.output)) return "pair is the developer's own: run it in a terminal. Standard input and standard output both have to be one, and here they are not"
  const marker = MARKERS.find((name) => env[name] !== undefined)
  return marker ? `pair is the developer's own, and ${marker} says this shell is a Claude Code session's. Nothing was written.` : null
}

/** A new key, its hash written over the one before. Throws when the file cannot be written. */
export function pair(data: string, now: number): string {
  const key = crypto.randomBytes(24).toString('base64url')
  const file = keyFile(data)
  const temp = `${file}.${process.pid}.tmp`
  fs.mkdirSync(data, { recursive: true })
  try {
    fs.writeFileSync(temp, `${JSON.stringify({ sha256: sha256(key).toString('hex'), made: now })}\n`, { mode: 0o600 })
    fs.renameSync(temp, file)
  } finally {
    fs.rmSync(temp, { force: true })
  }
  return key
}

// `unpaired`: there is no key file, and only that. A file that is there and cannot be read, or holds no
// hash, says nothing of the key in the browser: it is an `error`, and the page keeps its key.
// This is the only code that checks a key: `key --page` is how another part of the inbox asks it.
function keyCheck(data: string, key: string): 'right' | 'wrong' | 'unpaired' | { error: string } {
  let text = ''
  for (let i = 0; ; i++) {
    try {
      text = fs.readFileSync(keyFile(data), 'utf8')
      break
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return 'unpaired'
      // What another program holds for a moment is tried again, as a hand's file is.
      if (!passing(e) || i + 1 >= TRIES) return { error: `the pairing key file could not be read (${code ?? 'no code'}): nothing was answered` }
      pause(2 + i * 3)
    }
  }
  let hex: unknown
  try {
    hex = (JSON.parse(text) as { sha256?: unknown } | null)?.sha256
  } catch {
    hex = undefined
  }
  if (typeof hex !== 'string' || !/^[0-9a-f]{64}$/.test(hex)) return { error: 'the pairing key file is damaged: run npm run wire -- pair in a terminal' }
  return crypto.timingSafeEqual(sha256(key), Buffer.from(hex, 'hex')) ? 'right' : 'wrong'
}

type Refused = { ok: false; error: string; key: boolean }
export type PageKey = { ok: true } | Refused

// Null when the key is the one this machine was last paired with.
function keyRefused(data: string, key: string): Refused | null {
  const checked = keyCheck(data, key)
  if (checked === 'right') return null
  if (checked === 'unpaired') return { ok: false, error: 'no browser is paired with this machine: run npm run wire -- pair in a terminal', key: true }
  if (checked === 'wrong') return { ok: false, error: 'that is not the key this machine was last paired with: run npm run wire -- pair in a terminal', key: true }
  return { ok: false, error: checked.error, key: false }
}

const parsed = (input: string | null, fields: number): Record<string, unknown> | null => {
  try {
    const v: unknown = JSON.parse(input ?? '')
    return v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === fields ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** Whether a key is the right one, for an act that is not the wire's. The input is `{ key }` and nothing else. */
export function keyFromPage(input: string | null, data: string): PageKey {
  const key = parsed(input, 1)?.key
  if (typeof key !== 'string') return { ok: false, error: 'the input is not { key }', key: false }
  return keyRefused(data, key) ?? { ok: true }
}

// ---------- an answer from the page ----------

export type PageAnswered = { ok: true; ask: number } | Refused

/** All of standard input, or null when it is more than an answer can be or cannot be read. */
export function readInput(input: Readable): Promise<string | null> {
  return new Promise((done) => {
    const chunks: Buffer[] = []
    let size = 0
    input.on('data', (c: Buffer | string) => {
      const b = Buffer.from(c)
      size += b.length
      if (size > MAX_INPUT) chunks.length = 0
      else chunks.push(b)
    })
    input.on('end', () => done(size > MAX_INPUT ? null : Buffer.concat(chunks).toString('utf8')))
    input.on('error', () => done(null))
  })
}

// The input is `{ key, ask, text }` and nothing else. Nothing of it is ever quoted back.
function threeFields(input: string | null): { key: string; ask: number; text: string } | null {
  const { key, ask, text } = parsed(input, 3) ?? {}
  return typeof key === 'string' && typeof ask === 'number' && Number.isSafeInteger(ask) && ask > 0 && typeof text === 'string' ? { key, ask, text } : null
}

export type PageCaller = { data: string; file: string; home: string; cwd: string; pid: number; now: () => number }

/**
 * One open ask answered as `human:you`, on the word of the pairing key. No terminal is asked for:
 * the key is the proof. The records file is opened only once the key is right.
 */
export function answerFromPage(input: string | null, o: PageCaller): PageAnswered {
  const no = (error: string): PageAnswered => ({ ok: false, error, key: false })
  const fields = threeFields(input)
  if (!fields) return no('the input is not { key, ask, text }')
  const refused = keyRefused(o.data, fields.key)
  if (refused) return refused
  try {
    const db = open(o.file)
    try {
      const caller = { hand: 'human:you', vendor: 'human' as const, session: 'you', pid: o.pid, cwd: o.cwd, terminal: true }
      // It takes no mail: the page is told only whether the ask was answered, so mail marked heard here
      // would be seen by nobody while its sender is told the developer has it.
      const r = answer({ db, data: o.data, home: o.home, now: o.now(), clock: o.now, caller }, { ask: fields.ask, text: fields.text }, false)
      if (r.did === 'answered') return { ok: true, ask: r.ask }
      return no(r.did === 'refused' ? r.refused : 'the ask was not answered')
    } finally {
      db.close()
    }
  } catch (e) {
    return no(`the records file could not be opened: ${e instanceof Error ? e.message : String(e)}`)
  }
}
