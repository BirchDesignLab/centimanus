// What the canvas says, in plain words. Pure, so that each state can be read in a test.
import { canDiscard, canKeep, canRedo, choices, hidden, HIGHEST, MOST_PIECES, offerOf, onItsWay, same, see, standing, yoursIn } from '../../../../atlas/src/canvas/index.ts'
import type { Box, Choice, Design, Field, Kind, Piece, Steps } from '../../../../atlas/src/canvas/index.ts'

export const kinds: Record<Kind, string> = { heading: 'Heading', text: 'Text', result: 'Result', evidence: 'Evidence', action: 'Control' }

const short = (s: string, most = 44) => {
  const all = [...s]
  return all.length > most ? all.slice(0, most - 1).join('').trimEnd() + '…' : s
}
/**
 * Text from outside, as it stands among the page's own words, on the screen, in an attribute or aloud: whatever marks
 * of direction are in it, they end with it. A mark in it that would end this one's hold is left out.
 */
export function alone(s: string): string {
  let open = 0, out = ''
  for (const c of s) {
    if (c === '\u2069' && open-- === 0) { open = 0; continue }
    if (c >= '\u2066' && c <= '\u2068') open++
    out += c
  }
  return '\u2068' + out + '\u2069'.repeat(open + 1)
}
/** What a piece is called: by what is written in it. */
export const nameOf = (p: Piece): string => alone(short(p.texts.text ?? p.texts.label ?? kinds[p.kind]))
export const placeOf = (b: Box): string => `column ${b.x + 1}, row ${b.y + 1}`
const many = (n: number, one: string, more = one + 's') => `${n} ${n === 1 ? one : more}`

/** What the newest answer did, in numbers. */
export function summary(d: Design): string {
  const now = see(d), there = new Set(now.map((p) => p.id)), offer = offerOf(d)
  const fresh = now.filter((p) => p.latest === 'new').length, changed = now.filter((p) => p.latest === 'changed').length
  const were = new Set(offer?.from.filter((p) => p.gone === undefined).map((p) => p.id))
  const gone = offer?.pieces.filter((p) => p.gone !== undefined && were.has(p.id) && !there.has(p.id)).length
  return [fresh && `${fresh} new`, changed && `${changed} changed`, gone && `${gone} taken away`].filter(Boolean).join(', ')
}

/**
 * The one line about the conversation. It never asks to be waited for without saying what for. `idle`: nobody answers
 * it any more.
 */
export function stateLine(d: Design, idle = false): string {
  if (!idle) return about(d, false)
  return ['arriving', 'waiting'].includes(standing(d).state) ? `${NOBODY} ${leftOf(d)}` : `${about(d, true)} ${NOBODY}`
}
export const NOBODY = 'Nobody answers here any more.'
/** What there is of an answer that will not go on. One that came with words alone is in the thread, and changed no design. */
function leftOf(d: Design): string {
  const brought = summary(d), { turn } = standing(d)
  if (brought) return `Still here: ${brought}.`
  const came = turn?.held.length || turn?.events.some((e) => e.type === 'propose' || e.type === 'say' && e.text.trim())
  return came ? 'The answer had changed nothing here.' : 'Nothing had arrived.'
}
function about(d: Design, idle: boolean): string {
  const s = standing(d), n = d.mine.kept.n, brought = summary(d), kept = n ? `Revision ${n} is kept.` : 'Nothing is kept yet.'
  const earlier = offerOf(d)?.before ? ' The one before it is not kept yet either.' : ''
  const left = leftOf(d)
  switch (s.state) {
    case 'none': return see(d).length ? kept : idle ? 'Nothing here yet. You can add a piece.' : 'Nothing here yet. Say what you need, or add a piece.'
    case 'arriving': return !s.turn?.events.length ? 'Asked. The answer has not begun.' : brought ? `The answer is arriving: ${brought} so far.` : 'The answer is arriving.'
    case 'waiting': return 'A part of the answer is missing. The parts after it are held until it comes.'
    case 'lost': return s.turn?.why ? `The answer broke off: ${alone(s.turn.why)} ${left}` : `Connection lost. ${left}`
    case 'failed': return `The answer broke off: ${s.turn?.why ? alone(s.turn.why) : 'no reason was given.'} ${left}`
    case 'cancelled': return `Cancelled. ${left}`
    case 'whole': return (brought ? `The answer is whole: ${brought}.` : canDiscard(d) && !earlier ? 'The answer is whole.' : 'The answer is whole. It changes nothing here.') + earlier
    case 'settled': return s.back ? `Put away. ${wayTo(s.back)} brings it back. ${kept}` : kept
    case 'aside': return s.back?.by === 'redo' ? `This answer was written for a revision you took back. ${wayTo(s.back)} brings both back.`
      : s.back ? `This answer was written for revision ${baseOf(d)}. ${wayTo(s.back)} brings it back.`
        : `This answer was written for a revision that is not here any more, and it is not used.${idle ? '' : ' You can ask again.'}`
    case 'stale': return `This answer was written for revision ${baseOf(d)}, and revision ${n} is kept. Nothing of it was used.`
    case 'replaced': return 'A newer question took the place of this one.'
  }
}
const wayTo = ({ by, steps }: { by: 'undo' | 'redo'; steps: number }): string =>
  by === 'undo' ? (steps === 1 ? 'Undo' : `Undo, ${steps} steps back,`) : steps === 1 ? 'Redo' : `Redo, ${steps} steps on,`
