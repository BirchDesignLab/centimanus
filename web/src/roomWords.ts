import type { RoomReport, RoomSource, VendorRoom } from '../../server/src/types.ts'
import { stamp } from './time.ts'

export type Vendor = 'claude' | 'codex'
export type Key = 'five-hour' | 'weekly' | 'reserve' | 'weekly-reserve'

export const VENDORS: readonly Vendor[] = ['claude', 'codex']

// The four settings of a vendor, in the order the page shows them, with the words for each.
export const SETTINGS: ReadonlyArray<{ key: Key; label: string; help: string; low: number }> = [
  { key: 'five-hour', label: 'Five-hour limit', help: 'No call starts while the five-hour window is above this many percent.', low: 1 },
  { key: 'weekly', label: 'Weekly limit', help: 'No call starts while the weekly window is above this many percent.', low: 1 },
  { key: 'reserve', label: 'Five-hour reserve', help: 'The points of the five-hour window one call is allowed.', low: 0 },
  { key: 'weekly-reserve', label: 'Weekly reserve', help: 'The points of the weekly window one call is allowed.', low: 0 },
]

// The figure and where it came from, for a setting of a vendor.
export function figureOf(v: VendorRoom, key: Key): { value: number; source: RoomSource } {
  return key === 'five-hour' ? v.limits.fiveHour : key === 'weekly' ? v.limits.weekly : key === 'reserve' ? v.reserves.fiveHour : v.reserves.weekly
}

export const SOURCES: Record<RoomSource, string> = {
  default: 'the default',
  'limits.json': 'set here',
  'seat map': "a run's seat map",
}

// Whether a typed value is one the page may send: a whole number, within the setting's range. The
// server and the engine decide again; this only keeps an obvious slip from being sent.
export function typed(text: string, low: number): number | null {
  if (!/^\d{1,3}$/.test(text.trim())) return null
  const n = Number(text.trim())
  return n >= low && n <= 100 ? n : null
}

export function windowText(used: number | null, resetsAt: number | null, now: number): string {
  if (used === null) return 'not known'
  return `${used} percent${resetsAt !== null && resetsAt > now ? `, resets ${stamp(resetsAt, now)}` : ''}`
}

export function figuresAge(v: VendorRoom): string | null {
  if (v.ageMinutes === null) return null
  if (v.ageMinutes < 1) return 'figures from just now'
  if (v.ageMinutes < 90) return `figures ${v.ageMinutes} min old`
  return `figures ${Math.round(v.ageMinutes / 60)} hours old`
}

// One vendor in a word or two, as the closed heading says it.
export function vendorWord(v: VendorRoom): string {
  const state = v.signIn.state
  if (state === 'signed in') return v.mayStart.ok ? 'ready' : 'held'
  if (state === 'signed out') return 'signed out'
  if (state === 'signed out with user token') return 'sign-in needed'
  return 'sign-in not known'
}

export const summary = (room: RoomReport): string => VENDORS.map((k) => `${room.vendors[k].name}: ${vendorWord(room.vendors[k])}`).join(' · ')

// How many of the two vendors have a sign-in the developer must act on.
export const needs = (room: RoomReport): number => VENDORS.filter((k) => room.vendors[k].signIn.step !== null).length
