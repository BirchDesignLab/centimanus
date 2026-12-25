// What a program says of its answer, as events: text that comes in pieces, and proposals, in the order they
// came. The same for every program that is spoken to here.

import { LONGEST } from '../../atlas/src/canvas/events.ts'
import type { Tell } from './provider.ts'

export type Fields = Record<string, unknown>
export const record = (v: unknown): Fields => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Fields) : {})
export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

// Text as the contract takes it: no control characters but line ends and tabs, and no half of a character.
const clean = (s: string): string => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').toWellFormed()

export type Voice = {
  /** A piece of the text called `item`. Pieces that come close together are one event. */
  say(item: string, piece: string): void
  /** The finished text of `item`, which is the one that counts: what the pieces left out is added. */
  whole(item: string, text: string): void
  /** A call of our tool, told after all that was said before it, and what the model is answered. */
  propose(args: unknown): { ok: boolean; text: string }
  /** Tells what is waiting. */
  flush(): void
  /** The number of the last event. */
  last(): number
  /** Nothing more is told by itself. */
  end(): void
}

/** `shut` says whether the answer takes nothing more: it is over, or the person stopped it. */
export function speak(tell: Tell, o: { gather: number; shut(): boolean }): Voice {
  let seq = 0
  let gather: NodeJS.Timeout | null = null
  let pending = ''
  let speaking: string | null = null
  const spoken = new Map<string, string>()

  const flush = (): void => {
    if (gather) clearTimeout(gather)
    gather = null
    const text = pending.toWellFormed()
    pending = ''
    if (o.shut()) return
    for (let at = 0; at < text.length;) {
      let to = Math.min(text.length, at + LONGEST.say)
      // Not between the two halves of a character.
      if (to < text.length && /[\ud800-\udbff]/.test(text[to - 1]!)) to--
      if (tell.event(seq + 1, { type: 'say', text: text.slice(at, to) }).ok) seq++
      at = to
    }
  }
  const add = (item: string, text: string): void => {
    if (!text) return
    if (speaking !== null && speaking !== item) pending += '\n\n'
    speaking = item
    spoken.set(item, (spoken.get(item) ?? '') + text)
    pending += text
    gather ??= setTimeout(flush, o.gather)
  }

  return {
    say: (item, piece) => add(item, clean(piece)),
    whole(item, text) {
      const all = clean(text)
      const had = spoken.get(item) ?? ''
      if (all.startsWith(had)) add(item, all.slice(had.length))
      else tell.note('text differs', 'The finished text is not quite the text that came piece by piece.')
    },
    propose(args) {
      flush()
      if (o.shut()) return { ok: false, text: 'The person stopped this answer.' }
      const a = record(args)
      const heard = a.v !== 1 || Object.keys(a).some((k) => k !== 'v' && k !== 'operations')
        ? { ok: false as const, why: 'the arguments are { "v": 1, "operations": [...] }' }
        : tell.event(seq + 1, { type: 'propose', ops: a.operations })
      if (!heard.ok) return { ok: false, text: `Refused, and nothing of it was taken: ${heard.why}.` }
      seq++
      return { ok: true, text: 'Taken as a proposal. Nothing is applied until the person accepts it.' }
    },
    flush,
    last: () => seq,
    end() {
      if (gather) clearTimeout(gather)
      gather = null
    },
  }
}
