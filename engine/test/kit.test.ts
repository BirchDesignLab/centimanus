import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { JOURNAL_FILE, readJournal } from '../src/journal.ts'
import { CONTENT_CLEAN_FROM, hasContentClean } from '../src/kit.ts'
import type { Line } from '../src/journal.ts'
import { run } from '../src/runtime.ts'
import type { RunEnd } from '../src/runtime.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { FakeReply } from '../src/seats/fake.ts'
import type { SeatRequest } from '../src/seats/types.ts'

// The kit's task script as installed in this repo, run as it is over seats that start nothing.
// The fixture is that file with one comment line changed (it named another project) and nothing
// else: no line of code differs.
const SCRIPT = path.join(import.meta.dirname, 'fixtures', 'sdd-task.js')

const sha = (n: number) => createHash('sha1').update(`c${n}`).digest('hex')
const BASE = sha(0)

// A made-up repository: each implementer or fixer makes one commit, and every other seat reports
// the head as it stands. The answers are the shapes the kit's own test harness gives.
function repo(over: Record<string, (req: SeatRequest) => FakeReply | null> = {}) {
  let n = 0
  let head = BASE
  const ids = (prompt: string) => [...prompt.matchAll(/^- \[([^\]]+)\]/gm)].map((m) => m[1])
  const guard = (req: SeatRequest) => !!(req.schema as { properties?: Record<string, unknown> })?.properties?.guardHits
  const reply = (req: SeatRequest): FakeReply => {
    const label = req.label
    const mine = over[label]?.(req)
    if (mine) return mine
    if (/^verify-head/.test(label)) return { output: { revParse: `${head}\n`, catFile: `EXISTS ${head}\n` } }
    if (/^(implementer|fixer)/.test(label)) {
      head = sha(++n)
      return { output: { status: 'DONE', commits: [{ sha: head, subject: `commit ${n}` }], head, testSummary: '3/3 passing', concerns: [], questions: [], declined: [] } }
    }
    if (label === 'review') return { output: { verdict: 'pass', findings: [], cannotVerify: [] } }
    if (/^gate/.test(label)) return { output: { ok: true, head, problems: [], ...(guard(req) ? { guardHits: [] } : {}) } }
    if (/^re-review/.test(label)) return { output: { verdicts: ids(req.prompt).map((id) => ({ id, verdict: 'ADDRESSED', evidence: 'a.ts:1' })), newFindings: [], outOfScope: [] } }
    throw new Error(`no answer made up for ${label}`)
  }
  return { reply, head: () => head }
}

const args = () => ({ task: 7, title: 'Add the widget', repoDir: 'C:\\repo', branch: 'main', base: BASE, briefPath: 'C:/w/task-7-brief.md', reportPath: 'C:/w/task-7-report.md', workDir: 'C:/w', scratchRoot: 'C:/w/scratch', runLabel: 'p-t7' })

async function go(reply: (req: SeatRequest) => FakeReply) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-kit-'))
  const seat = fakeSeat('claude', reply)
  const end: RunEnd = await run({ runId: 'en_kit', script: SCRIPT, args: args(), argsFile: null, seats: { claude: seat }, seatMap: {}, cap: 50, runDir: dir, cwd: dir, extraDirs: [], timeoutMs: 5000, say: () => {} })
  const lines = readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'))
  const of = (type: string) => lines.filter((l) => l.type === type)
  assert.equal(end.how, 'returned')
  const result = (end as { result: Record<string, any> }).result
  return { result, lines, of, labels: of('agent_reserved').map((l) => String(l.label)), seat }
}

// Each call is in the journal once: one reservation, one start and one end under its key.
function once(of: (type: string) => Line[]): void {
  const keys = of('agent_reserved').map((l) => l.key)
  assert.equal(new Set(keys).size, keys.length)
  for (const type of ['agent_start', 'agent_end']) assert.deepEqual(of(type).map((l) => l.key).sort(), [...keys].sort())
}

test("the kit's task script over seats that pass: complete, and the count of agents it called", async () => {
  const git = repo()
  const r = await go(git.reply)
  assert.equal(r.result.status, 'complete')
  assert.deepEqual(r.labels.sort(), ['gate-0', 'implementer', 'review', 'verify-head-impl'])
  assert.equal(r.result.agents, 4)
  assert.equal(r.result.head, git.head())
  once(r.of)
  // The script's own choices of model and effort reach the seat; the verifying seat is Haiku with no effort.
  const verify = r.of('agent_reserved').find((l) => l.label === 'verify-head-impl') as Line
  assert.equal(verify.model, 'haiku')
  assert.equal(verify.effort, undefined)
  // The task the script's args name is on its workflow lines, and its phases are in the journal.
  assert.equal(r.of('workflow_start')[0]?.task, 7)
  assert.ok(r.of('agent_reserved').every((l) => typeof l.phase === 'string' && l.phase))
})