function baseOf(d: Design): number {
  const open = standing(d).turn?.events[0]
  return open?.type === 'open' ? open.base : 0
}

/** What else is worth a word: what came too late or could not be used, and why something is off. */
export function notes(d: Design): string[] {
  const s = standing(d), out: string[] = []
  if (d.next.length && !canRedo(d)) out.push(`Redo is off: with what arrived since, there would be more than ${MOST_PIECES} pieces.`)
  if (s.turn?.attempt === HIGHEST && s.turn.end !== null && s.turn.end !== 'whole') out.push('This was asked for as often as it can be. Ask a new question instead.')
  if (s.unbegun) out.push('A newer question was cancelled before its answer began.')
  if (s.stale) out.push('An answer for another revision came too late. Nothing of it was used.')
  if (s.late) out.push(`${many(s.late, 'late part')} changed nothing.`)
  if (s.faults.length) out.push(`${many(s.faults.length, 'part')} came twice, not the same. The first counts.`)
  for (const p of hidden(d)) out.push(`The answer has “${nameOf(p)}” in the place of a piece of yours. It is not shown, and Keep leaves it out.`)
  out.push(...s.refused)
  if (see(d).length > MOST_PIECES) out.push(`More than ${MOST_PIECES} pieces. Take some away to keep.`)
  return out
}

/** What a saved copy has no room for: `left`, what this page still has and a reload would not, and what an earlier save left out. */
export function cutNotes(d: Design, left: Steps): string[] {
  const steps = ({ undo, redo }: Steps) => [undo && many(undo, 'older undo step'), redo && many(redo, 'later redo step')].filter(Boolean).join(' and ')
  const goes = steps(left), went = steps(d.cut)
  return [went && `${went} did not fit when this was saved. The design itself is all here.`,
    goes && `${goes} will be gone after a reload: this is too large to save with all its steps. The design itself fits.`].filter((s) => s !== '')
}

const keepWords = { whole: 'Keep', arrived: 'Keep what arrived', mine: 'Keep my changes' } as const
export const keepLabel = (d: Design): string | null => {
  const can = canKeep(d)
  return can && keepWords[can]
}
/**
 * Why there is no keep now, or null where there is one. `short` stands in the button under its word, and goes on from
 * it; `why` is the whole of it.
 */
export function keepOff(d: Design, idle = false, held = false): { short: string; why: string } | null {
  if (held) return { short: 'once it is sent', why: 'A message is on its way.' }
  if (canKeep(d)) return null
  if (onItsWay(d)) return idle ? { short: 'no whole answer', why: 'The answer has not come to its end.' } : { short: 'after the answer', why: 'The answer is still to come.' }
  if (see(d).length > MOST_PIECES) return { short: 'too many pieces', why: `There are more than ${MOST_PIECES} pieces.` }
  return choices(d).length ? { short: 'choose first', why: 'There is nothing to keep but a choice to make.' } : { short: 'nothing new', why: 'There is nothing to keep.' }
}
/**
 * It puts away every answer since the last keep, and says so when that is more than the one that was just read. It
 * also says when something the person did goes with them.
 */
