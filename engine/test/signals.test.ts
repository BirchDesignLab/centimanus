// Feedback signals: what a run writes for tare's digest, in the shared format (v1,
// https://github.com/BirchDesignLab/tare/blob/master/docs/feedback-format.md). The mapper is pure:
// journal lines in, drafts out. The writer appends them to the run's own file and never throws.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import type { Line } from '../src/journal.ts'
import { EMITTER, SOURCE, feedbackFile, feedbackOps, feedbackWriter, projectFromRemote, signalMapper, toRecord, versionOf, writeDied } from '../src/signals.ts'
import type { Draft, FeedbackRecord } from '../src/signals.ts'
import { tmp } from './helpers.ts'

let seq = 0
const at = '2026-12-18T12:00:00.000Z'
const line = (type: string, data: Record<string, unknown> = {}): Line => ({ seq: ++seq, t: at, type, ...data })
const sigs = (ds: Draft[]): string[] => ds.map((d) => d.signature)

// A mapper fed a kit task's calls: the trail is sdd-task's under a wave, as the runtime writes it.
const TASK = 'sdd-wave/sdd-task#1'
function fed(lines: Line[]): Draft[] {
  const m = signalMapper('en_sig1')
  return lines.flatMap((l) => m.line(l))
}
const reserved = (key: string, label: string, seat = 'claude', trail = TASK, attempt = 1): Line => line('agent_reserved', { key, trail, label, seat, attempt })
const ended = (key: string, data: Record<string, unknown>): Line => line('agent_end', { key, attempt: 1, ok: true, denials: 0, ...data })

// ---------- each signature from a crafted event ----------

test('seat:failed: a call that failed, with its code from the seat, not from the error text', () => {
  const got = fed([
    reserved('a', 'implementer'), ended('a', { ok: false, failure: 'timeout', error: 'timed out after 1800s' }),
    reserved('b', 'review', 'codex'), ended('b', { ok: false, failure: 'refused-start', error: 'codex could not be started' }),
    reserved('c', 'x'), ended('c', { ok: false, failure: 'unread', error: 'the result has no structured output' }),
    reserved('d', 'y'), ended('d', { ok: false, failure: 'exit', error: 'claude exited 1' }),
  ])
  assert.deepEqual(got.map((d) => [d.signature, d.detail?.code, d.vendor]), [['seat:failed', 'timeout', 'claude'], ['seat:failed', 'refused-start', 'codex'], ['seat:failed', 'unread', 'claude'], ['seat:failed', 'exit', 'claude']])
})

test('seat:failed: an error text that names a timeout gives no code: codes come only from the seat', () => {
  const got = fed([reserved('a', 'implementer'), ended('a', { ok: false, error: 'timed out after 60s' })])
  assert.deepEqual(sigs(got), ['seat:failed'])
  assert.equal(got[0]?.detail?.code, undefined)
})

test('a call the engine ended is not a failed seat: the run says why it stopped', () => {
  assert.deepEqual(fed([reserved('a', 'x'), ended('a', { ok: false, failure: 'ended', error: 'ended by the engine' })]), [])
})

test('usage:wall: a call the vendor refused for usage, with the vendor, and not also a failed seat', () => {
  const got = fed([reserved('a', 'review', 'codex'), ended('a', { ok: false, wall: true, failure: 'exit', error: 'usage limit' })])
  assert.deepEqual(got.map((d) => [d.signature, d.vendor]), [['usage:wall', 'codex']])
})

test('seat:refused-tool: Claude only, counted; Codex says none and a zero is nothing', () => {
  const got = fed([
    reserved('a', 'x', 'claude'), ended('a', { denials: 3 }),
    reserved('b', 'y', 'codex'), ended('b', { denials: null }),
    reserved('c', 'z', 'claude'), ended('c', { denials: 0 }),
  ])
  assert.deepEqual(got.map((d) => [d.signature, d.count, d.vendor]), [['seat:refused-tool', 3, 'claude']])
})

test('context:peak: at or above the runtime warning line only, with the percent', () => {
  const got = fed([
    reserved('a', 'x'), ended('a', { context: { peak: 160_000, window: 200_000 } }),
    reserved('b', 'y'), ended('b', { context: { peak: 159_000, window: 200_000 } }),
    reserved('c', 'z'), ended('c', { context: { peak: 190_000, window: null } }),
  ])
  assert.deepEqual(got.map((d) => [d.signature, d.detail?.pct]), [['context:peak', 80]])
})

