// Shared by the wire's tests: a temp records file and data folder, two made-up repositories, hands
// of each vendor, and times that are said and never read from a clock.

import path from 'node:path'
import { fresh, mk } from '../../records/test/helpers.ts'
import type { Vendor } from '../src/hands.ts'
import { readRows, parseEvent } from '../src/log.ts'
import type { Event } from '../src/log.ts'
import type { Call } from '../src/wire.ts'

export const T0 = Date.parse('2026-12-22T12:00:00Z')

export const A = 'claude:7a63b1c2-1111-4222-8333-444455556666'
export const B = 'codex:019b3f2a-9999-7000-8000-abcdefabcdef'
export const C = 'claude:c0ffee00-1111-4222-8333-444455556666'
export const YOU = 'human:you'

export function world() {
  const { db, file, dir } = fresh()
  const data = path.join(dir, 'data')
  const lab = mk(dir, 'lab')
  mk(lab, '.git')
  const shop = mk(dir, 'shop')
  mk(shop, '.git')
  const home = mk(dir, 'home')

  /** A call by `hand`, `after` milliseconds past the start. */
  const call = (hand: string, after = 0, extra: { cwd?: string; doing?: string; wait?: number } = {}): Call => {
    const vendor = hand.slice(0, hand.indexOf(':')) as Vendor
    const { wait, cwd = lab, doing } = extra
    const caller = { hand, vendor, session: hand.slice(hand.indexOf(':') + 1), pid: 100, cwd, ...(doing === undefined ? {} : { doing }), ...(vendor === 'human' ? { terminal: true } : {}) }
    return { db, data, home, now: T0 + after, caller, ...(wait === undefined ? {} : { wait }) }
  }
  const events = (): Event[] => readRows(db).map((r) => parseEvent(r.body) as Event)
  return { db, file, dir, data, lab, shop, home, call, events }
}
