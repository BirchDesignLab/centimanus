import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { take } from '../src/checkout.ts'
import type { Lock } from '../src/checkout.ts'
import { ownerOf } from '../src/main.ts'
import { keepRun } from '../src/keep.ts'
import { runsDir } from '../src/paths.ts'
import { BRIEF_SCRIPT } from '../src/seatcommit.ts'
import { POLL_MS, endedSays, parseWait, seenOf, waitFor } from '../src/wait.ts'
import type { Owner, Seen, WaitDeps } from '../src/wait.ts'
import { sh, tmp } from './helpers.ts'

// ---------- usage ----------
test('wait takes a run id and, if named, minutes above 0', () => {
  assert.deepEqual(parseWait(['en_a']), { runId: 'en_a', timeoutMin: null })
  assert.deepEqual(parseWait(['en_a', '--timeout-min', '7.5']), { runId: 'en_a', timeoutMin: 7.5 })
  assert.throws(() => parseWait([]), /usage: npm run engine -- wait <run id>/)
  for (const bad of ['0', '-1', 'soon', '']) assert.throws(() => parseWait(['en_a', '--timeout-min', bad]), /--timeout-min must be minutes above 0/, bad)
  assert.throws(() => parseWait(['en_a', '--timeout-min']), /--timeout-min must be minutes above 0/)
  assert.throws(() => parseWait(['en_a', 'en_b']), /unexpected argument en_b/)
  assert.throws(() => parseWait(['en_a', '--soon']), /unknown option --soon/)
})

// ---------- the loop, with what it reads given ----------
// `seen` and `owner` are read in turn from the lists; the last entry holds from there on.
function deps(seen: Seen[], owner: Owner[], ended = { code: 0, lines: ['run en_a ended returned', 'complete'] }) {
  let t = 0
  const said: string[] = []
  const slept: number[] = []
  const read = { seen: 0, owner: 0 }
  const d: WaitDeps = {
    seen: () => seen[Math.min(read.seen++, seen.length - 1)] as Seen,
    owner: async () => owner[Math.min(read.owner++, owner.length - 1)] as Owner,
    ended: () => ended,
    sleep: async (ms) => {
      slept.push(ms)
      t += ms
    },
    now: () => t,
    say: (l) => said.push(l),
  }
  return { d, said, slept, read }
}

test('a run that has ended is said at once, as its own command says it, with its code', async () => {
  const w = deps([{ is: 'ended' }], ['gone'], { code: 3, lines: ['run en_a ended returned', 'returned with part of the brief not done'] })
  assert.equal(await waitFor({ runId: 'en_a', timeoutMin: null }, w.d), 3)
  assert.deepEqual(w.said, ['run en_a ended returned', 'returned with part of the brief not done'])
  assert.equal(w.read.owner, 0, 'an ended run is not asked after')
})

test('a running run is waited on, said once, polled, and said when it ends', async () => {
  const w = deps([{ is: 'open' }, { is: 'open' }, { is: 'open' }, { is: 'ended' }], ['running'])
  assert.equal(await waitFor({ runId: 'en_a', timeoutMin: null }, w.d), 0)
  assert.deepEqual(w.said, ['run en_a is running; waiting for it to end', 'run en_a ended returned', 'complete'])
  assert.deepEqual(w.slept, [POLL_MS, POLL_MS, POLL_MS])
})

test('a run that wrote its end and then let go of its checkout is ended, not died', async () => {
  const w = deps([{ is: 'open' }, { is: 'ended' }], ['gone'])
  assert.equal(await waitFor({ runId: 'en_a', timeoutMin: null }, w.d), 0)
  assert.ok(!w.said.some((l) => /died/.test(l)), w.said.join('\n'))
})

test('a run with no end whose checkout nobody holds died: said, with what to look at, exit 4', async () => {
  const w = deps([{ is: 'open' }], ['running', 'running', 'gone'])
  assert.equal(await waitFor({ runId: 'en_a', timeoutMin: null }, w.d), 4)
  assert.deepEqual(w.said.slice(1), ['run en_a died: its journal has no end and no process holds its checkout', 'see what it left: npm run engine -- clear en_a'])
})

