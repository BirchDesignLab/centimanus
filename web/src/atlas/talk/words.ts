// What the thread says, in plain words. Pure.
import type { Answer, Heard, Took } from './lines.ts'
import type { Answerer } from './who.ts'

/** `unseen`: with `unseen turns`, the turns that who answers may not have seen. `digest`: the text that would go out now, by its digest. */
export type Refused = { ok: false; code: string; error: string; unseen?: string[]; digest?: string }
/** A sentence about something that did not go as asked, and the way on: `another` conversation, or a new `thread` of the provider's. */
export type Notice = { says: string; way: 'another' | 'thread' | null }

// The server's own words where they say more than ours could.
const refusals: Record<string, { says: (error: string, unseen?: string[]) => string; way?: Notice['way'] }> = {
  'bad request': { says: (e) => `This was not taken: ${e || 'it cannot be read'}` },
  'no conversation': { says: () => 'The server does not have this conversation any more. What is on the canvas is still here. To go on, start another.', way: 'another' },
  damaged: { says: () => 'The lines of this conversation cannot be read. What is on the canvas is still here. To go on, start another.', way: 'another' },
  nobody: { says: (e) => e || 'Nobody answers here.' },
  'other provider': { says: (e) => e || 'Somebody else answers now. Nothing was sent.', way: 'another' },
  'unseen turns': { says: (e, unseen) => `${e || 'Not all of this conversation was seen by who answers. Nothing was sent.'} Send once more${unseen?.length === 0 ? '.' : ' to see what would go along.'}` },
  'other text': { says: (e) => `${e || 'What would go out now is not the text that was shown. Nothing was sent.'} Send once more to see it.` },
  'account not known': { says: (e) => e || 'Whether the earlier thread is of the account signed in now cannot be checked. Nothing was sent.' },
  'under way': { says: () => 'An answer is still being written. Wait for it, or stop it.' },
  over: { says: (e) => e || 'This cannot be tried again.' },
  'too long': { says: () => 'This conversation is as long as it may be. Start another.', way: 'another' },
  'too much': { says: (e) => e || 'This is more than one message takes. Nothing was sent.' },
  'not written': { says: (e) => `${e || 'This conversation can no longer be written down, so nothing more is taken in it.'} Your words are still here. To go on, start another.`, way: 'another' },
  stopped: { says: (e) => e || 'The process that has the conversations stopped.' },
  failed: { says: () => 'The server could not do this.' },
  unknown: { says: () => 'The server did not answer.' },
}
export const codes = Object.keys(refusals)
export function refusal({ code, error, unseen }: Refused): Notice {
  const known = refusals[code] ?? refusals.failed!
  return { says: known.says(error, unseen), way: known.way ?? null }
}
/** After these nobody knows whether what was asked was done. After any other it was not. */
export const unsure = (code: string): boolean => code === 'unknown' || code === 'stopped' || code === 'failed' || !codes.includes(code)

/** What the design took of a whole answer. Try again cannot help then, so the way on is to ask anew. */
const taken: Record<Took, (changes: string) => string> = {
  whole: (n) => `Whole, with ${n} to the design`,
  gone: () => 'Whole',
  stopped: () => 'It went on after your stop. The design has what came before that.',
  stale: () => 'Whole, but written for another revision than the one you kept. Nothing of it is in the design. Ask for it anew.',
  long: () => 'Whole here, but longer than the design takes. The design has what came before that. Ask for the rest anew.',
  part: () => 'Whole here, but not all of it is in the design. Ask for the rest anew.',
}
/** An answer that nobody can be asked about any more, in the thread and on the canvas. */
export const UNKNOWN = 'What became of this answer is not known.'
/** Where an answer stands. `gone`: nobody can be asked about it any more. */
export function stateWords(a: Answer, took: Took, gone = false): string {
  if (gone && (a.state === 'arriving' || a.state === 'stopping')) return UNKNOWN
  switch (a.state) {
    case 'arriving': return a.text || a.proposals ? 'Being written' : 'Asked. Nothing has come yet.'
    case 'stopping': return 'Being stopped'
    case 'done': return a.proposals ? taken[took](a.proposals === 1 ? '1 change' : `${a.proposals} changes`) : 'Whole. It changes nothing in the design.'
    default: return a.why
  }
}

/** What an answer is, before the first one. Until it is known who answers, it is what most of them do. */
export const comesAs = (a: Answerer | undefined): string => (a && !a.can.propose
  ? `The answer comes here as text. ${a.name} cannot change the design.`
  : 'The answer comes here as text, and as a design that takes shape beside it. Nothing of it is kept until you keep it.')

/** Which tries of a message a text was for, where there is more than one text. */
export const forTries = (from: number, to: number): string => (from === to ? `For try ${from}` : `For tries ${from} ${to === from + 1 ? 'and' : 'to'} ${to}`)

/** What goes along with the next message beside what it is about, before it is sent. */
export const goesAlong = (pieces: number | null, picked: boolean): string =>
  (pieces === null ? 'no design yet' : `design, ${pieces === 1 ? '1 piece' : `${pieces} pieces`}${picked ? ', 1 picked' : ''}`)

/** These ends mean that the provider's own thread cannot be gone on with. */
const threadless = ['thread gone', 'thread archived', 'thread moved on', 'other tool']
export const needsThread = (problem: string | null): boolean => problem !== null && threadless.includes(problem)

/** What is said aloud when an answer has ended, once. */
export function announced(h: Heard): string {
  const a = h.turns.at(-1)?.answers.at(-1)
  if (!a) return ''
  const text = a.text.length > 500 ? `${a.text.slice(0, 500)}. The rest is in the thread.` : a.text
  return a.state === 'done' ? `The answer: ${text || 'no words, only changes to the design.'}` : a.why
}

/** As long as the server takes a message. */
export const LONGEST = 8000
/**
 * Why a message would be refused for what is in it, or nothing. The server's own rule, held to before a
 * conversation is begun for it: line ends and tabs are text, other control characters and half a character are not.
 */
export function unfit(text: string): string {
  if (text.length > LONGEST) return `This is ${text.length} characters long, and a message takes ${LONGEST}. It was not sent.`
  const bad = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|\p{Cs}/u.exec(text)
  if (!bad) return ''
  const before = text.slice(0, bad.index).trimEnd().slice(-20)
  return `There is a character in it that is not text, ${before ? `after "${before}"` : 'at its start'}. Take it out and send it then. It was not sent.`
}

/** A name fit to be sent: one line, and no half of a character that a cut left. */
export const label = (s: string): string => s.trim().slice(0, 300).replace(/\p{Cc}+/gu, ' ').replace(/\p{Cs}/gu, '\ufffd') || 'Untitled'
