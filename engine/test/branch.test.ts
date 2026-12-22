// A branch: a finished run paid for again from one of its calls, with that call changed
// (`engine branch`, src/branch.ts). Fake seats and throwaway checkouts only: nothing here starts
// a vendor's program or pays for anything.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { argsReason, arrives, callsOf, commitAt, commitIn, findCall, folderIn, makeWorktree, namesCheckout, replayUpTo, walk } from '../src/branch.ts'
import type { Call } from '../src/branch.ts'
import { JOURNAL_FILE, keyOf, readJournal } from '../src/journal.ts'
import type { Line } from '../src/journal.ts'
import { run } from '../src/runtime.ts'
import type { RunEnd, RunSpec } from '../src/runtime.ts'
import { BRIEF_SCRIPT } from '../src/seatcommit.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { FakeReply, FakeSeat } from '../src/seats/fake.ts'
import type { SeatRequest } from '../src/seats/types.ts'
import { fixture, guard, repo, sh, tmp } from './helpers.ts'
import type { Repo } from './helpers.ts'

type Reply = (req: SeatRequest, nth: number) => FakeReply
const ok: Reply = () => ({ output: 'ok' })
// labels.js: each label as `say <label>`, then one call with no label.
const said = (label: string, nth = 0): string => keyOf('labels', label, `say ${label}`, nth)

