// An engine run's books in words, one row to an attempt. Pure. Usage the vendor did not report is
// "not reported", never zero; a price is the vendor's own figure, or "not reported" where it gives none.

import type { BookLine, BookPoints, Books, VendorBooks } from '../../../server/src/types.ts'
import { duration, spell, tokenCount } from '../words.ts'

export interface BookRow {
  key: string
  seat: string
  // Whose CLI, which model, at what effort.
  ran: string
  task: string
  state: string
  time: string
  tokens: string
  cacheRead: string
  price: string
  refused: string
  // What the call moved its vendor's windows, when its end says.
  points: string
}

// One vendor's attempts added up.
export interface VendorRow {
  key: string
  vendor: string
  attempts: string
  fresh: string
  cacheWrite: string
  cacheRead: string
  output: string
  fiveHour: string
  weekly: string
}

export interface BooksSaid {
  // "Six attempts, three with usage not reported."
  head: string
  // Totals: tokens, cache reads apart, the price and what it leaves out.
  totals: string
  rows: BookRow[]
  vendors: VendorRow[]
  // How the vendors' points were come to; empty when no vendor has any.
  pointsNote: string
}

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many)
const cap = (s: string): string => (s ? s[0]!.toUpperCase() + s.slice(1) : s)

export const usd = (v: number): string => (v > 0 && v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(2)}`)

const STATE: Record<BookLine['state'], string> = {
  finished: 'finished',
  failed: 'failed',
  'not started': 'never started',
  'may have run': 'may have run',
  running: 'running',
}

const pointCount = (v: number | null): string => (v === null ? 'reset' : String(v))

// A call's points: each window, and how many calls shared them.
export function sayPoints(p: BookPoints | null): string {
  if (!p) return ''
  const both = `${pointCount(p.fiveHour)} five-hour, ${pointCount(p.weekly)} weekly`
  return p.overlapped > 0 ? `${both}; shared with ${spell(p.overlapped)} ${plural(p.overlapped, 'other call', 'other calls')} at once` : both
}

// One window of a vendor's: the run's own figure from its end, else the calls' points added up.
function vendorWindow(v: VendorBooks, w: 'fiveHour' | 'weekly'): string {
  if (v.run && v.run.readings >= 2) {
    const n = v.run[w]
    return n === null ? 'not known' : v.run.reset ? `about ${n}` : String(n)
  }
  const n = v[w]
  return n === null ? 'not known' : v.approximate ? `about ${n}` : String(n)
}

export function sayVendors(vendors: VendorBooks[]): { rows: VendorRow[]; note: string } {
  const rows = vendors.map((v): VendorRow => ({
    key: v.vendor,
    vendor: v.vendor,
    attempts: String(v.attempts),
    fresh: v.known ? tokenCount(v.input) : 'not reported',
    cacheWrite: v.known ? tokenCount(v.cacheWrite) : '',
    cacheRead: v.known ? tokenCount(v.cacheRead) : '',
    output: v.known ? tokenCount(v.output) : '',
    fiveHour: vendorWindow(v, 'fiveHour'),
    weekly: vendorWindow(v, 'weekly'),
  }))
  const any = vendors.some((v) => v.fiveHour !== null || v.weekly !== null || (v.run !== null && v.run.readings >= 2))
  const note = any
    ? `Points are what a vendor's usage windows moved: from the run's first reading to its last once the run's end says it, until then each call's added up. "About" where calls shared a window at once or it reset between readings.`
    : ''
  return { rows, note }
}

// Codex does not say which commands its sandbox refused (#106): a refused command is a failed
// `command_execution`, as any command that exits non-zero is (scripts/probes/codex-refusal.mjs,
// 12-18-26, 0.177.4; the rollout gives only the error text). So a Codex attempt that ended says
// "not reported", never a count of none.
const refusedUnknown = (l: BookLine): boolean => l.denials === null && l.vendor === 'codex' && (l.state === 'finished' || l.state === 'failed')

export function sayBooks(b: Books): BooksSaid {
  const rows = b.lines.map((l): BookRow => {
    const u = l.usage
    return {
      key: l.agentId,
      seat: (l.label || 'unnamed').replace(/-/g, ' ') + (l.attempt > 1 ? `, try ${spell(l.attempt)}` : ''),
      ran: [l.vendor, l.model, l.effort].filter((x): x is string => Boolean(x)).join(' ') + (l.web ? ', with the web' : ''),
      task: l.task === null ? '' : `Task ${l.task}`,
      state: STATE[l.state],
      time: l.ms !== null ? duration(l.ms) : '',
      tokens: u ? tokenCount(u.input + u.output + u.cacheWrite) : 'not reported',
      cacheRead: u ? tokenCount(u.cacheRead) : '',
      price: l.costUsd !== null ? usd(l.costUsd) : u ? 'not reported' : '',
      refused: l.denials !== null && l.denials > 0 ? spell(l.denials) : refusedUnknown(l) ? 'not reported' : '',
      points: sayPoints(l.points ?? null),
    }
  })
  const n = b.attempts
  const head = `${cap(spell(n))} ${plural(n, 'attempt', 'attempts')}${b.unknown ? `, ${spell(b.unknown)} with usage not reported` : ''}.`
  const price = b.costUsd !== null ? `${usd(b.costUsd)} as the vendors priced it` : 'no price reported'
  const left = b.unpriced ? `, leaving out ${spell(b.unpriced)} ${plural(b.unpriced, 'attempt', 'attempts')} whose vendor reports none` : ''
  const refused = (b.denials ? ` ${cap(spell(b.denials))} ${plural(b.denials, 'tool use was', 'tool uses were')} refused.` : '') + (b.lines.some(refusedUnknown) ? ' Codex does not report refused tool uses.' : '')
  const usage = b.known ? `${tokenCount(b.tokens)}, and ${tokenCount(b.cacheRead)} of cache reads apart.` : 'No usage reported.'
  const totals = usage + (b.known || b.costUsd !== null ? ` ${cap(price)}${left}.` : '') + refused
  const vendors = sayVendors(Array.isArray(b.vendors) ? b.vendors : [])
  return { head, totals, rows, vendors: vendors.rows, pointsNote: vendors.note }
}