test("the kit's task script with a review that says no once: one fix round, then complete, each call in the journal once", async () => {
  const finding = { id: 'Q1', severity: 'important', file: 'src/a.ts', line: '3', summary: 'problem Q1', fix: 'fix it', planMandated: false, contestsRuling: '', kind: 'quality' }
  const git = repo({ review: () => ({ output: { verdict: 'fail', findings: [finding], cannotVerify: [] } }) })
  const r = await go(git.reply)
  assert.equal(r.result.status, 'complete')
  assert.equal(r.result.rounds, 1)
  // Review and the first gate run side by side, so only their order with each other may differ.
  assert.deepEqual(r.labels.slice(0, 2), ['implementer', 'verify-head-impl'])
  assert.deepEqual(r.labels.slice(2, 4).sort(), ['gate-0', 'review'])
  assert.deepEqual(r.labels.slice(4), ['fixer-r1', 'verify-head-r1', 're-review-r1', 'gate-r1'])
  assert.equal(r.result.agents, 8)
  assert.equal(r.result.head, git.head())
  once(r.of)
})

test("a failed agent returns nothing to the kit's script, and the script's own stop is the result", async () => {
  const git = repo({ implementer: () => ({ fail: 'the window is used up', usage: null }) })
  const r = await go(git.reply)
  assert.equal(r.result.status, 'stopped')
  assert.equal(r.result.stopped, 'implementer')
  assert.deepEqual(r.labels, ['implementer'])
  const ended = r.of('agent_end')[0] as Line
  assert.equal(ended.ok, false)
  assert.equal(ended.error, 'the window is used up')
  // The run itself returned: a stop is the script's answer, not the engine's failure.
  assert.equal(r.lines.at(-1)?.how, 'returned')
})

test("the kit's result is read: what happened and what to do next are on the run's last line", async () => {
  const done = await go(repo().reply)
  assert.deepEqual([done.lines.at(-1)?.next, (done.lines.at(-1)?.outcome as { what: string }).what], ['nothing', 'complete'])
  const stopped = await go(repo({ implementer: () => ({ fail: 'the window is used up', usage: null }) }).reply)
  const last = stopped.lines.at(-1) as Line
  assert.equal(last.how, 'returned', 'returned is how it ended; the reading says what that means')
  assert.equal(last.next, 'answer')
  assert.deepEqual(last.outcome, { what: 'stopped', stopPoint: 'implementer', questions: 1, escalated: 0, parked: 0, head: BASE })
})

// One recorded journal is a fixture on both sides: the server's tests read it as the inbox would,
// and this test holds that the engine still writes those shapes. The values differ run to run
// (times, keys, folders); the line types in order and each line's field names do not.
//   UPDATE_ENGINE_FIXTURE=1 npm test    writes it again, scrubbed of this machine's folders.
test("the journal the server's tests read is the journal the engine writes", async () => {
  const file = path.join(import.meta.dirname, '..', '..', 'server', 'test', 'fixtures', 'engine-run', 'journal.jsonl')
  const finding = { id: 'Q1', severity: 'important', file: 'src/a.ts', line: '3', summary: 'problem Q1', fix: 'fix it', planMandated: false, contestsRuling: '', kind: 'quality' }
  const r = await go(repo({ review: () => ({ output: { verdict: 'fail', findings: [finding], cannotVerify: [] } }) }).reply)
  const shape = (lines: Line[]) => lines.map((l) => `${l.type}: ${Object.keys(l).filter((k) => l[k] !== undefined).sort().join(' ')}`)
  // Review and the first gate run side by side, so their lines may interleave either way.
  const settled = (lines: Line[]) => shape(lines).sort()
  if (process.env.UPDATE_ENGINE_FIXTURE) {
    const runDir = String(r.lines[0]?.cwd)
    const scrub = (s: string) => s.replaceAll(JSON.stringify(runDir).slice(1, -1), 'C:/work/run').replaceAll(JSON.stringify(path.resolve(import.meta.dirname, '..', '..')).slice(1, -1), 'C:/work/onetool').replace(/"pid":\d+/g, '"pid":4242')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, r.lines.map((l) => `${scrub(JSON.stringify(l))}\n`).join(''))
  }
  const kept = readJournal(fs.readFileSync(file, 'utf8'))
  assert.deepEqual(settled(r.lines), settled(kept))
  assert.equal(kept.length, r.lines.length)
})

test("a kit judges a tree by content from 1.7.2, by its script's own manifest, and not before or without a version", () => {
  const at = (version: string | null): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-clean-'))
    const script = path.join(dir, 'sdd-task.js')
    fs.writeFileSync(script, '')
    if (version !== null) fs.writeFileSync(path.join(dir, 'sdd-kit.json'), JSON.stringify({ version }))
    return script
  }
  assert.equal(CONTENT_CLEAN_FROM, '1.7.2')
  for (const v of ['1.7.2', '1.7.7', '1.10.0', '2.0.0']) assert.equal(hasContentClean(at(v)), true, v)
  for (const v of ['1.7.1', '1.7.0', '0.2.1', 'next']) assert.equal(hasContentClean(at(v)), false, v)
  assert.equal(hasContentClean(at(null)), false, 'no version: the old check stays')
})
