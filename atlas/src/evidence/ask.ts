// The one way the evidence reader asks GitHub anything: a GET of one path through the runner it is
// given, counted against a bound. The path is the whole question, so a recording can answer it too.
// Nothing here throws: what could not be read is "not known", with the reason.

import type { Runner } from '../../../conductor/src/facts.ts'
import { known, message, notKnown } from '../../../conductor/src/known.ts'
import type { Known } from '../../../conductor/src/known.ts'
import { quoted } from './words.ts'

/** The most calls one command makes. What is left unread at the bound is said to be. */
export const MAX_CALLS = 30

export type Ask = (path: string) => Known<unknown>

// gh prints the status of a refusal. A 404 is also what somebody gets who may not see the thing.
function reasonOf(why: string): string {
  const said = quoted(why, 300)
  if (/\bHTTP 404\b/.test(why)) return `${said}. GitHub says the same of a thing that is not there and of one this account may not see, so it proves neither`
  // Node ends a process that prints more than its limit, which is 1 MB where the runner sets none.
  if (/\bENOBUFS\b|maxBuffer/.test(why)) return `the answer was larger than the reader takes from gh (${said})`
  return said
}

export function asker(gh: Runner, cwd: string): Ask {
  let calls = 0
  return (path) => {
    if (calls >= MAX_CALLS) return notKnown(`not asked: one command makes at most ${MAX_CALLS} calls`)
    calls++
    let got: ReturnType<Runner>
    try {
      got = gh(['api', '--method', 'GET', path], cwd)
    } catch (e) {
      return notKnown(reasonOf(`gh could not be run: ${message(e)}`))
    }
    if (!got.ok) return notKnown(reasonOf(got.why))
    try {
      return known(JSON.parse(got.out) as unknown)
    } catch {
      return notKnown(got.out.trim() === '' ? 'gh printed nothing' : 'gh did not print JSON')
    }
  }
}

/** What was read of a list. `short` holds every reason it may not be all of it; empty: it is all. */
export type Listed<T> = { rows: T[]; total: number; short: string[] }

/**
 * A list that comes in pages with a count, read up to `pages` pages. It is whole only if every page was
 * read, every page gave the same count, no id came twice, and as many came as were counted. A first
 * page that cannot be read is not known; a later one leaves what came before it, and is said.
 */
export function listed<T extends { id: string }>(ask: Ask, path: string, o: { key: string; perPage: number; pages: number; read: (row: unknown) => T | string }): Known<Listed<T>> {
  const rows = new Map<string, T>()
  const short = new Set<string>()
  let total: number | null = null
  let came = 0
  let page = 1
  for (; page <= o.pages; page++) {
    const got = ask(`${path}${path.includes('?') ? '&' : '?'}per_page=${o.perPage}&page=${page}`)
    const body = got.known ? pageOf(got.value, o.key) : got.why
    if (typeof body === 'string') {
      if (total === null) return notKnown(body)
      short.add(`page ${page} could not be read: ${body}`)
      break
    }
    if (total !== null && total !== body.total) short.add(`the count changed from ${total} to ${body.total} while it was read`)
    total = body.total
    came += body.rows.length
    for (const raw of body.rows) {
      const row = o.read(raw)
      if (typeof row === 'string') short.add(row)
      else if (rows.has(row.id)) short.add(`${row.id} came twice`)
      else rows.set(row.id, row)
    }
    if (came >= total || body.rows.length < o.perPage) break
  }
  if (total === null) return notKnown('no page was read')
  if (came !== total) short.add(`GitHub counts ${total} and ${came} came${page > o.pages ? `: ${o.pages} pages of ${o.perPage} is the most this command reads` : ''}`)
  return known({ rows: [...rows.values()], total, short: [...short] })
}

function pageOf(v: unknown, key: string): { total: number; rows: unknown[] } | string {
  const o = v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  const rows = o[key]
  const total = o.total_count
  if (!Array.isArray(rows) || typeof total !== 'number' || !Number.isInteger(total) || total < 0) return 'the answer is not a list with a count'
  return { total, rows }
}
