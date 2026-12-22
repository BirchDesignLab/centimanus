// The operations, the same from the MCP server and the command line: who, claim, release, say,
// hear, ask, answer, state. Each takes all it needs as arguments (the open records database, the
// data folder, now, who is calling) and returns a plain object: what happened, and the caller's
// unheard mail, which is marked heard by being returned. A refusal is a value, never a throw.
// `render` is the one place the words a model or a person reads are written.
//
// THE CLAIM RULE, so that of any number of hands claiming at once exactly one holds. All of it is
// one write transaction on the records file, so claims are made one after another, and who is live
// is read inside it:
//   1. Read the log. Held by this hand already: done. Clashing with another hand's: refused.
//   2. Else write the claim and read the log again. A clashing claim of another hand with a lower
//      id got there first: release ours and be refused.
// The hand file is written before the file is waited for, so of two hands after one thing the one
// that goes second finds the first live, and one that came back is never read as gone. The wire
// stops nothing; it tells.
//
// A claim of a hand that has gone does not stand. Whoever claims over it releases it in the log, so
// it does not come back beside the new one when that hand returns, and the wire tells the old holder.
//
// A set of things is claimed by the same rule in the same transaction, for the set as a whole: one
// thing held by another hand, or lost at the second look, and none of it is taken.
//
// `dist` is a shared name and `./dist` a folder, and the two never clash. A claim's answer says so when
// one looks meant for the other. It is worked out after the claim has landed or been refused, and
// changes neither.

import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { BUSY_MS } from '../../records/src/db.ts'
import { transaction } from '../../records/src/records.ts'
import { projectOf } from '../../records/src/where.ts'
import { lookAt, MAX_FILES, reads, refOf, standsAt } from './files.ts'
import type { Look, Reads } from './files.ts'
import { called, isLive, keepsClaims, oneLine, readHand, readHands } from './hands.ts'
import type { Caller, Hand, Vendor } from './hands.ts'
import { append, fold, inbox, readRows, WIRE } from './log.ts'
import type { Answered, Ask, Claim, Event, FileRef, Heard, Mail, Reply, Sent, Standing, State } from './log.ts'
import { clashes, covers, isRelative, pathOf, thingOf } from './things.ts'
import type { Thing } from './things.ts'

export type { Caller, Vendor }

export const MAX_TEXT = 4000
// About the most characters one result holds, mail and all. A client may cut a long result, and what
// was cut off would be marked heard and lost to that hand. What an operation answers is not cut here,
// so mail that does not fit beside it waits; `hear` shows one message even when it alone is longer.
export const MAX_MAIL = 12_000
// Room kept for the headings and blank lines of a result.
const HEADS = 150
// The most clashes a held set names.
const MAX_CLASHES = 12
const MAX_OPTIONS = 10
export const MAX_SET = 64
// How far back `hear` looks, again and sent.
const PAST_MS = 24 * 60 * 60_000
// A sent message still not heard after this is named at the end of the sender's results.
const OPEN_MS = 60_000
// The most each of the two lines at the end of a result names.
const NAMED_MAX = 5

// `wait` is how long a write waits for the records file (records' own ten seconds when not said).
export type At = { db: DatabaseSync; data: string; now: number }
// `home` is what a leading `~` in a path stands for. `clock` is asked for the time again where `now`
// may be old, after a wait for the records file; without it `now` stands.
export type Call = At & { caller: Caller; home: string; wait?: number; clock?: () => number }

export type Named = { hand: string; handle: string }
export type ClaimView = Named & { id: number; thing: string; show: string; why: string | null; since: number; until: number | null }
// `waiting`: messages for this hand it has not heard.
export type HandView = Named & { you: boolean; vendor: Vendor; project: string | null; worktree: string | null; doing: string | null; seen: number; calledAt: number; claims: ClaimView[]; waiting: number }
export type Holder = Named & { live: boolean; doing: string | null; since: number; why: string | null; show: string; until: number | null }
// A file of a message, and what it is now when it was looked at.
export type FileView = FileRef & { look?: Look }
// `handle` is who it is from: the sender of a say, the answerer of an ask.
export type MailView = Mail & { handle: string | null; files?: FileView[] }
export type SentView = Pick<Sent, 'id' | 'at' | 'text' | 'blocking' | 're' | 'files'> & { to: (Named & { state: Standing; reply: number | null })[] }
// One thing of a set, as claimed. `through` is the caller's own wider claim that covers it.
export type SetItem = { thing: string; show: string; already: boolean; through: string | null }
// A thing that was asked for, and a claim of another hand that it clashes with.
export type Clash = { thing: string; show: string; holder: Holder }
export type AskView = Ask & { handle: string }
export type AnsweredView = Answered & { handle: string }
export type RefusalView = Named & { id: number; thing: string; show: string; at: number; by: Named }

// `bare`: a bare name was taken as a shared name, and as a path it would be the file or folder `at`.
// `apart`: a path was asked for, and `holder` holds its last part, `name`, as a shared name.
export type Hint = { hint: 'bare'; name: string; at: 'file' | 'folder' } | { hint: 'apart'; name: string; show: string; holder: Named & { you: boolean } }

export type Outcome =
  | { did: 'who'; hands: HandView[] }
  // `through` is the caller's own wider claim that already covers it; `took` the gone hands whose claims were released for this one.
  // `set` for a claim of `things`; `thing` and `show` are then its first.
  | { did: 'claimed'; thing: string; show: string; already: boolean; through: string | null; until: number | null; took: Named[]; set?: SetItem[]; hints?: Hint[] }
  // `clashes` for a claim of `things`: every one. `thing`, `show` and `holder` are then the first.
  | { did: 'held'; thing: string; show: string; holder: Holder; clashes?: Clash[]; hints?: Hint[] }
  | { did: 'released'; released: (Named & { thing: string; show: string })[]; forced: boolean; still: string[] }
  | { did: 'said'; id: number; to: Named[]; files?: FileRef[] }
  // `again`: messages heard before, newest first. `older`: how many more did not fit.
  | { did: 'heard'; again?: MailView[]; older?: number }
  | { did: 'sent'; sent: SentView[]; older?: number }
  | { did: 'asked'; id: number }
  | { did: 'answered'; ask: number; to: Named }
  | { did: 'refused'; refused: string }

// `more` counts the messages that wait for the next call, `unseen` those kept for a terminal. `note`
// is the line about worktrees.
// `notHeard`: the caller's sent messages still open. `blocking`: blocking ones it has not settled.
// `forStarter`: the caller is a helper, and this many messages wait for the session that started it.
export type Result = Outcome & { mail: MailView[]; more?: number; unseen?: number; note?: string; notHeard?: (Named & { id: number; waited: number })[]; blocking?: (Named & { id: number })[]; forStarter?: Waiting; now: number }

