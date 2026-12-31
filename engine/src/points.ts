// What each call took of its vendor's usage windows, and what a run used on each vendor (#91).
//
// A call's points are the change in its vendor's five-hour and weekly used percent from the reading
// before it to the reading at its end. Codex's end reading is a live read of the account
// (codexlive.ts); Claude's is the call's own stream (seats/claude.ts). A reading the room checks take
// before a call is the "before" too, but only while no other call of that vendor is out in this run:
// one taken then would cut a call that is still running in two. So the calls' points add up to the
// windows' movement over the calls, and `overlapped` says how many other calls of the vendor were out
// at the same time, when the split between them is only approximate. Calls of other runs, and the
// developer's own use, land in whichever call's span they fall in.
//
// A window that reset between two readings (its reset time moved, or its used percent fell) gives
// null for that step: not known, never a negative. So does a window that a reading does not name (an
// account may have no five-hour one), which is not a reset.

import type { Limits, Window } from './seats/room.ts'
import type { Usage } from './seats/types.ts'
import type { Vendor } from './seats/vendors.ts'

export type Step = { fiveHour: number | null; weekly: number | null }
export type Points = Step & { overlapped: number }

// One vendor over a run. `fiveHour` and `weekly`: points from the first reading to the last, the
// steps that a reset broke left out (and said in `reset`); null with fewer than two readings.
export type VendorUse = {
  calls: number // attempts that started
  usageUnknown: number // of those, the ones whose vendor reported no usage
  input: number // fresh input
  cacheWrite: number
  cacheRead: number
  output: number
  readings: number
  fiveHour: number | null
  weekly: number | null
  reset: { fiveHour: boolean; weekly: boolean }
}
export type Used = Partial<Record<Vendor, VendorUse>>

// Claude's figures kept by the last engine call, on any run, are a reading before a call only while
// this fresh: older, the developer's own use since would be counted as the call's.
export const KEPT_FRESH_MS = 10 * 60_000
// A reset time that moved by less than this is the same window: Codex's moves a second between reads
// (two live reads 20 s apart, 12-18-26).
const SAME_WINDOW_MS = 60_000
const DAY_MIN = 24 * 60

const windowOf = (l: Limits, long: boolean): Window | undefined =>
  [...l.windows].sort((a, b) => a.windowMinutes - b.windowMinutes).find((w) => (long ? w.windowMinutes > DAY_MIN : w.windowMinutes <= DAY_MIN))

const tenth = (n: number): number => Math.round(n * 10) / 10

// One window from one reading to the next. Null when either reading does not name it, or it reset
// between them. Pure.
export function windowStep(a: Window | undefined, b: Window | undefined, bAt: number): number | null {
  if (!a || !b) return null
  if (a.resetsAt <= bAt || Math.abs(b.resetsAt - a.resetsAt) > SAME_WINDOW_MS) return null
  const d = b.usedPercent - a.usedPercent
  return d < 0 ? null : tenth(d)
}

// Both windows from one reading to the next. Pure.
export const stepOf = (a: Limits, b: Limits): Step => ({ fiveHour: windowStep(windowOf(a, false), windowOf(b, false), b.at), weekly: windowStep(windowOf(a, true), windowOf(b, true), b.at) })

// A call of a vendor that is out: the other calls of that vendor out with it at any time.
export type Flight = { vendor: Vendor; others: Set<Flight> }

type Track = { first: Limits | null; last: Limits | null; readings: number; fiveHour: number; weekly: number; any5: boolean; anyW: boolean; reset5: boolean; resetW: boolean; out: Set<Flight>; use: Omit<VendorUse, 'readings' | 'fiveHour' | 'weekly' | 'reset'> | null }

const track = (): Track => ({ first: null, last: null, readings: 0, fiveHour: 0, weekly: 0, any5: false, anyW: false, reset5: false, resetW: false, out: new Set(), use: null })

export class Meter {
  private v: Record<Vendor, Track> = { claude: track(), codex: track() }
  now: () => number

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  // A reading a vendor's windows counts: Codex's as read live from the account, or from a call's own
  // rollout (#100); Claude's from a call's own stream, or the kept figures while fresh. Newer than the
  // last, or it is the same one.
  private counts(vendor: Vendor, l: Limits | null): l is Limits {
    if (!l || !Array.isArray(l.windows) || !l.windows.length) return false
    if (vendor === 'codex' ? l.source !== 'live' && l.source !== 'call' : l.source === 'last call' && this.now() - l.at > KEPT_FRESH_MS) return false
    const last = this.v[vendor].last
    return !last || l.at > last.at
  }

