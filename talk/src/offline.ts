// Somebody to talk to who is nobody: a script. The same words always get the same answer, it asks no
// model, reads no file and opens no connection, and it says so. It is there to try a page against.
//
// It knows two requests, one after the other. Anything else gets an honest answer and no proposal.
//
// It can be directed, for a test or to look at a page: held before any event and let go, and told to
// fail, to break off, to say an event twice, to say one late, or to be deaf to a stop. A fault counts
// for one answer, the next one, or the one that is held, so a retry after it goes well.

import type { Box, Op } from '../../atlas/src/canvas/events.ts'
import type { Ask, Provider, Run, Said, Taken, Tell } from './provider.ts'
import { designIn } from './shared.ts'
import { WORDS } from './words.ts'

export const PACE_MS = 400
const FAULTS = ['fail', 'break off', 'repeat', 'late', 'deaf'] as const
type Fault = (typeof FAULTS)[number]

const say = (text: string): Said => ({ type: 'say', text })
const propose = (...ops: Op[]): Said => ({ type: 'propose', ops })

const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h })
// The commit a key names, short, as a person reads it. Where it names none, one is made up, as all else is.
const revisionIn = (key: string): string | null => /@([0-9a-f]{7})[0-9a-f]{33,57}(?:\/|$)/.exec(key)?.[1] ?? null
const OLDER = '4f1c9a7', NEWER = 'b82e03d'

/** Back at the last result. It moves and rewrites things of its own late, on purpose: a person who took hold of them meanwhile keeps what they did, and is asked. */
function wayBack(ask: Ask): Said[] {
  const named = revisionIn(ask.subject), covers = named ?? OLDER, ref = named ? { ref: ask.subject } : {}
  return [
    say('This is a script, not a model, and the results in it are made up. You left while reading one result, so I open on that'),
    propose({ op: 'put', id: 'title', kind: 'heading', box: box(1, 1, 14, 3), texts: { text: 'Welcome back' } }),
    propose({ op: 'put', id: 'way-back', kind: 'action', box: box(16, 1, 7, 2), texts: { text: 'Whole project', leads: 'whole project' } }),
    say(', with the revision it covers on its face.'),
    propose({ op: 'put', id: 'last', kind: 'result', box: box(1, 6, 14, 5), ...ref, texts: { label: 'The last result you read', text: 'Writer 2 finished all 50 writes', covers } }),
    propose({ op: 'put', id: 'last-evidence', kind: 'evidence', box: box(16, 6, 7, 5), ...ref, texts: { label: 'Its evidence', text: '300 of 300 writes landed, 45 ms each.', covers } }),
    say(' The way back reads better below what you were reading, so I am moving it there'),
    propose(
      { op: 'put', id: 'way-back', kind: 'action', box: box(1, 13, 9, 2), texts: { text: 'Back to the whole project', leads: 'whole project' } },
      { op: 'set', id: 'title', texts: { text: 'You left off here' } },
    ),
    propose({ op: 'put', id: 'lead', kind: 'text', box: box(1, 4, 14, 2), texts: { text: 'This is the result as you left it, on the revision you read.' } }),
    propose({ op: 'put', id: 'go-on', kind: 'action', box: box(16, 13, 7, 2), texts: { text: 'Go on from here', leads: 'saved place' } }),
    say(', and naming the page for the place, not the greeting.'),
  ]
}

/** A newer result beside the first, by the names the first answer gave its pieces. The way back is asked to stay where the design that came along has it. */
function beside(ask: Ask): Said[] {
  const put: Box | undefined = designIn(ask.shared)?.pieces.find((p) => p.id === 'way-back')?.box
  return [
    say('This is still the script. The way back stays where you put it. A newer run covers a later revision'),
    ...(put ? [propose({ op: 'set', id: 'way-back', box: put })] : []),
    propose({ op: 'set', id: 'last', box: box(1, 6, 11, 4), texts: { label: 'The result you read' } }),
    propose({ op: 'set', id: 'last-evidence', box: box(1, 10, 11, 3) }),
    propose({ op: 'put', id: 'newer', kind: 'result', box: box(12, 6, 11, 4), texts: { label: 'The newer result', text: 'Writer 2 finished 47 of 50 writes', covers: NEWER } }),
    say(', so I am putting it beside yours and not over it.'),
    propose({ op: 'put', id: 'newer-evidence', kind: 'evidence', box: box(12, 10, 11, 3), texts: { label: 'Its evidence', text: '297 of 300 writes landed, 45 ms each.', covers: NEWER } }),
    propose({ op: 'set', id: 'lead', texts: { text: 'A newer run is beside the result you read. Each names the revision it covers.' } }),
    say(' Each one names the revision it covers, and its evidence is under it.'),
  ]
}

const unknown = (): Said[] => [
  say('This is a script, not a model, and it does not know this request. '),
  say('It proposes nothing. It knows two: a way back to the last result you looked at, and after that a newer result beside the first.'),
]

