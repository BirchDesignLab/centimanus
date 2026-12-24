// Events for the canvas tests, and a seeded stream of numbers.
import assert from 'node:assert/strict'
import { readEvent } from '../src/canvas/events.ts'
import type { CanvasEvent, Op } from '../src/canvas/events.ts'

export const PROJECT = 'trial', TALK = 'talk'
type Head = { project?: string; conversation?: string; turn?: string; attempt?: number }

/** An event as it comes from outside: written, read back and checked by the contract. */
export function event(seq: number, body: Record<string, unknown>, head: Head = {}): CanvasEvent {
  const heard = readEvent(JSON.parse(JSON.stringify({ v: 1, project: PROJECT, conversation: TALK, turn: 't1', attempt: 0, seq, ...head, ...body })))
  assert.ok(heard.ok, heard.ok ? '' : heard.why)
  return heard.event
}
export const open = (base = 0, head: Head = {}) => event(0, { type: 'open', subject: 'p/trial', base }, head)
export const say = (seq: number, text: string, head: Head = {}) => event(seq, { type: 'say', text }, head)
export const propose = (seq: number, ops: Op[], head: Head = {}) => event(seq, { type: 'propose', ops }, head)
export const done = (seq: number, head: Head = {}) => event(seq, { type: 'done' }, head)
export const failed = (seq: number, why = 'It gave up', head: Head = {}) => event(seq, { type: 'failed', why }, head)
export const cancelled = (seq: number, head: Head = {}) => event(seq, { type: 'cancelled' }, head)

/** Numbers from 0 up to 1, the same ones for the same seed (mulberry32). */
export function numbers(seed: number): () => number {
  let a = seed
  return () => {
    a = a + 0x6d2b79f5 | 0
    let t = Math.imul(a ^ a >>> 15, 1 | a)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}
export function shuffle<T>(list: readonly T[], next: () => number): T[] {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1)), a = out[i] as T
    out[i] = out[j] as T
    out[j] = a
  }
  return out
}
