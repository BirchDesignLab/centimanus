// The canvas, for a page: the contract, the order of a conversation, the design and its text.

export { COLUMNS, HIGHEST, KINDS, LEADS, LONGEST, readEvent, ROWS } from './events.ts'
export type { Box, CanvasEvent, Heard as Read, Kind, Op, Texts } from './events.ts'
export {
  add, ask, begin, brief, BY_HAND, canDiscard, canKeep, canRedo, canUndo, choices, choose, clean, discard, fieldsOf, fit, grab, hear, hidden, hold, keep, letGo, MOST_PIECES,
  MOST_STEPS, offerOf, onItsWay, pin, redo, remove, retry, see, set, standing, told, undo, valueOf, withValue, yoursIn,
} from './design.ts'
export type { Brief, Choice, Design, Field, Heard, Piece, Seen, Standing, Steps, Value } from './design.ts'
export { leftOut, load, LONGEST_SAVE, save } from './saved.ts'
export type { Loaded } from './saved.ts'
export { same } from './same.ts'
export { find, isLive, LIMITS, reply, stateOf } from './turns.ts'
export type { News, Taken, Turn, Turns, TurnState } from './turns.ts'