// How many messages wait, and how many of them are blocking.
export type Waiting = { waiting: number; blocking: number }

export type StateView =
  | { ok: true; now: number; hands: HandView[]; claims: ClaimView[]; asks: AskView[]; answered: AnsweredView[]; unheard: Record<string, Mail[]>; refusals: RefusalView[] }
  | { ok: false; refused: string }

// ---------- names ----------

const vendorOf = (hand: string): string => hand.slice(0, Math.max(0, hand.indexOf(':')))
const lastOf = (hand: string): string => hand.slice(hand.lastIndexOf(':') + 1)

// The developer's hand is the developer's only from a terminal: anything with a shell can run a command.
const noTerminal = (c: Caller): boolean => c.vendor === 'human' && c.terminal !== true
const unproved = (hand: string): string => `a command line with no terminal, as ${lastOf(hand)}`

// What a handle is cut from: the id's last part. A Codex thread id starts with a time, which threads
// opened weeks apart share, so only its last hyphen part (random) tells them apart.
const tailOf = (hand: string): string => (vendorOf(hand) === 'codex' ? lastOf(hand).slice(lastOf(hand).lastIndexOf('-') + 1) : lastOf(hand))

/** `claude:7a63`: the shortest start of the id's tail, four characters or more, that no other hand in `among` has. */
export function handleOf(hand: string, among: readonly string[]): string {
  const vendor = vendorOf(hand)
  const last = tailOf(hand)
  const peers = among.filter((h) => h !== hand && vendorOf(h) === vendor).map(tailOf)
  let n = Math.min(4, last.length)
  while (n < last.length && peers.some((p) => p.startsWith(last.slice(0, n)))) n++
  const part = last.slice(0, n)
  // Two ids can share the whole of it (`other:` names two clients with one pid).
  return peers.includes(part) ? hand : `${vendor}:${part}`
}

// The live hands a handle or an id names.
function namedBy(to: string, live: readonly Hand[]): Hand[] {
  const exact = live.filter((h) => h.hand === to)
  if (exact.length) return exact
  const vendor = vendorOf(to)
  const part = to.slice(vendor.length + 1)
  const same = live.filter((h) => vendorOf(h.hand) === vendor)
  const whole = same.filter((h) => tailOf(h.hand) === part)
  if (whole.length) return whole
  return part.length >= 4 ? same.filter((h) => tailOf(h.hand).startsWith(part)) : []
}

// ---------- reading ----------

// A command line is not a process that keeps a claim, so a `human:` claim stands by `until` alone.
// Without this, any command would bring an expired one back for half a minute.
const keeps = (at: At) => (hand: string): boolean => vendorOf(hand) !== 'human' && keepsClaims(at.data, hand, at.now)

export const load = (at: At): State => fold(readRows(at.db), keeps(at), at.now)

export const liveHands = (at: At): Hand[] =>
  readHands(at.data)
    .filter((h) => isLive(h, at.now))
    .sort((a, b) => a.startedAt - b.startedAt || a.hand.localeCompare(b.hand))

const ids = (hands: readonly Hand[]): string[] => hands.map((h) => h.hand)
export const nameOf = (hand: string, among: readonly string[]): Named => ({ hand, handle: handleOf(hand, among) })
export const claimView = (c: Claim, among: readonly string[]): ClaimView => ({ ...nameOf(c.hand, among), id: c.id, thing: c.thing, show: c.show, why: c.why, since: c.at, until: c.until })

export function handViews(live: readonly Hand[], { claims, unheard }: State, me: string | null): HandView[] {
  const among = ids(live)
  return live.map((h) => ({
    ...nameOf(h.hand, among),
    you: h.hand === me,
    vendor: h.vendor,
    project: h.project,
    worktree: h.worktree,
    doing: h.doing,
    seen: h.touchedAt,
    calledAt: h.calledAt,
    claims: claims.filter((c) => c.hand === h.hand).map((c) => claimView(c, among)),
    waiting: inbox(unheard, h.hand).length,
  }))
}

// ---------- the frame every operation runs in ----------

class Refusal extends Error {}
const refuse = (why: string): Outcome => ({ did: 'refused', refused: why })
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

function write(call: Call, event: Event): number {
  const w = append(call.db, event, call.now, call.wait)
  if (!w.ok) throw new Refusal(w.refused)
  return w.id
}

// Runs `f` as one write transaction: what it reads stays true until what it writes has landed.
function atomically<T>(call: Call, f: () => T): T {
  try {
    return transaction(call.db, call.wait ?? BUSY_MS, f)
  } catch (e) {
    if (e instanceof Refusal || !/locked|busy/i.test(message(e))) throw e
    throw new Refusal(`the wire log could not be written: ${message(e)}`)
  }
}

// The wire's own notice to a hand that lost a claim. The release is written by then, so a note that
// fails changes nothing. Words a hand chose are quoted in it, and said to be that hand's.
const tell = (call: Call, to: string, text: string): void => void append(call.db, { t: 'say', from: WIRE, to: [to], said: to, text }, call.now, call.wait)
const quoted = (words: string): string => JSON.stringify(words)
// Who did it, as a notice names them.
const doer = (call: Call, otherwise: string): string => (noTerminal(call.caller) ? `A command line with no terminal, as ${lastOf(call.caller.hand)} (not shown to be the developer),` : otherwise)

const viewOf = (m: Mail, among: readonly string[]): MailView => {
  const from = m.kind === 'say' ? m.from : m.who
  return { ...m, handle: from === null || from === WIRE ? null : handleOf(from, among) }
}
const hashed = (f: FileView): f is FileView & { hash: string; bytes: number } => 'hash' in f
// A view takes its room in a result as if its files had the longest thing said of them: they are
// looked at only once it is known which messages are shown.
const sizeOf = (m: MailView, now: number): number => renderOne(m.kind === 'say' && m.files ? { ...m, files: m.files.map((f) => (hashed(f) ? { ...f, look: 'unlooked' } : f)) } : m, now).length + 1
const looked = (m: MailView, r: Reads): MailView => (m.kind === 'say' && m.files ? { ...m, files: m.files.map((f) => (hashed(f) ? { ...f, look: lookAt(f, r) } : f)) } : m)

// As many of `messages`, in the order given, as `room` characters hold; one at least when `one`.
function fit<T>(messages: readonly T[], size: (m: T) => number, room: number, one: boolean): T[] {
  const taken: T[] = []
  let used = 0
  for (const m of messages) {
    used += size(m)
    if (used > room && (taken.length || !one)) break
    taken.push(m)
  }
  return taken
}

