// What the choice of who answers says, in plain words. Pure. Every name in it comes from the server's list.
import { alone } from '../canvas/words.ts'
import type { Crossing, Provider } from './providers.ts'

const many = (n: number, one: string) => `${n} ${n === 1 ? one : one + 's'}`
/** One that answered once and is not in the list any more is known by its id. */
export const nameIn = (all: readonly Provider[], id: string): string => alone(all.find((p) => p.id === id)?.name ?? id)

/** Under the row: what is so of the one who gets the next message, what stands in the way first. */
export function chosenSays(all: readonly Provider[], to: string | null, now: { answering: string | null; unseen: number }): string {
  if (!all.length) return 'Nobody answers here.'
  if (to === null) return 'Choose who answers.'
  const p = all.find((p) => p.id === to), name = nameIn(all, to), out: string[] = []
  if (!p) return `${name} is not here any more. Choose who answers.`
  // Nothing can go to it, so nothing else about the next message is so.
  if (!p.ready) return `${name} cannot answer yet.${p.why ? ' ' + alone(p.why) : ''}`
  if (now.answering !== null && now.answering !== to) out.push(`${nameIn(all, now.answering)} finishes its answer. The next message goes to ${name}.`)
  if (now.unseen) out.push(`${name} has not seen ${many(now.unseen, 'message')} here. You see what goes along before you send.`)
  if (!p.can.propose) out.push(`${name} answers in words only and does not change the design.`)
  if (!out.length) out.push(p.kind === 'script' ? `${name} calls no model.` : p.model ? `${name} answers, with ${alone(p.model)}.` : `${name} answers.`)
  return out.join(' ')
}

/** Of a thread that was kept: whose it is by now is not known, and the person says whether to go on in it. */
export const doubts = (name: string): string => `${name} would go on in an earlier thread. Whether that is of the account signed in now cannot be checked. If you changed the account since, a new one is safer.`

/** What is said before a message crosses to one that has not seen all of it. */
export function crossingSays(p: Provider, { shown, ticks }: Crossing): { head: string; thread: string; along: string } {
  const name = alone(p.name)
  if (!shown) return { head: `What ${name} would get`, thread: '', along: '' }
  const n = shown.unseen.length
  return {
    head: n ? `${name} has not seen ${many(n, 'message')}` : shown.doubt ? `Go on in ${name}'s earlier thread?` : `${name} has seen all of this`,
    thread: shown.doubt ? doubts(name) : shown.thread === 'new' ? 'It begins a thread of its own and knows nothing of what was said here.' : 'It goes on in its own earlier thread and knows only what is in that.',
    along: !n ? '' : !ticks.length ? 'None of it goes along unless you tick it.' : ticks.length === n ? 'All of it goes along.' : `${ticks.length} of ${n} ${ticks.length === 1 ? 'goes' : 'go'} along.`,
  }
}
