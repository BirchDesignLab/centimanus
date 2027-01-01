// A branch: a finished run paid for again from one of its calls, with that call changed
// (`engine branch`, src/branch.ts). Fake seats and throwaway checkouts only: nothing here starts
// a vendor's program or pays for anything.

import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { argsReason, arrives, callsOf, changeLost, changedRule, commitAt, commitIn, findCall, folderIn, laterSeat, makeWorktree, namesCheckout, outAt, parseBranch, promptOf, replayUpTo, sameSeat, walk } from '../src/branch.ts'
import type { Call } from '../src/branch.ts'
import { markerFile } from '../src/checkout.ts'
import { readPrior } from '../src/continue.ts'
import { JOURNAL_FILE, keyOf, readJournal } from '../src/journal.ts'
import type { Line } from '../src/journal.ts'
import { branchCommand, briefCommand, continueCommand, seams } from '../src/main.ts'
import { locksDir, realOf } from '../src/paths.ts'
import { run } from '../src/runtime.ts'
import type { RunEnd, RunSpec, SeatMap } from '../src/runtime.ts'
import { BRIEF_SCRIPT } from '../src/seatcommit.ts'
import { CODEX_MODEL } from '../src/seats/tiers.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { FakeReply, FakeSeat } from '../src/seats/fake.ts'
import type { SeatRequest } from '../src/seats/types.ts'
import { fixture, guard, limits, repo, sh, signedIn, tmp } from './helpers.ts'
import type { Repo } from './helpers.ts'

type Reply = (req: SeatRequest, nth: number) => FakeReply
const ok: Reply = () => ({ output: 'ok' })
// labels.js: each label as `say <label>`, then one call with no label.
const said = (label: string, nth = 0): string => keyOf('labels', label, `say ${label}`, nth)