const isBlocking = (m: Mail): boolean => m.kind === 'say' && m.blocking === true

type Taken = { mail: MailView[]; more: number; marked: Set<number> }
const nothing = (): Taken => ({ mail: [], more: 0, marked: new Set() })

// The caller's unheard mail (`waiting`, oldest first), blocking first and then oldest first, as much
// as `room` holds (one at least when `one`), and only that marked heard. A mark that cannot be
// written shows the mail again later.
function takeMail(call: Call, r: Reads, waiting: readonly Mail[], room: number, one: boolean): Taken {
  if (!waiting.length) return nothing()
  try {
    const among = ids(liveHands(call))
    const order = [...waiting.filter(isBlocking), ...waiting.filter((m) => !isBlocking(m))]
    const chosen = fit(order.map((m) => viewOf(m, among)), (m) => sizeOf(m, call.now), room, one)
    if (!chosen.length) return { ...nothing(), more: waiting.length }
    const mail = chosen.map((m) => looked(m, r))
    const shown = new Set(mail.map((m) => m.id))
    // Everything below the oldest one left waiting is heard; what was shown above it is named.
    const low = waiting.find((m) => !shown.has(m.id))?.id ?? Infinity
    const upto = Math.max(0, ...[...shown].filter((id) => id < low))
    const above = [...shown].filter((id) => id > low).sort((a, b) => a - b)
    const wrote = append(call.db, { t: 'heard', hand: call.caller.hand, upto, ...(above.length ? { ids: above } : {}) }, call.now, call.wait)
    return { mail, more: waiting.length - mail.length, marked: wrote.ok ? shown : new Set() }
  } catch {
    return nothing()
  }
}

// The two lines a result ends with: what the caller sent that is still not heard, and the blocking
// messages it has heard and not answered with a state. Ids and names only, never a text.
function ends(call: Call, state: State, marked: ReadonlySet<number>): Pick<Result, 'notHeard' | 'blocking'> {
  const me = call.caller.hand
  const open: { hand: string; id: number; waited: number }[] = []
  const unsettled: { hand: string; id: number }[] = []
  for (const m of state.sent) {
    if (m.from === me && call.now - m.at > OPEN_MS) {
      for (const t of m.to) if (t.state === 'open') open.push({ hand: t.hand, id: m.id, waited: call.now - m.at })
    }
    const mine = m.blocking ? m.to.find((t) => t.hand === me) : undefined
    if (!mine) continue
    const at = mine.state
    // `marked`: heard in this very result, after `state` was read.
    if (at === 'heard' || at === 'answered' || (marked.has(m.id) && (at === 'open' || at === 'gone'))) unsettled.push({ hand: m.from, id: m.id })
  }
  if (!open.length && !unsettled.length) return {}
  const among = ids(liveHands(call))
  const notHeard = open.map(({ hand, ...rest }) => ({ ...nameOf(hand, among), ...rest }))
  const blocking = unsettled.map(({ hand, id }) => ({ ...nameOf(hand, among), id }))
  return { ...(notHeard.length ? { notHeard } : {}), ...(blocking.length ? { blocking } : {}) }
}

// A hand that names a relative path from the main checkout may mean a file in one of its worktrees.
// The worktrees are read from `.git/worktrees`; git is not run.
function worktreeNote(cwd: string): string | null {
  try {
    const place = projectOf(cwd)
    if (!place || place.worktree !== null || !fs.readdirSync(path.join(place.root, '.git', 'worktrees')).length) return null
    return `Read against ${cwd.replace(/\\/g, '/')}. If you work in a worktree, name it with "in".`
  } catch {
    return null
  }
}

// What an operation leaves for its frame. `reads`: the files this call may still read. `relative`:
// a relative path was read with no `in`. `past`: messages heard before, for `hear again`.
type Ctx = { reads: Reads; relative: boolean; past?: Heard[] }

// `takes`: whether the result carries the caller's unheard mail. `hear sent` takes none, and nor does
// a command line with no terminal, which is told how many wait: whoever ran it may not be the
// developer, and a message marked heard says to its sender that the developer has it. A helper takes
// none either, whatever `takes` says, and is told how many wait: a message marked heard by a helper
// is one the session that started it never sees.
function operate(call: Call, f: (here: boolean, ctx: Ctx) => Outcome, takes = true): Result {
  const ctx: Ctx = { reads: reads(), relative: false }
  let outcome: Outcome
  try {
    outcome = f(called(call.data, call.caller, call.now), ctx)
  } catch (e) {
    outcome = refuse(e instanceof Refusal ? e.message : `the wire could not do that: ${message(e)}`)
  }
  const note = ctx.relative ? worktreeNote(call.caller.cwd) : null
  let taken = nothing()
  let unseen = 0
  let forStarter: Waiting | undefined
  let last: Pick<Result, 'notHeard' | 'blocking'> = {}
  try {
    const state = load(call)
    const waiting = inbox(state.unheard, call.caller.hand)
    // The two closing lines at their longest: as if every waiting message were marked now.
    let closing = renderEnds(ends(call, state, new Set(waiting.map((m) => m.id)))).length
    if (call.caller.helper && waiting.length) {
      forStarter = { waiting: waiting.length, blocking: waiting.filter(isBlocking).length }
      closing += renderForStarter(forStarter).length
    }
    if (outcome.did === 'sent') {
      const sent = fit(outcome.sent, (m) => renderSent(m, call.now).length + 1, MAX_MAIL - HEADS - closing - (note?.length ?? 0), true)
      outcome = { did: 'sent', sent, ...(outcome.sent.length > sent.length ? { older: outcome.sent.length - sent.length } : {}) }
    }
    // All the result says besides its messages comes off the room for them.
    const used = HEADS + closing + render({ ...outcome, mail: [], ...(note ? { note } : {}), now: call.now }).length
    if (takes && !call.caller.helper) {
      if (noTerminal(call.caller)) unseen = waiting.length
      else taken = takeMail(call, ctx.reads, waiting, MAX_MAIL - used, outcome.did === 'heard')
    }
    last = ends(call, state, taken.marked)
    if (ctx.past && outcome.did === 'heard') {
      const among = ids(liveHands(call))
      const room = MAX_MAIL - used - taken.mail.reduce((n, m) => n + sizeOf(m, call.now), 0)
      const again = fit(ctx.past.map((m) => viewOf(m, among)), (m) => sizeOf(m, call.now), room, !taken.mail.length).map((m) => looked(m, ctx.reads))
      const older = ctx.past.length - again.length
      outcome = { did: 'heard', again, ...(older ? { older } : {}) }
    }
  } catch {
    // a log that cannot be read is what the outcome already says
  }
  const { mail, more } = taken
  return { ...outcome, mail, ...(more ? { more } : {}), ...(unseen ? { unseen } : {}), ...(note ? { note } : {}), ...last, ...(forStarter ? { forStarter } : {}), now: call.now }
}

