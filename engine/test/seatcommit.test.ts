import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { run } from '../src/runtime.ts'
import type { SeatMap } from '../src/runtime.ts'
import { BUILD_LABEL, MESSAGE_FILE, commitForSeat, commitModeOf, headOf } from '../src/seatcommit.ts'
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

test('a commit git refuses is said and not thrown', () => {
  const { main, wt, msg } = worktree()
  const hook = path.join(main, '.git', 'hooks', 'pre-commit')
  fs.mkdirSync(path.dirname(hook), { recursive: true })
  fs.writeFileSync(hook, '#!/bin/sh\necho no >&2\nexit 1\n', { mode: 0o755 })
  fs.writeFileSync(path.join(wt, 'a.txt'), 'a\n')
  const got = commitForSeat(wt, { before: headOf(wt), label: 'implementer', messageFile: msg })
  assert.equal(got.committed, false)
  assert.match(got.committed ? '' : got.why, /git commit failed/)
})

// ---------- in a run ----------
// A seat of the given name that leaves a file, and a message where it was told to put one, as a
// seat told not to commit would; it answers DONE with no commits.
function leaver(name: string, cwd: string): Seat & { prompts: Map<string, string> } {
  const prompts = new Map<string, string>()
  return {
    name,
    prompts,
    async run(req: SeatRequest): Promise<SeatResult> {
      prompts.set(req.label, req.prompt)
      fs.mkdirSync(req.outDir, { recursive: true })
      if (req.label === 'implementer') {
        fs.writeFileSync(path.join(cwd, 'built.txt'), 'built\n')
        const at = /^(.*commit-message\.txt)$/m.exec(req.prompt)?.[1]
        if (at) fs.writeFileSync(at, 'feat: built it\n')
      }
      return { ok: true, output: { status: 'DONE', commits: [] }, session: null, usage: null, costUsd: null, ms: 1, denials: 0, started: true }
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
  assert.doesNotMatch(seat.prompts.get('review') ?? '', /Engine note/)
  assert.ok(got.said.some((l) => /implementer: committed [0-9a-f]{7} for the seat \(1 file\)/.test(l)), got.said.join('\n'))
  const lines = fs.readFileSync(path.join(got.runDir, 'journal.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>)
  const logged = lines.filter((l) => l.type === 'seat_commit')
  assert.equal(logged.length, 1)
  assert.deepEqual([logged[0]?.label, logged[0]?.ok, logged[0]?.files], ['implementer', true, ['built.txt']])
})

test('a task whose kit commit mode is none or controller is not committed for, and its prompt is the kit own: the kit decides who commits', async () => {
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
  assert.equal(commitModeOf({}), 'implementer')
  assert.equal(commitModeOf({ commit: 'implementer' }), 'implementer')
  assert.equal(commitModeOf({ commit: 'bogus' }), 'implementer')
  assert.equal(commitModeOf(null), 'implementer')
})

test('outside a linked worktree, or for a Claude seat, nothing is added to the prompt and nothing is committed for the seat', async () => {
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
