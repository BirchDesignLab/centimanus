// The conversations of one atlas, for as long as the page is open: what is asked of the server, what comes
// back, and what the browser keeps. No React and nothing of the browser's: all of that is handed in.
//
// TWO SOURCES. The server's journal says what was said; the thread is made of its lines alone. The browser
// has the design, with what the person did to it by hand, and the number of the last line that is in it.
// Every change goes through the design as it is at that moment, never one that somebody held on to, so an
// event that comes in the middle of a drag does not write over the hand.
//
// NOTHING IS ASKED TWICE BY ITSELF. A message, a stop and a retry are sent once for each click. Where the
// answer to one was lost, that is said, and the person decides. Only the stream is taken up again.
//
// An atlas that is out of sight keeps its session. What was asked for it still lands here, in its own
// record, and never in the one that is in sight.
import { begin, brief, find, isLive, load, see, told } from '../../../../atlas/src/canvas/index.ts'
import type { Design, Turns } from '../../../../atlas/src/canvas/index.ts'
import { answered, changed, choose, fewer, leave, open, readShown, start, tick, yes } from '../providers/providers.ts'
import type { Choice } from '../providers/providers.ts'
import type { Client, Reply } from './client.ts'
import { createKeeper } from './keeper.ts'
import type { Store } from './keeper.ts'
import type { Named, Sending, View } from './kept.ts'
import { again, next, nothing, onto, read, readLine, running, takeBack } from './lines.ts'
import type { At, Heard, Line, ProviderId } from './lines.ts'
import { readLook } from './look.ts'
import type { Look } from './look.ts'
import { handedBack, held, idle, pickedIn, reading, resends, unread, withIn } from './sight.ts'
import { nameOf, one, readListed, strangers, toOne, whoFor, without } from './who.ts'
import type { Listed, Who } from './who.ts'
import { announced, label, refusal, unfit, UNKNOWN, unsure } from './words.ts'
import type { Notice, Refused } from './words.ts'

/** What stood where when a text was asked for: with any of it changed, it is not what would go out now. */
export type Of = { text: string; subject: string; label: string; from: Design | null; picked: string | null }
export type Now = {
  /** Who can answer, and who gets the next message of this conversation, by the list and the lines. Null until somebody asked. */
  list: Listed | null; who: Who | null
  /** Whom the person chose for the next message, null while they did not, and what they are shown before it crosses. */
  choice: Choice
  /** Turns of this conversation that the chosen one has not seen, once the server said so. */
  missed: { by: ProviderId; turns: readonly string[] } | null
  /** The turn that can be tried again only in a thread whose account nobody can check, once the server said so: the person says whether. */
  doubt: string | null
  /** Every conversation of this atlas, the newest first. */
  talks: readonly Named[]
  current: string | null
  heard: Heard
  /** The design with its last line and the picked piece: saved together, so changed together. */
  design: Design | null; line: number; picked: string | null
  view: View; shown: boolean
  /** Something came to the design while it was not in sight. */
  unseen: boolean
  link: 'none' | 'asking' | 'open' | 'lost'
  draft: string
  sending: Sending | null
  /** `posting`: on its way. `sent`: the server has it. `unknown`: nobody knows, and `why` says so. */
  post: { state: 'posting' | 'sent' } | { state: 'unknown'; why: string } | null
  /** A stop or a retry that the server has not answered yet. */
  asking: 'stop' | 'retry' | null
  notice: Notice | null
  /** Why nothing more can be said in this conversation. */
  shut: Notice | null
  warning: string
  /** The last answer that ended while the page was open, to be said aloud once, with the line that ended it. */
  spoken: { line: number; text: string } | null
  /** Whether a first message can go, asked for by a press. It says how things were then, and is not kept. */
  look: { state: 'asking' | 'left' } | { state: 'said'; said: Look } | { state: 'failed'; why: string } | null
  /** The exact text that would be shared, asked for by a press. */
  preview: { state: 'asking' } | { state: 'said'; shared: string; to: ProviderId; of: Of } | { state: 'failed'; why: string } | null
}

export type Options = {
  atlas: string; project: string
  /** Null where there is no server to ask: a page opened as a file. */
  client: Client | null
  storage: Store
  newId: () => string
  clock: () => number
  /** Calls later. Returns how to call it off. */
  after: (ms: number, then: () => void) => () => void
  hidden: () => boolean
}
export type Session = ReturnType<typeof createSession>

/** How soon what changed is written: what a person did, and what only came from the journal, which has it. */
export const SAVES = { hand: 120, lines: 2_500 }
/** How long nothing more has to change before the text that would cross is asked for again. */
export const RENEWS = 180
/** So long after a stop or an end, a press on what asks for more is still the press before it. */
export const DOUBLE_MS = 600
/** The wait before the stream is asked for again, each time twice as long. */
export const WAITS = { first: 1_000, most: 60_000 }
const HELD = 'Not while a message is on its way: it was written for the revision that is kept now. Keep when its answer is there, or take the message back.'