// The folder relative paths are read against: `in`, itself read against the hand's folder.
function folderOf(call: Call, at: string | undefined): string {
  if (at === undefined) return call.caller.cwd
  const found = pathOf(at, call.caller.cwd, process.platform, call.home)
  if (!found.ok) throw new Refusal(`\`in\`: ${found.refused}`)
  return found.path
}

// ---------- the operations ----------

export function who(call: Call): Result {
  return operate(call, () => ({ did: 'who', hands: handViews(liveHands(call), load(call), call.caller.hand) }))
}

// Those that cover each other folded to the wider, as a claim takes them.
const widest = (all: Thing[]): Thing[] => all.filter((t) => !all.some((u) => u.thing !== t.thing && covers(u.thing, t.thing)))

// The things a claim or a release names, in full, each once.
function thingsOf(call: Call, ctx: Ctx, named: readonly string[], at: string | undefined, set: boolean): Thing[] {
  if (!named.length) throw new Refusal('name the thing: a path, or a name like gpu or port:9443')
  if (named.length > MAX_SET) throw new Refusal(`${MAX_SET} things at most in one set`)
  const cwd = folderOf(call, at)
  const found = new Map<string, Thing>()
  for (const what of named) {
    const t = thingOf(what, cwd, process.platform, call.home)
    if (!t.ok) throw new Refusal(set ? `"${oneLine(what, 80)}": ${t.refused}` : t.refused)
    if (at === undefined && isRelative(what)) ctx.relative = true
    if (!found.has(t.thing)) found.set(t.thing, { thing: t.thing, show: t.show })
  }
  return [...found.values()]
}

// One word: not a path, and not `port:9443` or `host:box:~/web`.
const oneWord = (s: string): boolean => s !== '' && !/[\\/:]/.test(s)

// What a claim's answer adds about names and paths that look alike. One look at the disk for each bare
// name, eight in a call. A failure says nothing: the claim is what it is by now.
function nameHints(call: Call, wanted: readonly Thing[], cwd: string): Hint[] {
  try {
    const { claims } = load(call)
    const among = ids(liveHands(call))
    const looks = reads()
    const hints: Hint[] = []
    for (const t of wanted) {
      const bare = oneWord(t.thing)
      const name = bare ? t.show : t.show.slice(t.show.lastIndexOf('/') + 1)
      if (!oneWord(name)) continue
      // The path the bare word would be, where this hand works.
      const here = thingOf(`./${name}`, cwd, process.platform, call.home)
      if (!here.ok) continue
      if (bare) {
        const at = standsAt(here.show, looks)
        if (at || claims.some((c) => c.thing === here.thing)) hints.push({ hint: 'bare', name, at: at ?? 'folder' })
      } else if (here.thing === t.thing) {
        const held = claims.find((c) => c.thing === name.toLowerCase())
        if (held) hints.push({ hint: 'apart', name: held.show, show: t.show, holder: { ...nameOf(held.hand, among), you: held.hand === call.caller.hand } })
      }
    }
    return hints
  } catch {
    return []
  }
}

export function claim(call: Call, args: { what?: string; things?: string[]; in?: string; why?: string; forMinutes?: number }): Result {
  return operate(call, (here, ctx) => {
    const me = call.caller.hand
    const set = args.things !== undefined
    if (set && args.what !== undefined) return refuse('give `what` or `things`, not both')
    const wanted = widest(thingsOf(call, ctx, args.things ?? (args.what === undefined ? [] : [args.what]), args.in, set))
    const { forMinutes } = args
    const untilFrom = (now: number): number | undefined => (forMinutes === undefined ? undefined : now + Math.round(forMinutes * 60_000))
    const asked = untilFrom(call.now)
    if (asked !== undefined && !(Number.isSafeInteger(asked) && asked > call.now)) return refuse('forMinutes is a number of minutes above 0')
    if (call.caller.vendor === 'human' && asked === undefined) return refuse('a claim from the command line has no process to keep it, so it needs a length: --for <minutes>')
    if (!here) return refuse(`your hand file could not be written under ${call.data}, so a claim would not stand`)
    const why = args.why === undefined ? '' : oneLine(args.why)

    const others = (s: State, thing: string): Claim[] => s.claims.filter((c) => c.hand !== me && clashes(c.thing, thing)).sort((a, b) => a.id - b.id)
    const mineOf = (s: State, thing: string): Claim[] => s.claims.filter((c) => c.hand === me && covers(c.thing, thing)).sort((a, b) => a.id - b.id)

    // `blocked`: each thing that is held, with the claims of others it clashes with.
    const held = (blocked: { t: Thing; by: Claim[] }[]): Outcome => {
      const among = ids(liveHands(call))
      const clashing: Clash[] = []
      for (const { t, by } of blocked) {
        append(call.db, { t: 'refused', hand: me, thing: t.thing, show: t.show, by: (by[0] as Claim).hand }, call.now, call.wait)
        for (const c of by) {
          const hand = readHand(call.data, c.hand)
          clashing.push({ ...t, holder: { ...nameOf(c.hand, among), live: isLive(hand, call.now), doing: hand?.doing ?? null, since: c.at, why: c.why, show: c.show, until: c.until } })
        }
      }
      const { thing, show, holder } = clashing[0] as Clash
      return { did: 'held', thing, show, holder, ...(set ? { clashes: clashing } : {}) }
    }

    const outcome = atomically(call, (): Outcome => {
      // The wait for the file is over: another hand may have judged and written since `now` was read.
      if (call.clock) call = { ...call, now: call.clock() }
      const until = untilFrom(call.now)
      const before = load(call)
      const judged = wanted.map((t) => ({ t, own: mineOf(before, t.thing), by: others(before, t.thing) }))
      const blocked = judged.filter(({ own, by }) => by[0] && (!own[0] || by[0].id < own[0].id))
      if (blocked.length) {
        // Ours beside an earlier one is a claim whose second look never happened. It gives way.
        for (const thing of new Set(blocked.flatMap(({ own }) => own.map((c) => c.thing)))) write(call, { t: 'release', hand: me, thing })
        return held(blocked)
      }
      // Held already, for at least as long as asked: nothing to write.
      const has = ({ own }: (typeof judged)[number]): boolean => own.length > 0 && (until === undefined || own.some((c) => c.until !== null && c.until >= until))
      const need = judged.filter((j) => !has(j))
      const item = (j: (typeof judged)[number], already: boolean): SetItem => ({ ...j.t, already, through: already && j.own[0] && j.own[0].thing !== j.t.thing ? j.own[0].show : null })
      const first = wanted[0] as Thing
      if (!need.length) {
        const longest = judged.flatMap(({ own }) => own).reduce<number | null>((u, c) => (c.until === null ? u : Math.max(u ?? 0, c.until)), null)
        return { did: 'claimed', ...first, already: true, through: set ? null : item(judged[0] as (typeof judged)[number], true).through, until: longest, took: [], ...(set ? { set: judged.map((j) => item(j, true)) } : {}) }
      }

      // The developer's claim that ran out is simply over: nothing can bring it back, so nothing is said.
      const gone = before.lapsed.filter((c) => c.hand !== me && vendorOf(c.hand) !== 'human' && need.some(({ t }) => clashes(c.thing, t.thing)))
      for (const c of gone) write(call, { t: 'release', hand: c.hand, thing: c.thing, by: 'lapsed' })

      const written = need.map((j) => ({ ...j, id: write(call, { t: 'claim', hand: me, ...j.t, ...(why ? { why } : {}), ...(until === undefined ? {} : { until }) }) }))
      let lost: { t: Thing; by: Claim[] }[]
      try {
        const after = load(call)
        lost = written.flatMap(({ t, id }) => {
          const at = mineOf(after, t.thing)[0]?.id ?? id
          const winner = others(after, t.thing).find((c) => c.id < at)
          return winner ? [{ t, by: [winner] }] : []
        })
        // One thing lost is the whole set lost.
        if (lost.length) {
          for (const { t } of need) {
            if (lost.some((l) => l.t.thing === t.thing) || !before.claims.some((c) => c.hand === me && c.thing === t.thing)) write(call, { t: 'release', hand: me, thing: t.thing })
          }
        }
      } catch (e) {
        // Not checked, so not held: the throw undoes the claim with the rest of the transaction.
        throw new Refusal(`the claim on ${need.map(({ t }) => t.show).join(', ')} could not be checked, so do not count on it: ${message(e)}`)
      }

      const among = ids(liveHands(call))
      const holder = handleOf(lost[0]?.by[0]?.hand ?? me, among)
      for (const c of gone) {
        const now = need.find(({ t }) => clashes(c.thing, t.thing))?.t.show
        tell(call, c.hand, `Your claim on ${quoted(c.show)} lapsed while you were away and is released. ${doer(call, holder)} claims, in its own words: ${quoted(now ?? c.show)}. Call claim again before you go on there.`)
      }
      if (lost.length) return held(lost)
      const took = [...new Set(gone.map((c) => c.hand))].map((hand) => nameOf(hand, among))
      return { did: 'claimed', ...first, already: false, through: null, until: until ?? null, took, ...(set ? { set: judged.map((j) => item(j, has(j))) } : {}) }
    })
    if (outcome.did !== 'claimed' && outcome.did !== 'held') return outcome
    const hints = nameHints(call, wanted, folderOf(call, args.in))
    return hints.length ? { ...outcome, hints } : outcome
  })
}

