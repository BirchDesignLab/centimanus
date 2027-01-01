// The two halves together: what the work view knows, read by the navigation. One made-up program, in
// which `receipt` is ready by its dependencies while a session outside the engine has it.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PullRequest } from '../../conductor/src/facts.ts'
import { known, notKnown } from '../../conductor/src/known.ts'
import { parseProgram } from '../../conductor/src/program.ts'
import { keyOf } from '../src/ids.ts'
import type { ChangeRef, ResultRef } from '../src/ids.ts'
import { go, here, load, look, overview, resume, save, standing, start } from '../src/nav/index.ts'
import type { Nav } from '../src/nav/index.ts'
import { statementOf } from '../src/work/assignments.ts'
import { listingOf, viewOf } from '../src/work/view.ts'
import type { StepView, View } from '../src/work/view.ts'

const NOW = Date.parse('2026-12-10T12:00:00Z')
const FIRST = '1'.repeat(40)
const SECOND = '2'.repeat(40)
const project = 'lab'

const pr = (number: number, headRefName: string, headRefOid: string, over: Partial<PullRequest> = {}): PullRequest => ({ number, state: 'OPEN', headRefName, baseRefName: 'main', mergedAt: null, url: `https://example.test/pull/${number}`, headRefOid, ...over })
const merged = { state: 'MERGED', mergedAt: '2026-12-09T10:00:00Z' } as const

function read(prs: PullRequest[] | null, at = NOW): View {
  const parsed = parseProgram(JSON.stringify({
    version: 1, name: 'first', repo: 'C:/work/lab', base: 'main', atOnce: 2,
    steps: [{ id: 'hold', kind: 'session', branch: 'hold' }, { id: 'writers', kind: 'session', branch: 'writers' }, { id: 'receipt', kind: 'session', branch: 'receipt', needs: ['merged:hold'] }],
  }))
  assert.ok(parsed.ok)
  const byBranch = new Map((prs ?? []).map((p) => [p.headRefName, [p]]))
  const said = ['offer r-1; to: another session', 'accept r-1; worktree: ../lab-receipt'].map((body, i) => statementOf({ id: i + 1, at: at - 60_000, project, name: 'first/receipt', how: 'add', body, meta: { who: i === 0 ? 'lead' : 'another session' } }))
  return viewOf({
    project, program: parsed.program, version: 1, problem: null, at,
    facts: { prs: prs === null ? notKnown('gh is not signed in') : known({ byBranch, truncated: false, complete: new Set() }), rulings: known([]), done: known([]), runs: new Map() },
    statements: known(said), read: { records: at, pulls: at, runs: at }, runsIn: () => known([]), sameFolder: (f) => f, tipOf: () => notKnown('no git here'), coverOf: () => notKnown('no git here'), into: notKnown('no git here'),
  })
}

const change = (step: string, revision?: string): ChangeRef => ({ kind: 'change', project, change: `first/${step}`, ...(revision === undefined ? {} : { revision }) })
const w2: ResultRef = { ...change('writers', FIRST), kind: 'result', revision: FIRST, run: 'slow', result: 'w2' }
const stepAt = (view: View, nav: Nav): StepView | undefined => {
  const { ref } = here(nav)
  return ref.kind === 'change' ? view.steps.find((s) => s.change.change === ref.change) : undefined
}

test('from a result to the step somebody has, and back to that result, with a newer head come meanwhile', () => {
  const before = read([pr(1, 'hold', FIRST, merged), pr(2, 'writers', FIRST)])
  let nav = start({ kind: 'project', project })
  nav = go(nav, { kind: 'area', project, area: 'storage' })
  nav = go(nav, change('writers', FIRST))
  assert.deepEqual(standing(here(nav), listingOf(before)).focus, { ref: change('writers', FIRST), is: 'there', nearest: null, head: { now: FIRST, moved: false } })
  nav = look(go(nav, w2), { viewport: { x: 12, y: -3, zoom: 5 }, time: 1484, selection: w2 })
  const left = here(nav)

  // The address of the step is the view's own name for it.
  nav = go(overview(nav), change('receipt'))
  const step = stepAt(before, nav)
  assert.equal(step && keyOf(step.change), 'p/lab/c/first%2Freceipt')
  assert.equal(step?.eligibility.kind, 'ready')
  assert.equal(step?.dispatch.answer, 'withheld')
  assert.match(step?.dispatch.reasons[0]?.text ?? '', /another session says they hold it/)
  assert.deepEqual(standing(here(nav), listingOf(before)).focus, { ref: change('receipt'), is: 'there', nearest: null, head: null })

  const after = read([pr(1, 'hold', FIRST, merged), pr(2, 'writers', SECOND)], NOW + 60_000)
  const again = load(save(nav))
  assert.ok(again.ok)
  nav = resume(again.value)
  assert.deepEqual(here(nav), left, 'the listing moved nobody')
  assert.deepEqual(standing(here(nav), listingOf(after)).focus.head, { now: SECOND, moved: true })
})

test('what the work view does not list is not called missing: a run, an area, a head that was, a step of another program', () => {
  const listing = listingOf(read([pr(1, 'hold', FIRST, merged), pr(2, 'writers', SECOND)]))
  const is = (nav: Nav): string => standing(here(nav), listing).focus.is
  assert.equal(is(start(change('writers', SECOND))), 'there')
  for (const ref of [w2, change('writers', FIRST), { kind: 'area', project, area: 'storage' } as const, { kind: 'change', project, change: 'second/A' } as const]) assert.equal(is(start(ref)), 'unknown', keyOf(ref))
})

test('with GitHub not read, the steps are there, no head is known, and nothing is clear', () => {
  const view = read(null)
  const { focus } = standing(here(start(change('writers', FIRST))), listingOf(view))
  assert.deepEqual([focus.is, focus.head], ['unknown', null])
  assert.equal(standing(here(start(change('writers'))), listingOf(view)).focus.is, 'there')
  assert.ok(view.steps.every((s) => s.dispatch.answer === 'withheld'))
})