let made = 0
type Ran = { id: string; end: RunEnd; lines: Line[]; dir: string; seat: FakeSeat }
// One guarded run of labels.js in a throwaway checkout, its args naming no path.
async function first(r: Repo, labels: string[], reply: Reply = ok, o: Partial<RunSpec> = {}): Promise<Ran> {
  const id = `en_b${++made}`
  const dir = path.join(r.dir, 'sandbox', 'engine', id)
  const seat = fakeSeat('claude', reply)
  const end = await run({
    runId: id, script: fixture('labels.js'), args: { labels }, argsFile: null, seats: { claude: seat }, seatMap: {}, cap: 50, runDir: dir, cwd: r.dir,
    extraDirs: [], timeoutMs: 5000, say: () => {}, keep: true, guard: guard(r.data), ...o,
  })
  return { id, end, dir, seat, lines: readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8')) }
}
// Journal lines made up by hand, numbered.
const journal = (...lines: Array<[string, Record<string, unknown>]>): Line[] => lines.map(([type, d], i) => ({ seq: i + 1, t: '2026-01-01T00:00:00.000Z', type, ...d }))

// ---------- rule 1: the replay stops before the changed call ----------
test('the replay holds only the calls before the changed one, though the journal has them all', async () => {
  const r = repo()
  const f = await first(r, ['a', 'b', 'c'])
  assert.deepEqual([...replayUpTo(f.lines, said('b'))], [[said('a'), 'ok']])
  assert.deepEqual([...replayUpTo(f.lines, said('c'))], [[said('a'), 'ok'], [said('b'), 'ok']])
  assert.deepEqual([...replayUpTo(f.lines, said('a'))], [], 'at the first call nothing is free')
  const seat = fakeSeat('claude', () => ({ output: 'new' }))
  const again = await first(r, ['a', 'b', 'c'], () => ({ output: 'new' }), { seats: { claude: seat }, follows: f.id, replay: replayUpTo(f.lines, said('b')) })
  assert.deepEqual(seat.calls.map((c) => c.label), ['b', 'c', 'agent-3'])
  assert.equal(again.lines.filter((l) => l.type === 'agent_reserved').length, 3)
})

test('an earlier call that failed and had ended is null: it is replayed as the script was given it, and not paid for', async () => {
  const r = repo()
  const f = await first(r, ['a', 'b', 'c'], (req) => (req.label === 'a' ? { fail: 'broke' } : { output: 'ok' }))
  const replay = replayUpTo(f.lines, said('b'))
  assert.deepEqual([...replay], [[said('a'), null]])
  const seat = fakeSeat('claude', ok)
  const again = await first(r, ['a', 'b', 'c'], ok, { seats: { claude: seat }, follows: f.id, replay })
  assert.deepEqual(seat.calls.map((c) => c.label), ['b', 'c', 'agent-3'], 'the failed call was not paid for again')
  assert.deepEqual(again.end, { how: 'returned', result: [null, 'ok', 'ok', 'ok'] })
})

// Calls side by side: what was asked before the changed call is free, what came to nothing only
// after it began is paid for again.
test('a call out beside the changed one is free if it came back well, and left out if it failed after the changed call began', () => {
  const lines = journal(
    ['agent_reserved', { key: 'A', label: 'a' }],
    ['agent_reserved', { key: 'B', label: 'b' }],
    ['agent_reserved', { key: 'C', label: 'c' }],
    ['agent_end', { key: 'B', ok: false }],
    ['agent_reserved', { key: 'D', label: 'd' }],
    ['agent_end', { key: 'A', ok: true, output: 'late' }],
    ['agent_end', { key: 'C', ok: false }],
    ['agent_reserved', { key: 'E', label: 'e' }],
    ['agent_end', { key: 'D', ok: true, output: 'd' }],
  )
  assert.deepEqual([...replayUpTo(lines, 'D')], [['A', 'late'], ['B', null]])
})

test('the replay takes what the script was given: a reply the engine rewrote, and a call that run itself replayed', () => {
  const lines = journal(
    ['agent_replayed', { key: 'A', label: 'a', output: 'from before' }],
    ['agent_reserved', { key: 'B', label: 'b' }],
    ['agent_end', { key: 'B', ok: true, output: { head: '' } }],
    ['seat_commit', { key: 'B', ok: true, output: { head: 'abc' } }],
    ['agent_reserved', { key: 'C', label: 'c' }],
  )
  assert.deepEqual([...replayUpTo(lines, 'C')], [['A', 'from before'], ['B', { head: 'abc' }]])
})

// ---------- rule 9: the commit is the journal's, certain, or refused ----------
const sha = (c: string): string => c.repeat(40)
const reserved = (key: string, n: number, over: Record<string, unknown> = {}): [string, Record<string, unknown>] => ['agent_reserved', { key, label: key.toLowerCase(), attempt: 1, outDir: `C:\\git\\app\\sandbox\\engine\\en_x\\agents\\${String(n).padStart(2, '0')}-${key.toLowerCase()}`, ...over }]
const began = (over: Record<string, unknown> = {}, head: unknown = sha('0')): Array<[string, Record<string, unknown>]> => [['run_start', over], ['preflight_ok', { head }]]

test('the commit of a call is its tree on record: certain when clean, never when changed, unknown when unread', () => {
  const at = (tree: unknown) => commitAt(journal(...began(), reserved('B', 2, { tree })), 'B')
  assert.deepEqual(at({ head: sha('a'), changed: 0 }), { commit: sha('a') })
  const dirty = at({ head: sha('a'), changed: 1 })
  assert.match((dirty as { never: string }).never, /^call 2 began on work that was never committed, so no commit holds what it saw$/)
  assert.match((at(null) as { unknown: string }).unknown, /the tree could not be read as call 2 began/)
  assert.ok('unknown' in at({ head: 'abc', changed: 0 }), 'a head that is not a full sha is not believed')
  // An attempt made after a hold may find another tree: the first attempt's is the call's.
  const twice = journal(...began(), reserved('B', 2, { tree: { head: sha('a'), changed: 0 } }), reserved('B', 2, { attempt: 2, tree: { head: sha('b'), changed: 3 } }))
  assert.deepEqual(commitAt(twice, 'B'), { commit: sha('a') })
})

test('a run made before trees were kept: the commit is worked out only when it is certain', () => {
  const unknown = (lines: Line[], key: string, why: RegExp) => {
    const got = commitAt(lines, key)
    assert.ok('unknown' in got, JSON.stringify(got))
    assert.match(got.unknown, why)
  }
  const committed = (key: string, head: string): [string, Record<string, unknown>] => ['seat_commit', { key, ok: true, head }]
  const none = (key: string, why: string): [string, Record<string, unknown>] => ['seat_commit', { key, ok: false, why }]
  const end = (key: string): [string, Record<string, unknown>] => ['agent_end', { key, ok: true }]
  // The first call of a fresh run always passes: preflight required a clean tree.
  assert.deepEqual(commitAt(journal(...began(), reserved('A', 1)), 'A'), { commit: sha('0') })
  // After calls the engine committed for, or that changed nothing.
  const after = journal(...began(), reserved('A', 1), end('A'), committed('A', sha('a')), reserved('B', 2), end('B'), none('B', 'nothing was changed'), reserved('C', 3), end('C'), none('C', 'nothing was left to stage'), reserved('D', 4))
  assert.deepEqual(commitAt(after, 'B'), { commit: sha('a') })
  assert.deepEqual(commitAt(after, 'D'), { commit: sha('a') })
  // After a call with no seat_commit, one the engine could not commit for, or one still out.
  unknown(journal(...began(), reserved('A', 1), end('A'), reserved('B', 2)), 'B', /a call before call 2 \("a"\)/)
  unknown(journal(...began(), reserved('A', 1), end('A'), none('A', 'HEAD moved: the seat committed itself'), reserved('B', 2)), 'B', /a call before call 2/)
  unknown(journal(...began(), reserved('A', 1), reserved('B', 2), end('A'), committed('A', sha('a'))), 'B', /a call before call 2/)
  // A run that follows another began on whatever that run left.
  unknown(journal(...began({ follows: 'en_first' }), reserved('A', 1)), 'A', /follows run en_first/)
  unknown(journal(...began({}, null), reserved('A', 1)), 'A', /no HEAD/)
  unknown(journal(...began(), ['agent_replayed', { key: 'A', label: 'a', from: 'en_first' }]), 'A', /never reserved/)
})

test('the journal a real run leaves gives each call the commit it found', async () => {
  const r = repo()
  const f = await first(r, ['a', 'b'])
  assert.deepEqual([commitAt(f.lines, said('a')), commitAt(f.lines, said('b'))], [{ commit: r.head }, { commit: r.head }])
})

// ---------- the calls of a journal ----------
test('the calls of a run, in the order they were first written: number, seat as last reserved, how each ended', () => {
  const at = (n: number, seat: string, over: Record<string, unknown> = {}) => ({ outDir: `/r/agents/${String(n).padStart(2, '0')}-x`, seat, trail: 't', ...over })
  const lines = journal(
    ['agent_replayed', { key: 'R', label: 'reader', trail: 't', from: 'en_first' }],
    ['agent_reserved', { key: 'A', label: 'a', ...at(1, 'codex', { model: 'gpt-x', effort: 'high' }) }],
    ['agent_reserved', { key: 'B', label: 'b', ...at(2, 'claude') }],
    ['agent_reserved', { key: 'C', label: 'c', ...at(3, 'claude') }],
    ['agent_end', { key: 'A', ok: false }],
    ['agent_reserved', { key: 'A', label: 'a', attempt: 2, ...at(1, 'claude', { model: 'opus' }) }],
    ['agent_end', { key: 'A', ok: true, output: 1 }],
    ['agent_end', { key: 'B', ok: false }],
  )
  assert.deepEqual(callsOf(lines).map((c) => [c.label, c.n, c.was, c.ended, c.from]), [
    ['reader', null, null, 'replayed', 'en_first'],
    ['a', 1, { seat: 'claude', model: 'opus' }, 'ok', null],
    ['b', 2, { seat: 'claude' }, 'failed', null],
    ['c', 3, { seat: 'claude' }, 'never ended', null],
  ])
})

test('a call is named by its number or by a label only it has; one that run only replayed is branched from the run that made it', () => {
  const call = (key: string, n: number, label: string): [string, Record<string, unknown>] => ['agent_reserved', { key, label, trail: 't', seat: 'claude', outDir: `/r/agents/0${n}-${label}` }]
  const calls = callsOf(journal(['agent_replayed', { key: 'R', label: 'reader', trail: 't', from: 'en_first' }], call('A', 1, 'implementer'), call('B', 2, 'review'), call('C', 3, 'implementer')))
  const key = (at: string) => (findCall(calls, at) as Call).key
  assert.deepEqual([key('1'), key('3'), key('review')], ['A', 'C', 'B'])
  const refused = (at: string) => (findCall(calls, at) as { refused: string }).refused
  assert.match(refused('implementer'), /2 calls are labelled "implementer": name one by its number \(1, 3\)/)
  assert.match(refused('reader'), /only replayed "reader", from run en_first: branch from that one/)
  assert.match(refused('9'), /no call 9 in that run/)
  assert.match(refused('nobody'), /no call "nobody" in that run/)
})

// ---------- rule 2: a free walk finds the changed call before anything is paid for ----------
const tempLeft = (id: string): string[] => fs.readdirSync(os.tmpdir()).filter((d) => d.startsWith(`centimanus-walk-${id}-`))
const registered = (r: Repo): string[] => fs.readdirSync(path.join(r.data, 'engine-runs'))

test('the walk calls no seat, reserves nothing, registers no run and leaves no folder; it hands back the call and what was answered', async () => {
  const r = repo()
  const f = await first(r, ['a', 'b', 'c'])
  const before = registered(r)
  const walked = await walk({ runId: f.id, script: fixture('labels.js'), args: { labels: ['a', 'b', 'c'] }, cwd: r.dir, seatMap: {}, replay: replayUpTo(f.lines, said('b')) })
  assert.deepEqual(walked.at, { key: said('b'), trail: 'labels', label: 'b', prompt: 'say b' })
  assert.deepEqual(walked.answered, [{ key: said('a'), trail: 'labels', label: 'a' }])
  assert.equal(walked.reserved, 0)
  assert.deepEqual(registered(r), before)
  assert.deepEqual(tempLeft(f.id), [])
  const target = callsOf(f.lines)[1] as Call
  assert.equal(arrives(walked, target, f.lines, false), null)
  // A map that names a seat this machine has no adapter for still walks: the walk calls none.
  const odd = await walk({ runId: f.id, script: fixture('labels.js'), args: { labels: ['a'] }, cwd: r.dir, seatMap: { rules: { a: { seat: 'codex', model: 'gpt-x' } } }, replay: new Map() })
  assert.equal(odd.at?.label, 'a')
})

test('refused: a script that returns, or throws, before it comes to the call', async () => {
  const r = repo()
  const f = await first(r, ['a', 'b'])
  const target = callsOf(f.lines)[1] as Call
  const short = await walk({ runId: f.id, script: fixture('labels.js'), args: { labels: [] }, cwd: r.dir, seatMap: {}, replay: replayUpTo(f.lines, said('b')) })
  assert.equal(short.at?.label, null, 'the call with no label is the first one not answered')
  assert.match(arrives(short, target, f.lines, true) as string, /does not arrive at call 2 \("b"\): it stops at a call with no label, which is never matched/)
  const threw = await walk({ runId: f.id, script: fixture('labels.js'), args: {}, cwd: r.dir, seatMap: {}, replay: replayUpTo(f.lines, said('b')) })
  assert.match(arrives(threw, target, f.lines, true) as string, /does not arrive at call 2 \("b"\): the script threw before it/)
  const gone = await walk({ runId: f.id, script: fixture('two-calls.js'), args: {}, cwd: r.dir, seatMap: {}, replay: new Map([[keyOf('two-calls', 'first', 'one', 0), 1], [keyOf('two-calls', 'second', 'two', 0), 2]]) })
  assert.equal(gone.at, null)
  assert.match(arrives(gone, target, f.lines, false) as string, /the script returned before it/)
})

test('new args may change the call and what follows, never a call before it', async () => {
  const r = repo()
  const seat = fakeSeat('claude', ok)
  const args = { brief: 'Fix it', writable: false, name: 'n', commit: 'none', answers: ['yes'] }
  const id = `en_b${++made}`
  const dir = path.join(r.dir, 'sandbox', 'engine', id)
  await run({ runId: id, script: BRIEF_SCRIPT, args, argsFile: null, seats: { claude: seat }, seatMap: {}, cap: 5, runDir: dir, cwd: r.dir, extraDirs: [], timeoutMs: 5000, say: () => {}, keep: true, guard: guard(r.data) })
  const lines = readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'))
  // Two calls, both the reviewer: only the key and what was answered tell them apart.
  const target = callsOf(lines)[1] as Call
  const to = async (over: Record<string, unknown>) => arrives(await walk({ runId: id, script: BRIEF_SCRIPT, args: { ...args, ...over }, cwd: r.dir, seatMap: {}, replay: replayUpTo(lines, target.key) }), target, lines, true)
  assert.equal(await to({}), null)
  assert.equal(await to({ answers: ['no, the other way'] }), null, 'the call itself')
  assert.match((await to({ brief: 'Fix something else' })) as string, /does not arrive at call 2 \("reviewer"\): it stops at "reviewer", which that run's journal does not answer/)
})

// ---------- rule 11: the branch works only in its own worktree ----------
test('a string that names the first checkout is found in either slash and any case on Windows, at a path boundary only', () => {
  const found = (s: string, top = 'C:\\git\\app', win = true) => namesCheckout(s, [top], win) !== null
  for (const s of ['C:\\git\\app', 'c:/git/app/x', 'C:\\GIT\\App\\src\\a.ts', 'see C:\\git\\app.', 'read "C:/git/app", then', 'C:\\\\git\\\\app\\\\x', 'file:///C:/git/app/x', 'cd /c/git/app && ls', '--repo=C:\\git\\app']) assert.equal(found(s), true, s)
  for (const s of ['C:\\git\\app-2', 'C:\\git\\app.bak', 'c:/git/appendix', 'C:\\git\\app_old\\x', 'D:\\git\\app', 'C:\\git', 'git/app/x']) assert.equal(found(s), false, s)
  assert.equal(found('in /home/dev/app/x', '/home/dev/app', false), true)
  for (const s of ['/srv/home/dev/app', '/home/dev/APP', '/home/dev/app2']) assert.equal(found(s, '/home/dev/app', false), false, s)
})

test('args are refused for any string or key that names the first checkout, or a branch or repoDir key, at any depth', () => {
  const tops = ['C:\\git\\app']
  const why = (args: unknown, kit = false) => argsReason(args, tops, kit, true)
  assert.equal(why({ brief: 'Fix the parser in src/parse.ts', writable: true, name: 'n', commit: 'engine' }), null)
  assert.equal(why({ labels: ['a'], other: 'C:\\git\\app-2' }), null)
  assert.match(why({ a: { b: ['x', 'see c:/git/app/notes.md'] } }) as string, /the args name the first checkout \("see c:\/git\/app\/notes\.md"\)/)
  assert.match(why({ files: { 'C:\\git\\app\\a.ts': 1 } }) as string, /the args name the first checkout/)
  assert.match(why({ branch: 'main' }) as string, /the args have a "branch" key/)
  assert.match(why({ tasks: [{ repoDir: '.' }] }) as string, /the args have a "repoDir" key/)
  assert.match(why({ repoDir: 'C:\\git\\app' }, true) as string, /one of the kit's scripts.*slice 2/s)
})

// A checkout with one commit that ignores sandbox/, and nothing else in it.
function bare(): { dir: string; head: string; data: string } {
  // The engine's git reads this machine's settings: line endings are pinned in the repo itself.
  const dir = tmp('engine-repo-')
  sh(dir, 'init', '-q', '-b', 'main', '.')
  sh(dir, 'config', 'core.autocrlf', 'false')
  fs.writeFileSync(path.join(dir, '.gitignore'), 'sandbox/\n')
  fs.mkdirSync(path.join(dir, 'web'))
  fs.writeFileSync(path.join(dir, 'web', 'a.txt'), 'a\n')
  sh(dir, 'add', '.')
  sh(dir, 'commit', '-q', '-m', 'init')
  return { dir, head: sh(dir, 'rev-parse', 'HEAD'), data: tmp('engine-data-') }
}
const state = (dir: string): string[] => [sh(dir, 'rev-parse', 'HEAD'), sh(dir, 'branch', '--show-current'), sh(dir, 'status', '--porcelain')]

test('the worktree is made inside the checkout, on a new branch at the commit, and the checkout stays as it was', () => {
  const r = bare()
  sh(r.dir, 'commit', '-q', '--allow-empty', '-m', 'later')
  const was = state(r.dir)
  const got = makeWorktree({ top: r.dir, runId: 'en_new', commit: r.head, data: r.data })
  const place = path.join(r.dir, 'sandbox', 'engine', 'branches', 'en_new')
  assert.deepEqual(got, { dir: place })
  assert.deepEqual(state(place), [r.head, 'centimanus/en_new', ''])
  assert.deepEqual(state(r.dir), was)
  // Made once: the same id again is refused.
  assert.match((makeWorktree({ top: r.dir, runId: 'en_new', commit: r.head, data: r.data }) as { refused: string }).refused, /already there/)
})

test('refused with nothing made: a place that leads outside the checkout through a junction, or that git does not ignore', () => {
  const r = bare()
  const outside = tmp('engine-outside-')
  fs.symlinkSync(outside, path.join(r.dir, 'sandbox'), 'junction')
  assert.match((makeWorktree({ top: r.dir, runId: 'en_j', commit: r.head, data: r.data }) as { refused: string }).refused, /leads outside the worked repo through a link or junction/)
  assert.deepEqual(fs.readdirSync(outside), [])
  assert.equal(sh(r.dir, 'branch', '--list', 'centimanus/*'), '')

  const open = bare()
  fs.writeFileSync(path.join(open.dir, '.gitignore'), '')
  const exclude = path.join(open.dir, '.git', 'info', 'exclude')
  const before = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : null
  assert.match((makeWorktree({ top: open.dir, runId: 'en_i', commit: open.head, data: open.data }) as { refused: string }).refused, /not ignored by git/)
  assert.equal(fs.existsSync(path.join(open.dir, 'sandbox')), false)
  assert.equal(fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : null, before, 'no exclude rule was written')
})

test('a commit is taken only from a checkout that holds it, and a folder only if the commit has it', () => {
  const r = bare()
  assert.equal(commitIn(r.dir, r.head.slice(0, 8)), r.head)
  assert.equal(commitIn(r.dir, 'f'.repeat(40)), null)
  assert.equal(commitIn(r.dir, '--all'), null)
  assert.deepEqual([folderIn(r.dir, r.head, ''), folderIn(r.dir, r.head, 'web'), folderIn(r.dir, r.head, 'web/a.txt'), folderIn(r.dir, r.head, 'docs')], [true, true, false, false])
})