export function release(call: Call, args: { what?: string; things?: string[]; in?: string; all?: boolean; force?: boolean }): Result {
  return operate(call, (_, ctx) => {
    const me = call.caller.hand
    const force = args.force === true
    const all = args.all === true
    const set = args.things !== undefined
    if (force && call.caller.vendor !== 'human') return refuse("only the developer can release another hand's claim")
    if (set && args.what !== undefined) return refuse('give `what` or `things`, not both')
    if (all === (set || args.what !== undefined)) return refuse('name the thing to release, or ask for all of them, not both')
    if (all) folderOf(call, args.in)
    const wanted = all ? [] : thingsOf(call, ctx, args.things ?? [args.what as string], args.in, set)

    // One transaction, so a set is let go whole or not at all.
    return atomically(call, (): Outcome => {
      const s = load(call)
      const open = [...s.claims, ...s.lapsed]
      const may = open.filter((c) => force || c.hand === me)
      const among = ids(liveHands(call))

      const whyNot = ({ thing, show }: Thing): string => {
        const through = open.find((c) => c.hand === me && covers(c.thing, thing))
        if (through) return `you hold ${show} through your claim on ${through.show}: release that`
        const other = s.claims.find((c) => c.hand !== me && clashes(c.thing, thing))
        if (other) return `${force ? 'no claim is on exactly' : 'you hold no claim on'} ${show}. ${handleOf(other.hand, among)} holds ${other.show}${force ? ': release that' : ', and only the developer can release it (release --force)'}`
        return `there is no claim on ${show}`
      }
      const has = (t: Thing): boolean => may.some((c) => c.thing === t.thing)
      // Nothing of its own to let go, and another hand has none: it goes with a wider one named too.
      const goes = (t: Thing): boolean => has(t) || (!s.claims.some((c) => c.hand !== me && c.thing === t.thing) && wanted.some((u) => u.thing !== t.thing && covers(u.thing, t.thing) && has(u)))
      const failed = wanted.filter((t) => !goes(t)).map(whyNot)
      if (failed.length) return refuse(set ? `nothing was released: ${failed.join('; ')}` : (failed[0] as string))
      const targets = all ? may : may.filter((c) => wanted.some((t) => t.thing === c.thing))

      const by = force ? { by: 'developer' as const } : {}
      if (all) {
        for (const hand of new Set(targets.map((c) => c.hand))) write(call, { t: 'release', hand, all: true, ...by })
      } else {
        for (const c of targets) write(call, { t: 'release', hand: c.hand, thing: c.thing, ...by })
      }
      for (const c of targets.filter((c) => c.hand !== me)) {
        tell(call, c.hand, `${doer(call, 'The developer')} released your claim on ${quoted(c.show)}. Call claim again before you go on there.`)
      }
      const still = all ? [] : load(call).claims.filter((c) => c.hand === me && wanted.some((t) => clashes(c.thing, t.thing))).map((c) => c.show)
      return { did: 'released', released: targets.map((c) => ({ ...nameOf(c.hand, among), thing: c.thing, show: c.show })), forced: force, still }
    })
  })
}

// Words from one hand to others: lines and tabs are kept, other control characters dropped.
function words(raw: string): { ok: true; text: string } | { ok: false; refused: string } {
  // eslint-disable-next-line no-control-regex
  const text = raw.replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '').trim()
  if (!text) return { ok: false, refused: 'there is nothing to say: the text is empty' }
  if (text.length > MAX_TEXT) return { ok: false, refused: `a message is ${MAX_TEXT} characters at most: put the rest in a file or a record and name it` }
  return { ok: true, text }
}

