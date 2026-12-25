// What is in sight, and so what a key or a button means there. Pure: the page's own rules, where a test can
// hold them. `Atlas.tsx`, `Thread.tsx` and `useTalk.ts` ask here.
import { see } from '../../../../atlas/src/canvas/index.ts'
import { running } from './lines.ts'
import type { ProviderId } from './lines.ts'
import type { Now, Session } from './session.ts'
import { one, strangers, whoIs } from './who.ts'
import { label } from './words.ts'

/** `designing`: the design stands in the place of the map. `covered`: the thread has the whole screen. */
export type Sight = { designing: boolean; covered: boolean }
/** Whose steps Undo and Redo take. Nobody's, when what they would change is out of sight. */
export const stepsOf = (s: Sight): 'map' | 'design' | null => (s.covered ? null : s.designing ? 'design' : 'map')
/** The map has keys of its own, and a letter begins an idea on it. Not while it is out of sight, and not from the thread. */
export const mapHears = (s: Sight, fromThread: boolean): boolean => !s.covered && !s.designing && !fromThread

/**
 * What a key does in the line to type in. Enter sends, and does nothing more while it is held down. The rest is
 * typing, also an Enter that an input method has taken (229, where the browser says so no other way).
 */
export const keyIn = (e: { key: string; shiftKey: boolean; repeat: boolean; keyCode: number; nativeEvent: { isComposing: boolean } }): 'sends' | 'nothing' | 'types' =>
  (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229 ? 'types' : e.repeat ? 'nothing' : 'sends')

/**
 * Whether the thread is a conversation. Where nobody answers, nothing was said and nothing is typed, it is the local
 * one. With a model named it is a conversation also while that is not ready: Check says there what is missing.
 */
export const talking = (now: Now): boolean =>
  !now.who || now.who.ready || one(now.list, now.who.provider)?.kind === 'model' || now.current !== null || now.heard.turns.length > 0 || now.shut !== null || now.sending !== null || now.draft.trim() !== ''

/** A message is on its way that the design does not know of. Its line takes this away and tells the design at once. */
export const held = (now: Pick<Now, 'sending'>): boolean => now.sending !== null
/** Whom this conversation is with now: whom the person chose, or else who had its last message. Nobody, before it is begun. */
export const withIn = (now: Pick<Now, 'current' | 'choice' | 'heard'>): ProviderId | null => (now.current === null ? null : now.choice.to ?? now.heard.provider)
/**
 * Whether this conversation can have no more answers: it is shut, only others answer now, or nobody does. Of an answer
 * that is being written only its own one counts, and not whom the person chose for the next message. Not while
 * a lost connection is asked for again, and not while whoever answers is only out of room.
 */
export const idle = (now: Pick<Now, 'current' | 'choice' | 'shut' | 'heard' | 'who' | 'list' | 'link'>): boolean => now.current !== null
  && (now.shut !== null || !!now.who && (strangers(running(now.heard) ? now.heard.provider : withIn(now), now.list) !== null || now.who.provider === null && now.link === 'none'))

/** Whether a conversation is open that not one line was read of. Who it is with is not known then. */
export const unread = (now: Pick<Now, 'current' | 'heard'>): boolean => now.current !== null && now.heard.provider === null
/** Whether that is still to come. Until then nobody is shown for it and nothing goes. */
export const reading = (now: Pick<Now, 'current' | 'heard' | 'who' | 'shut'>): boolean => unread(now) && !now.who && !now.shut
/** Who it is with, for the head of the thread. */
export function headOf(now: Pick<Now, 'current' | 'heard' | 'who' | 'shut' | 'list'>): string {
  const { heard, who, list } = now
  if (heard.provider) return whoIs(list, heard.provider, heard.thread)
  if (who) return who.provider ? whoIs(list, who.provider, null) : 'Nobody answers'
  return reading(now) ? 'Reading the conversation' : unread(now) ? 'Not read' : 'Asking who answers'
}

/** Why a message that may not have arrived cannot be sent again to whom it was for. Its words go back then. Null where it can, or may again soon. */
export function handedBack({ sending, shut, list }: Pick<Now, 'sending' | 'shut' | 'list'>): string | null {
  if (!sending) return null
  const to = sending.provider
  if (shut) return shut.says
  if (to === null) return 'It is not known who this message was for.'
  return list?.all.length && !one(list, to) ? `This message was for ${to}, and nobody of that name answers here now.` : null
}
/** Whether Send again does something. Not while the thread is shut: that is said already, and the way back is beside it. */
export const resends = (now: Pick<Now, 'current' | 'sending' | 'post' | 'shut' | 'heard' | 'list'>): boolean => now.post?.state === 'unknown' && !!now.sending
  && !unread(now) && !now.shut && (handedBack(now) !== null || one(now.list, now.sending.provider)?.ready === true)

/**
 * Whether the last message was for a place that is not where its one is now. It is not tried again then, by nobody:
 * what the person can do is say it anew. Not of one that is gone, nor of a script, which has no place but this one.
 */
export function strayed({ heard, list }: Pick<Now, 'heard' | 'list'>): boolean {
  const turn = heard.turns.at(-1), its = one(list, turn?.provider ?? null)
  return !!turn && (turn.answers.at(-1)?.problem === 'place changed' || !!its && its.kind !== 'script' && its.scope !== '' && turn.scope !== its.scope)
}

/** The picked piece, when it is there to be seen. One that was removed or put away is nobody's subject. */
export const pickedIn = ({ design, picked }: Pick<Now, 'design' | 'picked'>): string | null =>
  (design && picked !== null && see(design).some((p) => p.id === picked) ? picked : null)

/** Whether the text that is shown is still what would go out: nothing in it has changed since, and it is for who answers now. */
export function asShown(now: Pick<Now, 'preview' | 'draft' | 'design' | 'picked' | 'who'>, subject: string, name: string): boolean {
  const p = now.preview
  return p?.state === 'said' && p.to === now.who?.provider && p.of.text === now.draft.trim() && p.of.subject === subject && p.of.label === label(name)
    && p.of.from === now.design && p.of.picked === pickedIn(now)
}

/** Whether a list that scrolls is at its end, so that what comes is followed. */
export const atItsEnd = (el: { scrollHeight: number; scrollTop: number; clientHeight: number }): boolean => el.scrollHeight - el.scrollTop - el.clientHeight < 28

/** One session for each atlas, made once and kept for as long as the page. */
export function sessions(make: (atlas: string, project: string) => Session): (atlas: string, project: string) => Session {
  const all = new Map<string, Session>()
  return (atlas, project) => {
    const session = all.get(atlas) ?? make(atlas, project)
    all.set(atlas, session)
    return session
  }
}
