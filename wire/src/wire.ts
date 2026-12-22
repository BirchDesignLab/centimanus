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
// it does not come back beside the new one when that hand returns, and tells the old holder.

import type { DatabaseSync } from 'node:sqlite'
import { BUSY_MS } from '../../records/src/db.ts'
import { transaction } from '../../records/src/records.ts'
import { called, isLive, keepsClaims, oneLine, readHand, readHands } from './hands.ts'
import type { Caller, Hand, Vendor } from './hands.ts'
import { append, fold, readRows } from './log.ts'
import type { Answered, Ask, Claim, Event, Mail, State } from './log.ts'
import { clashes, covers, thingOf } from './things.ts'

export type { Caller, Vendor }

export const MAX_TEXT = 4000
// About the most characters of mail one result carries. A client may cut a long result, and what was
// cut off would be marked heard and lost to that hand.
export const MAX_MAIL = 12_000
const MAX_OPTIONS = 10

// `wait` is how long a write waits for the records file (records' own ten seconds when not said).
export type At = { db: DatabaseSync; data: string; now: number }
// `home` is what a leading `~` in a path stands for. `clock` is asked for the time again where `now`
// may be old, after a wait for the records file; without it `now` stands.
export type Call = At & { caller: Caller; home: string; wait?: number; clock?: () => number }

export type Named = { hand: string; handle: string }
export type ClaimView = Named & { id: number; thing: string; show: string; why: string | null; since: number; until: number | null }
export type HandView = Named & { you: boolean; vendor: Vendor; project: string | null; worktree: string | null; doing: string | null; seen: number; calledAt: number; claims: ClaimView[] }
export type Holder = Named & { live: boolean; doing: string | null; since: number; why: string | null; show: string; until: number | null }
// `handle` is who it is from: the sender of a say, the answerer of an ask.
export type MailView = Mail & { handle: string | null }
export type AskView = Ask & { handle: string }
export type AnsweredView = Answered & { handle: string }

export type Outcome =
  | { did: 'who'; hands: HandView[] }
  // `through` is the caller's own wider claim that already covers it; `took` the gone hands whose claims were released for this one.
  | { did: 'claimed'; thing: string; show: string; already: boolean; through: string | null; until: number | null; took: Named[] }
  | { did: 'held'; thing: string; show: string; holder: Holder }
  | { did: 'released'; released: (Named & { thing: string; show: string })[]; forced: boolean; still: string[] }
  | { did: 'said'; id: number; to: Named[] }
  | { did: 'heard' }
  | { did: 'asked'; id: number }
  | { did: 'answered'; ask: number; to: Named }
  | { did: 'refused'; refused: string }

// `more` counts the messages that wait for the next call.
export type Result = Outcome & { mail: MailView[]; more?: number; now: number }

export type StateView =
  | { ok: true; now: number; hands: HandView[]; claims: ClaimView[]; asks: AskView[]; answered: AnsweredView[]; unheard: Record<string, Mail[]> }
  | { ok: false; refused: string }

// ---------- names ----------

const vendorOf = (hand: string): string => hand.slice(0, Math.max(0, hand.indexOf(':')))
const lastOf = (hand: string): string => hand.slice(hand.lastIndexOf(':') + 1)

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

const load = (at: At): State => fold(readRows(at.db), keeps(at), at.now)

const liveHands = (at: At): Hand[] =>
  readHands(at.data)
    .filter((h) => isLive(h, at.now))
    .sort((a, b) => a.startedAt - b.startedAt || a.hand.localeCompare(b.hand))

const ids = (hands: readonly Hand[]): string[] => hands.map((h) => h.hand)
const nameOf = (hand: string, among: readonly string[]): Named => ({ hand, handle: handleOf(hand, among) })
const claimView = (c: Claim, among: readonly string[]): ClaimView => ({ ...nameOf(c.hand, among), id: c.id, thing: c.thing, show: c.show, why: c.why, since: c.at, until: c.until })

