// The browser's storage for the conversations of one atlas: what goes under which key, and when it may.
//
// WHAT A PERSON DID IS NEVER WRITTEN OVER. Two tabs can have one conversation open. Each of its records has a
// word that changes with every change by a person. One that has the word this page last saw may be written
// over: whatever else is new in it came from the journal, and this page hears that too. Any other is another
// tab's work, and this page's own then lasts for the visit, which is said.
//
// ROOM. The map's record is written on its own and would be the one to be refused, so what grows here
// leaves room for it. What does not grow needs no room. The list is small and is always tried.
import { save } from '../../../../atlas/src/canvas/index.ts'
import type { Design } from '../../../../atlas/src/canvas/index.ts'
import { decodeChosen, decodeList, decodeSending, decodeTalk, encodeChosen, encodeList, encodeSending, encodeTalk, keysOf, markOf } from './kept.ts'
import type { Named, Sending, Talked, View } from './kept.ts'
import type { ProviderId } from './lines.ts'

export type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>
/** What stays free for the map, and how much this may grow before that is looked at again. In characters. */
export const ROOM = { map: 1_000_000, step: 100_000 }
const TRY = 'centimanus.atlas.talk.room'

const OTHER_TAB = 'Another tab changed this conversation. What you do here lasts for this visit. Reload to go on from there.'
const OTHER_DRAFT = 'Another tab has words typed here that were not sent. What you type here lasts for this visit.'
const NO_ROOM = 'There is no room left in this browser\'s storage. The conversation goes on, but what you do to the design from here lasts for this visit. What was saved before is still saved. Removing an earlier conversation from this browser makes room.'
const NO_STORAGE = 'Storage is unavailable. The conversation goes on, and the design lasts for this visit.'
const anew = 'It was made again from the conversation, without your changes by hand. Answers that came after a keep are not in it.'

/** What is kept of the state of a session, and nothing else of it. */
export type Held = {
  talks: readonly Named[]; current: string | null; draft: string; sending: Sending | null
  /** Whom the person chose for the next message, or null while they did not. */
  choice: { to: ProviderId | null }
  design: Design | null; line: number; picked: string | null; view: View; shown: boolean
}
export type Keeper = ReturnType<typeof createKeeper>