export function say(call: Call, args: { to?: string; text: string; re?: number; state?: Reply; blocking?: boolean; files?: string[]; in?: string }): Result {
  return operate(call, (_, ctx) => {
    const me = call.caller.hand
    const said = oneLine(args.to ?? '')
    const { re, state } = args
    const files = args.files ?? []
    const w = words(args.text)
    if (!w.ok) return refuse(w.refused)
    if (state !== undefined && state !== 'done' && state !== 'refused') return refuse('`state` is done or refused')
    if (state !== undefined && re === undefined) return refuse('`state` goes with `re`, the number of the message it answers')
    if (!said && re === undefined) return refuse('say to whom? give `to`, or `re` with the number of the message you answer')
    if (files.length > MAX_FILES) return refuse(`${MAX_FILES} files at most on one message`)
    const live = liveHands(call)
    const among = ids(live)
    const others = live.filter((h) => h.hand !== me)
    const here = others.length ? `here now: ${others.map((h) => handleOf(h.hand, among)).join(', ')}` : 'no other hand is here now'

    let sender: string | null = null
    if (re !== undefined) {
      const s = load(call)
      const answers = s.sent.find((m) => m.id === re && m.to.some((t) => t.hand === me))
      if (!answers) return refuse(`no message #${re} was sent to you: \`re\` names one you were shown`)
      if (!inbox(s.heard, me).some((m) => m.id === re)) return refuse(call.caller.helper ? `#${re} was not shown to you, and a helper is shown none of the mail: tell the session that started you.` : `you have not been shown #${re}: call \`hear\`, then answer`)
      if (answers.from === WIRE && (!said || said === WIRE)) return refuse(`#${re} is a notice from the wire: there is nobody to answer. To reach a hand it names, give \`to\``)
      sender = answers.from
    }

    let to: string[]
    // A reply reaches the sender of what it answers, here or not: it waits for them.
    if (sender !== null && (!said || said === sender || said === handleOf(sender, among))) {
      if (sender === me) return refuse(`#${re} is your own; ${here}`)
      to = [sender]
    } else if (said === 'all') to = ids(others)
    else if (said.startsWith('project:')) {
      const name = said.slice('project:'.length).toLowerCase()
      to = ids(others.filter((h) => h.project?.toLowerCase() === name))
    } else {
      const found = namedBy(said, live)
      if (found.length > 1) return refuse(`"${said}" names more than one hand: ${found.map((h) => handleOf(h.hand, among)).join(', ')}`)
      if (found[0]?.hand === me) return refuse(`"${said}" is you; ${here}`)
      to = ids(found)
    }
    if (!to.length) return refuse(`nobody to hear "${said}": ${here}`)

    const cwd = folderOf(call, args.in)
    const paths = files.map((what) => {
      const found = pathOf(what, cwd, process.platform, call.home)
      if (!found.ok) throw new Refusal(`\`files\`: ${found.refused}`)
      if (args.in === undefined && isRelative(what, true)) ctx.relative = true
      return found.path
    })
    const refs = paths.map((p) => refOf(p, ctx.reads))

    const id = write(call, {
      t: 'say',
      from: me,
      to,
      said: said || (sender as string),
      text: w.text,
      ...(re === undefined ? {} : { re }),
      ...(state === undefined ? {} : { state }),
      ...(args.blocking === true ? { blocking: true as const } : {}),
      ...(refs.length ? { files: refs } : {}),
      ...(noTerminal(call.caller) ? { noTerminal: true as const } : {}),
    })
    return { did: 'said', id, to: to.map((h) => nameOf(h, among)), ...(refs.length ? { files: refs } : {}) }
  })
}

const sentView = (m: Sent, among: readonly string[]): SentView => {
  const { id, at, text, blocking, re, files, to } = m
  return { id, at, text, blocking, re, files, to: to.map((t) => ({ ...nameOf(t.hand, among), state: t.state, reply: t.reply })) }
}

export function hear(call: Call, args: { again?: boolean; sent?: boolean } = {}): Result {
  return operate(
    call,
    (_, ctx) => {
      if (args.again && args.sent) return refuse('ask for what was heard before (again) or what you sent (sent), not both')
      const s = load(call) // a log that cannot be read is said, not shown as no mail
      const me = call.caller.hand
      const recent = (at: number): boolean => call.now - at <= PAST_MS
      if (args.sent) {
        const among = ids(liveHands(call))
        // All of them: the frame cuts the list to what fits.
        return { did: 'sent', sent: s.sent.filter((m) => m.from === me && recent(m.at)).reverse().map((m) => sentView(m, among)) }
      }
      // Read before this call takes its mail, so what is new now is not given twice. By when it was
      // heard: what was sent long ago and shown just now is just now heard.
      if (args.again && !call.caller.helper) ctx.past = inbox(s.heard, me).filter((m) => recent(m.heardAt)).reverse()
      return { did: 'heard' }
    },
    !args.sent,
  )
}

export function ask(call: Call, args: { text: string; options?: string[] }): Result {
  return operate(call, () => {
    const w = words(args.text)
    if (!w.ok) return refuse(w.refused)
    const options = (args.options ?? []).map((o) => oneLine(o)).filter(Boolean)
    if (options.length > MAX_OPTIONS) return refuse(`${MAX_OPTIONS} options at most`)
    return { did: 'asked', id: write(call, { t: 'ask', hand: call.caller.hand, text: w.text, ...(options.length ? { options } : {}) }) }
  })
}

/** `takes`: false for an answer from the inbox page, which shows the result's mail to nobody. */
export function answer(call: Call, args: { ask: number; text: string }, takes = true): Result {
  return operate(call, () => {
    if (call.caller.vendor !== 'human') return refuse('only the developer answers an ask')
    const w = words(args.text)
    if (!w.ok) return refuse(w.refused)
    // One transaction, so the ask read as open is still open when the answer lands: the page and a
    // terminal may answer the same ask at once.
    return atomically(call, (): Outcome => {
      const s = load(call)
      const open = s.asks.find((a) => a.id === args.ask)
      if (!open) return refuse(s.answered.some((a) => a.id === args.ask) ? `ask ${args.ask} is already answered` : `there is no ask ${args.ask}`)
      write(call, { t: 'answer', ask: open.id, text: w.text, who: call.caller.hand, ...(noTerminal(call.caller) ? { noTerminal: true as const } : {}) })
      return { did: 'answered', ask: open.id, to: nameOf(open.hand, ids(liveHands(call))) }
    })
  }, takes)
}