// Ids no other run of these tests has: the walk's folders are looked for in the shared temp folder.
const RUN = randomBytes(4).toString('hex')
let made = 0
const newId = (): string => `en_b${RUN}_${++made}`
type Ran = { id: string; end: RunEnd; lines: Line[]; dir: string; seat: FakeSeat }
// One guarded run of labels.js in a throwaway checkout, its args naming no path.
async function first(r: Repo, labels: string[], reply: Reply = ok, o: Partial<RunSpec> = {}): Promise<Ran> {
  const id = newId()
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
  // One that cannot be read throws, and leaves no folder either.
  await assert.rejects(walk({ runId: f.id, script: fixture('labels.js'), args: { labels: ['a'] }, cwd: r.dir, seatMap: { calls: { k: null } } as never, replay: new Map() }), TypeError)
  assert.deepEqual(tempLeft(f.id), [])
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
  const id = newId()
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

test('a path is found right after an escaped newline or tab, as JSON text in a prompt has it, and in the /mnt/c/ spelling', () => {
  const found = (s: string, top = 'C:\\git\\app', win = true) => namesCheckout(s, [top], win) !== null
  for (const lead of ['\n', '\r', '\r\n', '\t']) {
    for (const at of ['C:\\git\\app\\a.ts', 'c:/git/app/a.ts', '/c/git/app/a.ts', '/mnt/c/git/app/a.ts']) {
      assert.equal(found(JSON.stringify({ found: `See:${lead}${at}` })), true, JSON.stringify(`${lead}${at}`))
      assert.equal(found(JSON.stringify(JSON.stringify(`See:${lead}${at}`))), true, `twice: ${JSON.stringify(`${lead}${at}`)}`)
    }
    assert.equal(found(JSON.stringify(`See:${lead}C:\\git\\app-2\\a.ts`)), false)
    assert.equal(found(JSON.stringify(`See:${lead}/home/dev/app/x`), '/home/dev/app', false), true)
  }
  assert.equal(found('cd /mnt/c/git/app && ls'), true)
  // A checkout whose own folder is a letter an escape uses is still found.
  assert.equal(found('C:\\git\\n/app/x', 'C:\\git\\n\\app'), true)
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
  assert.match(why({ workDir: 'sandbox/w' }) as string, /the args' workDir is relative \("sandbox\/w"\)/)
  assert.match(why({ scratchRoot: 'sandbox\\s' }) as string, /the args' scratchRoot is relative/)
  assert.match(why({ workDir: 'D:\\w' }) as string, /the args' workDir names a folder outside the first checkout \("D:\\\\w"\), so it is no folder of the branch's own worktree/)
  assert.match(why({ scratchRoot: 'C:\\git\\app-2' }) as string, /the args' scratchRoot names a folder outside the first checkout/)
  assert.match(why({ workDir: 'C:\\git\\app\\sandbox\\w' }) as string, /the args name the first checkout/)
  assert.equal(why({ scratchRoot: '', task: { workDir: 'D:\\w' } }), null, 'only the two the launch reads, when they name a folder')
  assert.match(why({ repoDir: 'C:\\git\\app' }, true) as string, /one of the kit's scripts.*slice 2/s)
})

// A checkout with one commit that ignores sandbox/, and nothing else in it.
function bare(): { dir: string; head: string; data: string } {
  // The engine's git reads this machine's settings: line endings are pinned in the repo itself.
  // The long form of the folder, as git names it: a temp folder may be spelled short (8.3).
  const dir = realOf(tmp('engine-repo-'))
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

// ---------- the command, through the seams a test puts in place of the machine ----------
const TEXT = '# Fix the parser\n\nIt drops the last token.\n'
const writes = (file: string, output = 'done\nLEFT: nothing'): Reply => (req) => ({ output, write: { file: path.join(req.cwd, file), text: `${file}\n` } })

type World = { r: ReturnType<typeof bare>; said: string[]; errs: string[]; claude: FakeSeat; codex: FakeSeat; pings: () => number; text: () => string; quiet: () => void }
// Fake seats for one checkout and one data folder. `claude` and `codex` answer as told.
function world(claude: Reply = writes('built.txt'), codex: Reply = writes('built.txt'), brief = TEXT): World {
  const r = bare()
  const said: string[] = []
  const errs: string[] = []
  let pings = 0
  const w: World = {
    r, said, errs, claude: fakeSeat('claude', claude), codex: fakeSeat('codex', codex), pings: () => pings,
    text: () => said.join('\n'), quiet: () => { said.length = 0; errs.length = 0 },
  }
  process.env.CENTIMANUS_DATA = r.data
  Object.assign(seams, {
    seats: { claude: w.claude, codex: w.codex }, cli: (seat: string) => `/bin/${seat}`, signIn: signedIn,
    codexLimits: () => limits(Date.now(), 10, 10), say: (l: string) => said.push(l), err: (l: string) => errs.push(l),
    ping: async () => { pings += 1; return { ok: true, limits: null, ms: 1, costUsd: null } },
    io: { readFile: () => brief, readStdin: () => brief },
  })
  return w
}
const ran = (w: World): { id: string; dir: string } => {
  const all = w.text()
  return { id: [...all.matchAll(/^run (en_\w+)$/gm)].at(-1)?.[1] as string, dir: [...all.matchAll(/^run folder: (.*)$/gm)].at(-1)?.[1] as string }
}
const journalOf = (dir: string): Line[] => readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'))
// A writable brief on Codex: one call, committed by the engine. The run a branch is taken from.
async function briefRun(w: World, ...more: string[]): Promise<{ id: string; dir: string }> {
  assert.equal(await briefCommand(['b.md', '--repo', w.r.dir, '--cap', '3', '--on', 'codex', ...more]), 0, `${w.text()}\n${w.errs.join('\n')}`)
  const got = ran(w)
  w.quiet()
  return got
}
const worktrees = (dir: string): string[] => sh(dir, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree '))
const branches = (dir: string): string => sh(dir, 'branch', '--list', 'centimanus/*', '--format=%(refname:short)')
const runsOf = (data: string): string[] => fs.readdirSync(path.join(data, 'engine-runs')).sort()
const paid = (w: World): number => w.claude.calls.length + w.codex.calls.length
const file = (text: string, name = 'f'): string => {
  const at = path.join(tmp('engine-file-'), name)
  fs.writeFileSync(at, text)
  return at
}
const why = (w: World): string => `${w.text()}\n${w.errs.join('\n')}`

// A script of the test's own, and one guarded run of it in the world's checkout, on its seats.
const script = (name: string, body: string): string => file(`export const meta = {\n  name: '${name}',\n}\n${body}\n`, `${name}.js`)
async function firstOf(w: World, at: string, args: unknown, o: Partial<RunSpec> = {}): Promise<{ id: string; dir: string; end: RunEnd; lines: Line[] }> {
  const id = newId()
  const dir = path.join(w.r.dir, 'sandbox', 'engine', id)
  const end = await run({
    runId: id, script: at, args, argsFile: null, seats: { claude: w.claude, codex: w.codex }, seatMap: {}, cap: 50, runDir: dir, cwd: w.r.dir, extraDirs: [], timeoutMs: 5000, say: () => {}, keep: true,
    guard: guard(w.r.data, { codexLimits: () => limits(Date.now(), 10, 10) }), ...o,
  })
  w.claude.calls.length = 0
  w.codex.calls.length = 0
  return { id, dir, end, lines: journalOf(dir) }
}
// Seats that only answer.
const quietWorld = (): World => world(ok, ok)
const labelsOf = (seat: FakeSeat): string[] => seat.calls.map((c) => c.label)

// ---------- rule 7: the ask pays for nothing and makes nothing without --go ----------
test('without --go the ask says what is free, what is paid and where it would work, and makes and pays for nothing', async () => {
  const w = world()
  const f = await briefRun(w)
  const before = { calls: paid(w), trees: worktrees(w.r.dir), runs: runsOf(w.r.data), state: state(w.r.dir) }
  assert.equal(await branchCommand([f.id, '--at', '1', '--on', 'claude', '--model', 'opus', '--cap', '2']), 0, why(w))
  const text = w.text()
  for (const fact of [
    new RegExp(`^branches run ${f.id} \\("Fix the parser", brief\\.js, returned complete after 1 paid attempt\\(s\\)\\) at call 1, implementer$`, 'm'),
    /^answered from its journal, free: 0 calls$/m,
    /^changed, and paid for:$/m,
    /^ {2}1 implementer +was codex gpt-6\.3-astra\/high$/m,
    /^ +now claude opus\/high, permission mode auto, tools Bash,Read,Edit,Write,Glob,Grep, lean context$/m,
    /^ +prompt: as it was$/m,
    /^paid for after it: every call the script then makes\. That run made 0 more; this one may make another number\.$/m,
    /^cap: 2 paid attempts, new for this run$/m,
    /^tree: a new worktree under .*branches.*, on a new branch centimanus\/<run id>,$/m,
    new RegExp(`from ${w.r.head.slice(0, 12)}, where call 1 found it \\(from the journal\\)`),
    /not in it: files git ignores/,
    /^limits in force: /m,
    /the changed call \w{8}: claude opus\/high, .*it never goes to a fallback/,
    /^Claude may be pinged once for its window \(a paid Haiku call, outside the cap\) if its figures are old$/m,
    /^nothing has been made or paid for\. To start it: the same command with --go$/m,
  ]) assert.match(text, fact)
  assert.deepEqual({ calls: paid(w), trees: worktrees(w.r.dir), runs: runsOf(w.r.data), state: state(w.r.dir) }, before)
  assert.equal(branches(w.r.dir), '')
  assert.equal(fs.existsSync(path.join(w.r.dir, 'sandbox', 'engine', 'branches')), false)
  assert.equal(w.pings(), 0)
})

// ---------- rules 11 and 12: its own worktree, and a record that says what it is ----------
test('with --go a writable branch commits on its own branch in its own worktree, and its record says what it changed', async () => {
  const w = world(writes('other.txt'))
  const f = await briefRun(w)
  const was = state(w.r.dir)
  assert.equal(await branchCommand([f.id, '--at', 'implementer', '--on', 'claude', '--cap', '2', '--go']), 0, why(w))
  const b = ran(w)
  const place = path.join(w.r.dir, 'sandbox', 'engine', 'branches', b.id)
  assert.equal(b.dir, path.join(place, 'sandbox', 'engine', b.id))
  assert.equal(w.claude.calls.length, 1)
  assert.deepEqual([w.claude.calls[0]?.cwd, w.claude.calls[0]?.model, w.claude.calls[0]?.effort], [place, 'sonnet', 'high'])
  assert.deepEqual(state(w.r.dir), was, 'the first checkout is as it was')
  assert.equal(sh(place, 'branch', '--show-current'), `centimanus/${b.id}`)
  assert.equal(sh(place, 'rev-parse', 'HEAD~1'), w.r.head, 'it started where the call found the tree')
  assert.equal(sh(place, 'show', '--name-only', '--format=', 'HEAD'), 'other.txt')
  const start = journalOf(b.dir)[0] as Line
  assert.equal(start.follows, f.id)
  const key = journalOf(f.dir).find((l) => l.type === 'agent_reserved')?.key
  assert.deepEqual(start.branch, { n: 1, label: 'implementer', key, commit: w.r.head, how: 'journal', was: { seat: 'codex', model: CODEX_MODEL, effort: 'high' }, now: { seat: 'claude', model: 'sonnet', effort: 'high' }, prompt: false })
  assert.equal(start.name, 'Fix the parser, from implementer')
  assert.ok(journalOf(b.dir).some((l) => l.type === 'log' && String(l.message).startsWith(`branched at "implementer", call 1 of run ${f.id}`)))
  const read = readPrior(w.r.data, b.id)
  assert.ok(!('refused' in read) && read.how === 'returned' && read.paid === 1, JSON.stringify(read))
  const text = w.text()
  assert.ok(text.includes(path.join(f.dir, 'result.json')) && text.includes(path.join(b.dir, 'result.json')), text)
  const [mine, theirs] = [sh(place, 'rev-parse', 'HEAD'), sh(w.r.dir, 'rev-parse', 'HEAD')]
  assert.ok(text.includes(`git -C "${w.r.dir}" diff ${theirs} ${mine}`), text)
  assert.ok(text.includes(`git -C "${w.r.dir}" worktree remove "${place}"`), text)
  assert.ok(text.includes(`git -C "${w.r.dir}" branch -D centimanus/${b.id}`), text)
})

test('a branch of a run started below the top works in the same folder of its worktree', async () => {
  const w = world(writes('other.txt'))
  assert.equal(await briefCommand(['b.md', '--repo', path.join(w.r.dir, 'web'), '--cap', '3', '--on', 'codex']), 0, why(w))
  const f = ran(w)
  w.quiet()
  assert.equal(await branchCommand([f.id, '--at', '1', '--on', 'claude', '--cap', '2', '--go']), 0, why(w))
  assert.equal(w.claude.calls[0]?.cwd, path.join(w.r.dir, 'sandbox', 'engine', 'branches', ran(w).id, 'web'))
})

test('a branch of a brief is judged by the brief\'s rules, and one that stops can be gone on from in its worktree', async () => {
  const w = world(writes('other.txt', 'Which way?\nSTOP: which way?'))
  const f = await briefRun(w)
  assert.equal(await branchCommand([f.id, '--at', '1', '--on', 'claude', '--cap', '2', '--go']), 3, why(w))
  const b = ran(w)
  assert.match(w.text(), new RegExp(`git -C .* worktree remove .*${b.id}`))
  w.quiet()
  assert.equal(await continueCommand([b.id, '--answer', 'left']), 0, why(w))
  // The changed call is replayed; the call after it keeps the first run's seat, in the branch's worktree.
  assert.deepEqual([w.claude.calls.length, w.codex.calls.length], [1, 2])
  assert.equal(w.codex.calls[1]?.cwd, w.claude.calls[0]?.cwd)
})

test('a branch whose changed call failed, then continued, sends it to the new seat again', async () => {
  let n = 0
  const w = world((req, nth) => (++n === 1 ? { fail: 'the seat fell over' } : writes('other.txt')(req, nth)))
  const f = await briefRun(w)
  assert.equal(await branchCommand([f.id, '--at', '1', '--on', 'claude', '--cap', '2', '--go']), 3, why(w))
  const b = ran(w)
  w.quiet()
  assert.equal(await continueCommand([b.id]), 0, why(w))
  assert.deepEqual([w.claude.calls.length, w.codex.calls.length], [2, 1])
})

// ---------- the list and the prompt ----------
test('without --at the calls are listed with their seats, ends and commits, for free', async () => {
  const w = world()
  const f = await briefRun(w)
  assert.equal(await branchCommand([f.id]), 0, why(w))
  assert.match(w.text(), new RegExp(`^run ${f.id} \\("Fix the parser", brief\\.js, returned complete after 1 paid attempt\\(s\\)\\)$`, 'm'))
  assert.match(w.text(), new RegExp(`^ {2}1 implementer +codex gpt-6\\.3-astra/high +ok +can be branched at, from ${w.r.head.slice(0, 12)}$`, 'm'))
  assert.equal(paid(w), 1)
  assert.equal(branches(w.r.dir), '')
})

test('--show-prompt prints the script\'s prompt and no more; an edited one is sent for that call, under the script\'s key', async () => {
  const w = world(writes('other.txt'))
  const f = await briefRun(w)
  assert.equal(await branchCommand([f.id, '--at', '1', '--show-prompt']), 0, why(w))
  assert.equal(w.said.length, 1)
  const shown = w.said[0] as string
  assert.ok(shown.startsWith(TEXT.trimEnd()) && !shown.includes('Engine note'), shown)
  // The same words, saved again by an editor, are no change.
  await assert.rejects(branchCommand([f.id, '--at', '1', '--cap', '2', '--prompt', file(`\uFEFF${shown.replace(/\n/g, '\r\n')}\r\n`), '--go']), /nothing is changed/)
  const edited = file('Fix the parser, and add a test.\n')
  w.quiet()
  assert.equal(await branchCommand([f.id, '--at', '1', '--cap', '2', '--prompt', edited, '--go']), 0, why(w))
  assert.match(w.text(), /prompt: the one in .*, sent in place of the script's; it is kept in the new run's seats\.json and in its journal's first lines/)
  assert.equal(w.codex.calls.length, 2, 'the seat stays as it ran')
  assert.match(w.codex.calls[1]?.prompt ?? '', /^Fix the parser, and add a test\.\n/)
  const b = ran(w)
  const lines = journalOf(b.dir)
  assert.equal(lines.find((l) => l.type === 'agent_reserved')?.key, journalOf(f.dir).find((l) => l.type === 'agent_reserved')?.key)
  assert.equal((lines[0]?.branch as { prompt: boolean }).prompt, true)
})

// ---------- the changed seat ----------
test('what is not named stays as the call ran; another vendor without a model takes its brief default', () => {
  const was = { seat: 'codex', model: 'gpt-x', effort: 'low' }
  assert.deepEqual(changedRule(was, {}), was)
  assert.deepEqual(changedRule(was, { model: 'gpt-y' }), { seat: 'codex', model: 'gpt-y', effort: 'low' })
  assert.deepEqual(changedRule(was, { on: 'claude' }), { seat: 'claude', model: 'sonnet', effort: 'low' })
  assert.deepEqual(changedRule(was, { on: 'claude', model: 'opus', effort: 'max' }), { seat: 'claude', model: 'opus', effort: 'max' })
  assert.deepEqual(changedRule({ seat: 'claude', model: 'haiku' }, { on: 'codex' }), { seat: 'codex', model: CODEX_MODEL, effort: 'high' })
  assert.deepEqual(changedRule({ seat: 'claude' }, { on: 'claude' }), { seat: 'claude' }, 'naming the same vendor adds nothing')
  // What the seat is never sent is no change.
  assert.equal(sameSeat({ seat: 'claude', model: 'haiku' }, { seat: 'claude', model: 'haiku', effort: 'high' }), true)
  assert.equal(sameSeat({ seat: 'codex', model: 'm', effort: 'max' }, { seat: 'codex', model: 'm', effort: 'xhigh' }), true)
  assert.equal(sameSeat({ seat: 'claude', model: 'opus' }, { seat: 'claude', model: 'opus', effort: 'high' }), false)
})

test('a prompt file that is empty, or not UTF-8, is not sent', () => {
  assert.deepEqual(promptOf('\uFEFFdo it\n'), { prompt: 'do it\n' })
  assert.match((promptOf(' \n') as { refused: string }).refused, /empty/)
  assert.match((promptOf(Buffer.from('\uFEFFdo it', 'utf16le').toString('utf8')) as { refused: string }).refused, /not UTF-8/)
})

test('the calls unfinished as a call began are those before it that had not ended, or with any line of theirs after it', () => {
  const at = (key: string): [string, Record<string, unknown>] => ['agent_reserved', { key, label: key.toLowerCase() }]
  const end = (key: string): [string, Record<string, unknown>] => ['agent_end', { key, ok: true }]
  const lines = journal(at('A'), at('B'), end('A'), at('C'), end('B'), end('C'))
  assert.deepEqual(outAt(lines, 'C').map((c) => c.label), ['b'])
  assert.deepEqual(outAt(lines, 'A'), [])
  // Ended before it, and made again after it: held at a window, on the fallback, or after a failed start.
  const again = journal(at('A'), end('A'), at('B'), ['agent_reserved', { key: 'A', label: 'a', attempt: 2 }], end('A'), end('B'))
  assert.deepEqual(outAt(again, 'B').map((c) => c.label), ['a'])
  // What the engine did for it after it ended counts too.
  const late = journal(at('A'), end('A'), at('B'), ['seat_commit', { key: 'A', ok: true, head: 'x' }], end('B'))
  assert.deepEqual(outAt(late, 'B').map((c) => c.label), ['a'])
})

// ---------- the command line ----------
test('refused on the command line: what a branch does not take, a missing cap, and options that ask nothing', async () => {
  for (const flag of ['--then', '--seats', '--cwd', '--answer', '--run-dir', '--add-dir', '--fallback', '--builds']) {
    assert.throws(() => parseBranch(['en_x', '--at', '1', '--cap', '1', flag, 'v']), new RegExp(`^Error: ${flag} is not taken: `), flag)
  }
  assert.throws(() => parseBranch(['en_x', '--at', '1']), /--cap <n> is needed/)
  assert.throws(() => parseBranch(['en_x', '--at', '1', '--cap', '0']), /--cap must be a whole number/)
  assert.throws(() => parseBranch(['en_x', '--on', 'claude']), /--on needs --at/)
  assert.throws(() => parseBranch(['en_x', '--go']), /--go needs --at/)
  assert.throws(() => parseBranch(['en_x', '--at', '1', '--show-prompt', '--go']), /--go is not taken with --show-prompt/)
  assert.throws(() => parseBranch(['en_x', '--at', '1', '--cap', '1', '--on', 'gemini']), /--on must be claude or codex/)
  assert.throws(() => parseBranch(['en_x', '--at', '1', '--cap', '1', '--again']), /unknown option --again/)
  assert.throws(() => parseBranch([]), /usage:/)
  assert.deepEqual(parseBranch(['en_x', '--at', '1', '--cap', '2', '--wait', '--timeout-min', '5', '--go']).rest, ['--wait', '--timeout-min', '5'])
  await assert.rejects(branchCommand(['en_nothing']), /no run en_nothing is registered/)
})

// Nothing was made or paid for: no seat call, no worktree, no branch, no new registration.
const untouched = (w: World) => {
  const before = { calls: paid(w), trees: worktrees(w.r.dir), runs: runsOf(w.r.data), branches: branches(w.r.dir) }
  return () => assert.deepEqual({ calls: paid(w), trees: worktrees(w.r.dir), runs: runsOf(w.r.data), branches: branches(w.r.dir) }, before)
}
const refused = async (w: World, argv: string[], says: RegExp) => {
  const same = untouched(w)
  await assert.rejects(branchCommand(argv), says)
  same()
}
// The first run's journal, rewritten line by line: what a run of an older engine, or one whose seat
// left work behind, would have written.
const rewrite = (dir: string, change: (l: Line) => Line) => fs.writeFileSync(path.join(dir, JOURNAL_FILE), journalOf(dir).map((l) => `${JSON.stringify(change(l))}\n`).join(''))

test('refused with nothing made: a change that equals what ran, and args or a prompt that name the first checkout', async () => {
  const w = world()
  const f = await briefRun(w)
  const go = [f.id, '--at', '1', '--cap', '2', '--go']
  await refused(w, go, /nothing is changed: call 1 would be paid for again as it ran \(codex gpt-6\.3-astra\/high\)/)
  await refused(w, [...go, '--on', 'codex', '--model', CODEX_MODEL, '--effort', 'high'], /nothing is changed/)
  const args = JSON.parse(fs.readFileSync(path.join(f.dir, 'args.json'), 'utf8')) as Record<string, unknown>
  await refused(w, [...go, '--args', file(JSON.stringify(args))], /nothing is changed/)
  await refused(w, [...go, '--args', file(JSON.stringify({ ...args, brief: `Read ${w.r.dir}/web/a.txt` }))], /the args name the first checkout/)
  await refused(w, [...go, '--on', 'claude', '--prompt', file(`Fix ${w.r.dir.replace(/\\/g, '/')}/web/a.txt`)], /the prompt for call 1 names the first checkout.*--prompt/)
})

test('refused: a run whose kept args name its checkout, at any call, and one that kept no args', async () => {
  const w = world(writes('built.txt'), writes('built.txt'))
  const text = `# Fix it\n\nThe file is in ${w.r.dir}.\n`
  seams.io = { readFile: () => text, readStdin: () => text }
  const f = await briefRun(w)
  await refused(w, [f.id, '--at', '1', '--on', 'claude', '--cap', '2', '--go'], /the args name the first checkout/)
  assert.equal(await branchCommand([f.id]), 0)
  assert.match(w.text(), /^no call of this run can be branched at: the args name the first checkout/m)
  assert.match(w.text(), /^ {2}1 implementer .* cannot be branched at$/m)
  fs.rmSync(path.join(f.dir, 'args.json'))
  await refused(w, [f.id, '--at', '1', '--on', 'claude', '--cap', '2', '--go'], /kept no args or no seat map/)
})

test('refused: a kit script\'s run, with why and that it is slice 2', async () => {
  const w = world()
  // A kit is known by its manifest beside the script (kit.ts, kitName); its args name the checkout.
  const kit = realOf(tmp('engine-kit-'))
  const script = path.join(kit, 'sdd-task.js')
  fs.writeFileSync(script, "export const meta = {\n  name: 'sdd-task',\n}\nreturn await agent('one', { label: 'implementer' })\n")
  fs.writeFileSync(path.join(kit, 'sdd-kit.json'), JSON.stringify({ scriptPaths: { 'sdd-task': script } }))
  const id = newId()
  const dir = path.join(w.r.dir, 'sandbox', 'engine', id)
  await run({ runId: id, script, args: { repoDir: w.r.dir, branch: 'main' }, argsFile: null, seats: { claude: w.claude }, seatMap: {}, cap: 1, runDir: dir, cwd: w.r.dir, extraDirs: [], timeoutMs: 5000, say: () => {}, keep: true, guard: guard(w.r.data) })
  await refused(w, [id, '--at', '1', '--on', 'codex', '--cap', '2', '--go'], /This is one of the kit's scripts.*slice 2/s)
})

test('the commit: never on work that was not committed; the journal\'s over --from-commit; the developer\'s only where it does not know', async () => {
  const w = world(writes('other.txt'))
  const f = await briefRun(w)
  const go = [f.id, '--at', '1', '--on', 'claude', '--cap', '2', '--go']
  const later = sh(w.r.dir, 'rev-parse', 'HEAD')
  await refused(w, [...go, '--from-commit', later], /is not where the journal says call 1 found the tree/)
  rewrite(f.dir, (l) => (l.type === 'agent_reserved' ? { ...l, tree: { head: w.r.head, changed: 2 } } : l))
  await refused(w, [...go, '--from-commit', w.r.head], /began on work that was never committed/)
  // A run made before trees were kept, after another: not known.
  rewrite(f.dir, (l) => {
    const { tree: _, ...rest } = l
    return l.type === 'run_start' ? { ...rest, follows: 'en_older' } : rest
  })
  await refused(w, go, /the commit call 1 found is not known: .*follows run en_older.*--from-commit <sha>/)
  await refused(w, [...go, '--from-commit', 'f'.repeat(40)], /holds no commit f{40}/)
  assert.equal(await branchCommand([...go, '--from-commit', later.slice(0, 10)]), 0, why(w))
  assert.match(w.text(), new RegExp(`from ${later.slice(0, 12)}, named with --from-commit: the journal does not say what call 1 found`))
  assert.deepEqual([(journalOf(ran(w).dir)[0]?.branch as { how: string; commit: string }).how, (journalOf(ran(w).dir)[0]?.branch as { commit: string }).commit], ['named', later])
})

test('a run whose checkout is gone is branched with --repo, in a checkout that holds the commit', async () => {
  const w = world(writes('other.txt'))
  const lane = path.join(realOf(tmp('engine-lane-')), 'lane')
  sh(w.r.dir, 'worktree', 'add', '-q', '-b', 'lane', lane)
  assert.equal(await briefCommand(['b.md', '--repo', lane, '--cap', '3', '--on', 'codex']), 0, why(w))
  const f = ran(w)
  w.quiet()
  sh(w.r.dir, 'worktree', 'remove', '--force', lane)
  const go = [f.id, '--at', '1', '--on', 'claude', '--cap', '2', '--go']
  await refused(w, go, /the first run's checkout is gone .*--repo <dir>/)
  assert.equal(await branchCommand([...go, '--repo', w.r.dir]), 0, why(w))
  assert.equal(w.claude.calls[0]?.cwd, path.join(w.r.dir, 'sandbox', 'engine', 'branches', ran(w).id))
})

test('refused with nothing made: a place for the worktree that leads outside the checkout through a junction', async () => {
  const w = world()
  const f = await briefRun(w)
  const other = path.join(realOf(tmp('engine-other-')), 'other')
  sh(w.r.dir, 'worktree', 'add', '-q', '--detach', other)
  const outside = tmp('engine-outside-')
  fs.symlinkSync(outside, path.join(other, 'sandbox'), 'junction')
  await refused(w, [f.id, '--at', '1', '--on', 'claude', '--cap', '2', '--repo', other, '--go'], /leads outside the worked repo through a link or junction/)
  assert.deepEqual(fs.readdirSync(outside), [])
})

// ---------- calls before and after ----------
test('a branch in the middle: the calls before are free and listed, the ones after are listed as paid again', async () => {
  // No seat writes: this script commits nothing, and a call begun on uncommitted work is not branched at.
  const w = world(() => ({ output: 'ok' }), () => ({ output: 'ok' }))
  const f = await first(w.r as unknown as Repo, ['a', 'b', 'c'])
  assert.equal(await branchCommand([f.id]), 0, why(w))
  assert.match(w.text(), /^ {2}4 agent-4 .* cannot be branched at: it has no label$/m)
  w.quiet()
  assert.equal(await branchCommand([f.id, '--at', 'b', '--on', 'codex', '--cap', '3', '--go']), 0, why(w))
  const text = w.text()
  assert.match(text, /^answered from its journal, free: 1 call\n {2}1 a +claude opus\/high\nchanged, and paid for:\n {2}2 b +was claude opus\/high\n +now codex gpt-6\.3-astra\/high, sandbox workspace-write/m)
  assert.match(text, /That run made 2 more; this one may make another number\.\n {2}3 c +claude opus\/high\n {2}4 agent-4 /)
  assert.deepEqual([w.codex.calls.map((c) => c.label), w.claude.calls.map((c) => c.label)], [['b'], ['c', 'agent-3']])
  // A branch of the branch keeps the first change and adds its own.
  const b = ran(w)
  w.quiet()
  assert.equal(await branchCommand([b.id, '--at', 'c', '--effort', 'low', '--cap', '3', '--go']), 0, why(w))
  const map = JSON.parse(fs.readFileSync(path.join(ran(w).dir, 'seats.json'), 'utf8')) as { calls: Record<string, unknown> }
  assert.deepEqual(Object.keys(map.calls), [said('b'), said('c')])
  assert.deepEqual([w.codex.calls.length, w.claude.calls.at(-2)?.effort], [1, 'low'])
})

// A run of before the tiers: its kept map names models, and what comes after it goes by that map (#124).
test('a kept map that names models: continue and a branch send the same models, efforts and keys as before', async () => {
  let broke = true
  const w = world(() => ({ output: 'ok' }), (req) => (req.label === 'gate-0' && broke ? { fail: 'broke' } : { output: 'ok' }))
  const OLD: SeatMap = { default: { seat: 'codex', model: 'gpt-6.3-astra' }, rules: { 'verify-head*': { seat: 'codex', model: 'gpt-6.3-astra', effort: 'low' } } }
  const labels = ['verify-head-t1', 'gate-0', 'x']
  const f = await first(w.r as unknown as Repo, labels, ok, { seats: { claude: w.claude, codex: w.codex }, seatMap: OLD, guard: guard(w.r.data, { codexLimits: () => limits(Date.now(), 10, 10) }) })
  const sent = (dir: string) => journalOf(dir).filter((l) => l.type === 'agent_reserved').map((l) => [l.label, l.seat, l.model, l.effort, l.key])
  const [head, gate, x] = sent(f.dir)
  assert.deepEqual([head, gate, x], [['verify-head-t1', 'codex', 'gpt-6.3-astra', 'low', said('verify-head-t1')], ['gate-0', 'codex', 'gpt-6.3-astra', 'high', said('gate-0')], ['x', 'codex', 'gpt-6.3-astra', 'high', said('x')]])
  broke = false
  await continueCommand([f.id])
  const c = ran(w)
  assert.deepEqual(journalOf(c.dir).filter((l) => l.type === 'agent_replayed').map((l) => l.key), [head?.[4]], why(w))
  assert.deepEqual(sent(c.dir).slice(0, 2), [gate, x])
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(c.dir, 'seats.json'), 'utf8')), OLD)
  w.quiet()
  assert.equal(await branchCommand([c.id, '--at', 'gate-0', '--effort', 'low', '--cap', '9', '--go']), 0, why(w))
  assert.deepEqual(sent(ran(w).dir).slice(0, 2), [['gate-0', 'codex', 'gpt-6.3-astra', 'low', said('gate-0')], x])
})

test("a branch of a run by tiers: a named model takes the tier's place for that call alone, and an effort leaves its model", async () => {
  const w = world(() => ({ output: 'ok' }), () => ({ output: 'ok' }))
  const f = await first(w.r as unknown as Repo, ['a', 'b', 'c'], ok, { seats: { claude: w.claude, codex: w.codex }, seatMap: { default: { seat: 'codex', tier: 'small', effort: 'medium' }, rules: { c: { seat: 'codex', tier: 'role' } } }, guard: guard(w.r.data, { codexLimits: () => limits(Date.now(), 10, 10) }) })
  const go = async (...how: string[]): Promise<unknown[]> => {
    w.quiet()
    assert.equal(await branchCommand([f.id, '--at', 'b', ...how, '--cap', '9', '--go']), 0, why(w))
    return journalOf(ran(w).dir).filter((l) => l.type === 'agent_reserved').slice(0, 2).map((l) => `${l.label} ${l.model}/${l.effort}`)
  }
  assert.deepEqual(await go('--model', 'gpt-x'), ['b gpt-x/medium', 'c gpt-6.3-astra/high'])
  assert.match(w.text(), /2 b +was codex gpt-6-luna\/medium\n +now codex gpt-x\/medium, sandbox/)
  assert.match(w.text(), /3 c +codex gpt-6\.3-astra\/high$/m)
  assert.deepEqual(await go('--effort', 'high'), ['b gpt-6-luna/high', 'c gpt-6.3-astra/high'])
  await assert.rejects(branchCommand([f.id, '--at', 'b', '--model', 'gpt-6-luna', '--cap', '9']), /nothing is changed/)
})

test('a run that answered a stop is branched at the call it paid for, with other args for that call', async () => {
  const w = world(() => ({ output: 'x' }), (req, nth) => ({ ...writes(`n${nth}.txt`, nth === 1 ? 'Which?\nSTOP: which?' : 'done\nLEFT: nothing')(req, nth) }))
  const f = await briefRun(w).catch(() => null)
  assert.equal(f, null, 'the brief stops to ask')
  const stopped = ran(w)
  w.quiet()
  assert.equal(await continueCommand([stopped.id, '--answer', 'the left one']), 0, why(w))
  const second = ran(w)
  w.quiet()
  const args = JSON.parse(fs.readFileSync(path.join(second.dir, 'args.json'), 'utf8')) as Record<string, unknown>
  const other = file(JSON.stringify({ ...args, answers: [{ at: 'STOP', text: 'the right one' }] }))
  await refused(w, [second.id, '--at', 'reader', '--cap', '2'], /no call "reader" in that run/)
  assert.equal(await branchCommand([second.id, '--at', '1', '--args', other, '--cap', '2', '--go']), 0, why(w))
  assert.match(w.text(), /^args: the ones in /m)
  assert.equal(w.codex.calls.length, 3)
  assert.match(w.codex.calls[2]?.prompt ?? '', /the right one/)
  await assert.rejects(branchCommand([second.id, '--at', 'implementer', '--on', 'claude', '--cap', '2']), /2 calls are labelled "implementer".*\(replayed, 1\)/)
})

test('a launch that preflight stops leaves the worktree and the branch, and the last lines say where and how to remove them', async () => {
  const w = world(writes('other.txt'))
  const f = await briefRun(w)
  seams.codexLimits = () => limits(Date.now(), 99, 99)
  assert.equal(await branchCommand([f.id, '--at', '1', '--effort', 'low', '--cap', '2', '--go']), 1, why(w))
  const id = ran(w).id
  assert.match(w.errs.join('\n'), /stopped at precondition[\s\S]*the call this run changes is on Codex/)
  assert.equal(paid(w), 1, 'only the first run paid')
  assert.equal(branches(w.r.dir), `centimanus/${id}`)
  assert.equal(worktrees(w.r.dir).length, 2)
  assert.match(w.text(), /this branch left no result\.json/)
  assert.match(w.text(), new RegExp(`git -C .* worktree remove .*${id}`))
  assert.match(w.text(), new RegExp(`git -C .* branch -D centimanus/${id}`))
})

// ---------- a script that changes what it is given ----------
test('a script that changes its args pays for the calls a plain run would, and the branch keeps the args as they were given', async () => {
  const w = quietWorld()
  // Each label taken off the list as it is asked for: the walk takes some, and the paid run must find them all.
  const shift = await firstOf(w, script('shift', "let l\nwhile ((l = args.labels.shift())) await agent(`say ${l}`, { label: l })\nreturn 'done'"), { labels: ['a', 'b', 'c'] })
  assert.equal(await branchCommand([shift.id, '--at', 'b', '--on', 'codex', '--cap', '3', '--go']), 0, why(w))
  assert.deepEqual([labelsOf(w.codex), labelsOf(w.claude)], [['b'], ['c']])
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(ran(w).dir, 'args.json'), 'utf8')), { labels: ['a', 'b', 'c'] })

  const other = quietWorld()
  const pop = await firstOf(other, script('pop', "args.todo.pop()\nawait agent('plan', { label: 'plan' })\nfor (const t of args.todo) await agent(`do ${t}`, { label: t })\nreturn 'done'"), { todo: ['a', 'b', 'c'] })
  assert.equal(await branchCommand([pop.id, '--at', 'plan', '--on', 'codex', '--cap', '5', '--go']), 0, why(other))
  assert.deepEqual([labelsOf(other.codex), labelsOf(other.claude)], [['plan'], ['a', 'b']])
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(ran(other).dir, 'args.json'), 'utf8')), { todo: ['a', 'b', 'c'] })
})

test('a script that changes a replayed answer is given it whole again by the paid run', async () => {
  const w = world(() => ({ output: { items: ['x'] } }), ok)
  const f = await firstOf(w, script('grow', "const r = await agent('read', { label: 'read' })\nr.items.push('and the tests')\nawait agent(`do ${r.items.join(', ')}`, { label: 'do' })\nreturn 'done'"), {})
  assert.equal(await branchCommand([f.id, '--at', 'do', '--on', 'codex', '--cap', '3', '--go']), 0, why(w))
  assert.deepEqual([labelsOf(w.codex), labelsOf(w.claude)], [['do'], []])
  assert.match(w.codex.calls[0]?.prompt ?? '', /^do x, and the tests\n/)
})

test('refused with nothing made: a prompt that carries a replayed answer as JSON, with the first checkout after a newline in it', async () => {
  const w = quietWorld()
  w.claude = fakeSeat('claude', () => ({ output: { found: `The bug is in:\n${path.join(w.r.dir, 'web', 'a.txt')}` } }))
  seams.seats = { claude: w.claude, codex: w.codex }
  const f = await firstOf(w, script('json', "const r = await agent('read', { label: 'read' })\nreturn await agent(`Fix what this names: ${JSON.stringify(r)}`, { label: 'fix' })"), {})
  await refused(w, [f.id, '--at', 'fix', '--on', 'codex', '--cap', '3', '--go'], /the prompt for call 2 names the first checkout/)
})

// ---------- what the ask says of the calls after ----------
test('a later call is listed on the seat it will be sent to, with the seat it had when that was another', async () => {
  const w = quietWorld()
  // Codex had no room as the first run began, so its seats went to the fallback; the kept map is the one before that.
  const seatMap: SeatMap = { default: { seat: 'codex', model: 'gpt-x', effort: 'high' }, codex: { fallback: { seat: 'claude', model: 'opus', effort: 'high' } } }
  const f = await firstOf(w, fixture('labels.js'), { labels: ['a', 'b'] }, { seatMap, guard: guard(w.r.data, { codexLimits: () => limits(Date.now(), 99, 99) }) })
  assert.equal(await branchCommand([f.id, '--at', 'a', '--model', 'haiku', '--cap', '4', '--go']), 0, why(w))
  assert.match(w.text(), /^ {2}2 b +codex gpt-x\/high, was claude opus\/high$/m)
  assert.ok(labelsOf(w.codex).includes('b'))
  // By the rule it ran on, the seat is said once, with the model and effort the script asked for.
  assert.equal(laterSeat({ seat: 'claude' }, { seat: 'claude', model: 'opus', effort: 'low' }), 'claude opus/low')
  assert.equal(laterSeat({ seat: 'codex', model: 'gpt-x' }, { seat: 'claude', model: 'opus', effort: 'low' }), 'codex gpt-x, the effort the script asks for, was claude opus/low')
})

test('a later call that failed there is said to be asked again and paid for; only a free one stays failed', async () => {
  const w = world((req) => (['a', 'c'].includes(req.label) ? { fail: 'broke' } : { output: 'ok' }), ok)
  const f = await firstOf(w, fixture('labels.js'), { labels: ['a', 'b', 'c'] })
  assert.equal(await branchCommand([f.id, '--at', 'b', '--on', 'codex', '--cap', '4', '--go']), 0, why(w))
  assert.match(w.text(), /^ {2}1 a +claude opus\/high \(it failed there, and stays failed\)$/m)
  assert.match(w.text(), /^ {2}3 c +claude opus\/high \(it failed there: it is asked again, and paid for\)$/m)
  assert.deepEqual(labelsOf(w.claude), ['c', 'agent-3'])
})

test('refused with nothing made: --args with which the script no longer asks for a call before the one named', async () => {
  const w = quietWorld()
  const f = await firstOf(w, fixture('labels.js'), { labels: ['a', 'b', 'c'] })
  const go = [f.id, '--at', 'c', '--on', 'codex', '--cap', '3', '--go', '--args']
  await refused(w, [...go, file(JSON.stringify({ labels: ['a', 'c'] }))], /with these args the script no longer asks for "b", which came before call 3 \("c"\)/)
  await refused(w, [...go, file(JSON.stringify({ labels: ['c'] }))], /no longer asks for "a", "b", which came before/)
  assert.equal(await branchCommand([...go, file(JSON.stringify({ labels: ['a', 'b', 'c', 'd'] }))]), 0, why(w))
  assert.deepEqual([labelsOf(w.codex), labelsOf(w.claude)], [['c'], ['d', 'agent-3']])
})

test('refused with nothing made: a call that began while an earlier one was unfinished, one held at its window included', async () => {
  const w = quietWorld()
  const f = await firstOf(w, fixture('labels.js'), { labels: ['a', 'c', 'b'] })
  // As a call refused for usage and held is written: its first attempt ends, others are made, and it is
  // made again after them.
  const mine = (l: Line): boolean => l.key === said('a')
  const [begun, over] = [f.lines.find((l) => l.type === 'agent_reserved' && mine(l)) as Line, f.lines.find((l) => l.type === 'agent_end' && mine(l)) as Line]
  const last = f.lines.findIndex((l) => l.type === 'agent_reserved' && l.key === said('b'))
  const lines = [...f.lines.slice(0, last + 1).map((l) => (l === over ? { ...l, ok: false, output: null, wall: true } : l)), { ...begun, attempt: 2 }, { ...over, attempt: 2 }, ...f.lines.slice(last + 1)]
  fs.writeFileSync(path.join(f.dir, JOURNAL_FILE), lines.map((l) => `${JSON.stringify(l)}\n`).join(''))
  const says = /call 3 \("b"\) began while "a" \(call 1\) was unfinished.*branch at an earlier call/
  await refused(w, [f.id, '--at', 'b', '--on', 'codex', '--cap', '3', '--go'], says)
  await refused(w, [f.id, '--at', 'b', '--on', 'codex', '--cap', '3'], says)
  w.quiet()
  assert.equal(await branchCommand([f.id]), 0, why(w))
  assert.match(w.text(), /^ {2}1 a .* can be branched at, from /m)
  assert.match(w.text(), /^ {2}2 c .* cannot be branched at: it began while "a" \(call 1\) was unfinished/m)
  assert.match(w.text(), /^ {2}3 b .* cannot be branched at: it began while "a" \(call 1\) was unfinished/m)
})

// ---------- the change is kept, or said to be gone ----------
test('continue --args of a branch: refused when the script no longer asks for the changed call, else the change is kept', async () => {
  let n = 0
  const w = world((req, nth) => (++n === 1 ? { fail: 'the seat fell over' } : writes('other.txt')(req, nth)))
  const f = await briefRun(w)
  assert.equal(await branchCommand([f.id, '--at', '1', '--on', 'claude', '--cap', '3', '--go']), 3, why(w))
  const b = ran(w)
  w.quiet()
  const args = JSON.parse(fs.readFileSync(path.join(b.dir, 'args.json'), 'utf8')) as Record<string, unknown>
  const same = untouched(w)
  await assert.rejects(continueCommand([b.id, '--args', file(JSON.stringify({ ...args, brief: `${args.brief}\nAnd a test.` }))]), /no longer asks for the call this run changes \("implementer"\): it comes to "implementer" in other words, so the change no longer applies: branch again/)
  same()
  assert.equal(await continueCommand([b.id, '--args', file(JSON.stringify(args))]), 0, why(w))
  assert.deepEqual([w.claude.calls.length, w.codex.calls.length], [2, 1])

  // Other args for what comes after the changed call leave it as it is; for what comes before it, they do not.
  const o = world(ok, (_req, nth) => (nth === 1 ? { fail: 'broke' } : { output: 'x' }))
  const g = await firstOf(o, fixture('labels.js'), { labels: ['a', 'b'] })
  assert.equal(await branchCommand([g.id, '--at', 'b', '--on', 'codex', '--cap', '9', '--go']), 0, why(o))
  const c = ran(o)
  o.quiet()
  await assert.rejects(continueCommand([c.id, '--args', file(JSON.stringify({ labels: ['z', 'b'] }))]), /no longer asks for the call this run changes \("b"\): it comes to "z" instead/)
  await assert.rejects(continueCommand([c.id, '--args', file(JSON.stringify({ labels: ['a'] }))]), /no longer asks for the call this run changes \("b"\): it comes to a call with no label instead/)
  assert.equal(await continueCommand([c.id, '--args', file(JSON.stringify({ labels: ['a', 'b', 'z'] }))]), 0, why(o))
  assert.deepEqual(labelsOf(o.codex), ['b', 'b'])
})

test('continue of a branch whose script was edited: refused when it no longer asks for the changed call, else the change is kept', async () => {
  const w = quietWorld()
  const body = (b: string, c = 'three'): string => `await agent('one', { label: 'a' })\n${b}await agent('${c}', { label: 'c' })\nreturn 'done'`
  const asked = "await agent('two', { label: 'b' })\n"
  const at = script('edit', body(asked))
  const write = (text: string): void => fs.writeFileSync(at, `export const meta = {\n  name: 'edit',\n}\n${text}\n`)
  const f = await firstOf(w, at, {})
  assert.equal(await branchCommand([f.id, '--at', 'b', '--on', 'codex', '--cap', '9', '--go']), 0, why(w))
  const b = ran(w)
  w.quiet()
  const gone = (how: string) => new RegExp(`^Error: the script has changed since that run and no longer asks for the call this run changes \\("b"\\): ${how}, so the change no longer applies: branch again$`)
  const same = untouched(w)
  write(body("await agent('two, in other words', { label: 'b' })\n"))
  await assert.rejects(continueCommand([b.id]), gone('it comes to "b" in other words'))
  write(body(''))
  await assert.rejects(continueCommand([b.id]), gone('it ends before it'))
  write(body('', 'three, edited'))
  await assert.rejects(continueCommand([b.id]), gone('it comes to "c" instead'))
  write("await agent('one', { label: 'a' })\nreturn 'done'")
  await assert.rejects(continueCommand([b.id]), gone('it ends before it'))
  write("await agent('one', { label: 'a' })\nthrow new Error('broken')")
  await assert.rejects(continueCommand([b.id]), gone('it throws before it'))
  same()
  // Edited after the changed call only: the change still applies, and the call is answered from the journal.
  write(body(asked, 'three, edited'))
  w.quiet()
  assert.equal(await continueCommand([b.id]), 0, why(w))
  assert.match(w.text(), /^the script has changed since that run: /m)
  assert.deepEqual([w.codex.calls.length, w.claude.calls.length], [1, 2])
  const map = JSON.parse(fs.readFileSync(path.join(ran(w).dir, 'seats.json'), 'utf8')) as SeatMap
  assert.deepEqual(Object.values(map.calls ?? {}).map((r) => r.seat), ['codex'])
})

test('a changed call is lost when the walk stops, without it, at a call that came after it; one still to come is not known, and is let go on', () => {
  const at = (key: string): [string, Record<string, unknown>] => ['agent_reserved', { key, label: key.toLowerCase(), trail: 't' }]
  const lines = journal(at('A'), at('B'), at('C'))
  const map = (key: string): SeatMap => ({ calls: { [key]: { seat: 'codex', model: 'gpt-x' } } })
  const stops = (key: string, ...answered: string[]) => ({ at: { key, trail: 't', label: key.toLowerCase(), prompt: '' }, answered: answered.map((k) => ({ key: k, trail: 't', label: k.toLowerCase() })), reserved: 0, end: { how: 'interrupted' as const } })
  assert.match(changeLost(stops('C', 'A'), map('B'), lines) as string, /the call this run changes \("b"\): it comes to "c" instead/)
  assert.equal(changeLost(stops('C', 'A', 'B'), map('B'), lines), null)
  assert.equal(changeLost(stops('B', 'A'), map('B'), lines), null)
  assert.equal(changeLost(stops('A'), map('B'), lines), null)
  // A branch of a branch keeps a change to a later call this run never came to: nothing is known of it.
  assert.equal(changeLost(stops('X', 'A'), map('Z'), lines), null)
})

test('a branch of an edited-prompt branch with --args that reword the call: the seat gets the new words, and the ask says the edit is dropped', async () => {
  const w = world()
  const f = await briefRun(w)
  assert.equal(await branchCommand([f.id, '--at', '1', '--prompt', file('Edited by hand.'), '--cap', '2', '--go']), 0, why(w))
  const b = ran(w)
  w.quiet()
  const args = JSON.parse(fs.readFileSync(path.join(b.dir, 'args.json'), 'utf8')) as Record<string, unknown>
  const other = file(JSON.stringify({ ...args, brief: 'A wholly new brief\nwith a second line' }))
  const dropped = /^the edited prompt that run sent for this call is dropped: the new args change what the script asks here$/m
  assert.equal(await branchCommand([b.id, '--at', '1', '--args', other, '--show-prompt']), 0, why(w))
  assert.match(w.text(), /^A wholly new brief/)
  w.quiet()
  assert.equal(await branchCommand([b.id, '--at', '1', '--args', other, '--cap', '2', '--go']), 0, why(w))
  assert.match(w.text(), dropped)
  assert.doesNotMatch(w.text(), /the changed one that run sent|prompt: as it was/)
  assert.match(w.text(), /^ +prompt: as the script words it with the new args:\n +A wholly new brief\n +with a second line$/m)
  assert.match(w.codex.calls[2]?.prompt ?? '', /^A wholly new brief/)
  const map = JSON.parse(fs.readFileSync(path.join(ran(w).dir, 'seats.json'), 'utf8')) as SeatMap
  assert.deepEqual(Object.values(map.calls ?? {}).map((r) => 'prompt' in r), [false], 'the old key and its prompt are gone from the kept seats')
  // Without new words for the call the edit is kept, and nothing is said to be dropped.
  w.quiet()
  assert.equal(await branchCommand([b.id, '--at', '1', '--effort', 'low', '--cap', '2', '--go']), 0, why(w))
  assert.match(w.text(), /prompt: the changed one that run sent, as it was/)
  assert.doesNotMatch(w.text(), dropped)
  assert.match(w.codex.calls[3]?.prompt ?? '', /^Edited by hand\./)
})

// ---------- folders, and the seats as they are said ----------
test('refused with nothing made: args with a relative work folder', async () => {
  const w = quietWorld()
  const f = await firstOf(w, fixture('labels.js'), { labels: ['a'] })
  for (const key of ['workDir', 'scratchRoot']) {
    await refused(w, [f.id, '--at', 'a', '--on', 'codex', '--cap', '3', '--go', '--args', file(JSON.stringify({ labels: ['a'], [key]: 'sandbox/w' }))], new RegExp(`the args' ${key} is relative`))
  }
})

test('refused with nothing made: --args whose work or scratch folder is outside the first checkout', async () => {
  const w = quietWorld()
  const f = await firstOf(w, fixture('labels.js'), { labels: ['a'] })
  for (const key of ['workDir', 'scratchRoot']) {
    const args = file(JSON.stringify({ labels: ['a'], [key]: tmp('engine-apart-') }))
    await refused(w, [f.id, '--at', 'a', '--on', 'codex', '--cap', '3', '--go', '--args', args], new RegExp(`the args' ${key} names a folder outside the first checkout`))
  }
  assert.equal(fs.existsSync(path.join(w.r.dir, 'sandbox', 'engine', 'branches')), false)
})

test('a folder that is in the first checkout, or holds it, is not given to the seats; the ask lists those given and those left out', async () => {
  const w = quietWorld()
  const [up, inside, apart] = [path.dirname(w.r.dir), path.join(w.r.dir, 'web'), realOf(tmp('engine-apart-'))]
  const f = await firstOf(w, fixture('labels.js'), { labels: ['a'] }, { launch: { addDirs: [up, inside, apart] } })
  const go = [f.id, '--at', 'a', '--on', 'codex', '--cap', '3']
  assert.equal(await branchCommand(go), 0, why(w))
  const lines = (says: string) => w.said.filter((l) => l.includes(says))
  assert.deepEqual(lines('also given to the seats, as in that run: '), [`      also given to the seats, as in that run: ${apart}`])
  assert.deepEqual(lines('not given to the seats'), [up, inside].map((d) => `      not given to the seats, as it is in the first checkout or holds it: ${d}`))
  assert.equal(await branchCommand([...go, '--go']), 0, why(w))
  const got = w.codex.calls[0]?.extraDirs ?? []
  assert.deepEqual([up, inside, apart].map((d) => got.includes(d)), [false, false, true])
})

test('the seats of a branch are said once, with --go too, as the first run\'s map with the call changed', async () => {
  const w = quietWorld()
  const f = await firstOf(w, fixture('labels.js'), { labels: ['a'] })
  for (const go of [[], ['--go']]) {
    w.quiet()
    assert.equal(await branchCommand([f.id, '--at', 'a', '--on', 'codex', '--cap', '3', ...go]), 0, why(w))
    assert.deepEqual(w.said.filter((l) => /^seats: /.test(l)), ["seats: that run's seat map, with the one call changed; cap: 3 paid attempts"])
    assert.equal(w.said.filter((l) => /the changed call \w{8}: /.test(l)).length, 1)
    assert.equal(w.said.filter((l) => /^limits in force: /.test(l)).length, 1)
  }
})

test('the changed call of a web brief is shown with the tools it gets: the reader the web, the writer not', async () => {
  const found = (): FakeReply => ({ output: 'found\nLEFT: nothing' })
  const w = world(found, found)
  const f = await briefRun(w, '--read-only', '--web')
  assert.equal(await branchCommand([f.id, '--at', 'reader', '--on', 'claude', '--cap', '2']), 0, why(w))
  assert.match(w.text(), /^ +now claude sonnet\/high, permission mode auto, tools Read,Glob,Grep,WebFetch,WebSearch, lean context$/m)
  assert.match(w.text(), /^ {2}the changed call \w{8}: claude .*tools Read,Glob,Grep,WebFetch,WebSearch, /m)
  assert.doesNotMatch(w.text(), /if it is the reader/)

  const v = world(found, (req, nth) => (req.label === 'reader' ? found() : writes('built.txt')(req, nth)))
  const g = await briefRun(v, '--web')
  assert.equal(await branchCommand([g.id, '--at', 'implementer', '--on', 'claude', '--cap', '2']), 0, why(v))
  assert.match(v.text(), /^ {2}the changed call \w{8}: claude .*tools Bash,Read,Edit,Write,Glob,Grep, /m)
  assert.doesNotMatch(v.text(), /if it is the reader/)
})

test('the changed call of a read-only brief that goes to Claude reads only: no Bash in what is shown, and it is told so', async () => {
  const w = world(() => ({ output: 'looked\nLEFT: nothing' }), () => ({ output: 'looked\nLEFT: nothing' }))
  const f = await briefRun(w, '--read-only')
  const argv = [f.id, '--at', '1', '--on', 'claude', '--cap', '2']
  assert.equal(await branchCommand(argv), 0, why(w))
  assert.match(w.text(), /^ +now claude sonnet\/high, permission mode auto, tools Read,Glob,Grep, lean context$/m)
  assert.equal(await branchCommand([...argv, '--go']), 0, why(w))
  assert.equal(w.claude.calls[0]?.writable, false)
  assert.match(w.claude.calls[0]?.prompt ?? '', /Engine note: this call is read-only/)
})

// ---------- a run that may go to its fallbacks ----------
for (const [on, other] of [['claude', 'codex'], ['codex', 'claude']] as const) test(`a brief --on ${on} --fallback is branched at its first call and at a later one: the look, and --go`, async () => {
  const w = world(() => ({ output: 'found\nLEFT: nothing' }), () => ({ output: 'found\nLEFT: nothing' }))
  const look = async (...more: string[]): Promise<string> => {
    w.quiet()
    assert.equal(await branchCommand([one, '--cap', '3', ...more]), 0, why(w))
    return w.text()
  }
  assert.equal(await briefCommand(['b.md', '--repo', w.r.dir, '--cap', '3', '--on', on, '--web', '--read-only', '--fallback']), 0, why(w))
  const one = ran(w).id
  const mine = w[on]
  assert.deepEqual(labelsOf(mine), ['reader'])
  // A web brief that may write has a second call.
  w.quiet()
  assert.equal(await briefCommand(['b.md', '--repo', w.r.dir, '--cap', '3', '--on', on, '--web', '--fallback']), 0, why(w))
  const two = ran(w).id
  const was = paid(w)

  assert.match(await look('--at', '1', '--effort', 'low'), /^answered from its journal, free: 0 calls$/m)
  w.quiet()
  assert.equal(await branchCommand([two, '--at', 'implementer', '--on', other, '--cap', '3']), 0, why(w))
  assert.match(w.text(), /^answered from its journal, free: 1 call/m)
  assert.match(w.text(), new RegExp(`the changed call \\w{8}: ${other} .*it never goes to a fallback`))
  assert.match(w.text(), /^(with the fallback, when|if \w+ has no room later in the run, the other calls go to the fallback)/m, 'the calls after it may still go over')
  assert.equal(paid(w), was)

  const before = w[other].calls.length
  await look('--at', '1', '--effort', 'low', '--go')
  assert.equal(paid(w), was + 1)
  w.quiet()
  assert.equal(await branchCommand([two, '--at', 'implementer', '--on', other, '--cap', '3', '--go']), 0, why(w))
  assert.equal(w[other].calls.length, before + 1, 'the one before it is answered from the journal')
})

test('a run by a map with a fallback each way, and rules inside them, is branched at its first call and at a later one', async () => {
  const w = quietWorld()
  const codex = { seat: 'codex', model: 'gpt-x', effort: 'high' }
  const claude = { seat: 'claude', model: 'opus', effort: 'high' }
  for (const seatMap of [{ default: claude, claude: { fallback: { ...codex, rules: { 'b*': { ...codex, effort: 'low' } } } } }, { default: codex, codex: { fallback: { ...claude, rules: { 'b*': { ...claude, model: 'haiku' } } } } }] as SeatMap[]) {
    const f = await firstOf(w, fixture('labels.js'), { labels: ['a', 'b'] }, { seatMap, launch: { fallbacks: 'all' } })
    for (const at of ['a', 'b']) for (const go of [[], ['--go']]) {
      w.quiet()
      const was = paid(w)
      assert.equal(await branchCommand([f.id, '--at', at, '--effort', 'medium', '--cap', '5', ...go]), 0, why(w))
      assert.match(w.text(), /^with the fallback, when |^if \w+ has no room later in the run, the other calls go to the fallback/m)
      assert.equal(paid(w) - was, go.length ? (at === 'a' ? 3 : 2) : 0)
    }
  }
})

// ---------- refusals of the command, each with nothing made ----------
// A run of labels.js, and the command that would branch it at its first call, on Codex.
const atA = async (w: World, o: Partial<RunSpec> = {}) => {
  const f = await firstOf(w, fixture('labels.js'), { labels: ['a'] }, o)
  return { f, go: [f.id, '--at', 'a', '--on', 'codex', '--cap', '3', '--go'] }
}
const naming = (dir: string): string => file(`Fix ${path.join(dir, 'web', 'a.txt')}`)
// Another checkout of the same repository, apart from the first.
const another = (w: World): string => {
  const at = path.join(realOf(tmp('engine-other-')), 'other')
  sh(w.r.dir, 'worktree', 'add', '-q', '--detach', at)
  return at
}

test('refused with nothing made: a prompt or args that name the checkout named with --repo', async () => {
  const w = quietWorld()
  const { go } = await atA(w)
  const other = another(w)
  await refused(w, [...go, '--repo', other, '--prompt', naming(other)], /the prompt for call 1 names the first checkout/)
  await refused(w, [...go, '--repo', other, '--args', file(JSON.stringify({ labels: ['a'], note: other }))], /the args name the first checkout/)
  assert.equal(await branchCommand([...go.slice(0, -1), '--repo', other, '--prompt', naming(tmp('engine-apart-'))]), 0, why(w))
})

test('refused with nothing made: a branch of a branch whose prompt names the checkout the first one is inside', async () => {
  const w = quietWorld()
  const { go } = await atA(w)
  assert.equal(await branchCommand(go), 0, why(w))
  const b = ran(w)
  w.quiet()
  await refused(w, [b.id, '--at', 'a', '--cap', '3', '--go', '--prompt', naming(w.r.dir)], /the prompt for call 1 names the first checkout/)
})

test('refused with nothing made: a run whose folder is not inside its checkout', async () => {
  const w = quietWorld()
  const { f, go } = await atA(w)
  const elsewhere = bare().dir
  rewrite(f.dir, (l) => (l.type === 'preflight_ok' ? { ...l, repo: elsewhere } : l))
  await refused(w, go, /the run's folder .* is not inside its checkout .*, so it cannot be found in a worktree/)
})

test('refused with nothing made: a folder the run worked in that the commit does not have', async () => {
  const w = quietWorld()
  // Git keeps no empty folder, so the checkout is clean with it and no commit has it.
  const empty = path.join(w.r.dir, 'empty')
  fs.mkdirSync(empty)
  const { go } = await atA(w, { cwd: empty })
  await refused(w, go, /the run worked in empty\/ of its checkout, and commit [0-9a-f]{12} has no such folder/)
})

test('refused with nothing made: a Codex call with no model on record, until one is named', async () => {
  const w = quietWorld()
  const f = await firstOf(w, fixture('labels.js'), { labels: ['a'] }, { seatMap: { default: { seat: 'codex', model: 'gpt-x' } } })
  // As a journal that kept no model for the call has it.
  rewrite(f.dir, (l) => {
    if (l.type !== 'agent_reserved') return l
    const { model: _, ...rest } = l
    return rest as Line
  })
  const go = [f.id, '--at', 'a', '--effort', 'low', '--cap', '3']
  await refused(w, [...go, '--go'], /call 1 has no model on record: name one with --model/)
  assert.equal(await branchCommand([...go, '--model', 'gpt-x']), 0, why(w))
})

test('refused with nothing made: a run whose script is gone', async () => {
  const w = quietWorld()
  const at = script('gone', "return await agent('one', { label: 'a' })")
  const f = await firstOf(w, at, {})
  fs.rmSync(at)
  await refused(w, [f.id, '--at', 'a', '--on', 'codex', '--cap', '3', '--go'], /^Error: the script does not exist: /)
})

test('refused with nothing made: a --repo that is no git checkout', async () => {
  const w = quietWorld()
  const { go } = await atA(w)
  await refused(w, [...go, '--repo', tmp('engine-plain-')], /^Error: --repo is not a git checkout: /)
})

test("refused with nothing made: a place for the worktree that a run's lock or marker names", async () => {
  const w = quietWorld()
  const { go } = await atA(w)
  const named = path.join(w.r.dir, 'sandbox', 'engine', 'branches')
  const record = { runId: 'en_held', pid: 1, startedAt: '2026-01-01T00:00:00.000Z', touchedAt: '2026-01-01T00:00:00.000Z', repo: w.r.dir, runDir: named }
  const lock = path.join(locksDir(w.r.data), 'held.json')
  fs.mkdirSync(path.dirname(lock), { recursive: true })
  fs.writeFileSync(lock, JSON.stringify(record))
  await refused(w, go, /the run folder is run en_held's, named by the lock /)
  fs.rmSync(lock)
  const marker = markerFile(w.r.dir) as string
  fs.writeFileSync(marker, JSON.stringify({ ...record, lockFile: path.join(tmp('engine-gone-'), 'none.json') }))
  await refused(w, go, /the run folder is run en_held's, named by the marker /)
  fs.rmSync(marker)
  assert.equal(await branchCommand(go), 0, why(w))
})

test('refused on the command line: an option given twice, and a blank value', () => {
  assert.throws(() => parseBranch(['en_x', '--at', '1', '--at', '2', '--cap', '1']), /^Error: --at is given twice$/)
  assert.throws(() => parseBranch(['en_x', '--at', '1', '--cap', '1', '--timeout-min', '5', '--timeout-min', '9']), /^Error: --timeout-min is given twice$/)
  for (const blank of ['', '  ']) assert.throws(() => parseBranch(['en_x', '--at', '1', '--cap', '1', '--model', blank]), /^Error: --model needs a value$/)
})

// ---------- what the seat is given ----------
test("the first run's timeout, at-once, permission mode, hold and default context are the branch's", async () => {
  const w = quietWorld()
  const { go } = await atA(w, { launch: { timeoutMin: 7, atOnce: 2, permissionMode: 'plan', holdMaxMin: 9, lean: false } })
  assert.equal(await branchCommand(go), 0, why(w))
  assert.equal(w.codex.calls[0]?.timeoutMs, 7 * 60_000)
  const read = readPrior(w.r.data, ran(w).id)
  assert.ok(!('refused' in read), JSON.stringify(read))
  const kept = read.launch ?? {}
  assert.deepEqual([kept.timeoutMin, kept.atOnce, kept.permissionMode, kept.holdMaxMin, kept.lean], [7, 2, 'plan', 9, false])
  assert.match(w.text(), /^ +now codex .*, default context$/m)
  assert.match(w.text(), /^ {2}the changed call .*default context/m)
})

// ---------- what is said ----------
test('a call before the named one that the script had not asked for by then is said to be paid for again', async () => {
  const w = world((req) => ({ output: 'ok', ...(req.label === 'a1' ? { afterMs: 500 } : {}) }), ok)
  // b1 and b2 end while a1 is out, so c begins with nothing unfinished; replayed, a1 comes back at
  // once and c is asked before b2.
  const two = script('two', "const one = (l) => agent(`say ${l}`, { label: l })\nawait parallel([async () => { await one('a1'); await one('c') }, async () => { await one('b1'); await one('b2') }])\nreturn 'done'")
  const f = await firstOf(w, two, {})
  assert.equal(await branchCommand([f.id, '--at', 'c', '--on', 'codex', '--cap', '4', '--go']), 0, why(w))
  assert.match(w.text(), /^b2 came before it, but the script had not asked for it by then: it is paid for again$/m)
  assert.doesNotMatch(w.text(), /^(a1|b1) came before it/m)
  assert.deepEqual([labelsOf(w.codex), labelsOf(w.claude)], [['c'], ['b2']])
})

test('a script changed since the run is said to be, and an unchanged one is not', async () => {
  const w = quietWorld()
  const at = script('edited', "return await agent('one', { label: 'a' })")
  const f = await firstOf(w, at, {})
  const go = [f.id, '--at', 'a', '--on', 'codex', '--cap', '3']
  const changed = /^the script has changed since that run: it may act differently after the branch point$/m
  assert.equal(await branchCommand(go), 0, why(w))
  assert.doesNotMatch(w.text(), changed)
  fs.appendFileSync(at, '// edited since\n')
  w.quiet()
  assert.equal(await branchCommand(go), 0, why(w))
  assert.match(w.text(), changed)
})

test('a run that worked below the top is said to work in that folder again, and one at the top is not', async () => {
  const w = quietWorld()
  const sub = /^ {6}it works in its (.*) folder, as that run did$/m
  const top = await atA(w)
  assert.equal(await branchCommand(top.go.slice(0, -1)), 0, why(w))
  assert.doesNotMatch(w.text(), sub)
  const below = await atA(w, { cwd: path.join(w.r.dir, 'web') })
  w.quiet()
  assert.equal(await branchCommand(below.go.slice(0, -1)), 0, why(w))
  assert.equal(sub.exec(w.text())?.[1], 'web')
})

test('no Claude ping is spoken of when no seat of the branch is Claude', async () => {
  const w = quietWorld()
  const f = await firstOf(w, fixture('labels.js'), { labels: ['a'] }, { seatMap: { default: { seat: 'codex', model: 'gpt-x' } } })
  assert.equal(await branchCommand([f.id, '--at', 'a', '--effort', 'low', '--cap', '3']), 0, why(w))
  assert.doesNotMatch(w.text(), /Claude may be pinged/)
})

test('the list says that a call comes after one with no label', async () => {
  const w = quietWorld()
  const f = await firstOf(w, script('after', "await agent('one', { label: 'a' })\nawait agent('no label')\nreturn await agent('two', { label: 'b' })"), {})
  assert.equal(await branchCommand([f.id]), 0, why(w))
  assert.match(w.text(), /^ {2}1 a .* can be branched at, from /m)
  assert.match(w.text(), /^ {2}3 b .* cannot be branched at: it comes after a call with no label$/m)
})

test('the list says of each call when no commit holds what it saw, or when the commit is not known', async () => {
  const w = quietWorld()
  const f = await firstOf(w, fixture('labels.js'), { labels: ['a', 'b', 'c'] })
  // b began on uncommitted work; c is as a run made before trees were kept, after another, wrote it.
  rewrite(f.dir, (l) => {
    if (l.type === 'run_start') return { ...l, follows: 'en_older' }
    if (l.type !== 'agent_reserved') return l
    if (l.label === 'b') return { ...l, tree: { head: w.r.head, changed: 2 } }
    if (l.label !== 'c') return l
    const { tree: _, ...rest } = l
    return rest as Line
  })
  assert.equal(await branchCommand([f.id]), 0, why(w))
  assert.match(w.text(), /^ {2}1 a .* can be branched at, from /m)
  assert.match(w.text(), /^ {2}2 b .* cannot be branched at: call 2 began on work that was never committed, so no commit holds what it saw$/m)
  assert.match(w.text(), /^ {2}3 c .* commit not known \(.*follows run en_older.*\): branch with --from-commit <sha>$/m)
})