test("gate:red: the kit's gate said not ok, or flagged gate weakening; a green gate is nothing", () => {
  const got = fed([
    reserved('a', 'gate-0'), ended('a', { output: { ok: false, head: 'h', problems: ['npm test failed in C:/secret/file.ts'] } }),
    reserved('b', 'gate-r2'), ended('b', { output: { ok: true, head: 'h', problems: [], guardHits: ['x.ts:1: skip'] } }),
    reserved('c', 'gate-r1'), ended('c', { output: { ok: true, head: 'h', problems: [] } }),
  ])
  assert.deepEqual(got.map((d) => [d.signature, d.tool, d.detail?.round, d.detail?.problems, d.detail?.guardHits]), [['gate:red', 'kit', 0, 1, 0], ['gate:red', 'kit', 2, 0, 1]])
})

test("gate:red: the kit's review failing is the review gate", () => {
  const got = fed([reserved('a', 'review'), ended('a', { output: { verdict: 'fail', findings: [], cannotVerify: [] } }), reserved('b', 'review'), ended('b', { output: { verdict: 'pass', findings: [], cannotVerify: [] } })])
  assert.deepEqual(got.map((d) => [d.signature, d.detail?.gate, d.tool]), [['gate:red', 'review', 'kit']])
})

test("a gate label outside the kit's task is not the kit's gate", () => {
  assert.deepEqual(fed([reserved('a', 'gate-0', 'claude', 'labels'), ended('a', { output: { ok: false, problems: [] } })]), [])
})

test('review:fix-rounds: only past one round, when the task ends, from the rounds its fixers ran', () => {
  const two = fed([reserved('a', 'fixer-r1'), ended('a', {}), reserved('b', 'fixer-r2'), ended('b', {}), line('workflow_end', { trail: TASK, how: 'returned' })])
  assert.deepEqual(two.map((d) => [d.signature, d.detail?.rounds, d.tool]), [['review:fix-rounds', 2, 'kit']])
  const one = fed([reserved('a', 'fixer-pre'), ended('a', {}), reserved('b', 'fixer-r1'), ended('b', {}), line('workflow_end', { trail: TASK, how: 'returned' })])
  assert.deepEqual(one, [])
})

test('task:retry: a run the wave went on with by itself, with the attempt', () => {
  const got = fed([line('run_start', { runId: 'en_sig1', launch: { retry: 1 } })])
  assert.deepEqual(got.map((d) => [d.signature, d.detail?.attempt]), [['task:retry', 2]])
  assert.deepEqual(fed([line('run_start', { runId: 'en_sig1', launch: {} })]), [])
})

test("run:stopped: each of the engine's stop kinds, and nothing for a run that completed or that the developer ended", () => {
  const end = (data: Record<string, unknown>) => fed([line('workflow_start', { trail: 'sdd-wave' }), line('run_end', data)])
  assert.deepEqual(end({ how: 'returned', outcome: { what: 'stopped', stopPoint: 'precondition:gate-0' } }).map((d) => [d.signature, d.detail?.why, d.detail?.at, d.tool]), [['run:stopped', 'stopped', 'precondition', 'kit']])
  assert.deepEqual(end({ how: 'returned', outcome: { what: 'parked' } }).map((d) => d.detail?.why), ['parked'])
  assert.deepEqual(end({ how: 'returned', outcome: { what: 'stopped', stopPoint: 'some/other thing' } }).map((d) => d.detail?.at), ['other'])
  for (const how of ['precondition', 'capped', 'threw', 'unkept', 'broke']) assert.deepEqual(end({ how }).map((d) => d.detail?.why), [how], how)
  assert.equal(end({ how: 'broke' })[0]?.tool, 'centimanus')
  assert.deepEqual(end({ how: 'interrupted', reason: 'the checkout was taken' }).map((d) => d.detail?.why), ['interrupted'])
  assert.deepEqual(end({ how: 'interrupted' }), [], 'ended by the developer')
  assert.deepEqual(end({ how: 'returned', outcome: { what: 'complete' } }), [])
  assert.deepEqual(end({ how: 'returned' }), [])
})

test('room:held: a call that waited, with its minutes, and a launch or call refused', () => {
  const m = signalMapper('en_sig1')
  assert.deepEqual(m.held({ at, vendor: 'codex', minutes: 12.4, refused: false }).map((d) => [d.signature, d.vendor, d.detail?.minutes, d.detail?.refused]), [['room:held', 'codex', 12, false]])
  assert.deepEqual(m.held({ at, vendor: 'claude', minutes: null, refused: true }).map((d) => [d.signature, d.detail?.minutes, d.detail?.refused]), [['room:held', undefined, true]])
})

// ---------- privacy ----------