/** Everything, for the page. It reads only: no hand is marked here and no mail is taken. */
export function state(at: At): StateView {
  try {
    const s = load(at)
    const live = liveHands(at)
    const among = ids(live)
    const withHandle = <T extends Ask>(a: T): T & { handle: string } => ({ ...a, handle: handleOf(a.hand, among) })
    const refusals = s.refusals.map(({ id, at: when, hand, thing, show, by }) => ({ ...nameOf(hand, among), id, thing, show, at: when, by: nameOf(by, among) }))
    return { ok: true, now: at.now, hands: handViews(live, s, null), claims: s.claims.map((c) => claimView(c, among)), asks: s.asks.map(withHandle), answered: s.answered.map(withHandle), unheard: s.unheard, refusals }
  } catch (e) {
    return { ok: false, refused: `the wire log could not be read: ${message(e)}` }
  }
}

// ---------- the words ----------

function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s} s`
  if (s < 3600) return `${Math.round(s / 60)} min`
  return `${Math.round(s / 360) / 10} h`
}
const ago = (at: number, now: number): string => `${span(now - at)} ago`
const lasts = (until: number | null, now: number): string => (until !== null && until > now ? `, held for another ${span(until - now)} at least` : '')
// Indented under its heading, so a message cannot pass itself off as one of the wire's own lines.
const indented = (text: string): string => text.split('\n').map((l) => `    ${l}`).join('\n')

export function renderClaims(claims: readonly ClaimView[], now: number): string {
  if (!claims.length) return 'Nothing is claimed.'
  return claims.map((c) => `- ${c.show}: ${c.handle}, since ${ago(c.since, now)}${lasts(c.until, now)}${c.why ? `, for: ${c.why}` : ''}`).join('\n')
}

export function renderAsks(asks: readonly AskView[], now: number): string {
  if (!asks.length) return 'No ask is open.'
  return asks.map((a) => `- ask ${a.id} from ${a.handle}, ${ago(a.at, now)}${a.options.length ? ` (options: ${a.options.join(' | ')})` : ''}:\n${indented(a.text)}`).join('\n')
}

function renderHand(h: HandView, now: number): string {
  const place = h.project ? `${h.project}${h.worktree ? `, worktree ${h.worktree}` : ''}` : 'no project'
  const waits = !h.you && h.waiting ? `, ${h.waiting === 1 ? '1 message waits' : `${h.waiting} messages wait`} for it` : ''
  const lines = [`- ${h.handle}${h.you ? ' (you)' : ''}: ${place}, seen ${ago(h.seen, now)}${waits}`]
  if (h.doing) lines.push(`  doing: ${h.doing}`)
  for (const c of h.claims) lines.push(`  holds: ${c.show}${c.why ? ` (for: ${c.why})` : ''}`)
  return lines.join('\n')
}

const LOOKS: Record<Look, string> = { same: 'same', changed: 'changed since it was sent', gone: 'gone', unread: 'cannot be read now', unlooked: 'not looked at again in this result' }

// A file line is the wire's own, indented less than a message's text so the two cannot be taken for
// each other.
function renderFile(f: FileView): string {
  if (!('hash' in f)) return `  file: ${f.path}: not hashed, ${f.why}`
  const size = `${f.bytes.toLocaleString('en-US')} ${f.bytes === 1 ? 'byte' : 'bytes'}`
  return `  file: ${f.path} @ ${f.hash} (${size})${f.look ? `: ${LOOKS[f.look]}` : ''}`
}

const sinceThen = (older: number): string => `${older === 1 ? '1 older message does' : `${older} older messages do`} not fit here.`

function renderSent(m: SentView, now: number): string {
  const to = m.to.map((t) => `${t.handle} ${t.state}${t.reply === null ? '' : ` (#${t.reply})`}`).join(', ')
  const marks = `${m.re === null ? '' : `, answers #${m.re}`}${m.blocking ? ', BLOCKING' : ''}${m.files ? `, ${m.files === 1 ? '1 file' : `${m.files} files`}` : ''}`
  return `- #${m.id}, ${ago(m.at, now)}${marks}: ${to}\n${indented(oneLine(m.text, 80))}`
}

function renderHint(h: Hint): string {
  if (h.hint === 'bare') return `\`${h.name}\` was taken as a shared name, not as the ${h.at} here: \`./${h.name}\` claims the ${h.at}.`
  const who = h.holder.you ? 'You hold' : `${h.holder.handle} holds`
  return `${who} the shared name \`${h.name}\`, which is not ${h.show}: the two are different things.`
}

// A line each, under what a claim came to.
function renderHints(r: Result): string {
  if ((r.did !== 'claimed' && r.did !== 'held') || !r.hints) return ''
  const rest = r.hints.length - NAMED_MAX
  return [...r.hints.slice(0, NAMED_MAX).map(renderHint), ...(rest > 0 ? [`and ${rest} more like these.`] : [])].join('\n')
}

