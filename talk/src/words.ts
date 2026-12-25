// What the page is told when an answer does not come, and what is taken out of a provider's own text
// before anybody sees it or it is written down.

import type { Problem } from './lines.ts'

/** How one who answers is called in a sentence. A script is a thing, and has a "the". */
export function called(who: { name: string; kind: 'script' | 'model' }, first = false): string {
  return who.kind === 'script' ? `${first ? 'The' : 'the'} ${who.name[0]!.toLowerCase()}${who.name.slice(1)}` : who.name
}
/** What our own side says of an answer, whoever gave it. `who` begins a sentence. */
export const gaveUp = (who: string): string => `${who} gave up on this answer.`
export const interrupted = (who: string): string => `${who} stopped this answer, and nobody here asked it to.`
/** What is said of one that is set and has no second yes. */
export const notThrough = (who: string): string => `${who} is set but not let through: nothing is sent to it.`

/** What is said where a message would go to another place than the person saw, or than it was written for. */
export const hasMoved = (who: string): string => `Where messages to ${who} go has changed since this page showed it. Nothing was sent.`
export const movedSince = (who: string): string => `Where messages to ${who} go has changed since this message was written, or was not kept with it. Send it as a new message. Nothing was sent.`
/** The question that a person is asked of a thread of before. It claims nothing of any account. */
export const accountUnknown = (who: string): string => `The inbox cannot tell whether the account that ${who} is signed in to now is the one this thread was made with. Go on with the thread all the same, or start a new one, which will not know what was said. Nothing was sent.`
/** Said only where something that is known of both sign-ins is not the same. */
export const otherAccount = (who: string): string => `The sign-in of ${who} is another one than this thread was made with, so it is not gone on with. Sign in as before, or start a new thread. Nothing was sent.`
/** What is said where a message that is there already is asked for in the name of another. */
export const wentTo = (who: string): string => `This message went to ${who}, and to nobody else. For another it is a new message.`
/** What a page is told that is older than the scopes. */
export const oldPage = (who: string): string => `This page does not say where a message to ${who} is to go. Load the page again. Nothing was sent.`

/** What is said of each problem, by the name of who answers. */
const wordsOf = (name: string): Record<Problem, string> => ({
  'not signed in': `${name} is not signed in. Sign in with ${name} itself, then try again.`,
  'no room': `${name} has no room left for now.`,
  'other version': `This ${name} is not the version this was written for.`,
  'not found': `${name} was not found on this machine.`,
  closed: notThrough(name),
  'child died': `${name} stopped running before the answer was over.`,
  'no answer': `${name} did not answer in time.`,
  'turn failed': gaveUp(name),
  interrupted: interrupted(name),
  'thread gone': `The ${name} thread of this conversation is gone. What was said is still here. A new thread will not know it.`,
  'thread archived': `The ${name} thread of this conversation is archived. Take it out of the archive in ${name}, or start a new thread.`,
  'thread busy': `The ${name} thread of this conversation is open in another program.`,
  'thread moved on': `The ${name} thread is not as this conversation left it, so it is not gone on with.`,
  'other tool': `The ${name} thread was made for another version of the design tool. A new thread is needed.`,
  'limits not taken': `${name} did not take the limits it was given, so nothing was sent.`,
  'past its limits': `${name} reached for something it was not given. The answer was stopped.`,
  'part missing': 'Part of the answer never came.',
  'too long': 'This conversation is as long as it may be. Start another.',
  restarted: 'The inbox stopped while this answer was under way.',
  'shut down': 'The inbox was closed while this answer was under way.',
  'account not known': `This time ${name} did not say enough of its sign-in to tell whether the account is still the same, so the thread was left as it is, and nothing was sent. If you try again, you are asked whether to go on with it.`,
  'place changed': `While this message was made ready, the folder with the sign-in of ${name} came to be another one, so nothing was sent. Send it as a new message.`,
  script: 'The offline script was told to stop here.',
})
/** Codex's. Those that name nobody are everybody's. */
export const WORDS = wordsOf('Codex')
export const CLAUDE_WORDS: Record<Problem, string> = {
  ...wordsOf('Claude'),
  // A sign-in elsewhere on this machine is not one here.
  'not signed in': 'Claude is not signed in for these conversations. They have a sign-in of their own, in the folder talk/claude of the inbox\'s data.',
  'not found': 'Claude Code was not found on this machine.',
  'other version': 'This Claude Code is not a version this was tested with.',
}
/** A call that was refused, and will be until something is bought. */
export const CLAUDE_CREDITS = 'Claude takes no more on this account until usage credits are bought for it, so it did not answer. Waiting does not help.'
/** Two ways in which a thread of Claude's ends for good. */
export const CLAUDE_FULL = 'The Claude thread is full, so Claude did not answer. What was said is still here. A new thread goes on from here, and will not know it.'
export const CLAUDE_SHORTENED = 'Claude Code began to shorten this thread by itself, so it was ended: Claude would not have seen all that was said in it. A new thread is needed, and will not know it.'

/** When a window resets, as a sentence after the words for why there is no room. Nothing for a time that has passed or is none. */
export const roomAgain = (until: number, now: number): string =>
  until > now && until < 8e15 ? ` There is room again ${new Date(until).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.` : ''

/**
 * A provider's own text, fit to be shown and kept: one line, short, and with no address, no secret and
 * no place on this machine in it. It takes out too much rather than too little.
 */
export function scrub(v: unknown): string {
  if (typeof v !== 'string') return ''
  return v
    .slice(0, 4000)
    .toWellFormed()
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
    .replace(/[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+/g, '(an address)')
    // The page where a person sees what they have used is kept, less what follows a question mark. No other address is.
    .replace(/(\bhttps:\/\/chatgpt\.com\/settings\/usage)[?#]\S*/g, '$1')
    // A path may have a space in it: what follows the space is of it while another separator comes.
    // One that ends in the name of a person's folder is marked: the rest of that name may follow it.
    .replace(/(?:(?!(?<=\bhttp)s:\/\/chatgpt\.com\/settings\/usage(?![\w\/%~-]))[A-Za-z]:[\\/]|\\\\|~[\\/])[^\s"'<>|]*(?: [^\s\\/"'<>|]+[\\/][^\s"'<>|]*)*|(?<![\w/:])\/(?:[^\s"'<>/]+\/)+[^\s"'<>]*/g, (p) => (/[\\/]Users[\\/]+[^\\/]*[^\\/:,;.)]$/i.test(p) ? '(a path)\0' : '(a path)'))
    .replace(/\0[^"'<>|:,;()\0]*/g, (rest) => (rest.endsWith(' ') ? ' ' : ''))
    .replace(/(?<![A-Za-z])(bearer[\s:=]+)\S{16,}/gi, '$1(hidden)')
    .replace(/(?<![A-Za-z])(bearer|token|key|secret|password|authorization)\b(\s*[:=]?\s*)(?=\S*\d)\S{6,}/gi, '$1$2(hidden)')
    .replace(/\b(?:sk|pk|sess|eyJ|gh[a-z])[-_A-Za-z0-9.]{8,}/g, '(hidden)')
    .replace(/(?=[\w.+/=-]*\d)[\w.+/=-]{24,}/g, '(hidden)')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
    .toWellFormed()
}

/** The words of a problem, and what the provider said of it, if anything is left to say. */
export function saying(problem: Problem, detail?: unknown, words = WORDS): string {
  const said = scrub(detail)
  return said ? `${words[problem]} It said: ${said}` : words[problem]
}