test('privacy: free text in the events (a path, a branch, a prompt) appears in no record', () => {
  const secret = ['C:/Users/someone/acme/src/payroll.ts', 'feature/acme-payroll-export', 'Implement the payroll export for Acme Corp', 'sk-live-abc123']
  const m = signalMapper('en_sig1')
  const lines: Line[] = [
    line('run_start', { runId: 'en_sig1', cwd: secret[0], script: secret[0], launch: { retry: 2, addDirs: [secret[0]] } }),
    line('preflight_ok', { repo: secret[0], branch: secret[1] }),
    line('workflow_start', { trail: 'sdd-task', script: secret[0] }),
    line('log', { trail: 'sdd-task', message: `${secret[2]} on ${secret[1]}` }),
    line('agent_reserved', { key: 'a', trail: 'sdd-task', label: secret[1], seat: 'claude', attempt: 1, outDir: secret[0] }),
    line('agent_end', { key: 'a', ok: false, failure: 'exit', error: `${secret[2]} ${secret[3]} at ${secret[0]}`, denials: 2, context: { peak: 99, window: 100 } }),
    line('agent_reserved', { key: 'g', trail: 'sdd-task', label: 'gate-0', seat: 'codex', attempt: 1 }),
    line('agent_end', { key: 'g', ok: true, output: { ok: false, head: secret[1], problems: [secret[2], secret[0]] } }),
    line('agent_reserved', { key: 'f', trail: 'sdd-task', label: 'fixer-r3', seat: 'claude', attempt: 1 }),
    line('workflow_end', { trail: 'sdd-task', how: 'threw', error: secret[2] }),
    line('run_end', { how: 'returned', outcome: { what: 'stopped', stopPoint: secret[1], problem: secret[2] }, error: secret[3] }),
  ]
  const drafts = lines.flatMap((l) => m.line(l))
  assert.ok(drafts.length >= 6, JSON.stringify(drafts))
  const records = drafts.map((d, i) => toRecord(d, { id: `en_sig1:${i + 1}`, run: 'en_sig1', version: '0.1.0+abc1234', project: null }))
  for (const r of records) {
    const { ref: _ref, ...shown } = r as FeedbackRecord
    const text = JSON.stringify(shown)
    for (const s of secret) assert.ok(!text.includes(s), `${s} in ${text}`)
    for (const part of ['payroll', 'acme', 'Users', 'feature/']) assert.ok(!text.toLowerCase().includes(part.toLowerCase()), `${part} in ${text}`)
  }
})

// ---------- the record ----------

