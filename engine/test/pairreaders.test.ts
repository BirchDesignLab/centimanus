// Who reads a pair's end: `wait`, the inbox and the conductor, which are to say the same of it. And a workflow of
// somebody's own that has the name `pair` is none (pair.ts, isPairScript). Real git and real `node --test`, stand-ins
// for both vendors.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { known } from '../../conductor/src/known.ts'
import { parseProgram } from '../../conductor/src/program.ts'
import { runsFor } from '../../conductor/src/runs.ts'
import { stateOf } from '../../conductor/src/state.ts'
import { engineEvent, readEngineJournal } from '../../server/src/engine.ts'
import { reduce } from '../../server/src/reduce.ts'
import type { SessionState } from '../../server/src/types.ts'
import { planOf, readPrior } from '../src/continue.ts'
import { JOURNAL_FILE } from '../src/journal.ts'
import { continueCommand, runCommand, seams } from '../src/main.ts'
import { runsDir } from '../src/paths.ts'
import { ACCOUNT_FILE } from '../src/reader.ts'
import { endedSays } from '../src/wait.ts'
import { READING, desk, pair, world } from './pair-rig.ts'
import type { Ran } from './pair-rig.ts'
import { tmp } from './helpers.ts'

beforeEach(() => {
  for (const k of Object.keys(seams)) delete seams[k as keyof typeof seams]
})

// What each of the three makes of it: whether it is done, and whether it needs the developer.
type Word = { done: boolean; needs: boolean }
function readBy(r: Ran): { wait: Word; inbox: Word; conductor: Word } {
  const waits = endedSays(r.w.data, r.runId)
  let row: SessionState | undefined
  for (const l of readEngineJournal(fs.readFileSync(path.join(r.runDir, JOURNAL_FILE), 'utf8'))) row = reduce(row, engineEvent(r.runId, l), 1)
  const runs = runsFor(r.w.dir, { data: r.w.data })
  assert.ok(runs.known)
  const what = runs.value.find((x) => x.runId === r.runId)?.what
  const parsed = parseProgram(JSON.stringify({ version: 1, name: 'p', repo: r.w.dir, base: 'main', atOnce: 1, steps: [{ id: 'a', kind: 'session', brief: 'b.md', on: 'claude', cap: 1, branch: 'step', needs: [] }] }))
  assert.ok(parsed.ok)
  const [step] = stateOf(parsed.program, { prs: known({ byBranch: new Map(), truncated: false, complete: new Set() }), rulings: known([]), done: known([]), runs: new Map([['a', runs]]) })
  return {
    wait: { done: waits.code === 0, needs: waits.code === 3 },
    inbox: { done: row?.engine?.what === 'complete', needs: row?.need !== null },
    conductor: { done: Boolean(what?.known && what.value === 'complete'), needs: step?.kind === 'stopped' },
  }
}

const ENDS: Array<[string, () => Promise<Ran>, string, boolean]> = [
  ['complete', () => pair({ over: { keep: true } }), 'complete', true],
  ['parked', () => pair({ over: { keep: true }, build: 'none' }), 'parked', false],
  ['stopped with a question', () => pair({ over: { keep: true }, plays: { 'reading-check': () => ({ output: { ...READING, asks: ['are digits kept?'] } }) } }), 'stopped', false],
  ['stopped where no answer goes', () => pair({ over: { keep: true }, own: (own) => ({ ...own, step: async (name, input, c) => (name === 'cover' ? { output: { failed: 'git would not' }, known: false } : own.step(name, input, c)) }) }), 'stopped', false],
  ['a call that failed', () => pair({ over: { keep: true }, plays: { 'reading-check': () => ({ fail: 'broke off' }) } }), 'stopped', false],
  ['complete by its result, and its account is gone as it ends', () => {
    const w = world()
    return pair({ w, over: { keep: true }, own: (own) => ({ ...own, step: async (name, input, c) => {
      const got = await own.step(name, input, c)
      if (name === 'account') for (const f of fs.globSync(`sandbox/engine/*/${ACCOUNT_FILE}`, { cwd: w.dir })) fs.rmSync(path.join(w.dir, f))
      return got
    } }) })
  }, 'complete', false],
]
for (const [what, make, status, done] of ENDS) test(`what wait, the inbox and the conductor say of a pair is the same: ${what}`, async () => {
  const r = await make()
  assert.equal(r.result.status, status, JSON.stringify(r.result))
  const word = { done, needs: !done }
  assert.deepEqual(readBy(r), { wait: word, inbox: word, conductor: word })
})

// ---------- a workflow of somebody's own ----------
// As a run of such a one was written down before there were pairs: its end has no outcome.
test("an old run of somebody's own workflow with the name pair is read and gone on with as before", () => {
  const data = tmp('engine-own-')
  const runDir = path.join(data, 'run')
  fs.mkdirSync(runsDir(data), { recursive: true })
  fs.mkdirSync(runDir)
  fs.writeFileSync(path.join(runsDir(data), 'en_own.json'), JSON.stringify({ runId: 'en_own', runDir, repo: data }))
  const lines = [
    { type: 'run_start', runId: 'en_own', script: 'C:/mine/pair.js', cwd: data, cap: 2, pid: 1, seatMap: {} }, { type: 'preflight_ok' }, { type: 'workflow_start', trail: 'pair', script: 'C:/mine/pair.js' },
    { type: 'agent_reserved', key: 'k', label: 'checks', seat: 'claude', attempt: 1 }, { type: 'agent_end', key: 'k', attempt: 1, ok: true, output: 'yes' }, { type: 'run_end', how: 'returned' },
  ]
  fs.writeFileSync(path.join(runDir, JOURNAL_FILE), lines.map((l, i) => `${JSON.stringify({ seq: i + 1, t: '2026-12-01T12:00:00.000Z', ...l })}\n`).join(''))
  fs.writeFileSync(path.join(runDir, 'result.json'), '{"status":"complete"}')
  fs.writeFileSync(path.join(runDir, 'args.json'), '{"a":1}')
  const p = readPrior(data, 'en_own')
  assert.ok(!('refused' in p))
  assert.deepEqual([p.root, p.pair, p.never, p.outcome, p.next, p.results.get('k')], ['pair', undefined, undefined, null, null, 'yes'])
  assert.deepEqual(endedSays(data, 'en_own'), { code: 0, lines: ['run en_own ended returned'] })
  assert.deepEqual(planOf(null, p, { answers: [], head: null }), { args: { a: 1 }, replay: true, says: ['the same args as the run before'] })
})

test("nor is one that runs now a pair: its result is nobody's to read, and it goes on by the commands", async () => {
  const d = desk({ plays: { checks: () => ({ output: 'yes' }) } })
  const script = path.join(tmp('engine-script-'), 'pair.js')
  fs.writeFileSync(script, "export const meta = {\n  name: 'pair',\n}\nreturn { status: await agent('p', { label: 'checks' }) === 'yes' ? 'complete' : 'stopped' }\n")
  const made = (): string[] => fs.readdirSync(runsDir(d.w.data)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5))
  assert.equal(await runCommand([script, '--cwd', d.w.dir, '--cap', '2']), 0, d.err.join('\n'))
  const [first] = made() as [string]
  const end = readPrior(d.w.data, first)
  assert.ok(!('refused' in end) && end.outcome === null && end.how === 'returned')
  assert.equal(endedSays(d.w.data, first).code, 0)
  assert.equal(await continueCommand([first]), 0, d.err.join('\n'))
  assert.deepEqual([made().length, d.calls.map((c) => c.label)], [2, ['checks']], 'its call is answered from the run before')
})