export function createKeeper(o: { atlas: string; project: string; storage: Store; newId: () => string; clock: () => number }) {
  const { atlas, project, storage } = o, keys = keysOf(atlas)
  /** What this page last saw under a key: the text of the small ones, the mark of a conversation. */
  let listed: string | null = null, typed: string | null = null, sent: string | null = null
  const marks = new Map<string, ReturnType<typeof markOf>>()
  /** Conversations with changes that could not be written, as they would have been. */
  const unsaved = new Map<string, string>()
  const removed = new Set<string>(), sealed = new Set<string>(), asides: string[] = []
  let dead = false, touched = false, spare = 0
  let wrote: Partial<Held> = {}

  /** Puts a record that cannot be read under another key, so that a clean one can stand in its place. */
  function aside(key: string, raw: string, what: string, why = ''): void {
    const read = `${what} could not be read${why ? `: ${why}` : '.'}`
    const to = keys.aside(key, o.clock())
    // Not both at once: a large one may have no room twice.
    storage.removeItem(key)
    try {
      storage.setItem(to, raw)
      asides.push(`${read} It was put aside in this browser's storage, as "${to}".`)
    } catch {
      storage.setItem(key, raw)
      sealed.add(key)
      asides.push(`${read} It is left as it is, so what you do here lasts for this visit.`)
    }
  }

  /** The choice as this page read or wrote it last, or null. Another tab's is left alone. */
  let chose: string | null = null
  function first(): Pick<Held, 'talks' | 'current' | 'draft' | 'sending' | 'choice'> {
    let to: ProviderId | null = null, talks: Named[] = [], current: string | null = null, draft = '', sending: Sending | null = null
    try {
      storage.removeItem(keys.old)
      listed = storage.getItem(keys.list)
      const list = listed === null ? null : decodeList(listed, project)
      if (list) [talks, current] = [[...list.talks], list.current]
      else if (listed !== null) {
        aside(keys.list, listed, 'The list of the conversations of this atlas')
        listed = null
      }
      // A conversation that the list does not name is still there. Only those are read here.
      const start = keys.talk('')
      for (const key of Array.from({ length: storage.length }, (_, i) => storage.key(i))) {
        const id = key?.startsWith(start) ? key.slice(start.length) : null
        if (id === null || talks.some((t) => t.conversation === id)) continue
        const t = decodeTalk(storage.getItem(key!) ?? '', project)
        if (t?.conversation === id) talks.push({ conversation: id, about: t.about, at: t.at })
      }
      typed = storage.getItem(keys.draft)
      draft = typed ?? ''
      sent = storage.getItem(keys.sending)
      sending = sent === null ? null : decodeSending(sent)
      if (sent !== null && !sending) {
        aside(keys.sending, sent, 'A message that was on its way')
        sent = null
      }
      wrote.sending = sending
      const its = sending?.conversation ?? null
      if (its !== null) {
        if (!talks.some((t) => t.conversation === its)) talks.push({ conversation: its, about: sending!.text.slice(0, 120), at: o.clock() })
        current = its
      }
      if (!talks.some((t) => t.conversation === current)) current = null
      // What was typed for one goes to no other because the page was loaded again.
      const raw = storage.getItem(keys.to), chosen = decodeChosen(raw ?? '')
      if (chosen?.conversation === current) [to, chose] = [chosen!.to, raw]
    } catch { dead = true }
    return { talks: newest(talks), current, draft, sending, choice: { to } }
  }

  /**
   * A conversation as this browser has it, or null when it has only its name, and then that is said. `load` takes its
   * design, or says why not.
   */
  function open({ conversation, about }: Named, load: (t: Talked) => string | null): Talked | null {
    let why: string | null = null
    touched = unsaved.has(conversation)
    wrote = { ...wrote, current: conversation, design: null }
    const key = keys.talk(conversation)
    try {
      const raw = storage.getItem(key), held = unsaved.get(conversation) ?? raw
      if (!marks.has(conversation) || !touched) marks.set(conversation, markOf(raw))
      const t = held === null ? null : decodeTalk(held, project)
      if (t?.conversation === conversation && (why = load(t)) === null) return t
      const its = `design of "${about.slice(0, 60)}"`
      if (held === null) asides.push(`The ${its} was not saved here. ${anew}`)
      else {
        aside(key, held, `The saved ${its}`, why ?? '')
        asides.push(anew)
      }
      marks.set(conversation, null)
    } catch { dead = true }
    return null
  }

  /** Throws when so much more would leave the map without room. A browser only says so when it is tried. */
  function roomFor(more: number): void {
    if (more <= 0) return
    if (more <= spare) { spare -= more; return }
    const fits = (length: number): boolean => {
      try {
        storage.setItem(TRY, ' '.repeat(length))
        return true
      } catch { return false } finally { storage.removeItem(TRY) }
    }
    spare = fits(ROOM.map + more + ROOM.step) ? ROOM.step : 0
    if (!spare && !fits(ROOM.map + more)) throw Error('there is no room')
  }
  /** Writes one key, or says why not. `mine`: what stands there is what this page may write over. */
  function put(key: string, text: string | null, mine: (stored: string | null) => boolean, small = false): 'kept' | 'theirs' | 'full' {
    if (sealed.has(key)) return 'full'
    try {
      const stored = storage.getItem(key)
      if (stored === text) return 'kept'
      // Another tab's is not this page's to take away. There is nothing of its own to lose.
      if (!mine(stored)) return text === null ? 'kept' : 'theirs'
      if (text === null) storage.removeItem(key)
      else {
        if (!small) roomFor(text.length - (stored?.length ?? 0))
        storage.setItem(key, text)
      }
      return 'kept'
    } catch { return 'full' }
  }

  const said = (how: 'kept' | 'theirs' | 'full', theirs = OTHER_TAB): string => (how === 'kept' ? '' : how === 'theirs' ? theirs : dead ? NO_STORAGE : NO_ROOM)

  function keepDraft(now: Held): string {
    const text = now.draft || null, how = text === typed ? 'kept' : put(keys.draft, text, (s) => s === typed, true)
    if (how === 'kept') typed = text
    return said(how, OTHER_DRAFT)
  }
  /** The last one who chose counts, in whichever tab. It is one word, and every tab shows its own. */
  function keepChosen({ choice: { to }, current }: Held): string {
    const text = to === null ? null : encodeChosen({ conversation: current, to })
    if (text === chose) return ''
    // A page takes away only its own.
    const how = put(keys.to, text, (s) => text !== null || s === chose, true)
    if (text === null || how === 'kept') chose = text
    return text === null ? '' : said(how)
  }
  function keepSending(now: Held): string {
    if (now.sending === (wrote.sending ?? null)) return ''
    const text = now.sending && encodeSending(now.sending), how = put(keys.sending, text, (s) => s === sent)
    if (how === 'kept') {
      sent = text
      wrote.sending = now.sending
    }
    return said(how)
  }
  /** The list has no owner: what each tab began is in it, and what each took out is not. */
  function keepList(now: Held): { says: string; talks: readonly Named[] } {
    const { current } = now
    let { talks } = now
    const as = (talks: readonly Named[]) => encodeList({ project, current: talks.some((t) => t.conversation === current) ? current : null, talks })
    if (as(talks) === listed || (listed === null && !talks.length)) return { says: '', talks }
    try {
      const stored = storage.getItem(keys.list), theirs = stored === null || stored === listed ? null : decodeList(stored, project)
      if (theirs) {
        const known = (id: string) => theirs.talks.some((t) => t.conversation === id), before = listed === null ? [] : decodeList(listed, project)?.talks ?? []
        talks = newest([...talks.filter((t) => known(t.conversation) || !before.some((b) => b.conversation === t.conversation)),
          ...theirs.talks.filter((t) => !removed.has(t.conversation) && !talks.some((x) => x.conversation === t.conversation))])
      }
    } catch { /* what follows says so */ }
    const text = as(talks), how = put(keys.list, text, () => true, true)
    if (how === 'kept') listed = text
    return { says: said(how), talks }
  }
  function keepTalk(now: Held, hidden: boolean): string {
    const { current, design, line, picked, view, shown } = now
    if (current === null || !design) return ''
    if (wrote.current === current && wrote.design === design && wrote.line === line && wrote.picked === picked && wrote.view === view && wrote.shown === shown) return ''
    // The journal has the lines. A page behind another has no need to say them again.
    if (!touched && hidden) return ''
    const seen = marks.get(current) ?? null, hand = touched ? o.newId() : seen?.hand ?? ''
    const named = now.talks.find((t) => t.conversation === current) ?? { about: '', at: 0 }
    const text = encodeTalk({ hand, line, project, conversation: current, about: named.about, at: named.at, design: save(design), picked, view, shown })
    const how = put(keys.talk(current), text, (stored) => {
      const is = markOf(stored)
      return is?.hand === seen?.hand && (touched || (is?.line ?? 0) <= line)
    })
    if (how === 'kept') {
      marks.set(current, { hand, line })
      unsaved.delete(current)
      wrote = { ...wrote, current, design, line, picked, view, shown }
      touched = false
    } else if (touched) unsaved.set(current, text)
    // Lines that another tab's record has not are no loss: the journal has them. No room is said before it costs a change.
    return sealed.has(keys.talk(current)) || how === 'theirs' && !touched ? '' : said(how)
  }

  return {
    first, open,
    /** The person changed something of the conversation that is open. */
    touch() { touched = true },
    /** Another conversation than the one before it, with nothing kept of it yet. */
    begun() { touched = false },
    /** This is how the open conversation stands in the storage. */
    loaded({ current, design, line, picked, view, shown }: Pick<Held, 'current' | 'design' | 'line' | 'picked' | 'view' | 'shown'>) {
      if (!touched) wrote = { ...wrote, current, design, line, picked, view, shown }
    },
    /**
     * Writes what changed. `hidden`: the page is not in sight. Says what could not be kept, and gives the list,
     * which another tab may have added to.
     */
    keep(now: Held, hidden: boolean): { warning: string; talks: readonly Named[] } {
      // Words go where they are going first. A page that ends between the two has them twice, and never not at all.
      const words = now.sending ? [keepSending(now), keepDraft(now)] : [keepDraft(now), keepSending(now)], chosen = keepChosen(now)
      const { says, talks } = keepList(now)
      return { warning: joined([...asides, ...words, chosen, says, keepTalk({ ...now, talks }, hidden)]), talks }
    },
    /** What is to be said before anything was written. */
    warning: (): string => joined([...asides, dead ? NO_STORAGE : '']),
    /** Takes a conversation out of this browser. The server has what was said in it. */
    forget(conversation: string): void {
      removed.add(conversation)
      unsaved.delete(conversation)
      marks.delete(conversation)
      put(keys.talk(conversation), null, () => true)
    },
  }
}
const newest = (talks: Named[]): Named[] => talks.sort((a, b) => b.at - a.at)
const joined = (all: string[]): string => [...new Set(all.filter(Boolean))].join(' ')