function outcome(r: Result): string {
  switch (r.did) {
    case 'who':
      return r.hands.length ? `Hands here:\n${r.hands.map((h) => renderHand(h, r.now)).join('\n')}` : 'No hand is here.'
    case 'claimed': {
      const through = (by: string | null): string => (by ? `through your claim on ${by}` : '')
      if (r.set && r.already) return `You already hold all of them:\n${r.set.map((s) => `- ${s.show}${s.through ? ` (${through(s.through)})` : ''}`).join('\n')}`
      if (r.already) return `You already hold ${r.show}${r.through ? `, ${through(r.through)}` : ''}.`
      const stays = r.until === null ? '' : ` ${r.set ? 'They stay' : 'It stays'} for ${span(r.until - r.now)} even if you go.`
      const took = r.took.length ? ` The claim of ${r.took.map((t) => t.handle).join(', ')} had lapsed: it is released and they are told.` : ''
      if (!r.set) return `You hold ${r.show}. Release it when you are done.${stays}${took}`
      const held = r.set.map((s) => `- ${s.show}${s.already ? ` (already yours${s.through ? `, ${through(s.through)}` : ''})` : ''}`)
      return `You hold:\n${held.join('\n')}\nRelease them when you are done.${stays}${took}`
    }
    case 'held': {
      const h = r.holder
      if (r.clashes) {
        const lines = r.clashes.slice(0, MAX_CLASHES).map(({ show, holder: c }) => {
          const about = `${c.doing ? `, they are doing: ${c.doing}` : ''}${c.why ? `, their reason: ${c.why}` : ''}`
          return `- ${show}: ${c.handle} holds ${c.show}, since ${ago(c.since, r.now)}${lasts(c.until, r.now)}${about}`
        })
        const rest = r.clashes.length - lines.length
        if (rest) lines.push(`and ${rest} more ${rest === 1 ? 'clash' : 'clashes'}.`)
        const live = [...new Set(r.clashes.filter((c) => c.holder.live).map((c) => c.holder.handle))]
        const gone = [...new Set(r.clashes.filter((c) => !c.holder.live).map((c) => c.holder.handle))]
        const next = `${live.length ? `Say something to ${live.join(', ')}, or ask the developer.` : 'Ask the developer.'}${gone.length ? ` Not here to hear you: ${gone.join(', ')}.` : ''}`
        return `HELD: none of the set was claimed.\n${lines.join('\n')}\nDo not go on there. ${next}`
      }
      const lines = [`HELD: ${r.show} is not yours. ${h.handle} holds ${h.show}, since ${ago(h.since, r.now)}${lasts(h.until, r.now)}.`]
      if (h.doing) lines.push(`They are doing: ${h.doing}`)
      if (h.why) lines.push(`Their reason: ${h.why}`)
      lines.push(h.live ? `Do not go on there. Say something to ${h.handle}, or ask the developer.` : `Do not go on there. ${h.handle} is not here to hear you: ask the developer.`)
      return lines.join('\n')
    }
    case 'released': {
      const list = r.released.map((c) => (r.forced ? `${c.show} (${c.handle})` : c.show)).join(', ')
      const said = list ? `Released${r.forced ? " on the developer's word" : ''}: ${list}.` : 'There was no claim to release.'
      return r.still.length ? `${said} You still hold: ${r.still.join(', ')}.` : said
    }
    case 'said':
      return [`Said #${r.id} to ${r.to.map((t) => t.handle).join(', ')}. They hear it on their next wire call.`, ...(r.files ?? []).map(renderFile)].join('\n')
    case 'heard': {
      // New ones that are not in this result are said on their own line.
      const fresh = r.mail.length || r.more || r.unseen || r.forStarter
      if (!r.again) return fresh ? '' : 'No new messages.'
      const older = r.older ? sinceThen(r.older) : ''
      if (r.again.length) return [`Heard before, newest first (${r.again.length}):`, ...r.again.map((m) => renderOne(m, r.now)), older].filter(Boolean).join('\n')
      return older || (fresh ? 'Nothing was heard before in the last 24 hours.' : 'No new messages, and nothing heard before in the last 24 hours.')
    }
    case 'sent':
      if (!r.sent.length) return 'Nothing sent in the last 24 hours.'
      return [`Sent in the last 24 hours, newest first (${r.sent.length}):`, ...r.sent.map((m) => renderSent(m, r.now)), r.older ? sinceThen(r.older) : ''].filter(Boolean).join('\n')
    case 'asked':
      return `Asked the developer (ask ${r.id}). The answer comes with a later wire call.`
    case 'answered':
      return `Answered ask ${r.ask}. ${r.to.handle} hears it on its next wire call.`
    case 'refused':
      return `Refused: ${r.refused}`
  }
}

// Whose a message is comes first: an agent's words are not the developer's orders, and nor are those
// of a command line that had no terminal.
function fromWhom(m: MailView & { kind: 'say' }): string {
  if (m.from === WIRE) return 'the wire'
  if (vendorOf(m.from) !== 'human') return `${m.handle} (another agent, not the developer)`
  return m.noTerminal ? `${unproved(m.from)}: not shown to be the developer` : `${m.handle} (the developer's command line)`
}

function renderOne(m: MailView, now: number): string {
  if (m.kind === 'answer') {
    const about = `your ask ${m.ask} ("${oneLine(m.question, 80)}")`
    const whose = m.noTerminal && m.who ? `the answer to ${about} from ${unproved(m.who)}: not shown to be the developer` : `the developer's answer to ${about}`
    return `- #${m.id} ${whose}, ${ago(m.at, now)}:\n${indented(m.text)}`
  }
  const wide = m.said === 'all' || m.said.startsWith('project:') ? ` (to ${m.said})` : ''
  const answers = m.re === undefined ? '' : `, answers #${m.re}${m.state ? `: ${m.state}` : ''}`
  const head = `- ${m.blocking ? 'BLOCKING ' : ''}#${m.id} from ${fromWhom(m)}${wide}, ${ago(m.at, now)}${answers}:`
  return [head, indented(m.text), ...(m.files ?? []).map(renderFile)].join('\n')
}

const renderMail = (mail: readonly MailView[], now: number): string => `New for you (${mail.length}):\n${mail.map((m) => renderOne(m, now)).join('\n')}`

const waits = (more: number, shown: boolean): string => `${more}${shown ? ' more' : ''} ${more === 1 ? 'message waits: `hear` shows it.' : 'messages wait: `hear` shows them.'}`
const kept = (unseen: number): string => (unseen === 1 ? '1 message waits for you: it is shown at a terminal.' : `${unseen} messages wait for you: they are shown at a terminal.`)

function named<T>(list: readonly T[], one: (item: T) => string): string {
  const more = list.length - NAMED_MAX
  return `${list.slice(0, NAMED_MAX).map(one).join(', ')}${more > 0 ? `, and ${more} more` : ''}`
}

// The line a helper's result ends with when mail waits.
function renderForStarter({ waiting, blocking }: Waiting): string {
  const one = waiting === 1
  let count: string
  if (blocking === waiting) count = `${waiting} blocking ${one ? 'message waits' : 'messages wait'}`
  else if (blocking) count = `${waiting} messages, ${blocking} of them blocking, wait`
  else count = `${waiting} ${one ? 'message waits' : 'messages wait'}`
  return `${count} for the session that started you. A helper is not shown ${one ? 'it' : 'them'}: tell that session to call \`hear\`.`
}

/** The two lines a result ends with, or nothing. */
export function renderEnds(r: Pick<Result, 'notHeard' | 'blocking'>): string {
  const open = r.notHeard ? `Not yet heard: ${named(r.notHeard, (m) => `#${m.id} by ${m.handle} (${span(m.waited)})`)}` : ''
  const blocking = r.blocking ? `Still open and blocking: ${named(r.blocking, (m) => `#${m.id} from ${m.handle}`)}` : ''
  return [open, blocking].filter(Boolean).join('\n')
}

/** A result as the short plain text a model or a person reads. */
export function render(r: Result): string {
  const said = [outcome(r), renderHints(r), r.note ?? ''].filter(Boolean).join('\n')
  return [said, r.mail.length ? renderMail(r.mail, r.now) : '', r.more ? waits(r.more, r.mail.length > 0) : '', r.unseen ? kept(r.unseen) : '', renderEnds(r), r.forStarter ? renderForStarter(r.forStarter) : ''].filter(Boolean).join('\n\n')
}