test('record shape: required fields, v 1, the signature charset, text at most 200', () => {
  const r = toRecord({ at, signature: 'seat:failed', text: 'x'.repeat(500), detail: { code: 'exit' }, ref: 'en_sig1:4' }, { id: 'en_sig1:1', run: 'en_sig1', version: '0.1.0+abc1234', project: 'BirchDesignLab/centimanus' }) as FeedbackRecord
  assert.equal(r.v, 1)
  for (const k of ['v', 'id', 'at', 'source', 'version', 'run', 'signature', 'project'] as const) assert.ok(k in r, k)
  assert.equal(r.source, SOURCE)
  assert.match(r.signature, /^[a-z0-9:-]+$/)
  assert.ok((r.text as string).length <= 200)
  assert.equal(toRecord({ at, signature: 'Seat Failed!' }, { id: 'x', run: 'en_sig1', version: 'v', project: null }), null, 'a bad signature is not written')
  assert.equal(EMITTER, SOURCE.replace(/\//g, '-'))
})

test('every signature the mapper makes is in the charset, and every text is a short sentence', () => {
  const m = signalMapper('en_sig1')
  const all = [
    ...m.line(line('run_start', { launch: { retry: 1 } })),
    ...m.line(reserved('a', 'gate-0')), ...m.line(ended('a', { ok: false, failure: 'exit', denials: 4, context: { peak: 9, window: 10 } })),
    ...m.held({ at, vendor: 'codex', minutes: 3, refused: false }),
    ...m.line(line('run_end', { how: 'capped' })),
  ]
  assert.ok(all.length >= 5)
  for (const d of all) {
    assert.match(d.signature, /^[a-z0-9:-]+$/)
    assert.ok(typeof d.text === 'string' && d.text.length <= 200 && d.text.length > 0)
    for (const v of Object.values(d.detail ?? {})) assert.ok(['string', 'number', 'boolean'].includes(typeof v))
  }
})

test("project: the origin remote's owner/name, with no user or token, and nothing for a path", () => {
  assert.equal(projectFromRemote('https://github.com/BirchDesignLab/centimanus.git'), 'BirchDesignLab/centimanus')
  assert.equal(projectFromRemote('git@github.com:BirchDesignLab/tare.git'), 'BirchDesignLab/tare')
  assert.equal(projectFromRemote('https://someone:ghp_token@github.com/acme/site'), 'acme/site')
  assert.equal(projectFromRemote('ssh://git@host.example:22/acme/site.git/'), 'acme/site')
  assert.equal(projectFromRemote('C:/git/elsewhere'), null)
  assert.equal(projectFromRemote(''), null)
})

test('version: the package version and the short commit of this checkout', () => {
  assert.match(versionOf(), /^\d+\.\d+\.\d+(\+[0-9a-f]{4,})?$/)
})

// ---------- the file ----------

test('the file: <data>/feedback/<UTC month it opened>/centimanus-engine-<run id>.jsonl', () => {
  const data = tmp('engine-fb-')
  // 23:30 on the last day of November in UTC-5 is already December in UTC.
  assert.equal(feedbackFile(data, 'en_sig1', new Date('2026-12-01T04:30:00Z')), path.join(data, 'feedback', '2026-12', 'centimanus-engine-en_sig1.jsonl'))
  assert.equal(feedbackFile(data, 'en_sig1', new Date('2026-11-30T23:59:59Z')), path.join(data, 'feedback', '2026-11', 'centimanus-engine-en_sig1.jsonl'))
})

test('the writer appends as events come, one JSON line each, ids unique, and keeps the file it opened across a month', () => {
  const data = tmp('engine-fb-')
  let now = new Date('2026-11-30T23:59:00Z')
  const w = feedbackWriter({ data, runId: 'en_sig2', cwd: data, say: () => {}, version: '0.1.0+abc1234', project: 'acme/site', now: () => now })
  w.line(line('agent_reserved', { key: 'a', trail: 'x', label: 'x', seat: 'claude', attempt: 1 }))
  w.line(line('agent_end', { key: 'a', ok: false, failure: 'timeout', denials: 0 }))
  const file = path.join(data, 'feedback', '2026-11', 'centimanus-engine-en_sig2.jsonl')
  assert.equal(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length, 1, 'on disk before the run ends')
  now = new Date('2026-12-01T00:01:00Z')
  w.held({ at: now.toISOString(), vendor: 'codex', minutes: 4, refused: false })
  assert.ok(!fs.existsSync(path.join(data, 'feedback', '2026-12')), 'the month it opened in')
  const text = fs.readFileSync(file, 'utf8')
  assert.ok(text.endsWith('\n') && !text.includes('\r'))
  const recs = text.split('\n').filter(Boolean).map((l) => JSON.parse(l) as FeedbackRecord)
  assert.deepEqual(recs.map((r) => r.signature), ['seat:failed', 'room:held'])
  assert.equal(new Set(recs.map((r) => r.id)).size, 2)
  assert.deepEqual(recs.map((r) => [r.run, r.project, r.version, r.source]), [['en_sig2', 'acme/site', '0.1.0+abc1234', SOURCE], ['en_sig2', 'acme/site', '0.1.0+abc1234', SOURCE]])
})

test('a write that fails loses only itself, never throws, and is said once', () => {
  const data = tmp('engine-fb-')
  const said: string[] = []
  const w = feedbackWriter({ data, runId: 'en_sig3', cwd: data, say: (l) => said.push(l), version: 'v', project: null })
  const was = feedbackOps.append
  let fail = true
  feedbackOps.append = (file, text) => {
    if (fail) throw new Error('the disk said no')
    was(file, text)
  }
  try {
    for (let i = 0; i < 3; i++) w.line(line('run_end', { how: 'capped' }))
    fail = false
    w.line(line('run_end', { how: 'threw' }))
  } finally {
    feedbackOps.append = was
  }
  assert.equal(said.length, 1, said.join('\n'))
  const recs = fs.readFileSync(feedbackFile(data, 'en_sig3', new Date()), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as FeedbackRecord)
  assert.deepEqual(recs.map((r) => r.detail?.why), ['threw'], 'the next write after a failure lands')
})

test('run:died is written once into the run file, which it opens when the run had none', () => {
  const data = tmp('engine-fb-')
  const w = feedbackWriter({ data, runId: 'en_sig4', cwd: data, say: () => {}, version: 'v', project: 'acme/site', now: () => new Date('2026-10-15T00:00:00Z') })
  w.line(line('run_end', { how: 'capped' }))
  const file = path.join(data, 'feedback', '2026-10', 'centimanus-engine-en_sig4.jsonl')
  assert.equal(writeDied(data, 'en_sig4', data, { version: 'v', project: 'acme/site' }), 'written')
  assert.equal(writeDied(data, 'en_sig4', data, { version: 'v', project: 'acme/site' }), 'already')
  const recs = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as FeedbackRecord)
  assert.deepEqual(recs.map((r) => r.signature), ['run:stopped', 'run:died'])
  assert.equal(recs[1]?.tool, 'centimanus')
  assert.equal(writeDied(data, 'en_none', data, { version: 'v', project: null }), 'written')
  assert.equal(writeDied(data, 'bad/id', data, { version: 'v', project: null }), 'failed')
})
