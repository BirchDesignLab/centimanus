import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { briefArgs, briefOutcome, finishLines } from '../src/brief.ts'
import { resultsOf } from '../src/continue.ts'
import { ROOT } from '../src/paths.ts'
import { run } from '../src/runtime.ts'
import type { SeatMap } from '../src/runtime.ts'
import { BUILD_LABEL, MESSAGE_FILE, READER_LABEL, commitForSeat, commitModeOf, engineCommits, headOf, readOnlyBrief, readOnlyCall, treeAt, webBrief, webCall } from '../src/seatcommit.ts'
import { readerRefusal } from '../src/seats/types.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { Seat, SeatRequest, SeatResult } from '../src/seats/types.ts'
import { fixture, tmp } from './helpers.ts'

// A Codex seat in a linked worktree cannot commit (scripts/probes/codex-worktree-commit.mjs): the
// engine commits for a build seat when it returns. Real git, throwaway repos, fake seats.

const sh = (cwd: string, ...a: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

// A main checkout and a linked worktree of it. sandbox/ is ignored.
function worktree(): { main: string; wt: string; msg: string } {
  const base = tmp('engine-sc-')
  const main = path.join(base, 'main')
  fs.mkdirSync(main)
  sh(main, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(main, '.gitignore'), 'sandbox/\n')
  sh(main, 'add', '.')
  sh(main, 'commit', '-q', '-m', 'init')
  const wt = path.join(base, 'wt')
  sh(main, 'worktree', 'add', '-q', '-b', 'side', wt)
  const msg = path.join(wt, 'sandbox', 'out', MESSAGE_FILE)
  fs.mkdirSync(path.dirname(msg), { recursive: true })
  return { main, wt, msg }
}

test('the labels that build are the kit implementer and fixers, and nothing else', () => {
  for (const l of ['implementer', 'implementer-retry', 'implementer-continue', 'fixer-pre', 'fixer-r1', 'fixer-r4', 'fixer', 'fixer-retry']) assert.ok(BUILD_LABEL.test(l), l)
  for (const l of ['review', 're-review-r1', 'reviewer', 'ruler-review', 'gate-0', 'checker', 'verify-head-impl', 'progress-pre']) assert.equal(BUILD_LABEL.test(l), false, l)
})

test('controller mode delegates only a linked worktree Codex committer to the engine', () => {
  const call = { seatCommits: true, vendor: 'codex', args: { commit: 'controller' }, brief: false }
  for (const label of ['committer', 'committer-pre', 'committer-r1', 'committer-r12']) {
    assert.equal(engineCommits({ ...call, label }), true, label)
    assert.equal(engineCommits({ ...call, label, vendor: 'claude' }), false, label)
    assert.equal(engineCommits({ ...call, label, seatCommits: false }), false, label)
    for (const commit of ['implementer', 'none', 'engine']) {
      assert.equal(engineCommits({ ...call, label, args: { commit }, brief: commit === 'engine' }), false, commit)
    }
  }
  for (const label of ['implementer', 'fixer-pre', 'fixer-r1', 'review']) assert.equal(engineCommits({ ...call, label }), false, label)
})

test('what a seat left is staged and committed with the seat own message, the trailer last, and HEAD moves', () => {
  const { wt, msg } = worktree()
  const before = headOf(wt)
  fs.writeFileSync(path.join(wt, 'a.txt'), 'a\n')
  fs.mkdirSync(path.join(wt, 'sandbox', 'scratch'), { recursive: true })
  fs.writeFileSync(path.join(wt, 'sandbox', 'scratch', 'x.txt'), 'ignored\n')
  fs.writeFileSync(msg, 'feat(task-3): add a\n\nWhy.\n')
  const got = commitForSeat(wt, { before, label: 'implementer', messageFile: msg, trailer: 'Co-Authored-By: X <x@x>' })
  assert.equal(got.committed, true)
  if (!got.committed) return
  assert.deepEqual(got.files, ['a.txt'], 'a file git ignores is not staged')
  assert.equal(got.head, headOf(wt))
  assert.notEqual(got.head, before)
  assert.equal(sh(wt, 'log', '-1', '--format=%B').trim(), 'feat(task-3): add a\n\nWhy.\n\nCo-Authored-By: X <x@x>')
  assert.equal(sh(wt, 'status', '--porcelain'), '')
})

test('no message file: a plain line says the engine committed; a trailer already in the message is not added twice', () => {
  const a = worktree()
  fs.writeFileSync(path.join(a.wt, 'a.txt'), 'a\n')
  assert.equal(commitForSeat(a.wt, { before: headOf(a.wt), label: 'fixer-r1', messageFile: a.msg }).committed, true)
  assert.match(sh(a.wt, 'log', '-1', '--format=%s'), /^fixer-r1: changes made by a Codex seat, committed by the engine$/)
  const b = worktree()
  fs.writeFileSync(path.join(b.wt, 'b.txt'), 'b\n')
  fs.writeFileSync(b.msg, 'subject\n\nCo-Authored-By: X <x@x>\n')
  commitForSeat(b.wt, { before: headOf(b.wt), label: 'implementer', messageFile: b.msg, trailer: 'Co-Authored-By: X <x@x>' })
  assert.equal(sh(b.wt, 'log', '-1', '--format=%B').match(/Co-Authored-By/g)?.length, 1)
})

test('no commit, and the reason said: nothing changed, only ignored files changed, HEAD moved, HEAD not known', () => {
  const { wt, msg } = worktree()
  const before = headOf(wt)
  assert.deepEqual(commitForSeat(wt, { before, label: 'implementer', messageFile: msg }), { committed: false, why: 'nothing was changed' })
  fs.writeFileSync(path.join(wt, 'sandbox', 'only.txt'), 'x\n')
  assert.equal(commitForSeat(wt, { before, label: 'implementer', messageFile: msg }).committed, false)
  fs.writeFileSync(path.join(wt, 'c.txt'), 'c\n')
  assert.deepEqual(commitForSeat(wt, { before: null, label: 'implementer', messageFile: msg }), { committed: false, why: 'HEAD was not known before the call' })
  sh(wt, 'add', 'c.txt')
  sh(wt, 'commit', '-q', '-m', 'the seat did it itself')
  fs.writeFileSync(path.join(wt, 'd.txt'), 'd\n')
  const moved = commitForSeat(wt, { before, label: 'implementer', messageFile: msg })
  assert.equal(moved.committed, false)
  assert.match(moved.committed ? '' : moved.why, /HEAD moved/)
  assert.equal(sh(wt, 'status', '--porcelain'), '?? d.txt', 'left as it was')
})

function refuseCommit(main: string) {
  const hook = path.join(main, '.git', 'hooks', 'pre-commit')
  fs.mkdirSync(path.dirname(hook), { recursive: true })
  fs.writeFileSync(hook, '#!/bin/sh\necho no >&2\nexit 1\n', { mode: 0o755 })
}

test('a commit git refuses is said and not thrown', () => {
  const { main, wt, msg } = worktree()
  refuseCommit(main)
  fs.writeFileSync(path.join(wt, 'a.txt'), 'a\n')
  const got = commitForSeat(wt, { before: headOf(wt), label: 'implementer', messageFile: msg })
  assert.equal(got.committed, false)
  assert.match(got.committed ? '' : got.why, /git commit failed/)
})

test('the tree is HEAD and the count of changed or untracked paths, without ignored files; a folder git cannot read is null', () => {
  const { wt } = worktree()
  const head = headOf(wt) as string
  assert.deepEqual(treeAt(wt), { head, changed: 0 })
  fs.writeFileSync(path.join(wt, '.gitignore'), 'sandbox/\nmore/\n')
  fs.mkdirSync(path.join(wt, 'sub'))
  fs.writeFileSync(path.join(wt, 'sub', 'a.txt'), 'a\n')
  fs.writeFileSync(path.join(wt, 'sandbox', 'ignored.txt'), 'x\n')
  sh(wt, 'config', 'status.showUntrackedFiles', 'no')
  assert.deepEqual(treeAt(wt), { head, changed: 2 }, 'a setting that hides untracked files does not hide them here')
  assert.equal(treeAt(tmp('engine-nogit-')), null)
})

test('a git that takes too long is given up on at the bound, and the tree is null', () => {
  const { main } = worktree()
  // git status asks this hook what changed, and waits for it.
  fs.writeFileSync(path.join(main, '.git', 'slow.sh'), '#!/bin/sh\nsleep 6\n', { mode: 0o755 })
  sh(main, 'config', 'core.fsmonitor', '.git/slow.sh')
  const t0 = Date.now()
  assert.equal(treeAt(main, 1000), null)
  assert.ok(Date.now() - t0 < 4000, `${Date.now() - t0} ms`)
})

// ---------- in a run ----------
// A seat of the given name that leaves a file, and a message where it was told to put one, as a
// seat told not to commit would. The kit's committer answers with COMMITTED.
function leaver(name: string, cwd: string, committerReply?: unknown): Seat & { prompts: Map<string, string>; writables: boolean[] } {
  const prompts = new Map<string, string>()
  const writables: boolean[] = []
  return {
    name,
    prompts,
    writables,
    async run(req: SeatRequest): Promise<SeatResult> {
      prompts.set(req.label, req.prompt)
      writables.push(req.writable)
      fs.mkdirSync(req.outDir, { recursive: true })
      if (req.label === 'implementer') fs.writeFileSync(path.join(cwd, 'built.txt'), 'built\n')
      const committer = req.label.startsWith('committer')
      if (req.label === 'implementer' || committer) {
        const at = /^(.*commit-message\.txt)$/m.exec(req.prompt)?.[1]
        if (at) fs.writeFileSync(at, 'feat: built it\n')
      }
      const output = committer ? committerReply : { status: 'DONE', commits: [] }
      return { ok: true, output, session: null, usage: null, costUsd: null, ms: 1, denials: 0, started: true }
    },
  }
}

async function runIn(wt: string, seat: Seat, seatMap: SeatMap, seatCommits: boolean, args: unknown = {}) {
  const said: string[] = []
  const runDir = path.join(wt, 'sandbox', 'engine', 'r1')
  const end = await run({ runId: 'en_sc1', script: fixture('build-then-review.js'), args, argsFile: null, seats: { [seat.name]: seat }, seatMap, cap: 5, runDir, cwd: wt, extraDirs: [], seatCommits, timeoutMs: 5000, say: (l) => said.push(l) })
  return { end, said, runDir }
}

test('in a linked worktree a Codex build call is told not to commit, and the engine commits when it returns; a review call is neither told nor committed for', async () => {
  const { wt } = worktree()
  const seat = leaver('codex', wt)
  const before = headOf(wt)
  const got = await runIn(wt, seat, { default: { seat: 'codex', model: 'm', effort: 'high' } }, true, { trailer: 'Co-Authored-By: T <t@t>' })
  assert.equal(got.end.how, 'returned')
  assert.notEqual(headOf(wt), before)
  assert.equal(sh(wt, 'log', '-1', '--format=%B').trim(), 'feat: built it\n\nCo-Authored-By: T <t@t>')
  assert.match(seat.prompts.get('implementer') ?? '', /does not let you run `git add`/)
  assert.match(seat.prompts.get('implementer') ?? '', /status DONE, an empty commits list/)
  assert.doesNotMatch(seat.prompts.get('implementer') ?? '', /committedFiles/)
  assert.doesNotMatch(seat.prompts.get('review') ?? '', /Engine note/)
  assert.ok(got.said.some((l) => /implementer: committed [0-9a-f]{7} for the seat \(1 file\)/.test(l)), got.said.join('\n'))
  const lines = fs.readFileSync(path.join(got.runDir, 'journal.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>)
  const logged = lines.filter((l) => l.type === 'seat_commit')
  assert.equal(logged.length, 1)
  assert.deepEqual([logged[0]?.label, logged[0]?.ok, logged[0]?.files], ['implementer', true, ['built.txt']])
})

// mardiGrasMambo wave w4 (en_mxsk45el7b118fa6): the kit's verifyHead takes the build seat's head and
// commits for its own, so a reply that still says "no commits, head = base" after the engine
// committed reads as a commit someone else made, and the task stops.
test('a Codex build call the engine committed for returns the real head and the commit, and the journal keeps that reply for a continue', async () => {
  const { wt } = worktree()
  const seat = leaver('codex', wt)
  const before = headOf(wt)
  const got = await runIn(wt, seat, { default: { seat: 'codex', model: 'm', effort: 'high' } }, true)
  assert.equal(got.end.how, 'returned')
  const head = headOf(wt)
  assert.notEqual(head, before)
  const built = ((got.end as { result: unknown }).result as { built: { status: string; head: string; commits: { sha: string; subject: string }[] } }).built
  assert.equal(built.status, 'DONE')
  assert.equal(built.head, head)
  assert.deepEqual(built.commits, [{ sha: head, subject: 'feat: built it' }])
  const lines = fs.readFileSync(path.join(got.runDir, 'journal.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>)
  const sc = lines.find((l) => l.type === 'seat_commit')
  assert.deepEqual(sc?.output, built)
  assert.deepEqual(resultsOf(lines).results.get(String(sc?.key)), built, 'a continue replays the reply with the commit in it')
})

test('a reply that is not a kit work report is returned as the seat gave it, the commit made all the same', async () => {
  const { wt } = worktree()
  const seat = leaver('codex', wt)
  const odd: Seat = { ...seat, async run(req) { const r = await seat.run(req); return { ...r, output: req.label === 'implementer' ? 'done' : r.output } } }
  const got = await runIn(wt, odd, { default: { seat: 'codex', model: 'm', effort: 'high' } }, true)
  assert.equal(((got.end as { result: unknown }).result as { built: unknown }).built, 'done')
  assert.ok(got.said.some((l) => /implementer: committed [0-9a-f]{7} for the seat/.test(l)), got.said.join('\n'))
})

const pending = { committed: true, sha: '', subject: 'feat: built it', problem: '', ignored: ['sandbox/run'], failed: [], committedFiles: ['built.txt'] }

async function controller(wt: string, reply: typeof pending, label = 'committer') {
  const seat = leaver('codex', wt, reply)
  const args = { commit: 'controller', labels: ['implementer', label] }
  const runDir = path.join(wt, 'sandbox', 'run')
  const end = await run({
    runId: 'en_controller', script: fixture('labels.js'), args, argsFile: null, seats: { codex: seat },
    seatMap: { default: { seat: 'codex' } }, cap: 3, runDir, cwd: wt,
    extraDirs: [], seatCommits: true, timeoutMs: 5000, say: () => {},
  })
  assert.equal(end.how, 'returned')
  assert.doesNotMatch(seat.prompts.get('implementer') ?? '', /Engine note/)
  const lines = fs.readFileSync(path.join(runDir, 'journal.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
  const commit = lines.find((l) => l.type === 'seat_commit')
  const output = (end.result as unknown[])[1] as typeof pending
  assert.deepEqual(resultsOf(lines).results.get(String(commit?.key)), output, 'a continue replays the same committer reply')
  return { prompt: seat.prompts.get(label) ?? '', output }
}

test('each Codex committer gets the reconciliation and COMMITTED instructions', async () => {
  for (const label of ['committer', 'committer-pre', 'committer-r2']) {
    const { wt } = worktree()
    const { prompt, output } = await controller(wt, pending, label)
    assert.match(prompt, /reconcile.*ignore/i, label)
    assert.match(prompt, /do not run `git add` or `git commit`/i, label)
    assert.match(prompt, /commit-message\.txt/, label)
    assert.match(prompt, /COMMITTED.*committed: true.*sha: "".*subject.*first line/, label)
    assert.match(prompt, /committedFiles.*ignored.*failed.*problem/, label)
    assert.match(prompt, /committed: false/, label)
    assert.doesNotMatch(prompt, /status DONE|commits list/, label)
    assert.deepEqual(output, { ...pending, sha: headOf(wt) }, label)
  }
})

test("the kit gets the engine's commit and actual files even when the committer reported no commit", async () => {
  const { wt } = worktree()
  const { output } = await controller(wt, { ...pending, committed: false, subject: '', problem: 'could not stage', committedFiles: [] })
  assert.equal(sh(wt, 'show', 'HEAD:built.txt'), 'built')
  assert.equal(sh(wt, 'diff', '--name-only', '--no-renames', 'HEAD^', 'HEAD'), 'built.txt', 'the run files stay out')
  assert.deepEqual(output, { ...pending, sha: headOf(wt), subject: sh(wt, 'log', '-1', '--format=%s') })
})

test('a refused engine commit replaces the committer success with the Git problem', async () => {
  const { main, wt } = worktree()
  const before = headOf(wt)
  refuseCommit(main)
  const { output } = await controller(wt, pending)
  assert.equal(headOf(wt), before)
  assert.equal(output.committed, false)
  assert.equal(output.sha, '')
  assert.deepEqual(output.committedFiles, [])
  assert.match(output.problem, /git commit failed:.*no/s)
})

test('an implementer whose kit commit mode is none or controller gets no commit note or commit from the engine', async () => {
  for (const commit of ['none', 'controller']) {
    const { wt } = worktree()
    const seat = leaver('codex', wt)
    const before = headOf(wt)
    const got = await runIn(wt, seat, { default: { seat: 'codex' } }, true, { commit })
    assert.equal(got.end.how, 'returned', commit)
    assert.equal(headOf(wt), before, commit)
    assert.doesNotMatch(seat.prompts.get('implementer') ?? '', /Engine note/, commit)
    assert.equal(got.said.some((l) => /for the seat|no commit made/.test(l)), false, commit)
  }
  assert.equal(commitModeOf({}, false), 'implementer')
  assert.equal(commitModeOf({ commit: 'implementer' }, false), 'implementer')
  assert.equal(commitModeOf({ commit: 'bogus' }, false), 'implementer')
  assert.equal(commitModeOf(null, false), 'implementer')
})

test('outside a linked worktree, or for a Claude seat, a kit task gets no commit note or commit from the engine', async () => {
  for (const [name, on] of [['codex', false], ['claude', true]] as const) {
    const { wt } = worktree()
    const seat = leaver(name, wt)
    const before = headOf(wt)
    const got = await runIn(wt, seat, { default: { seat: name } }, on)
    assert.equal(got.end.how, 'returned', name)
    assert.equal(headOf(wt), before, name)
    assert.doesNotMatch(seat.prompts.get('implementer') ?? '', /Engine note/, name)
    assert.equal(got.said.some((l) => /for the seat|no commit made/.test(l)), false, name)
  }
})

// ---------- the brief: the engine commits for any build seat, on either vendor, in any checkout ----------
// The bundled workflow, with the args `brief` builds. One call: `implementer` when writable (commit:
// engine), `reviewer` when read-only (commit: none, writable: false).
const BRIEF = path.join(ROOT, 'engine', 'workflows', 'brief.js')
const writableArgs = (extra: Record<string, unknown> = {}) => ({ ...briefArgs({ readOnly: false, name: 'A brief' }, 'Do the thing.'), ...extra })
const readOnlyArgs = () => briefArgs({ readOnly: true, name: 'A look' }, 'Look at the thing.')

// A fake seat that changes a file in the tree, and writes the commit message where it was told to,
// when it is told to; with `change` false it changes nothing.
function builder(name: string, cwd: string, o: { change: boolean; message?: string }) {
  return fakeSeat(name, (req) => {
    const at = /^(.*commit-message\.txt)$/m.exec(req.prompt)?.[1]
    if (at && o.message) {
      fs.mkdirSync(path.dirname(at), { recursive: true })
      fs.writeFileSync(at, o.message)
    }
    return { output: 'done', ...(o.change ? { write: { file: path.join(cwd, 'built.txt'), text: 'built\n' } } : {}) }
  })
}

async function runBrief(cwd: string, seat: Seat, args: unknown, seatCommits: boolean) {
  const said: string[] = []
  const runDir = path.join(cwd, 'sandbox', 'engine', 'rb')
  const end = await run({ runId: 'en_br1', script: BRIEF, args, argsFile: null, seats: { [seat.name]: seat }, seatMap: { default: { seat: seat.name, model: 'm', effort: 'high' } }, cap: 5, runDir, cwd, extraDirs: [], seatCommits, timeoutMs: 5000, say: (l) => said.push(l) })
  const journal = fs.readFileSync(path.join(runDir, 'journal.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>)
  return { end, said, runDir, journal }
}

const finishOf = (end: Awaited<ReturnType<typeof run>>) => (end.how === 'returned' ? end.finish : undefined)

test('commit mode engine is named by the args, and the kit modes are read as before', () => {
  assert.equal(commitModeOf({ commit: 'engine' }, true), 'engine')
  assert.equal(commitModeOf(writableArgs(), true), 'engine')
  assert.equal(commitModeOf(readOnlyArgs(), true), 'none')
  assert.equal(commitModeOf({ commit: 'none' }, true), 'none')
  assert.equal(commitModeOf({ commit: 'controller' }, true), 'controller')
  assert.equal(commitModeOf({}, true), 'implementer')
  assert.equal(commitModeOf({ commit: 'engine' }, false), 'implementer', 'another script that names engine is the kit default')
  assert.equal(readOnlyBrief(readOnlyArgs(), true), true)
  assert.equal(readOnlyBrief(readOnlyArgs(), false), false, 'another script is never read-only')
  assert.equal(readOnlyBrief({ commit: 'none' }, true), false, 'the kit none mode is not a read-only brief')
  assert.equal(readOnlyBrief(writableArgs(), true), false)
  assert.equal(readOnlyBrief(null, true), false)
})

test('in engine mode the engine commits for a Claude or a Codex seat, in a plain checkout and in a linked worktree: one behavior everywhere', async () => {
  for (const vendor of ['claude', 'codex']) {
    for (const place of ['plain', 'worktree'] as const) {
      const w = worktree()
      const cwd = place === 'plain' ? w.main : w.wt
      const seat = builder(vendor, cwd, { change: true, message: 'feat: did the thing\n' })
      const before = headOf(cwd)
      // seatCommits is what main.ts sets for a linked worktree; engine mode does not depend on it.
      const got = await runBrief(cwd, seat, writableArgs({ trailer: 'Co-Authored-By: T <t@t>' }), place === 'worktree')
      const at = `${vendor} in a ${place}`
      assert.equal(got.end.how, 'returned', at)
      assert.notEqual(headOf(cwd), before, at)
      assert.equal(sh(cwd, 'log', '-1', '--format=%B').trim(), 'feat: did the thing\n\nCo-Authored-By: T <t@t>', at)
      assert.equal(sh(cwd, 'status', '--porcelain'), '', at)
      const prompt = seat.calls[0]?.prompt ?? ''
      assert.match(prompt, /Do the thing\./, at)
      assert.match(prompt, /never encode, split or disguise a value to pass a check\./, at)
      assert.match(prompt, /do not run `git add` or `git commit`/, at)
      assert.match(prompt, /commit-message\.txt$/m, at)
      assert.doesNotMatch(prompt, /worktree/, `${at}: the note is not about worktrees`)
      assert.ok(got.said.some((l) => /implementer: committed [0-9a-f]{7} for the seat \(1 file\)/.test(l)), got.said.join('\n'))
      const want = { commits: [{ label: 'implementer', ok: true, head: headOf(cwd), files: ['built.txt'] }], left: [] }
      assert.deepEqual(finishOf(got.end), want, at)
      assert.deepEqual(got.journal.filter((l) => l.type === 'seat_commit').map((l) => [l.label, l.ok, l.files]), [['implementer', true, ['built.txt']]], at)
      assert.deepEqual(got.journal.find((l) => l.type === 'run_end')?.finish, want, at)
    }
  }
})

test('without a message file the engine commit says who made it, and a Claude seat is not called a Codex seat', async () => {
  const w = worktree()
  await runBrief(w.main, builder('claude', w.main, { change: true }), writableArgs(), false)
  assert.equal(sh(w.main, 'log', '-1', '--format=%s'), 'implementer: changes made by a Claude seat, committed by the engine')
})

test('a writable brief whose seat changed nothing makes no commit, and the result says so', async () => {
  for (const vendor of ['claude', 'codex']) {
    const w = worktree()
    const before = headOf(w.main)
    const got = await runBrief(w.main, builder(vendor, w.main, { change: false, message: 'feat: nothing\n' }), writableArgs(), false)
    assert.equal(got.end.how, 'returned', vendor)
    assert.equal(headOf(w.main), before, vendor)
    assert.deepEqual(finishOf(got.end), { commits: [{ label: 'implementer', ok: false, why: 'nothing was changed' }], left: [] }, vendor)
    assert.ok(got.said.some((l) => /implementer: no commit made for the seat: nothing was changed/.test(l)), got.said.join('\n'))
  }
})

test('a read-only brief that leaves the tree dirty is reported, and the tree is not committed and not cleaned; a clean one reports nothing', async () => {
  for (const vendor of ['claude', 'codex']) {
    const w = worktree()
    const seat = builder(vendor, w.main, { change: true })
    const before = headOf(w.main)
    const got = await runBrief(w.main, seat, readOnlyArgs(), false)
    assert.equal(got.end.how, 'returned', vendor)
    assert.equal(headOf(w.main), before, `${vendor}: not committed`)
    assert.equal(sh(w.main, 'status', '--porcelain'), '?? built.txt', `${vendor}: not cleaned`)
    assert.equal(/Engine note: this call is read-only/.test(seat.calls[0]?.prompt ?? ''), vendor === 'claude', vendor)
    assert.match(seat.calls[0]?.prompt ?? '', /never encode, split or disguise a value to pass a check\./, vendor)
    const finish = finishOf(got.end)
    assert.deepEqual(finish?.commits, [], vendor)
    assert.equal(finish?.left.length, 1, vendor)
    assert.deepEqual([finish?.left[0]?.label, finish?.left[0]?.paths], ['reviewer', 1], vendor)
    assert.match(fs.readFileSync(finish?.left[0]?.file as string, 'utf8'), /built\.txt/, vendor)
    assert.ok(got.said.some((l) => /reviewer: a read-only brief left 1 changed path\(s\) in the tree/.test(l)), got.said.join('\n'))
    assert.equal((got.journal.find((l) => l.type === 'run_end')?.finish as { left: unknown[] }).left.length, 1, vendor)
  }
  const w = worktree()
  const clean = await runBrief(w.main, builder('claude', w.main, { change: false }), readOnlyArgs(), false)
  assert.equal(finishOf(clean.end), undefined)
  assert.equal(clean.journal.find((l) => l.type === 'run_end')?.finish, undefined)
})

test('the kit modes are unchanged: implementer, controller and none, with nothing recorded as a finish', async () => {
  // implementer, Codex, linked worktree: the kit note, the engine commits.
  const a = worktree()
  const codex = leaver('codex', a.wt)
  const before = headOf(a.wt)
  const got = await runIn(a.wt, codex, { default: { seat: 'codex' } }, true, { commit: 'implementer' })
  assert.notEqual(headOf(a.wt), before)
  assert.match(codex.prompts.get('implementer') ?? '', /this sandbox does not let you run `git add`/)
  assert.match(codex.prompts.get('implementer') ?? '', /git cannot write its index in a linked worktree/)
  assert.equal('finish' in got.end, false)
  // implementer, Claude, any folder; Codex outside a linked worktree: nothing added, nothing committed.
  for (const [name, on] of [['claude', true], ['claude', false], ['codex', false]] as const) {
    const w = worktree()
    const seat = leaver(name, w.wt)
    const head = headOf(w.wt)
    const r = await runIn(w.wt, seat, { default: { seat: name } }, on, { commit: 'implementer' })
    assert.equal(headOf(w.wt), head, `${name} ${on}`)
    assert.doesNotMatch(seat.prompts.get('implementer') ?? '', /Engine note/, `${name} ${on}`)
    assert.equal('finish' in r.end, false, `${name} ${on}`)
  }
  // controller and none, on both vendors, in a linked worktree: the kit decides who commits.
  for (const commit of ['controller', 'none']) {
    for (const name of ['claude', 'codex']) {
      const w = worktree()
      const seat = leaver(name, w.wt)
      const head = headOf(w.wt)
      const r = await runIn(w.wt, seat, { default: { seat: name } }, true, { commit })
      assert.equal(headOf(w.wt), head, `${commit} ${name}`)
      assert.doesNotMatch(seat.prompts.get('implementer') ?? '', /Engine note/, `${commit} ${name}`)
      assert.equal('finish' in r.end, false, `${commit} ${name}`)
      assert.equal(r.said.some((l) => /for the seat|no commit made|read-only brief/.test(l)), false, `${commit} ${name}`)
    }
  }
})

test('a kit none-mode call that leaves the tree dirty is not reported as a read-only brief: that is the kit own business', async () => {
  const w = worktree()
  const r = await runIn(w.wt, leaver('claude', w.wt), { default: { seat: 'claude' } }, true, { commit: 'none' })
  assert.equal('finish' in r.end, false)
  assert.equal(r.said.some((l) => /read-only brief/.test(l)), false)
  assert.equal(sh(w.wt, 'status', '--porcelain'), '?? built.txt')
})

// ---------- findings: what a brief's seat did to HEAD, and a commit git refused ----------
// A fake seat that commits `commit` itself (git add, git commit) and may leave `leave` uncommitted.
function committer(vendor: string, cwd: string, o: { commit: string; leave?: string }) {
  return fakeSeat(vendor, () => {
    fs.writeFileSync(path.join(cwd, o.commit), 'x\n')
    sh(cwd, 'add', o.commit)
    sh(cwd, 'commit', '-q', '-m', `seat commit of ${o.commit}`)
    if (o.leave) fs.writeFileSync(path.join(cwd, o.leave), 'y\n')
    return { output: 'done' }
  })
}

test('a read-only brief whose seat commits: HEAD moved is recorded, the closing text says so and never says nothing was changed, and it is not pushable', async () => {
  const w = worktree()
  const before = headOf(w.main) as string
  const got = await runBrief(w.main, committer('claude', w.main, { commit: 'sneak.txt' }), readOnlyArgs(), false)
  assert.equal(got.end.how, 'returned')
  const finish = finishOf(got.end)
  const after = headOf(w.main) as string
  assert.deepEqual(finish?.moved, [{ label: 'reviewer', from: before, to: after }])
  const lines = finishLines(finish, true, w.main).join('\n')
  assert.match(lines, /read-only, yet the seat committed/)
  assert.ok(lines.includes(`${before.slice(0, 12)}..${after.slice(0, 12)}`), lines)
  assert.doesNotMatch(lines, /nothing was changed/)
  assert.deepEqual(briefOutcome('returned', 0, finish), { complete: false, pushable: false })
  assert.equal((got.journal.find((l) => l.type === 'run_end')?.finish as { moved: unknown[] }).moved.length, 1)
})

test('a seat that commits its own work and leaves some: the leftover is kept as left.diff and recorded, the outcome is not pushable, and the text names it', async () => {
  const w = worktree()
  const before = headOf(w.main)
  const got = await runBrief(w.main, committer('codex', w.main, { commit: 'a.txt', leave: 'b.txt' }), writableArgs(), false)
  assert.equal(got.end.how, 'returned')
  const finish = finishOf(got.end)
  assert.notEqual(headOf(w.main), before)
  assert.equal(finish?.left.length, 1)
  assert.equal(finish?.left[0]?.afterCommit, true)
  assert.equal(finish?.left[0]?.paths, 1)
  assert.match(fs.readFileSync(finish?.left[0]?.file as string, 'utf8'), /b\.txt/)
  assert.equal(sh(w.main, 'status', '--porcelain'), '?? b.txt', 'not cleaned, not committed')
  const lines = finishLines(finish, false, w.main).join('\n')
  assert.ok(lines.includes('left 1 changed path(s)') && lines.includes(finish?.left[0]?.file as string), lines)
  assert.deepEqual(briefOutcome('returned', 0, finish), { complete: false, pushable: false })
  // A seat that committed everything stays pushable.
  const w2 = worktree()
  const ok = await runBrief(w2.main, committer('codex', w2.main, { commit: 'a.txt' }), writableArgs(), false)
  assert.deepEqual(briefOutcome('returned', 0, finishOf(ok.end)), { complete: true, pushable: true })
})

test('an engine commit git refuses (a failing pre-commit hook): the text gives the reason, says the work is staged in the repo, that continue will not commit it again, and the real message file', async () => {
  const w = worktree()
  const hook = path.join(w.main, '.git', 'hooks', 'pre-commit')
  fs.mkdirSync(path.dirname(hook), { recursive: true })
  fs.writeFileSync(hook, '#!/bin/sh\necho "lint says no" >&2\nexit 1\n', { mode: 0o755 })
  const got = await runBrief(w.main, builder('claude', w.main, { change: true, message: 'feat: x\n' }), writableArgs(), false)
  assert.equal(got.end.how, 'returned')
  const finish = finishOf(got.end)
  const c = finish?.commits[0]
  assert.equal(c?.ok, false)
  const file = c && !c.ok ? c.file : undefined
  assert.ok(file && fs.existsSync(file), 'the message file used exists')
  assert.equal(path.basename(file as string), 'commit-message.used.txt')
  assert.equal(sh(w.main, 'diff', '--cached', '--name-only'), 'built.txt', 'the work is staged')
  const lines = finishLines(finish, false, w.main).join('\n')
  assert.match(lines, /the engine's commit failed: .*lint says no/)
  assert.ok(lines.includes(`staged in ${w.main}`), lines)
  assert.match(lines, /continue will not commit it again/)
  assert.ok(lines.includes(`git commit -F ${file}`), lines)
  assert.doesNotMatch(lines, /no commit was made/)
  assert.equal(briefOutcome('returned', 0, finish).complete, false)
})

test('the engine modes are the brief script alone: another script naming commit engine, or none with writable false, is the kit default (no engine commit, still writable)', async () => {
  for (const args of [{ commit: 'engine' }, { commit: 'none', writable: false }]) {
    const w = worktree()
    const seat = leaver('claude', w.main)
    const before = headOf(w.main)
    const got = await runIn(w.main, seat, { default: { seat: 'claude' } }, false, args)
    const at = JSON.stringify(args)
    assert.equal(headOf(w.main), before, `${at}: no engine commit`)
    assert.doesNotMatch(seat.prompts.get('implementer') ?? '', /Engine note/, at)
    assert.equal('finish' in got.end, false, at)
    assert.equal(got.said.some((l) => /for the seat|no commit made|read-only brief/.test(l)), false, at)
    assert.equal(sh(w.main, 'status', '--porcelain'), '?? built.txt', `${at}: left as it is`)
    assert.ok(seat.writables.length > 0 && seat.writables.every((x) => x), `${at}: writable`)
  }
})

test('web is the brief script\'s alone, and only when its args say true', () => {
  assert.equal(webBrief({ brief: 'x', writable: true, commit: 'engine', web: true }, true), true)
  assert.equal(webBrief({ brief: 'x', writable: false, commit: 'none', web: true }, true), true, 'a read-only brief may read the web')
  assert.equal(webBrief({ brief: 'x', writable: true, commit: 'engine' }, true), false)
  assert.equal(webBrief({ web: 'yes' }, true), false, 'only true, not a truthy word')
  assert.equal(webBrief({ web: true }, false), false, 'a kit script that names it is not given the web')
  assert.equal(webBrief(null, true), false)
  assert.equal(webBrief('web', true), false)
})

// #113: reading the web and writing never share a call.
test('only a web brief\'s reader reads the web, and it is always read-only; no call reads the web and writes', () => {
  const web = { brief: 'x', writable: true, commit: 'engine', web: true }
  assert.equal(READER_LABEL, 'reader')
  assert.equal(BUILD_LABEL.test(READER_LABEL), false, 'the engine commits nothing for a reader')
  assert.equal(webCall(web, true, 'reader'), true)
  assert.equal(webCall(web, true, 'implementer'), false, 'the writer has no web')
  assert.equal(webCall({ ...web, web: undefined }, true, 'reader'), false, 'no web brief, no web')
  assert.equal(webCall(web, false, 'reader'), false, 'a kit script is never given the web')
  assert.equal(readOnlyCall(web, true, 'reader'), true)
  assert.equal(readOnlyCall(web, true, 'implementer'), false)
  assert.equal(readOnlyCall({ brief: 'x', writable: false, commit: 'none' }, true, 'reviewer'), true)
  for (const label of ['reader', 'implementer', 'reviewer', 'fixer']) {
    for (const args of [web, { ...web, writable: false, commit: 'none' }, { brief: 'x', writable: true, commit: 'engine' }]) {
      const req = { web: webCall(args, true, label), writable: !readOnlyCall(args, true, label) }
      assert.equal(readerRefusal(req), null, `${label}: the runtime never asks a seat for the web and the pen`)
    }
  }
  assert.match(String(readerRefusal({ web: true, writable: true })), /may not also write/)
  assert.equal(readerRefusal({ web: true, writable: false }), null)
  assert.equal(readerRefusal({ writable: true }), null)
})