const asksWayBack = (text: string): boolean => /\blast\b[^.]*\b(result|thing|one)\b/i.test(text) && /\b(whole|entire|overview|back)\b/i.test(text)
const asksBeside = (text: string): boolean => /\b(new|newer|newest|latest)\b[^.]*\bresult\b/i.test(text) && /\b(beside|next to|alongside|side by side)\b/i.test(text)

/** What the script says to this, whole. The second request is only known after the first was answered. */
export function scriptOf(ask: Ask): Said[] {
  if (asksBeside(ask.text)) return ask.before.some(asksWayBack) ? beside(ask) : unknown()
  return asksWayBack(ask.text) ? wayBack(ask) : unknown()
}

type Plan = { hold: number | null; fault: Fault | null; at: number }

export function createOffline(o: { pace?: number } = {}): Provider {
  let pace = o.pace ?? PACE_MS
  let plan: Plan = { hold: null, fault: null, at: 1 }
  // The answer that is held, if any.
  let held: ((next: Plan | null) => void) | null = null
  const stops = new Set<() => void>()

  function send(ask: Ask, tell: Tell): Run {
    const script = scriptOf(ask)
    let mine = plan
    plan = { hold: null, fault: null, at: 1 }
    let over = false
    let timer: NodeJS.Timeout | null = null
    let release: typeof held = null

    const stop = (): void => {
      over = true
      if (timer) clearTimeout(timer)
      if (held === release) held = null
      stops.delete(stop)
    }
    // A hold is there as soon as the event before it is told, so whoever saw that one can let it go.
    const next = (seq: number): void => {
      if (mine.hold !== seq) {
        timer = setTimeout(() => step(seq), pace)
        return
      }
      held = release = (then) => {
        held = null
        mine = then ? { ...then, hold: then.hold !== null && then.hold > seq ? then.hold : null } : { ...mine, hold: null }
        step(seq)
      }
    }
    const step = (seq: number): void => {
      if (over) return
      const said = script[seq - 1]
      if (mine.fault === 'fail' && seq === mine.at) {
        stop()
        return tell.ended({ how: 'failed', problem: 'script', words: WORDS.script })
      }
      if (mine.fault === 'break off' && seq === mine.at) {
        stop()
        return tell.ended({ how: 'broken off', problem: 'script', words: WORDS.script })
      }
      if (!said) {
        stop()
        tell.ended({ how: 'done', last: script.length })
        if (mine.fault === 'late') tell.event(script.length + 1, say('This came after the end.'))
        return
      }
      tell.event(seq, said)
      if (mine.fault === 'repeat' && seq === mine.at) tell.event(seq, said)
      next(seq + 1)
    }
    stops.add(stop)
    next(1)
    return {
      cancel() {
        if (over || mine.fault === 'deaf') return
        stop()
        // Said after the stop and before its end, as something already on its way would be.
        if (mine.fault === 'late') tell.event(script.length + 1, say('This came after the stop.'))
        tell.ended({ how: 'cancelled' })
      },
      abandon: stop,
    }
  }

  function direct(asked: Record<string, unknown>): Taken {
    const { hold, pace: ms, fault, at, go, ...more } = asked
    const number = (v: unknown, least: number, most: number): v is number => Number.isSafeInteger(v) && (v as number) >= least && (v as number) <= most
    if (Object.keys(more).length) return { ok: false, why: 'The script takes hold, pace, fault, at and go.' }
    if (hold !== undefined && !number(hold, 1, 1000)) return { ok: false, why: '"hold" is the number of an event, from 1.' }
    if (ms !== undefined && !number(ms, 0, 60_000)) return { ok: false, why: '"pace" is 0 to 60000 milliseconds.' }
    if (fault !== undefined && !(FAULTS as readonly unknown[]).includes(fault)) return { ok: false, why: `"fault" is one of: ${FAULTS.join(', ')}.` }
    if (at !== undefined && !number(at, 1, 1000)) return { ok: false, why: '"at" is the number of an event, from 1.' }
    if (go !== undefined && go !== true) return { ok: false, why: '"go" is true.' }
    if (go && !held) return { ok: false, why: 'No answer is held.' }
    if (ms !== undefined) pace = ms as number
    const asks = hold !== undefined || fault !== undefined
    const then: Plan = { hold: (hold as number | undefined) ?? null, fault: (fault as Fault | undefined) ?? null, at: (at as number | undefined) ?? 1 }
    if (go) held?.(asks ? then : null)
    else if (asks) plan = then
    return { ok: true }
  }

  return {
    id: 'offline', name: 'Offline script', kind: 'script', at: 'this machine', model: null,
    goes: 'Exactly this goes to the offline script on this machine when you press Send. The inbox keeps it, and nobody else gets it.',
    can: { propose: true, stop: true, resume: true },
    ready: () => ({ ready: true }),
    send,
    direct,
    async close() {
      for (const stop of [...stops]) stop()
    },
  }
}
