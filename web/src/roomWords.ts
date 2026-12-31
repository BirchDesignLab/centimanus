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

// `none`: the account has no such window, so there is no figure to know.
export function windowText(used: number | null, resetsAt: number | null, now: number, none = false): string {
  if (used === null) return none ? 'no five-hour window' : 'not known'
  return `${used} percent${resetsAt !== null && resetsAt > now ? `, resets ${stamp(resetsAt, now)}` : ''}`
}

function ageText(min: number): string {
  if (min < 1) return 'just now'
  if (min < 90) return `${min} min`
  return `${Math.round(min / 60)} hours`
}

// How old the window figures are and where they came from. Figures from the last call cannot see a
// reset or use outside the engine since, so the line says so.
export function figuresAge(v: VendorRoom): string | null {
  if (v.ageMinutes === null) return null
  const age = ageText(v.ageMinutes)
  const source = v.source ?? null
  if (source === 'live') return `read live from the account ${v.ageMinutes < 1 ? age : `${age} ago`}`
  if (source === 'last call') return `from the last ${v.name} call, ${v.ageMinutes < 1 ? 'just now' : `${age} old`}: a reset or use outside the engine since then is not seen`
  return v.ageMinutes < 1 ? 'figures from just now' : `figures ${age} old`
}

// Claude only: when a launch makes a Haiku ping first to bring its figures up to date.
export function pingText(v: VendorRoom): string | null {
  const p = v.pingAfterMin ?? null
  if (!p) return null
  const from = `(${SOURCES[p.source]})`
  return p.value === 0
    ? `No ping before a launch: these figures are as new as the last ${v.name} call ${from}.`
    : `A launch with a ${v.name} seat pings Haiku first when these figures are over ${p.value} min old ${from}.`
}

// A vendor's sign-in, as its own block says it.
export function signInText(v: VendorRoom): string {
  const state = v.signIn.state
  if (state === 'signed in with user token') return 'Signed in with the token set for your user'
  return state === 'signed in' ? 'Signed in' : state === 'signed out' ? 'Signed out' : 'Sign-in not known'
}

// One vendor in a word or two, as the closed heading says it.
export function vendorWord(v: VendorRoom): string {
  const state = v.signIn.state
  if (state === 'signed in' || state === 'signed in with user token') return v.mayStart.ok ? 'ready' : 'held'
  if (state === 'signed out') return 'signed out'
  return 'sign-in not known'
}

export const summary = (room: RoomReport): string => VENDORS.map((k) => `${room.vendors[k].name}: ${vendorWord(room.vendors[k])}`).join(' · ')

// How many of the two vendors have a sign-in the developer must act on.
export const needs = (room: RoomReport): number => VENDORS.filter((k) => room.vendors[k].signIn.step !== null).length
