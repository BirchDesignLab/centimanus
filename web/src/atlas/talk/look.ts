// What a look says of a first message, and what is said beside the text that would be shared, in words. Pure.
// The look itself is the conversations' own (`talk/src/look.ts`): its items and their words come from there,
// and nothing is decided here.
import type { ProviderName } from './lines.ts'

const names = {
  'who answers': 'somebody who answers', 'second yes': 'your second yes', program: 'the program', version: 'its version',
  'sign-in': 'the sign-in', windows: 'the figures of both windows', 'one more call': 'room for one more call',
}
/** How an item stands, in a word. */
export const STANDS = { ready: 'There', missing: 'Missing', 'not known': 'Not known' }
export type Item = { what: keyof typeof names; is: keyof typeof STANDS; words: string; fix: string | null }
export type Look = { provider: ProviderName | 'none'; ready: boolean; items: Item[]; unseen: string[] }

export const nameOfItem = (what: Item['what']): string => names[what]

const text = (v: unknown): v is string => typeof v === 'string'
const isItem = (v: unknown): v is Item => {
  const i = (v ?? {}) as Item
  return text(i.what) && Object.hasOwn(names, i.what) && text(i.is) && Object.hasOwn(STANDS, i.is) && text(i.words) && (i.fix === null || text(i.fix))
}
/** The server's answer as a look, or null when it is not one. */
export function readLook(v: Record<string, unknown>): Look | null {
  const { provider, ready, items, unseen } = v
  if (provider !== 'offline' && provider !== 'codex' && provider !== 'none') return null
  if (!Array.isArray(items) || !items.length || !items.every(isItem) || !Array.isArray(unseen) || !unseen.every(text)) return null
  return { provider, ready: ready === true && items.every((i) => i.is === 'ready'), items: items.map(({ what, is, words, fix }) => ({ what, is, words, fix })), unseen }
}

/** What it comes to, in a sentence: what is missing first. Where there is one thing to say, that. */
export function lookSays(l: Look): string {
  if (l.items.length === 1) return l.items[0]!.words
  if (l.ready) return 'All that a first message needs is there now. The engine is asked once more as you send, and may say no by then.'
  const those = (is: Item['is']): string => l.items.filter((i) => i.is === is).map((i) => names[i.what]).join(', ')
  const missing = those('missing'), unknown = those('not known')
  return [missing ? `A first message cannot go yet. Missing: ${missing}.` : 'Whether a first message can go is not known.', ...(unknown ? [`Not known: ${unknown}.`] : [])].join(' ')
}

/** Who gets the text, and where it stays. */
export const goesTo = (to: ProviderName): string => (to === 'codex'
  ? 'Exactly this goes to Codex, at OpenAI, when you press Send. With it go our fixed instructions and the description of our one tool. Codex adds its own instructions, the descriptions of its own tools, your AGENTS.md if there is one in its home folder, and a number that stands for this installation of it. Codex keeps the thread in its own history as well, and the inbox keeps this text.'
  : 'Exactly this goes to the offline script on this machine when you press Send. The inbox keeps it, and nobody else gets it.')