test('a run whose folder is gone, with nobody holding it, is said to have lost its journal, not to have died; exit 4', async () => {
  const w = deps([{ is: 'open', missing: 'C:/w/sandbox/engine/en_a' }], ['gone'])
  assert.equal(await waitFor({ runId: 'en_a', timeoutMin: null }, w.d), 4)
  assert.equal(w.said[0], 'run en_a: its journal is not in C:/w/sandbox/engine/en_a and no process holds its checkout: its folder was removed, or it never began')
})

test('a run still running at --timeout-min is said so, exit 5; the last sleep is cut to the limit', async () => {
  const w = deps([{ is: 'open' }], ['running'])
  assert.equal(await waitFor({ runId: 'en_a', timeoutMin: 0.1 }, w.d), 5)
  assert.deepEqual(w.said, ['run en_a is running; waiting for it to end (at most 0.1 min)', 'run en_a is still running after 0.1 min'])
  assert.equal(w.slept.reduce((a, b) => a + b, 0), 6000, 'it waits the 6 seconds and no more')
})

test('no such run is said, exit 2, and nothing is waited on', async () => {
  const w = deps([{ is: 'refused', why: 'no run en_x is registered under d' }], ['running'])
  assert.equal(await waitFor({ runId: 'en_x', timeoutMin: null }, w.d), 2)
  assert.deepEqual(w.said, ['no run en_x is registered under d'])
  assert.deepEqual(w.slept, [])
})

// ---------- what it reads from a real data folder ----------
const T = '2026-12-18T12:00:00.000Z'
function folder() {
  const data = tmp('engine-wait-data-')
  fs.mkdirSync(runsDir(data), { recursive: true })
  return {
    data,
    run(runId: string, lines: Array<Record<string, unknown>>, result?: unknown): string {
      const runDir = path.join(data, 'runs', runId)
      fs.mkdirSync(runDir, { recursive: true })
      fs.writeFileSync(path.join(runsDir(data), `${runId}.json`), JSON.stringify({ runId, runDir, repo: data, lock: null }))
      fs.writeFileSync(path.join(runDir, 'journal.jsonl'), lines.map((l, i) => JSON.stringify({ seq: i + 1, t: T, ...l })).join('\n') + '\n')
      if (result !== undefined) fs.writeFileSync(path.join(runDir, 'result.json'), JSON.stringify(result))
      return runDir
    },
  }
}
const begin = (runId: string, script: string) => [{ type: 'run_start', runId, script, cwd: 'C:/repo', cap: 2, pid: 1 }, { type: 'preflight_ok' }]

test('seen: ended when its journal has an end, open when not (or not written yet), refused when there is no such run', () => {
  const f = folder()
  f.run('en_done', [...begin('en_done', BRIEF_SCRIPT), { type: 'run_end', how: 'returned' }])
  f.run('en_live', begin('en_live', BRIEF_SCRIPT))
  fs.writeFileSync(path.join(runsDir(f.data), 'en_new.json'), JSON.stringify({ runId: 'en_new', runDir: path.join(f.data, 'runs', 'en_new') }))
  assert.deepEqual(seenOf(f.data, 'en_done'), { is: 'ended' })
  assert.deepEqual(seenOf(f.data, 'en_live'), { is: 'open' })
  assert.deepEqual(seenOf(f.data, 'en_new'), { is: 'open', missing: path.join(f.data, 'runs', 'en_new') }, 'registered, its journal not there yet: its owner decides')
  assert.match((seenOf(f.data, 'en_none') as { why: string }).why, /no run en_none is registered/)
  assert.match((seenOf(f.data, '../x') as { why: string }).why, /is not a run id/)
})