  // Takes a reading; the step from the one before, or null for the first.
  private take(vendor: Vendor, l: Limits): Step | null {
    const t = this.v[vendor]
    const step = t.last ? stepOf(t.last, l) : null
    if (step) {
      // A reset is said only of a window that both readings name.
      const named = (long: boolean): boolean => Boolean(windowOf(t.last as Limits, long) && windowOf(l, long))
      if (step.fiveHour === null) t.reset5 ||= named(false)
      else {
        t.fiveHour += step.fiveHour
        t.any5 = true
      }
      if (step.weekly === null) t.resetW ||= named(true)
      else {
        t.weekly += step.weekly
        t.anyW = true
      }
    }
    t.first ??= l
    t.last = l
    t.readings += 1
    return step
  }

  // A reading taken outside a call's end (a room check): counted only while no call of the vendor
  // is out in this run.
  look(vendor: Vendor, l: Limits | null): void {
    if (this.v[vendor].out.size === 0 && this.counts(vendor, l)) this.take(vendor, l)
  }

  // The vendor's last reading, when it is no older than `ms`: a room check takes it instead of
  // reading again.
  fresh(vendor: Vendor, ms: number): Limits | null {
    const last = this.v[vendor].last
    return last && this.now() - last.at <= ms ? last : null
  }

  // A call of the vendor goes out.
  begin(vendor: Vendor): Flight {
    const f: Flight = { vendor, others: new Set() }
    for (const o of this.v[vendor].out) {
      o.others.add(f)
      f.others.add(o)
    }
    this.v[vendor].out.add(f)
    return f
  }

  // The call is no longer out. Safe to call twice.
  leave(f: Flight): void {
    this.v[f.vendor].out.delete(f)
  }

  // A call came back, with its usage and the reading at its end. Its points, or null when there is
  // no end reading or none before it.
  finish(f: Flight, res: { started: boolean; usage: Usage | null }, end: Limits | null): Points | null {
    this.leave(f)
    const t = this.v[f.vendor]
    if (res.started) {
      const u = (t.use ??= { calls: 0, usageUnknown: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0 })
      u.calls += 1
      if (res.usage) {
        u.input += res.usage.input
        u.cacheWrite += res.usage.cacheWrite
        u.cacheRead += res.usage.cacheRead
        u.output += res.usage.output
      } else u.usageUnknown += 1
    }
    if (!this.counts(f.vendor, end)) return null
    const step = this.take(f.vendor, end)
    return step ? { ...step, overlapped: f.others.size } : null
  }

  // Each vendor the run made a call on, or read the windows of with calls made.
  totals(): Used {
    const out: Used = {}
    for (const vendor of ['claude', 'codex'] as const) {
      const t = this.v[vendor]
      if (!t.use) continue
      out[vendor] = { ...t.use, readings: t.readings, fiveHour: t.any5 ? tenth(t.fiveHour) : null, weekly: t.anyW ? tenth(t.weekly) : null, reset: { fiveHour: t.reset5, weekly: t.resetW } }
    }
    return out
  }
}

const n = (v: number): string => v.toLocaleString('en-US')
const pts = (v: number | null, reset: boolean): string => (v === null ? 'not known' : `${v} point${v === 1 ? '' : 's'}${reset ? ' (a reset between readings is left out)' : ''}`)

// One vendor's use as the run's end says it. Pure.
export function usedLine(vendor: Vendor, u: VendorUse): string {
  const who = vendor === 'codex' ? 'Codex' : 'Claude'
  const tokens = `fresh in ${n(u.input)}${u.cacheWrite ? `, cache write ${n(u.cacheWrite)}` : ''}, cache read ${n(u.cacheRead)}, out ${n(u.output)}${u.usageUnknown ? ` (${u.usageUnknown} call(s) reported none)` : ''}`
  const windows = u.readings < 2 ? `window points not known (${u.readings} reading${u.readings === 1 ? '' : 's'} of its windows)` : `five-hour ${pts(u.fiveHour, u.reset.fiveHour)}, weekly ${pts(u.weekly, u.reset.weekly)}, first reading to last (${u.readings} readings)`
  return `${who} used: ${u.calls} call${u.calls === 1 ? '' : 's'}; ${tokens}; ${windows}`
}

export const usedLines = (used: Used): string[] => (['claude', 'codex'] as const).flatMap((v) => (used[v] ? [usedLine(v, used[v])] : []))