export function createSession(o: Options) {
  const { project } = o
  const listeners = new Set<() => void>()
  const keeper = createKeeper(o), kept = keeper.first()

  type Open = Pick<Now, 'current' | 'heard' | 'design' | 'line' | 'picked' | 'view' | 'shown' | 'unseen' | 'link' | 'notice' | 'shut' | 'asking' | 'choice' | 'missed' | 'doubt'>
  const none: Open = { choice: start(null), missed: null, doubt: null, current: null, heard: nothing, design: null, line: 0, picked: null, view: 'map', shown: false, unseen: false, link: 'none', notice: null, shut: null, asking: null }
  function opened(t: Named | undefined): Open {
    if (!t) {
      keeper.begun()
      return none
    }
    const { conversation: current } = t
    let design = null as Design | null
    const was = keeper.open(t, (saved) => {
      const is = load(saved.design, project)
      if (!is.ok) return is.why
      if (is.design.turns.conversation !== current) return 'It is of another conversation.'
      design = is.design
      return null
    })
    if (!was || !design) return { ...none, current, design: begin(project, current) }
    const is = { ...none, current, design, line: was.line, picked: was.picked, view: was.view, shown: was.shown }
    keeper.loaded(is)
    return is
  }
  let now: Now = {
    ...opened(kept.talks.find((t) => t.conversation === kept.current)), list: null, who: null, talks: kept.talks, draft: kept.draft, sending: kept.sending, choice: start(kept.choice.to), warning: keeper.warning(), spoken: null, look: null, preview: null,
    post: kept.sending && {
      state: 'unknown', why: kept.sending.conversation === null ? 'This was not sent: the page was closed before.' : 'The page was closed before it was known whether this arrived.',
    },
  }

  /**
   * Who gets the next message. Null until that is known: the list is not there yet, or no line of the open
   * conversation is, and the first of the list may not be who it is with. Where nobody answers that is said.
   */
  const whoIn = (n: Pick<Now, 'list' | 'heard' | 'current' | 'choice'>): Who | null =>
    (!n.list || n.list.all.length && unread(n) ? null : whoFor(n.list, n.choice.to ?? n.heard.provider))
  let call: (() => void) | null = null, due = 0
  /** `by`: who changed it, so how soon it is written. False for what is not kept at all. */
  function set(patch: Partial<Omit<Now, 'who'>>, by: 'hand' | 'lines' | false = 'hand'): void {
    now = { ...now, ...patch }
    if ('list' in patch || 'heard' in patch || 'choice' in patch) now.who = whoIn(now)
    const design = stood()
    if (design !== now.design) {
      now = { ...now, design }
      by ||= 'lines'
    }
    // Whatever goes along is another by now, so what is shown is an old text at once, and a new one is asked for.
    const goes = now.choice.crossing && about ? along() : null
    if (goes?.some((v, i) => v !== went[i])) {
      now = { ...now, choice: changed(now.choice) }
      went = goes
      renews?.()
      renews = o.after(RENEWS, () => void showText())
    }
    if (by === 'hand' && ('design' in patch || 'picked' in patch || 'view' in patch)) keeper.touch()
    if (by && !(call && SAVES[by] >= due)) {
      call?.()
      due = SAVES[by]
      call = o.after(due, flush)
    }
    for (const l of [...listeners]) l()
  }
  /**
   * The design, told how it stands with the answer that is being written: whether its connection is there, and
   * whether anybody can still be asked about it. That is news of this answer and of no other.
   */
  function stood(): Design | null {
    const { design, heard, link } = now, at = design && running(heard)
    if (!at) return design
    return idle(now) ? told(design, { ...at, what: 'lost', why: UNKNOWN }) : link === 'lost' || link === 'open' ? told(design, { ...at, what: link === 'open' ? 'back' : 'lost' }) : design
  }
  /** Writes what is to be kept. `hiding`: the page is just going out of sight, and what came of the journal goes too. */
  function flush(hiding = false): void {
    call?.()
    call = null
    const { warning, talks } = keeper.keep(now, o.hidden() && !hiding)
    if (warning !== now.warning || talks !== now.talks) set({ warning, talks }, false)
  }

  // What crosses to one that has not seen all of the conversation. The rules are `providers/providers.ts`.
  /** What the message is about, while the person looks at what would cross. */
  let about: { subject: string; name: string } | null = null
  /** What the next message would be about, as last said. */
  let looksAt: { subject: string; name: string } | null = null
  let went: readonly unknown[] = [], renews: (() => void) | null = null
  const scopeOf = (id: ProviderId | null | undefined): string | undefined => one(now.list, id ?? null)?.scope || undefined
  /** Where it goes with one of them, by all that is said of it. The same id may be another place after a restart. */
  const place = (id: ProviderId | null): string => { const p = one(now.list, id); return p ? JSON.stringify([p.at, p.goes, p.model, p.scope]) : '' }
  /** The place of each that was last put before the person: as it came first, as they chose that one, or beside a text. */
  const shownAt = new Map<ProviderId, string | undefined>()
  /** Whether one goes to another place now than the person last saw. The list alone does not tell them. */
  const isElsewhere = (id: ProviderId): boolean => shownAt.has(id) && shownAt.get(id) !== scopeOf(id)
  const movedSays = (id: ProviderId): string => `Where messages to ${nameOf(now.list, id)} go has changed since this page last showed it. ${one(now.list, id)?.goes ?? ''}`.trim()
  /** All that the text is made of, which turns there are to be seen, and where it goes. */
  const along = (): readonly unknown[] => [now.draft.trim(), now.design, pickedIn(now), now.heard.turns.length, running(now.heard)?.turn, now.choice.to, about?.subject, about?.name, place(now.choice.to)]
  /** Shows the person what would go to who is shown. From here on nobody takes that one's place. */
  function cross(subject: string, name: string, ticks: readonly string[] = []): void {
    if (!now.who?.provider || now.current === null) return
    about = { subject, name }
    // It is asked anew, so what they left out before counts no more.
    agreed = null
    const choice = open({ ...now.choice, to: now.who.provider }, ticks)
    now = { ...now, choice }
    went = along()
    set({ choice })
    void showText()
  }
  /** Asks for the text that is due. An answer to any but the last question counts for nothing. */
  async function showText(): Promise<void> {
    const { client } = o, { to, crossing } = now.choice, conversation = now.current, asked = crossing?.asked
    if (!client || to === null || typeof asked !== 'number' || !about || conversation === null) return
    const { design, ...rest } = composed(about.subject, about.name), no = unfit(rest.text)
    const r: Reply = no ? { ok: false, code: 'bad request', error: no } : await client.post({ do: 'preview', ...toOne(to, scopeOf(to)), project, conversation, include: crossing!.ticks, ...rest, ...(design ? { design } : {}) })
    if (now.current !== conversation || now.choice.to !== to || now.choice.crossing?.asked !== asked) return
    const choice = !r.ok && r.unseen ? fewer(now.choice, asked, r.unseen) : now.choice
    if (choice !== now.choice) {
      set({ choice }, false)
      return showText()
    }
    // Seen meanwhile, all of it: nothing crosses, and a yes to that would be one to nothing.
    const is = r.ok ? readShown(r, to) : null
    if (is && !is.unseen.length && !is.doubt) {
      about = null
      // No text is shown for it, so where it goes is said here, once.
      const says = isElsewhere(to) ? `${movedSays(to)} It has seen all of this conversation.` : `${nameOf(now.list, to)} has seen all of this conversation by now.`
      shownAt.set(to, scopeOf(to))
      return set({ choice: leave(choice), missed: null, notice: { says: `${says} Nothing was sent. Send once more to go on.`, way: null } }, false)
    }
    if (is) shownAt.set(to, scopeOf(to))
    set({ choice: answered(choice, asked, r.ok ? r : null, r.ok ? '' : no || refusal(r).says) }, false)
  }
  let counts = 0
  /** Asks what the chosen one has not seen, so that it is said before anything is to be sent. It sends nothing. */
  async function count(): Promise<void> {
    const { client } = o, { to } = now.choice, conversation = now.current, mine = ++counts
    if (!client || to === null || conversation === null || to === now.heard.provider || !one(now.list, to)) return now.missed ? set({ missed: null }, false) : undefined
    const r = await client.post({ do: 'preview', ...toOne(to, scopeOf(to)), project, conversation, text: '' })
    if (mine !== counts || now.current !== conversation || now.choice.to !== to) return
    const shown = r.ok ? readShown(r, to) : null
    set({ missed: shown && { by: to, turns: shown.unseen } }, false)
  }

  // The stream. One at a time, only while the atlas is in sight, and only for the conversation that is open.
  let here = false, stream: { stop: () => void } | null = null, wait: (() => void) | null = null, tries = 0, caught = false, loaded = false
  /** The stop or retry that is out, with the lines that came since: see `takeBack`. */
  type Out = { what: 'stop' | 'retry'; at: At; before: Turns | null; since: Line[]; wish: Wish | null }
  /** A stop that was asked for while a retry was out. It is told as soon as that one is answered. */
  type Wish = { at: At; before: Turns | null; since: Line[] }
  let out: Out | null = null
  /** The last stop or end of an answer, and the last stop alone. See `DOUBLE_MS`. */
  let ended: { turn: string; at: number } | null = null, stoppedAt: number | null = null
  const justNow = (at: number | null | undefined): boolean => typeof at === 'number' && o.clock() - at >= 0 && o.clock() - at < DOUBLE_MS
  /** Whether a press for more is the second one of a double press on what ended that turn. */
  const isDouble = (turn: string): boolean => ended?.turn === turn && justNow(ended.at)
  /** A stop that the server answered with "it is over". Whether the stop did that is in the lines, before or after. */
  let met: At | null = null
  function meet(): void {
    const a = met && now.heard.turns.find((t) => t.turn === met!.turn)?.answers.find((a) => a.attempt === met!.attempt)
    if (!a || a.state === 'arriving' || a.state === 'stopping') return
    met = null
    // One that was put away meanwhile is not here as it came, and nobody asks after it.
    if (a.state !== 'cancelled' && !(now.design && find(now.design.turns, now.heard.turns.at(-1)!.turn)?.settled)) set({ notice: { says: 'The answer had ended before the stop. It is here as it came.', way: null } }, false)
  }
  /** The turns before the last change by hand, for an act of the canvas that comes after its change. Null once a line came. */
  let prior: Turns | null = null
  /** Whether the person has a hand on the map, so that it may not be taken from under it. */
  let busy = (): boolean => false

  function cut(): void {
    wait?.()
    wait = null
    const s = stream
    stream = null
    s?.stop()
  }
  /** The server answered something, so it is there: a wait for the next look at it is over. */
  function reached(): void {
    if (!wait) return
    wait()
    wait = null
    tries = 0
    connect()
  }
  function connect(): void {
    const { client } = o, conversation = now.current
    if (!client || !here || stream || wait || conversation === null || now.shut || o.hidden()) return
    const mine = stream = { stop: () => {} }, where = { project, conversation }
    set({ link: now.link === 'lost' ? 'lost' : 'asking' }, false)
    if (caught) return follow()
    void client.kept(where).then((r) => {
      if (stream !== mine) return
      if (!r.ok) {
        stream = null
        const no = refusal(r)
        if (no.way === 'another') return set({ link: 'none', shut: no }, false)
        if (r.code === 'nobody') return set({ link: 'none', list: without(null, null, no.says) }, false)
        return lost()
      }
      caught = true
      const lines = Array.isArray(r.lines) ? r.lines : [], end = readLine(lines.at(-1))?.line ?? 0
      // The file may be shorter than it was: a machine that lost its power. The thread is what the file has, and
      // the design goes on from its end.
      const shorter = end < now.heard.line
      if (shorter) set({ heard: nothing }, false)
      if (now.line > end) set({ line: end }, 'lines')
      // What was said before the page was here is not news.
      take(lines, loaded && !shorter)
      loaded = true
      if (now.post?.state === 'unknown' && now.sending?.conversation === conversation) set({ post: { state: 'unknown', why: 'This did not arrive.' } }, false)
      // It can be read and nothing more can be written in it. No stream would say why.
      if (typeof r.closed === 'string') {
        stream = null
        return set({ link: 'none', shut: refusal({ ok: false, code: 'not written', error: r.closed }) }, false)
      }
      follow()
    })
    function follow(): void {
      let open = false
      const stop = client!.follow(where, now.heard.line, {
        open() {
          if (stream !== mine) return
          open = true
          set({ link: 'open' }, false)
          // Another process may have it now, and so somebody else who answers.
          void ask()
        },
        line(text) {
          if (stream !== mine) return
          tries = 0
          take([text], true)
        },
        gone() {
          if (stream !== mine) return
          stream = null
          // Why there is no more is told with the lines that were kept.
          caught = false
          lost()
        },
        lost() {
          if (stream !== mine) return
          stream = null
          // Refused, for all a stream can say. The next look goes where the reason is told.
          if (!open) caught = false
          lost()
        },
      })
      if (stream === mine) mine.stop = stop
      else stop()
    }
  }
  function lost(): void {
    set({ link: 'lost' }, false)
    if (!here || o.hidden()) return
    wait = o.after(Math.min(WAITS.most, WAITS.first * 2 ** tries++), () => {
      wait = null
      connect()
    })
  }

  /** Lines of the journal. The thread takes each once; the design takes those it has not saved. */
  function take(lines: readonly unknown[], live: boolean): void {
    let { heard, design, line, view, shown, unseen, spoken, sending, post } = now
    for (const raw of lines) {
      const l = readLine(raw)
      if (!l || l.line <= heard.line) continue
      heard = read(heard, l)
      out?.since.push(l)
      out?.wish?.since.push(l)
      if (live && l.kind === 'ended') ended = { turn: l.turn, at: o.clock() }
      if (design && l.line > line) {
        const was = design
        design = onto(design, l)
        line = l.line
        if (l.kind === 'event' && l.event.type === 'propose' && design !== was) {
          unseen ||= !sight
          // Once, for the first piece of a conversation, and not from under a hand that is on the map. After that
          // what is in sight is the person's to say.
          if (!shown && see(design).length) [shown, view] = [true, busy() ? view : 'design']
        }
      }
      if (live && l.kind === 'ended') spoken = { line: l.line, text: announced(heard) }
      if (l.kind === 'message' && l.message === sending?.message) [sending, post] = [null, null]
    }
    if (heard === now.heard) return
    const turns = heard.turns.length !== now.heard.turns.length || (running(heard) === null) !== (running(now.heard) === null)
    prior = null
    set({ heard, design, line, view, shown, unseen, spoken, sending, post }, 'lines')
    if (turns) void count()
    // The list that is here still has the place of before.
    if (live && heard.turns.at(-1)?.answers.at(-1)?.problem === 'place changed') void ask()
    meet()
  }

  /** Each change is made to the design as it is now. */
  function change(to: (d: Design) => Design): void {
    if (!now.design) return
    const was = now.design, design = to(was)
    if (design === was) return
    // A message says which revision it was written for. Another one meanwhile would leave its answer out. The canvas
    // holds its Keep then; an Undo of a keep comes here too.
    if (held(now) && design.mine.kept.n !== was.mine.kept.n) return set({ notice: { says: HELD, way: null } }, false)
    prior = was.turns
    set({ design })
  }

  let sight = false
  /** `whom`: who it was asked of. */
  const refused = (r: Refused, whom: ProviderId | null = now.who?.provider ?? null): void => {
    // Who it is now is said in the head, and the next press is for them.
    if (r.code === 'other provider') {
      // They are told here that it is another place, or nobody's. What comes next is where it is now.
      if (whom) shownAt.delete(whom)
      void ask()
    }
    const no = refusal(r)
    // Where only who it was for has gone, another can be chosen and the conversation goes on.
    if (no.way === 'another' && r.code !== 'other provider' && now.current !== null) {
      cut()
      set({ shut: no, link: 'none', notice: null }, false)
    } else set({ notice: { ...no, way: no.way === 'another' ? null : no.way }, ...(r.code === 'nobody' ? { list: without(now.list, whom, no.says) } : {}) }, false)
  }
  /** Words that go back to where they were typed, before what was typed since. */
  const returned = (text: string): string => [text, now.draft].filter((s) => s.trim()).join('\n\n')

  /** What is typed as it goes out, with the design as it is now: for a message, and for who looks at it before. */
  function composed(subject: string, name: string): Omit<Sending, 'message' | 'conversation' | 'provider'> {
    const { design } = now, goes = design && (design.turns.turns.length || design.past.length || design.next.length)
    return { text: now.draft.trim(), subject, label: label(name), base: design?.mine.kept.n ?? 0, design: goes ? { brief: brief(design), picked: pickedIn(now) } : null }
  }

  /** The look that is out, and when Check was last pressed or answered. */
  let looking: AbortController | null = null, checkedAt: number | null = null
  /** Which text was asked for last. */
  let shown = 0
  function leaveLook(): void {
    looking?.abort()
    looking = null
  }
  /** Both are about a message that has not gone. */
  function putAway(): Pick<Now, 'look' | 'preview'> {
    leaveLook()
    shown++
    return { look: null, preview: null }
  }

  /** Turns that the person left out by a yes on this page. One that was to go along is not among them: it may not have got there. */
  let agreed: { conversation: string; provider: ProviderId; scope: string | undefined; unseen: readonly string[] } | null = null
  /** The turns that were there as the person asked, on this page, for a new thread of one. They know that it has none of them. */
  let left: { conversation: string; provider: ProviderId; scope: string | undefined; turns: ReadonlySet<string> } | null = null
  /**
   * Whether a message goes also where these turns were not seen, without a word: only where the person said yes to
   * that already, or where the turn was this one's own and the page showed it as failed or as one that they left with
   * a new thread. Any other turn is shown first, and so is everything while the connection is not there: what is in
   * sight may be old then.
   */
  function goesWithout(conversation: string, provider: ProviderId, unseen: readonly string[]): boolean {
    const its = (x: { conversation: string; provider: ProviderId; scope: string | undefined } | null): boolean => x?.conversation === conversation && x.provider === provider && x.scope === scopeOf(provider)
    const own = (t: string): boolean => {
      const said = now.heard.turns.find((x) => x.turn === t)
      // What failed there was for there. A script has no place but this one, and its lines name none.
      const here = said?.scope === scopeOf(provider) || said?.scope === undefined && one(now.list, provider)?.kind === 'script'
      return said?.provider === provider && here && (said.answers.at(-1)?.state === 'failed' || its(left) && left!.turns.has(t))
    }
    return now.link === 'open' && unseen.length > 0 && unseen.every((t) => its(agreed) && agreed!.unseen.includes(t) || own(t))
  }

  async function deliver(): Promise<void> {
    const { client } = o, provider = now.sending?.provider
    if (!client || !now.sending || !provider) return
    set({ post: { state: 'posting' }, notice: null })
    flush()
    let s = now.sending
    if (s.conversation === null) {
      const r = await client.post({ do: 'start', ...toOne(provider, s.scope), project, subject: s.subject, label: s.label })
      if (!r.ok || typeof r.conversation !== 'string') return undelivered(s, provider, r.ok ? { ok: false, code: 'unknown', error: '' } : r)
      const conversation = r.conversation, design = begin(project, conversation)
      s = { ...s, conversation }
      caught = loaded = false
      keeper.begun()
      // It is with whom it was begun for, before its first line is read.
      set({ ...none, choice: now.choice, heard: { ...nothing, provider }, current: conversation, design, sending: s, talks: [{ conversation, about: s.text.slice(0, 120), at: o.clock() }, ...now.talks] }, 'lines')
      // A page that is closed now still knows what it began.
      flush()
      connect()
    }
    const { message, text, subject, label, base, design, conversation } = s
    const post = (more: object): Promise<Reply> => client.post({ do: 'send', ...toOne(provider, s.scope), project, conversation, message, subject, label, base, text, ...(design ? { design } : {}), ...more })
    // What was not seen is the server's to say. Where the person knows of all of it, the message goes on at once,
    // for that very list and that very text, and while who it is for is still who is shown. The refusal has both,
    // so nothing more is asked for in between.
    let r = await post(s.along ?? {})
    if (!s.along && !r.ok && r.code === 'unseen turns' && r.unseen && r.digest && conversation !== null && now.who?.provider === provider && goesWithout(conversation, provider, r.unseen)) r = await post({ include: [], unseen: r.unseen, digest: r.digest })
    if (!r.ok) return undelivered(s, provider, r)
    // Its line may have come before this did. Then there is nothing left to say.
    if (now.sending?.message === message) set({ post: { state: 'sent' } }, false)
    reached()
  }
  function undelivered(s: Sending, provider: ProviderId, r: Refused): void {
    if (now.sending?.message !== s.message) return
    if (unsure(r.code)) {
      const says = s.conversation === null ? 'This was not sent.' : 'It is not known whether this arrived.'
      return set({ post: { state: 'unknown', why: `${says} ${refusal(r).says}` } })
    }
    set({ sending: null, post: null, draft: returned(s.text) })
    refused(r, provider)
    // It is shown to the person at once, unless it is somebody else who gets the next message by now.
    if ((r.code === 'account not known' || (r.code === 'unseen turns' || r.code === 'other text') && r.unseen?.length) && now.current === s.conversation && now.who?.provider === provider) {
      set({ notice: null }, false)
      // Where only the account is asked about, what they ticked for this message is still what they want.
      cross(looksAt?.subject ?? s.subject, looksAt?.name ?? s.label, r.code === 'account not known' ? s.along?.include : [])
    }
  }

  /** Tells the server of an act the design knew at once, and goes back to the journal if it did not hold. */
  async function tell(what: 'stop' | 'retry', at: At, before: Turns | null, since: Line[] = [], goOn = false): Promise<void> {
    const { client } = o, conversation = now.current
    if (!client || conversation === null) return
    met = null
    const mine: Out = out = { what, at, before, since, wish: null }
    set({ asking: what, notice: null, doubt: null }, false)
    const whose = (at: At) => { const id = now.heard.turns.find((t) => t.turn === at.turn)?.provider ?? now.who?.provider; return id ? toOne(id, scopeOf(id)) : {} }
    const post = (what: 'stop' | 'retry', at: At): Promise<Reply> => client.post({
      ...(what === 'stop' ? { do: 'cancel' } : { do: 'retry', ...whose(at), ...(goOn ? { goOn } : {}) }), project, conversation, ...at,
    })
    const r = await post(what, at), { wish } = mine
    // Another conversation is open by now. A stop that was asked for in this one still holds.
    if (out !== mine) return void (wish && (r.ok || unsure(r.code)) && post('stop', wish.at))
    out = null
    set({ asking: null }, false)
    if (r.ok) reached()
    if (r.ok && r.over !== true) return wish ? tell('stop', wish.at, wish.before, wish.since) : undefined
    // It may have got through all the same, and is then not wanted.
    if (!r.ok && wish && unsure(r.code)) return tell('stop', wish.at, before, mine.since)
    if (before) change((d) => takeBack(d, at.turn, before, mine.since))
    if (r.ok) {
      met = at
      return meet()
    }
    // It is said where it can be answered.
    if (r.code === 'account not known' && what === 'retry') return set({ doubt: at.turn }, false)
    if (!unsure(r.code)) return refused(r, now.heard.turns.find((t) => t.turn === at.turn)?.provider)
    set({ notice: { says: (what === 'stop' ? 'It is not known whether the stop got through. ' : 'It is not known whether this was asked again. ') + refusal(r).says, way: null } }, false)
  }
  /** A stop is told at once, or after the retry that is out. A second one is the same one. */
  async function stopAt(at: At, before: Turns | null): Promise<void> {
    stoppedAt = o.clock()
    ended = { turn: at.turn, at: stoppedAt }
    if (!out) return tell('stop', at, before)
    if (out.what === 'stop' || out.wish) return
    out.wish = { at: { turn: at.turn, attempt: out.at.attempt }, before, since: [] }
    set({ asking: 'stop' }, false)
  }
  /** The turns as they were before the canvas's own change, when that change is what this act is about. */
  const beforeAct = (turn: string): Turns | null => {
    const was = prior && find(prior, turn), is = now.design && find(now.design.turns, turn)
    return was && is && is !== was && (is.attempt !== was.attempt || is.end === 'cancelled' && isLive(was)) ? prior : null
  }

  function put(t: Named | undefined): void {
    if (now.post?.state === 'posting') return
    flush()
    cut()
    out = prior = met = ended = null
    caught = loaded = false
    tries = 0
    const { sending, post } = now
    // A message nobody knows the end of stays with the person, not with a conversation it was not meant for. One
    // that the server has is in its conversation.
    const back = sending && post?.state === 'unknown' ? { draft: returned(sending.text) } : {}
    about = null
    const is = opened(t)
    set({ ...is, choice: { ...is.choice, asks: now.choice.asks }, ...putAway(), sending: null, post: null, ...back }, 'lines')
    flush()
    connect()
  }

  /** Asks who answers. The last one asked is the one that counts. */
  let asked = 0
  async function ask(): Promise<void> {
    if (!o.client) return set({ list: without(null, null, 'This page was opened as a file, so there is nobody to ask.') }, false)
    const mine = ++asked, r = await o.client.state()
    if (mine !== asked) return
    if (!r.ok) return set({ list: without(null, null, r.code === 'unknown' ? 'Nobody answers here: there is no server to ask.' : refusal(r).says) }, false)
    const list = readListed(r), who = whoIn({ ...now, list })
    const { look } = now, other = look?.state === 'said' && look.said.provider !== (who?.provider ?? 'none')
    for (const p of list.all) if (!shownAt.has(p.id)) shownAt.set(p.id, p.scope || undefined)
    set({ list, ...(other ? { look: null } : {}) }, false)
    void count()
    reached()
    // A conversation that nobody could read before may be read now.
    connect()
  }

  return {
    subscribe: (heard: () => void) => { listeners.add(heard); return () => void listeners.delete(heard) },
    now: () => now,
    change,
    pick: (picked: string | null) => { if (picked !== now.picked) set({ picked }) },
    /** The person says what is in sight. From then on the page does not. */
    show: (view: View) => set({ view, shown: true }),
    /** Whether the design is on the screen, for what comes to it unseen. */
    sight(on: boolean) {
      sight = on
      if (on && now.unseen) set({ unseen: false }, false)
    },
    type: (draft: string) => set({ draft }),

    /** The atlas is in sight. */
    enter() {
      here = true
      connect()
    },
    leave() {
      here = false
      cut()
      flush()
    },
    /** The page was hidden or shown. */
    seen() {
      if (o.hidden()) {
        wait?.()
        wait = null
        return flush(true)
      }
      tries = 0
      wait?.()
      wait = null
      connect()
    },
    flush: () => flush(),
    /** Says when the person has a hand on the map. */
    mind(is: () => boolean) { busy = is },

    ask,
    /** Another one for the next message. Nothing is sent, and an answer under way stays with who writes it. */
    choose(id: ProviderId): void {
      if (!one(now.list, id) || id === now.choice.to || now.choice.to === null && id === now.who?.provider) return
      about = null
      shownAt.set(id, scopeOf(id))
      set({ choice: choose(now.choice, id), missed: null, notice: null, ...putAway() })
      void count()
    },
    /** What the next message is about has changed while the person looks at what would cross. */
    regards(subject: string, name: string): void {
      looksAt = { subject, name }
      if (!about || about.subject === subject && about.name === name) return
      about = { subject, name }
      set({}, false)
    },
    /** A turn goes along, or does not. */
    along(turn: string, on: boolean): void {
      const choice = tick(now.choice, turn, on)
      if (choice === now.choice) return
      set({ choice }, false)
      void showText()
    },
    /** The text once more, where it could not be had. */
    anew(): void {
      set({ choice: changed(now.choice) }, false)
      void showText()
    },
    /** A new thread for who is shown, in the place of the one that cannot be checked. All is shown again, for it has seen nothing. */
    async afresh(): Promise<void> {
      const { to, crossing } = now.choice, conversation = now.current
      if (!o.client || !to || conversation === null || !crossing?.shown?.doubt || crossing.asked !== null) return
      // Nothing can be said yes to meanwhile.
      set({ choice: changed(now.choice) }, false)
      const r = await o.client.post({ do: 'new thread', ...toOne(to, scopeOf(to)), project, conversation })
      if (now.current !== conversation || now.choice.to !== to || !now.choice.crossing) return
      if (!r.ok) refused(r, to)
      set({ choice: changed(now.choice) }, false)
      await showText()
    },
    /** Nobody gets anything. The words and the choice stay. */
    stay(): void {
      about = null
      set({ choice: leave(now.choice) }, false)
    },
    /** The person's yes to the very text in sight: that goes, to that one, and nothing else does. */
    async agree(): Promise<void> {
      const is = yes(now.choice)
      if (!is || !about || now.sending || now.shut || running(now.heard) || !now.who?.ready || now.who.provider !== is.provider || justNow(stoppedAt)) return
      const { subject, name } = about
      about = null
      agreed = { conversation: now.current!, provider: is.provider, scope: scopeOf(is.provider), unseen: is.along.unseen.filter((t) => !is.along.include.includes(t)) }
      set({ ...putAway(), choice: leave(now.choice), missed: null, draft: '', sending: { ...toOne(is.provider, scopeOf(is.provider)), message: o.newId(), ...composed(subject, name), conversation: now.current, along: is.along } })
      await deliver()
    },
    /** Sends what is typed, about a subject, with the design as it is now, to who is shown. What crosses is shown first. */
    async send(subject: string, name: string): Promise<void> {
      const text = now.draft.trim(), to = now.who?.provider ?? null
      looksAt = { subject, name }
      if (!text || now.sending || now.shut || now.choice.crossing || running(now.heard) || justNow(stoppedAt)) return
      const gone = strangers(withIn(now), now.list)
      if (gone) return set({ notice: { ...gone, says: `${gone.says} Nothing was sent.` } }, false)
      if (to === null || !now.who?.ready) return
      const no = unfit(text)
      if (no) return set({ notice: { says: no, way: null } }, false)
      // Another place than they last saw: they see where it is, and what goes there, before anything does.
      if (isElsewhere(to)) {
        if (now.heard.turns.length) {
          set({ notice: { says: movedSays(to), way: null } }, false)
          return cross(subject, name)
        }
        shownAt.set(to, scopeOf(to))
        return set({ notice: { says: `${movedSays(to)} Nothing was sent. Send once more to go on.`, way: null } }, false)
      }
      if (now.missed?.by === to && now.missed.turns.length) {
        set({ notice: null }, false)
        return cross(subject, name)
      }
      set({ ...putAway(), draft: '', sending: { ...toOne(to, scopeOf(to)), message: o.newId(), ...composed(subject, name), conversation: now.current } })
      await deliver()
    },
    /** Asks for the exact text that would be shared if this were sent now. Nothing is sent, and nothing is begun. */
    async preview(subject: string, name: string): Promise<void> {
      const { client } = o, provider = now.who?.provider, { design, ...rest } = composed(subject, name)
      if (!client || !provider || !rest.text) return
      const mine = ++shown, of: Of = { text: rest.text, subject, label: rest.label, from: now.design, picked: pickedIn(now) }, no = unfit(rest.text)
      if (no) return set({ preview: { state: 'failed', why: no } }, false)
      set({ preview: { state: 'asking' } }, false)
      const r = await client.post({ do: 'preview', ...toOne(provider, scopeOf(provider)), project, ...(now.current === null ? {} : { conversation: now.current }), ...rest, ...(design ? { design } : {}) })
      if (mine !== shown) return
      set({ preview: r.ok && typeof r.shared === 'string' ? { state: 'said', shared: r.shared, to: provider, of } : { state: 'failed', why: r.ok ? 'What the server said cannot be read.' : refusal(r).says } }, false)
      if (!r.ok && r.code === 'other provider') void ask()
    },
    /** Puts the text away again. */
    hide() {
      shown++
      set({ preview: null }, false)
    },
    /** Asks whether a first message can go, or leaves the look that is out. Only ever for a press. */
    async check(): Promise<void> {
      if (justNow(checkedAt) || reading(now)) return
      checkedAt = o.clock()
      if (looking) {
        leaveLook()
        return set({ look: { state: 'left' } }, false)
      }
      if (!o.client) return set({ look: { state: 'failed', why: 'This page was opened as a file, so there is nobody to ask.' } }, false)
      const mine = looking = new AbortController()
      set({ look: { state: 'asking' } }, false)
      const r = await o.client.look(mine.signal, now.who?.provider ?? undefined)
      if (looking !== mine) return
      looking = null
      checkedAt = o.clock()
      const said = r.ok ? readLook(r) : null
      set({ look: said ? { state: 'said', said } : { state: 'failed', why: r.ok ? 'What the server said cannot be read.' : refusal(r).says } }, false)
      // Who answers may be somebody else by now, or ready.
      void ask()
    },
    /** The same message once more, under its own id and to whom it was for. Where that cannot be, its words go back. */
    async resend(): Promise<void> {
      const { sending, post } = now
      if (!sending || post?.state !== 'unknown' || unread(now) && !now.shut) return
      const why = handedBack(now)
      if (why !== null) return set({ sending: null, post: null, draft: returned(sending.text), notice: { says: `${why} Nothing was sent again.`, way: null } })
      if (resends(now)) await deliver()
    },
    /** The words of a message that may not have arrived, back to be typed on. */
    withdraw() { if (now.sending && now.post?.state === 'unknown') set({ draft: returned(now.sending.text), sending: null, post: null }) },

    /** The words of the last message once more, to be sent as a new one. They stay where they were said, too. */
    anewFrom(): void {
      const text = now.heard.turns.at(-1)?.text
      if (text && !now.sending && !now.draft.includes(text)) set({ draft: returned(text), notice: null })
    },

    /** Stops the answer, from the thread. */
    async stop(): Promise<void> {
      const at = running(now.heard)
      if (!at || out && (out.what === 'stop' || out.wish)) return
      const before = now.design?.turns ?? null
      change((d) => told(d, { ...at, what: 'cancelled' }))
      await stopAt(at, before)
    },
    /** Asks for the last message again, from the thread. */
    async retry(goOn = false): Promise<void> {
      const at = next(now.heard)
      if (!at || out || isDouble(at.turn)) return
      const before = now.design?.turns ?? null
      change((d) => again(d, at))
      await tell('retry', at, before, [], goOn)
    },
    /** The canvas stopped a turn. Its design knows; so does the journal, if that answer has ended. */
    async stopped(turn: string, attempt: number): Promise<void> {
      const at = { turn, attempt }, going = running(now.heard)
      if (!out && caught && going?.turn !== turn) return
      await stopAt(caught && going ? going : at, beforeAct(turn))
    },
    /** The canvas asked for a turn again. The number is the journal's to give. */
    async retried(turn: string, attempt: number): Promise<void> {
      const before = beforeAct(turn), at = next(now.heard)
      if (reading(now)) {
        if (before) change((d) => takeBack(d, turn, before, []))
        return set({ notice: { says: 'The conversation is still being read. Nothing was asked again.', way: null } }, false)
      }
      if (out || (caught && at?.turn !== turn)) {
        if (before) change((d) => takeBack(d, turn, before, []))
        return set({ notice: running(now.heard) ? refusal({ ok: false, code: 'under way', error: '' }) : { says: 'Only the last message can be tried again, and only while its answer is not whole.', way: null } }, false)
      }
      if (caught && at && at.attempt !== attempt) change((d) => again(before ? takeBack(d, turn, before, []) : d, at))
      await tell('retry', caught && at ? at : { turn, attempt }, before)
    },
    /** A new thread of the provider's own, for the same conversation. */
    async rethread(): Promise<void> {
      const conversation = now.current, provider = now.heard.provider ?? now.who?.provider, turns = new Set(now.heard.turns.map((t) => t.turn)), scope = scopeOf(provider)
      if (!o.client || conversation === null || !provider) return
      const r = await o.client.post({ do: 'new thread', ...toOne(provider, scope), project, conversation })
      if (r.ok) set({ doubt: null }, false)
      if (r.ok) left = { conversation, provider, scope, turns }
      if (r.ok) set({ notice: { says: 'The next message begins a new thread. What was said before is not known there.', way: null } }, false)
      else refused(r, provider)
    },

    /** Another conversation. The one that was open stays in the list. */
    fresh: () => put(undefined),
    /** Takes an earlier conversation out of this browser. */
    forget(conversation: string) {
      if (conversation === now.current) return
      keeper.forget(conversation)
      set({ talks: now.talks.filter((t) => t.conversation !== conversation) })
      flush()
    },
    resume: (conversation: string) => { if (conversation !== now.current) put(now.talks.find((t) => t.conversation === conversation)) },
  }
}
