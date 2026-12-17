// An engine run's books in words, one row to an attempt. Pure. Usage the vendor did not report is
// "not reported", never zero; a price is the vendor's own figure, or "not reported" where it gives none.

import type { BookLine, Books } from '../../../server/src/types.ts'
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
}

export interface BooksSaid {
  // "Six attempts, three with usage not reported."
  head: string
  // Totals: tokens, cache reads apart, the price and what it leaves out.
  totals: string
  rows: BookRow[]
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

export function sayBooks(b: Books): BooksSaid {
  const rows = b.lines.map((l): BookRow => {
    const u = l.usage
    return {
      key: l.agentId,
      seat: (l.label || 'unnamed').replace(/-/g, ' ') + (l.attempt > 1 ? `, try ${spell(l.attempt)}` : ''),
      ran: [l.vendor, l.model, l.effort].filter((x): x is string => Boolean(x)).join(' '),
      task: l.task === null ? '' : `Task ${l.task}`,
      state: STATE[l.state],
      time: l.ms !== null ? duration(l.ms) : '',
      tokens: u ? tokenCount(u.input + u.output + u.cacheWrite) : 'not reported',
      cacheRead: u ? tokenCount(u.cacheRead) : '',
      price: l.costUsd !== null ? usd(l.costUsd) : u ? 'not reported' : '',
      refused: l.denials !== null && l.denials > 0 ? spell(l.denials) : '',
    }
  })
  const n = b.attempts
  const head = `${cap(spell(n))} ${plural(n, 'attempt', 'attempts')}${b.unknown ? `, ${spell(b.unknown)} with usage not reported` : ''}.`
  const price = b.costUsd !== null ? `${usd(b.costUsd)} as the vendors priced it` : 'no price reported'
  const left = b.unpriced ? `, leaving out ${spell(b.unpriced)} ${plural(b.unpriced, 'attempt', 'attempts')} whose vendor reports none` : ''
  const refused = b.denials ? ` ${cap(spell(b.denials))} ${plural(b.denials, 'tool use was', 'tool uses were')} refused.` : ''
  const usage = b.known ? `${tokenCount(b.tokens)}, and ${tokenCount(b.cacheRead)} of cache reads apart.` : 'No usage reported.'
  const totals = usage + (b.known || b.costUsd !== null ? ` ${cap(price)}${left}.` : '') + refused
  return { head, totals, rows }
}
