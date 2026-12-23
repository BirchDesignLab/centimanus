// The experiment's check, run on made up inbox modules: it must not pass two readings that agree
// and are both wrong. The modules here are stand-ins, a few lines each, in a temp folder laid out
// as a cell is; the real source is what the probe runs it on.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { tmp, write } from './helpers.ts'

const STATES = 'at every age working with 0 stops or needs with 1'
const AT_START = 'at 6000 ms working with 0 stops'
const AT_END = 'at 8000 ms needs with 1 stop'

const CHECK = path.join(import.meta.dirname, '..', 'recipes', 'inbox-permission.check.mjs')

/** A cell where the row shows the request from `shown` ms of age and the digest counts `stops`: 1 from `counted` ms, unless told otherwise. */
function check(shown: number | string, counted: number | string, stops = `age >= ${counted} ? 1 : 0`) {
  const cell = tmp('compare-cell')
  write(cell, 'compare/recipes/check.mjs', fs.readFileSync(CHECK))
  write(cell, 'server/src/reduce.ts', "export const reduce = (_s: unknown, e: { hook_event_name: string }, at: number) => ({ need: e.hook_event_name === 'PermissionRequest' ? { kind: 'permission', provisional: true, since: at } : null })\n")
  write(cell, 'server/src/view.ts', `export const toRow = (s: { need: { since: number } }, c: { now: number }) => ({ group: c.now - s.need.since >= ${shown} ? 'needs' : 'working' })\n`)
  write(cell, 'server/src/digest.ts', `export const digest = (e: { at: number }[], o: { now: number }) => {\n  const age = o.now - (e[1] as { at: number }).at\n  return { totals: { stops: ${stops} } }\n}\n`)
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'compare/recipes/check.mjs'], { cwd: cell, encoding: 'utf8', windowsHide: true, timeout: 30_000 })
  const last = r.stdout.trim().split('\n').at(-1) ?? ''
  return { code: r.status, said: last ? (JSON.parse(last) as { verdict: string; failed: string[]; summary: string }) : null }
}

test('two readings that agree and hold both anchors pass', () => {
  const r = check(6500, 6500)
  assert.deepEqual([r.code, r.said?.verdict, r.said?.failed], [0, 'pass', []])
})

test('readings that differ fail, with the first and last millisecond', () => {
  const r = check(7500, 7250)
  assert.deepEqual([r.code, r.said?.verdict, r.said?.failed], [1, 'fail', [STATES]])
  assert.match(r.said?.summary ?? '', /differ at 250 of 2001 ages, first 7250 ms \(working, 1 stop\), last 7499 ms \(working, 1 stop\)/)
})

test('never shown and never counted agree at every age, and still fail: the anchor at 8,000 ms', () => {
  const r = check('Infinity', 'Infinity')
  assert.deepEqual([r.code, r.said?.verdict, r.said?.failed], [1, 'fail', [AT_END]])
  assert.match(r.said?.summary ?? '', /at 8000 ms needs with 1 stop/)
})

test('shown and counted at once agree at every age, and still fail: the anchor at 6,000 ms', () => {
  const r = check(0, 0)
  assert.deepEqual([r.code, r.said?.verdict, r.said?.failed], [1, 'fail', [AT_START]])
})

test('a check that cannot decide gives no verdict and does not exit 1', () => {
  const cell = tmp('compare-cell')
  write(cell, 'compare/recipes/check.mjs', fs.readFileSync(CHECK))
  const r = spawnSync(process.execPath, ['compare/recipes/check.mjs'], { cwd: cell, encoding: 'utf8', windowsHide: true, timeout: 30_000 })
  assert.equal(r.status, 2)
  assert.equal(r.stdout, '')
})

test('one request counted twice fails, whatever the row shows', () => {
  const r = check(6500, 0, 'age >= 6500 ? 2 : 0')
  assert.deepEqual([r.code, r.said?.verdict, r.said?.failed], [1, 'fail', [STATES, AT_END]])
  assert.match(r.said?.summary ?? '', /differ at 1501 of 2001 ages, first 6500 ms \(needs, 2 stops\), last 8000 ms \(needs, 2 stops\)/)
})

test('a hidden row with a stop fails, two stops as much as one', () => {
  for (const n of [1, 2]) {
    const r = check(6500, 0, `age < 6500 ? ${n} : 1`)
    assert.deepEqual([r.code, r.said?.verdict, r.said?.failed], [1, 'fail', [STATES, AT_START]], `${n}`)
    assert.match(r.said?.summary ?? '', new RegExp(`first 6000 ms \\(working, ${n} stops?\\), last 6499 ms`))
  }
})