export const discardLabel = (d: Design): string => {
  const { answers } = standing(d)
  return (answers > 1 ? `Discard ${answers} answers` : 'Discard') + (yoursIn(d) ? ' with my changes' : '')
}

const fieldWords: Record<Field, string> = { box: 'another place', text: 'other words', label: 'another label', covers: 'another revision', leads: 'another way to lead' }
/** A choice, as it stands at its piece: what the answer wants, and what the ways out of it are called. */
export type Ask = { says: string; theirs: string; mine: string; look: string; take: string }
export function askOf(c: Choice): Ask {
  if (c.field === 'piece') {
    return c.mine === 'here'
      ? { says: 'The answer takes this away.', theirs: '', mine: 'Keep it', look: 'Look without it', take: 'Take it away' }
      : { says: 'The answer has this. It is left out.', theirs: '', mine: 'Leave it out', look: 'Look at it', take: 'Bring it back' }
  }
  if (c.field === 'box') {
    const a = c.mine as Box, b = c.theirs as Box, size = a.w !== b.w || a.h !== b.h, spot = a.x !== b.x || a.y !== b.y
    return {
      says: `The answer wants this ${spot ? 'somewhere else' : 'in another size'}.`, theirs: [spot && placeOf(b), size && `${b.w} by ${b.h}`].filter(Boolean).join(', '),
      mine: 'Leave it here', look: 'Look at theirs', take: 'Take theirs',
    }
  }
  return {
    says: `The answer has ${fieldWords[c.field]}.`, theirs: c.theirs === null ? 'nothing' : short(c.theirs as string, 90),
    mine: 'Keep mine', look: 'Look at theirs', take: 'Take theirs',
  }
}

/** What stands at a piece, apart from its look: a sign and a word each, so that no colour has to say it. */
export type Mark = { name: 'choice' | 'new' | 'changed' | 'pinned' | 'yours'; word: string }
type Marked = { latest: 'new' | 'changed' | null; pinned: boolean; set: Field[]; byHand: boolean; choices: Choice[] }
export function marksOf(p: Marked): Mark[] {
  const out: Mark[] = []
  if (p.choices.length) out.push({ name: 'choice', word: p.choices.length > 1 ? `Choose · ${p.choices.length}` : 'Choose' })
  if (p.latest === 'new') out.push({ name: 'new', word: 'New' })
  if (p.latest === 'changed') out.push({ name: 'changed', word: 'Changed' })
  if (p.pinned) out.push({ name: 'pinned', word: 'Pinned' })
  if (p.set.length || p.byHand) out.push({ name: 'yours', word: 'Yours' })
  return out
}

/** How a piece is read out: what it is, what it says, where it is, and what stands at it. */
export const spoken = (p: Piece & Marked): string =>
  [`${kinds[p.kind]}: ${[p.texts.label, p.texts.text].filter((t) => !!t).map((t) => alone(t!)).join('. ')}`, p.texts.covers && `covers ${alone(p.texts.covers)}`,
    `${placeOf(p.box)}, ${p.box.w} by ${p.box.h}`, ...marksOf(p).map((m) => m.word.toLowerCase())].filter(Boolean).join(', ')

/** What to say aloud when the design has gone from one to the other, once for all of it. Empty when it is nothing to say. */
export function news(was: Design, now: Design, idle = false): string {
  const from = standing(was).state, to = standing(now).state, out: string[] = []
  const before = new Set(see(was).map((p) => p.id)), added = see(now).filter((p) => p.fresh && !before.has(p.id)).length
  if (added) out.push(`${many(added, 'piece')} arrived.`)
  const asks = choices(now).length
  if (asks > choices(was).length) out.push(`${many(asks, 'choice')} to make.`)
  if ((from !== to && !(from === 'waiting' && to === 'arriving')) || standing(was).turn?.why !== standing(now).turn?.why) out.push(stateLine(now, idle))
  else if (!same(notes(was), notes(now))) out.push(...notes(now).slice(-1))
  return out.join(' ')
}
