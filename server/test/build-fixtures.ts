// Views for the build page's tests, made by the atlas's own viewOf from made-up facts, so they say what
// the server would pass on. No file, no process. Every name here is made up.

import assert from 'node:assert/strict'
import { statementOf } from '../../atlas/src/work/assignments.ts'
import { viewOf } from '../../atlas/src/work/view.ts'
import type { PullRequest } from '../../conductor/src/facts.ts'
import { known, notKnown } from '../../conductor/src/known.ts'
import type { Known } from '../../conductor/src/known.ts'
import { parseProgram } from '../../conductor/src/program.ts'
import type { Run } from '../../conductor/src/runs.ts'
import type { WorkView } from '../src/types.ts'

export const NOW = Date.UTC(2026, 11, 30, 12, 0)
export const MIN = 60_000

export const merged = (number: number, branch: string): PullRequest => ({ number, state: 'MERGED', headRefName: branch, baseRefName: 'main', mergedAt: '2026-12-29T10:00:00Z', url: `https://example.test/pull/${number}`, headRefOid: 'a'.repeat(40) })
export const open = (number: number, branch: string): PullRequest => ({ ...merged(number, branch), state: 'OPEN', mergedAt: null })
export const run = (runId: string, over: Partial<Run> = {}): Run => ({ runId, ended: known(false), how: known(null), what: known(null), asks: known([]), ownerAlive: known(true), next: known(null), stopPoint: known(null), ...over })
export const asking = (runId: string, ...asks: string[]): Run => run(runId, { ended: known(true), how: known('returned'), what: known('stopped'), asks: known(asks), next: known('answer'), stopPoint: known('implementer'), ownerAlive: known(false) })

// A wave step, which needs no more than an id and what it needs.
export const step = (id: string, needs: string[] = [], more: Record<string, unknown> = {}): Record<string, unknown> => ({ id, kind: 'session', branch: `b-${id}`, ...(needs.length ? { needs: needs.map((n) => (n.includes(':') ? n : `merged:${n}`)) } : {}), ...more })

export type With = {
  steps: Record<string, unknown>[]
  atOnce?: number
  // A string: GitHub did not answer, with these words.
  prs?: PullRequest[] | string
  runs?: Record<string, Run[] | string>
  // Step id to who says they hold it.
  held?: Record<string, string>
  done?: string[]
  rulings?: string[]
  problem?: string
}

export function viewWith(w: With): WorkView {
  const parsed = parseProgram(JSON.stringify({ version: 1, name: 'site', repo: 'C:/work/example', base: 'main', atOnce: w.atOnce ?? 3, steps: w.steps }))
  if (!parsed.ok) return assert.fail(JSON.stringify(parsed.problems))
  const byBranch = new Map<string, PullRequest[]>()
  if (Array.isArray(w.prs)) for (const p of w.prs) byBranch.set(p.headRefName, [...(byBranch.get(p.headRefName) ?? []), p])
  let id = 0
  const statements = Object.entries(w.held ?? {}).flatMap(([s, who]) => [
    statementOf({ id: ++id, at: NOW - 40 * MIN, project: 'example', name: `site/${s}`, how: 'add', body: `offer r-${s}; to: ${who}`, meta: { who: 'lead' } }),
    statementOf({ id: ++id, at: NOW - 30 * MIN, project: 'example', name: `site/${s}`, how: 'add', body: `accept r-${s}`, meta: { who } }),
  ])
  const runs = new Map<string, Known<Run[]>>(Object.entries(w.runs ?? {}).map(([s, r]) => [s, typeof r === 'string' ? notKnown(r) : known(r)]))
  return viewOf({
    project: 'example',
    program: parsed.program,
    problem: w.problem ?? null,
    facts: {
      prs: typeof w.prs === 'string' ? notKnown(w.prs) : known({ byBranch, truncated: false, complete: new Set() }),
      rulings: known(w.rulings ?? []),
      done: known(w.done ?? []),
      runs,
    },
    statements: known(statements),
    read: { records: NOW - 3000, runs: NOW - 2000, pulls: NOW - 1000 },
    at: NOW,
    runsIn: () => known([]),
    sameFolder: (f) => f.replaceAll('\\', '/').toLowerCase(),
  })
}

// One of each state a step can be drawn in.
export const MIXED: With = {
  steps: [
    step('tokens', [], { what: 'design tokens' }),
    step('cart', [], { what: 'cart and totals' }),
    step('a11y', ['tokens'], { what: 'keyboard and contrast' }),
    step('search', ['tokens'], { what: 'search the catalogue', on: 'codex', cap: 6 }),
    step('checkout', ['tokens', 'cart'], { what: 'the checkout flow' }),
    step('rates', ['cart'], { what: 'rate limits' }),
    step('receipts', ['cart'], { what: 'receipts by email' }),
    step('load', ['checkout', 'rates']),
    step('refunds', ['receipts'], { what: 'refunds in the admin' }),
    step('emails', ['receipts', 'done:wording'], { what: 'order emails' }),
    { id: 'wording', kind: 'you', needs: ['merged:tokens'], what: 'approve the wording' },
    step('gifts', ['tokens', 'ruled:gift-refunds']),
  ],
  prs: [merged(41, 'b-tokens'), merged(43, 'b-cart'), open(46, 'b-receipts')],
  runs: { checkout: [run('en_checkout1')], rates: [asking('en_rates1', 'Where should the counters live?')] },
  held: { a11y: 'lane two' },
}