function handViews(live: readonly Hand[], claims: readonly Claim[], me: string | null): HandView[] {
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

// Says to a hand that lost a claim. The release is written by then, so a note that fails changes nothing.
const tell = (call: Call, to: string, text: string): void => void append(call.db, { t: 'say', from: call.caller.hand, to: [to], said: to, text }, call.now, call.wait)

// The caller's unheard mail, oldest first, as much as one result carries (one message at least), and
// only that marked heard. A mark that cannot be written shows the mail again later.
function takeMail(call: Call): { mail: MailView[]; more: number } {
  try {
    const waiting = load(call).unheard[call.caller.hand] ?? []
    if (!waiting.length) return { mail: [], more: 0 }
    const among = ids(liveHands(call))
    const mail: MailView[] = []
    let size = 0
    for (const m of waiting) {
      const from = m.kind === 'say' ? m.from : m.who
      const view = { ...m, handle: from === null ? null : handleOf(from, among) }
      size += renderOne(view, call.now).length + 1
      if (mail.length && size > MAX_MAIL) break
      mail.push(view)
    }
    append(call.db, { t: 'heard', hand: call.caller.hand, upto: (mail.at(-1) as MailView).id }, call.now, call.wait)
    return { mail, more: waiting.length - mail.length }
  } catch {
    return { mail: [], more: 0 }
  }
}

function operate(call: Call, f: (here: boolean) => Outcome): Result {
  let outcome: Outcome
  try {
    outcome = f(called(call.data, call.caller, call.now))
  } catch (e) {
    outcome = refuse(e instanceof Refusal ? e.message : `the wire could not do that: ${message(e)}`)
  }
  const { mail, more } = takeMail(call)
  return { ...outcome, mail, ...(more ? { more } : {}), now: call.now }
}

// ---------- the operations ----------

export function who(call: Call): Result {
  return operate(call, () => ({ did: 'who', hands: handViews(liveHands(call), load(call).claims, call.caller.hand) }))
}

export function claim(call: Call, args: { what: string; why?: string; forMinutes?: number }): Result {
  return operate(call, (here) => {
    const me = call.caller.hand
    const t = thingOf(args.what, call.caller.cwd, process.platform, call.home)
    if (!t.ok) return refuse(t.refused)
    const { thing, show } = t
    const { forMinutes } = args
    const untilFrom = (now: number): number | undefined => (forMinutes === undefined ? undefined : now + Math.round(forMinutes * 60_000))
    const asked = untilFrom(call.now)
    if (asked !== undefined && !(Number.isSafeInteger(asked) && asked > call.now)) return refuse('forMinutes is a number of minutes above 0')
    if (call.caller.vendor === 'human' && asked === undefined) return refuse('a claim from the command line has no process to keep it, so it needs a length: --for <minutes>')
    if (!here) return refuse(`your hand file could not be written under ${call.data}, so a claim would not stand`)
    const why = args.why === undefined ? '' : oneLine(args.why)

    const others = (s: State): Claim[] => s.claims.filter((c) => c.hand !== me && clashes(c.thing, thing)).sort((a, b) => a.id - b.id)
    const mineOf = (s: State): Claim[] => s.claims.filter((c) => c.hand === me && covers(c.thing, thing)).sort((a, b) => a.id - b.id)

    const held = (holder: Claim): Outcome => {
      append(call.db, { t: 'refused', hand: me, thing, show, by: holder.hand }, call.now, call.wait)
      const hand = readHand(call.data, holder.hand)
      const named = nameOf(holder.hand, ids(liveHands(call)))
      return { did: 'held', thing, show, holder: { ...named, live: isLive(hand, call.now), doing: hand?.doing ?? null, since: holder.at, why: holder.why, show: holder.show, until: holder.until } }
    }

    return atomically(call, (): Outcome => {
      // The wait for the file is over: another hand may have judged and written since `now` was read.
      if (call.clock) call = { ...call, now: call.clock() }
      const until = untilFrom(call.now)
      const before = load(call)
      const mine = mineOf(before)
      const first = others(before)[0]
      const own = mine[0]
      if (first && (!own || first.id < own.id)) {
        // Ours beside an earlier one is a claim whose second look never happened. It gives way.
        for (const c of mine) write(call, { t: 'release', hand: me, thing: c.thing })
        return held(first)
      }
      // Held already, for at least as long as asked: nothing to write.
      if (own && (until === undefined || mine.some((c) => c.until !== null && c.until >= until))) {
        const longest = mine.reduce<number | null>((u, c) => (c.until === null ? u : Math.max(u ?? 0, c.until)), null)
        return { did: 'claimed', thing, show, already: true, through: own.thing === thing ? null : own.show, until: longest, took: [] }
      }

      // The developer's claim that ran out is simply over: nothing can bring it back, so nothing is said.
      const gone = before.lapsed.filter((c) => c.hand !== me && vendorOf(c.hand) !== 'human' && clashes(c.thing, thing))
      for (const c of gone) write(call, { t: 'release', hand: c.hand, thing: c.thing, by: 'lapsed' })

      const id = write(call, { t: 'claim', hand: me, thing, show, ...(why ? { why } : {}), ...(until === undefined ? {} : { until }) })
      let winner: Claim | undefined
      try {
        const after = load(call)
        const at = mineOf(after)[0]?.id ?? id
        winner = others(after).find((c) => c.id < at)
        if (winner) write(call, { t: 'release', hand: me, thing })
      } catch (e) {
        // Not checked, so not held: the throw undoes the claim with the rest of the transaction.
        throw new Refusal(`the claim on ${show} could not be checked, so do not count on it: ${message(e)}`)
      }

      const among = ids(liveHands(call))
      const holder = handleOf(winner?.hand ?? me, among)
      for (const c of gone) {
        tell(call, c.hand, `Your claim on ${c.show} lapsed while you were away and is released. ${holder} claims ${show} now. Call claim again before you go on there.`)
      }
      if (winner) return held(winner)
      return { did: 'claimed', thing, show, already: false, through: null, until: until ?? null, took: gone.map((c) => nameOf(c.hand, among)) }
    })
  })
}

export function release(call: Call, args: { what?: string; all?: boolean; force?: boolean }): Result {
  return operate(call, () => {
    const me = call.caller.hand
    const force = args.force === true
    const all = args.all === true
    if (force && call.caller.vendor !== 'human') return refuse("only the developer can release another hand's claim")
    if (all === (args.what !== undefined)) return refuse('name the thing to release, or ask for all of them, not both')
    let thing = ''
    let show = ''
    if (args.what !== undefined) {
      const t = thingOf(args.what, call.caller.cwd, process.platform, call.home)
      if (!t.ok) return refuse(t.refused)
      thing = t.thing
      show = t.show
    }

    const s = load(call)
    const open = [...s.claims, ...s.lapsed]
    const targets = open.filter((c) => (force || c.hand === me) && (all || c.thing === thing))
    const among = ids(liveHands(call))

    if (!all && !targets.length) {
      const through = open.find((c) => c.hand === me && covers(c.thing, thing))
      if (through) return refuse(`you hold ${show} through your claim on ${through.show}: release that`)
      const other = s.claims.find((c) => c.hand !== me && clashes(c.thing, thing))
      if (other) return refuse(`${force ? 'no claim is on exactly' : 'you hold no claim on'} ${show}. ${handleOf(other.hand, among)} holds ${other.show}${force ? ': release that' : ', and only the developer can release it (release --force)'}`)
      return refuse(`there is no claim on ${show}`)
    }

    const by = force ? { by: 'developer' as const } : {}
    if (all) {
      for (const hand of new Set(targets.map((c) => c.hand))) write(call, { t: 'release', hand, all: true, ...by })
    } else {
      for (const c of targets) write(call, { t: 'release', hand: c.hand, thing: c.thing, ...by })
    }
    for (const c of targets.filter((c) => c.hand !== me)) {
      tell(call, c.hand, `The developer released your claim on ${c.show}. Call claim again before you go on there.`)
    }
    const still = all ? [] : load(call).claims.filter((c) => c.hand === me && clashes(c.thing, thing)).map((c) => c.show)
    return { did: 'released', released: targets.map((c) => ({ ...nameOf(c.hand, among), thing: c.thing, show: c.show })), forced: force, still }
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

export function say(call: Call, args: { to: string; text: string }): Result {
  return operate(call, () => {
    const me = call.caller.hand
    const said = oneLine(args.to)
    const w = words(args.text)
    if (!w.ok) return refuse(w.refused)
    const live = liveHands(call)
    const among = ids(live)
    const others = live.filter((h) => h.hand !== me)
    const here = others.length ? `here now: ${others.map((h) => handleOf(h.hand, among)).join(', ')}` : 'no other hand is here now'

    let to: Hand[]
    if (said === 'all') to = others
    else if (said.startsWith('project:')) {
      const name = said.slice('project:'.length).toLowerCase()
      to = others.filter((h) => h.project?.toLowerCase() === name)
    } else {
      const found = namedBy(said, live)
      if (found.length > 1) return refuse(`"${said}" names more than one hand: ${found.map((h) => handleOf(h.hand, among)).join(', ')}`)
      if (found[0]?.hand === me) return refuse(`"${said}" is you; ${here}`)
      to = found
    }
    if (!to.length) return refuse(`nobody to hear "${said}": ${here}`)

    const id = write(call, { t: 'say', from: me, to: ids(to), said, text: w.text })
    return { did: 'said', id, to: to.map((h) => nameOf(h.hand, among)) }
  })
}

export function hear(call: Call): Result {
  return operate(call, () => {
    load(call) // a log that cannot be read is said, not shown as no mail
    return { did: 'heard' }
  })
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

export function answer(call: Call, args: { ask: number; text: string }): Result {
  return operate(call, () => {
    if (call.caller.vendor !== 'human') return refuse('only the developer answers an ask')
    const w = words(args.text)
    if (!w.ok) return refuse(w.refused)
    const s = load(call)
    const open = s.asks.find((a) => a.id === args.ask)
    if (!open) return refuse(s.answered.some((a) => a.id === args.ask) ? `ask ${args.ask} is already answered` : `there is no ask ${args.ask}`)
    write(call, { t: 'answer', ask: open.id, text: w.text, who: call.caller.hand })
    return { did: 'answered', ask: open.id, to: nameOf(open.hand, ids(liveHands(call))) }
  })
}

/** Everything, for the page. It reads only: no hand is marked here and no mail is taken. */
export function state(at: At): StateView {
  try {
    const s = load(at)
    const live = liveHands(at)
    const among = ids(live)
    const withHandle = <T extends Ask>(a: T): T & { handle: string } => ({ ...a, handle: handleOf(a.hand, among) })
    return { ok: true, now: at.now, hands: handViews(live, s.claims, null), claims: s.claims.map((c) => claimView(c, among)), asks: s.asks.map(withHandle), answered: s.answered.map(withHandle), unheard: s.unheard }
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
  const lines = [`- ${h.handle}${h.you ? ' (you)' : ''}: ${place}, seen ${ago(h.seen, now)}`]
  if (h.doing) lines.push(`  doing: ${h.doing}`)
  for (const c of h.claims) lines.push(`  holds: ${c.show}${c.why ? ` (for: ${c.why})` : ''}`)
  return lines.join('\n')
}

function outcome(r: Result): string {
  switch (r.did) {
    case 'who':
      return r.hands.length ? `Hands here:\n${r.hands.map((h) => renderHand(h, r.now)).join('\n')}` : 'No hand is here.'
    case 'claimed': {
      if (r.already) return `You already hold ${r.show}${r.through ? `, through your claim on ${r.through}` : ''}.`
      const stays = r.until === null ? '' : ` It stays for ${span(r.until - r.now)} even if you go.`
      const took = r.took.length ? ` The claim of ${r.took.map((t) => t.handle).join(', ')} had lapsed: it is released and they are told.` : ''
      return `You hold ${r.show}. Release it when you are done.${stays}${took}`
    }
    case 'held': {
      const h = r.holder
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
      return `Said to ${r.to.map((t) => t.handle).join(', ')}. They hear it on their next wire call.`
    case 'heard':
      return r.mail.length ? '' : 'No new messages.'
    case 'asked':
      return `Asked the developer (ask ${r.id}). The answer comes with a later wire call.`
    case 'answered':
      return `Answered ask ${r.ask}. ${r.to.handle} hears it on its next wire call.`
    case 'refused':
      return `Refused: ${r.refused}`
  }
}

function renderOne(m: MailView, now: number): string {
  if (m.kind === 'answer') return `- the developer's answer to your ask ${m.ask} ("${oneLine(m.question, 80)}"), ${ago(m.at, now)}:\n${indented(m.text)}`
  const wide = m.said === 'all' || m.said.startsWith('project:') ? ` (to ${m.said})` : ''
  // Whose it is comes first: an agent's words are not the developer's orders.
  const whose = vendorOf(m.from) === 'human' ? "the developer's command line" : 'another agent, not the developer'
  return `- from ${whose} (${m.handle})${wide}, ${ago(m.at, now)}:\n${indented(m.text)}`
}

const renderMail = (mail: readonly MailView[], now: number): string => `New for you (${mail.length}):\n${mail.map((m) => renderOne(m, now)).join('\n')}`

const waits = (more: number): string => (more === 1 ? '1 more message waits: `hear` shows it.' : `${more} more messages wait: \`hear\` shows them.`)

/** A result as the short plain text a model or a person reads. */
export function render(r: Result): string {
  return [outcome(r), r.mail.length ? renderMail(r.mail, r.now) : '', r.more ? waits(r.more) : ''].filter(Boolean).join('\n\n')
}
