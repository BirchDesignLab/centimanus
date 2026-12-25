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

export const WORDS: Record<Problem, string> = {
  'not signed in': 'Codex is not signed in. Sign in with Codex itself, then try again.',
  'no room': 'Codex has no room left for now.',
  'other version': 'This Codex is not the version this was written for.',
  'not found': 'Codex was not found on this machine.',
  closed: notThrough('Codex'),
  'child died': 'Codex stopped running before the answer was over.',
  'no answer': 'Codex did not answer in time.',
  'turn failed': gaveUp('Codex'),
  interrupted: interrupted('Codex'),
  'thread gone': 'The Codex thread of this conversation is gone. What was said is still here. A new thread will not know it.',
  'thread archived': 'The Codex thread of this conversation is archived. Take it out of the archive in Codex, or start a new thread.',
  'thread busy': 'The Codex thread of this conversation is open in another program.',
  'thread moved on': 'The Codex thread is not as this conversation left it, so it is not gone on with.',
  'other tool': 'The Codex thread was made for another version of the design tool. A new thread is needed.',
  'limits not taken': 'Codex did not take the limits it was given, so nothing was sent.',
  'past its limits': 'Codex reached for something it was not given. The answer was stopped.',
  'part missing': 'Part of the answer never came.',
  'too long': 'This conversation is as long as it may be. Start another.',
  restarted: 'The inbox stopped while this answer was under way.',
  'shut down': 'The inbox was closed while this answer was under way.',
  script: 'The offline script was told to stop here.',
}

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
export function saying(problem: Problem, detail?: unknown): string {
  const said = scrub(detail)
  return said ? `${WORDS[problem]} It said: ${said}` : WORDS[problem]
}