test('ended: a brief that left work is 3 and says so; one that left nothing is 0; a kit run stopped is 3; a precondition stop is 3', () => {
  const f = folder()
  const left = { what: 'stopped', stopPoint: 'LEFT', problem: 'the small towns', questions: 0, escalated: 0, parked: 0 }
  f.run('en_left', [...begin('en_left', BRIEF_SCRIPT), { type: 'run_end', how: 'returned', outcome: left, next: 'answer' }], 'Did some.\nLEFT: the small towns')
  const a = endedSays(f.data, 'en_left')
  assert.equal(a.code, 3)
  assert.equal(a.lines[0], 'run en_left ended returned')
  assert.ok(a.lines.includes('  left: the small towns'), a.lines.join('\n'))

  f.run('en_full', [...begin('en_full', BRIEF_SCRIPT), { type: 'run_end', how: 'returned', outcome: { what: 'complete', questions: 0, escalated: 0, parked: 0 }, next: 'nothing' }], 'Did it.\nLEFT: nothing')
  assert.equal(endedSays(f.data, 'en_full').code, 0)

  const stop = { what: 'stopped', stopPoint: 'implementer', task: 2, questions: 1, escalated: 0, parked: 0 }
  f.run('en_kit', [...begin('en_kit', 'C:/kit/sdd-wave.js'), { type: 'run_end', how: 'returned', outcome: stop, next: 'answer' }], { status: 'stopped', stop: { task: 2, stopped: 'implementer', questions: ['which?'] } })
  const k = endedSays(f.data, 'en_kit')
  assert.equal(k.code, 3)
  assert.ok(k.lines.includes('  it asks: which?'), k.lines.join('\n'))

  f.run('en_pre', [{ type: 'run_start', runId: 'en_pre', script: BRIEF_SCRIPT, cwd: 'C:/repo', cap: 2 }, { type: 'preflight_failed', reasons: ['Claude is signed out'] }, { type: 'run_end', how: 'precondition' }])
  const p = endedSays(f.data, 'en_pre')
  assert.equal(p.code, 3)
  assert.match(p.lines[0] ?? '', /^run en_pre ended: .*stopped at precondition/)
})

test('a run whose folder was removed after it ended is read from its kept copy: wait says its real outcome, not exit 4 (#120)', async () => {
  const f = folder()
  const stop = { what: 'stopped', stopPoint: 'implementer', task: 2, questions: 1, escalated: 0, parked: 0 }
  const runDir = f.run('en_gone', [...begin('en_gone', 'C:/kit/sdd-wave.js'), { type: 'run_end', how: 'returned', outcome: stop, next: 'answer' }], { status: 'stopped', stop: { task: 2, stopped: 'implementer', questions: ['which?'] } })
  assert.ok('kept' in keepRun(f.data, 'en_gone', runDir))
  fs.rmSync(runDir, { recursive: true, force: true })
  assert.deepEqual(seenOf(f.data, 'en_gone'), { is: 'ended' })
  const said: string[] = []
  const code = await waitFor({ runId: 'en_gone', timeoutMin: null }, {
    seen: (id) => seenOf(f.data, id), owner: (id) => ownerOf(f.data, id), ended: (id) => endedSays(f.data, id),
    sleep: async () => {}, now: () => 0, say: (l) => said.push(l),
  })
  assert.equal(code, 3, said.join('\n'))
  assert.equal(said[0], 'run en_gone ended returned')
  assert.ok(said.includes('  it asks: which?'), said.join('\n'))
})

// ---------- whether it lives: the pipe its owner holds ----------
test('the owner: running while a process holds the run\'s checkout and says it is that run; gone once it lets go, or when another run holds it', async () => {
  const data = tmp('engine-wait-owner-')
  const repo = tmp('engine-wait-repo-')
  sh(repo, 'init', '-q', '.')
  const lock = (runId: string): Lock => ({ runId, repo, runDir: path.join(repo, 'sandbox', 'engine', runId), pid: process.pid, startedAt: T, touchedAt: T })
  assert.equal(await ownerOf(data, 'en_one'), 'gone', 'no lock: nobody holds it')
  const held = await take(data, lock('en_one'))
  if ('refused' in held) return assert.fail(held.refused)
  try {
    assert.equal(await ownerOf(data, 'en_one'), 'running')
    assert.equal(await ownerOf(data, 'en_two'), 'gone', 'another run holds the checkout: not this one')
  } finally {
    await held.letGo()
  }
  assert.equal(await ownerOf(data, 'en_one'), 'gone')
})
