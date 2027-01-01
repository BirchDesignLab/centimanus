// `brief` end to end: the command's own path through the same launch as run, with fake seats and a
// throwaway checkout. Nothing here starts a vendor's program or pays for anything.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { buildEngineRun } from '../../server/src/engine-run.ts'
import { BRIEF_SCRIPT, briefSeatMap, parseBrief, runOptions } from '../src/brief.ts'
import { JOURNAL_FILE, readJournal } from '../src/journal.ts'
import type { Line } from '../src/journal.ts'
import { briefCommand, continueCommand, seams } from '../src/main.ts'
import { runsDir } from '../src/paths.ts'
import { run } from '../src/runtime.ts'
import { headOf } from '../src/seatcommit.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { FakeReply } from '../src/seats/fake.ts'
import { CLAUDE_FALLBACK, CODEX_EFFORT, CODEX_MODEL } from '../src/seats/tiers.ts'
import type { Seat, SeatRequest } from '../src/seats/types.ts'
import { fixture, guard, limits, repo, sh, signedIn } from './helpers.ts'
import type { Repo } from './helpers.ts'
import { lane } from './review-shape.ts'

const TEXT = '# Fix the parser\n\nIt drops the last token.\n'
const ROOM = (): ReturnType<typeof limits> => limits(Date.now(), 10, 10)
const NO_ROOM = (): ReturnType<typeof limits> => limits(Date.now(), 99, 99)

// A seat that, told not to commit, leaves `built.txt` in the tree and its message where it was told.
const builds = (message = 'feat: fix the parser\n'): ((req: SeatRequest) => FakeReply) => (req) => {
  const at = /^(.*commit-message\.txt)$/m.exec(req.prompt)?.[1]
  if (at) {
    fs.mkdirSync(path.dirname(at), { recursive: true })
    fs.writeFileSync(at, message)
  }
  return { output: 'I fixed it', write: { file: path.join(req.cwd, 'built.txt'), text: 'built\n' } }
}
const looks = (): FakeReply => ({ output: 'Nothing wrong here' })

type Said = { said: string[]; errs: string[] }
// The seams a test puts in place of the machine, for one checkout and one data folder.
function setup(r: Repo, seats: Record<string, Seat>, o: { limits?: typeof ROOM } = {}): Said {
  const out: Said = { said: [], errs: [] }
  process.env.CENTIMANUS_DATA = r.data
  Object.assign(seams, {
    seats, cli: (seat: string) => `/bin/${seat}`, signIn: signedIn, codexLimits: o.limits ?? ROOM, say: (l: string) => out.said.push(l), err: (l: string) => out.errs.push(l),
    io: { readFile: (f: string) => (f === 'b.md' ? TEXT : (() => { throw new Error(`ENOENT: ${f}`) })()), readStdin: () => TEXT },
  })
  return out
}
const flags = (r: Repo, ...more: string[]): string[] => ['b.md', '--repo', r.dir, '--cap', '3', ...more]

const runIdOf = (s: Said): string => /^run (en_\w+)$/m.exec(s.said.join('\n'))?.[1] as string
const runDirOf = (s: Said): string => /^run folder: (.*)$/m.exec(s.said.join('\n'))?.[1] as string
const journalOf = (dir: string): Line[] => readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'))
const text = (s: Said): string => s.said.join('\n')

// ---------- a brief, on either vendor ----------
test('a writable brief on Claude or on Codex: one journaled run, a commit by the engine, and a closing text that says it', async () => {
  for (const vendor of ['claude', 'codex']) {
    const r = repo()
    const seat = fakeSeat(vendor, builds())
    const s = setup(r, { [vendor]: seat })
    const before = headOf(r.dir)
    const code = await briefCommand(flags(r, '--on', vendor))
    const at = vendor
    assert.equal(code, 0, `${at}: ${text(s)}\n${s.errs.join('\n')}`)
    // What was said before anything was paid for: the brief's name, then the seat, its permissions and the cap.
    const said = text(s)
    assert.match(said, /^brief: Fix the parser$/m, at)
    assert.match(said, /^seats: the brief's own seat map; cap: 3 paid attempts$/m, at)
    if (vendor === 'claude') assert.match(said, /^ {2}every label: claude sonnet\/high, permission mode auto, tools Bash,Read,Edit,Write,Glob,Grep, lean context$/m)
    else {
      assert.match(said, new RegExp(`^ {2}every label: codex ${CODEX_MODEL.replace(/\./g, '\\.')}/${CODEX_EFFORT}, sandbox workspace-write, no web search, lean context$`, 'm'))
      assert.match(said, /no fallback is named: a run where Codex has no room.*\(--fallback names Claude Opus high\)/)
    }
    // The seat was asked to write, told not to commit, and the engine committed.
    assert.equal(seat.calls.length, 1, at)
    assert.equal(seat.calls[0]?.writable, true, at)
    assert.match(seat.calls[0]?.prompt ?? '', /do not run `git add` or `git commit`/, at)
    assert.notEqual(headOf(r.dir), before, at)
    assert.equal(sh(r.dir, 'log', '-1', '--format=%s'), 'feat: fix the parser', at)
    assert.equal(sh(r.dir, 'status', '--porcelain'), '', at)
    // Closing text.
    const head = (headOf(r.dir) as string).slice(0, 12)
    assert.match(said, /^the script returned: "I fixed it"$/m, at)
    assert.ok(said.includes(`committed ${head} (1 file): built.txt`), said)
    assert.match(said, /^full result: .*result\.json$/m, at)
    // The journal: the run's own, named, finishing with what it came to; and the inbox knows it.
    const dir = runDirOf(s)
    const lines = journalOf(dir)
    assert.equal(lines[0]?.type, 'run_start', at)
    assert.equal(lines[0]?.name, 'Fix the parser', at)
    assert.equal(lines[0]?.script, BRIEF_SCRIPT, at)
    assert.deepEqual(lines.find((l) => l.type === 'run_end')?.finish, { commits: [{ label: 'implementer', ok: true, head: headOf(r.dir), files: ['built.txt'] }], left: [] }, at)
    assert.ok(fs.existsSync(path.join(runsDir(r.data), `${runIdOf(s)}.json`)), `${at}: registered for the inbox`)
    const row = buildEngineRun({ id: runIdOf(s), journal: fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'), outputs: {}, goneAt: null, now: Date.now() })
    assert.equal(row.name, 'Fix the parser', `${at}: the inbox row is the brief's name`)
    assert.equal(row.agents[0]?.vendor, vendor, at)
  }
})

// signin-status.mjs: codex-empty.txt. A Codex-only brief never asks about Claude.
test('a signed-out Codex brief stops before reserving a call', async () => {
  const r = repo()
  const codex = fakeSeat('codex', looks)
  const s = setup(r, { claude: fakeSeat('claude', looks), codex })
  const checked: string[] = []
  seams.signIn = {
    env: {},
    proc: async (bin) => {
      checked.push(bin)
      return { started: true, timedOut: false, ms: 1, code: 1, stdout: '', stderr: 'Not logged in\n' }
    },
  }
  assert.equal(await briefCommand(flags(r, '--on', 'codex')), 1)
  assert.deepEqual(checked, ['/bin/codex'])
  assert.equal(codex.calls.length, 0)
  assert.match(s.errs.join('\n'), /stopped at precondition:[\s\S]*Codex.*signed out.*codex login/)
  assert.deepEqual(journalOf(runDirOf(s)).map((l) => l.type), ['run_start', 'preflight_failed', 'run_end'])
})

test('a brief is held to the same checks as a run: a dirty checkout is refused before a seat is asked', async () => {
  const r = repo()
  const seat = fakeSeat('claude', builds())
  const s = setup(r, { claude: seat })
  fs.writeFileSync(path.join(r.dir, 'stray.txt'), 'x\n')
  assert.equal(await briefCommand(flags(r, '--on', 'claude')), 1)
  assert.equal(seat.calls.length, 0)
  assert.match(s.errs.join('\n'), /stopped at precondition/)
})

test('a read-only brief commits nothing; its seat is not writable; a clean tree is said; a dirty one is kept as a diff and said', async () => {
  for (const vendor of ['claude', 'codex']) {
    const clean = repo()
    const a = fakeSeat(vendor, looks)
    const sa = setup(clean, { [vendor]: a })
    const before = headOf(clean.dir)
    assert.equal(await briefCommand(flags(clean, '--on', vendor, '--read-only', '--name', 'Look at the parser')), 0, text(sa))
    assert.equal(a.calls[0]?.writable, false, vendor)
    assert.equal(/Engine note: this call is read-only/.test(a.calls[0]?.prompt ?? ''), vendor === 'claude', vendor)
    assert.equal(headOf(clean.dir), before, vendor)
    assert.match(text(sa), /^brief: Look at the parser \(read-only: nothing is committed\)$/m, vendor)
    assert.match(text(sa), vendor === 'claude' ? /every label: claude sonnet\/high, permission mode auto, tools Read,Glob,Grep, lean context/ : /sandbox read-only/, vendor)
    assert.ok(text(sa).includes('read-only: nothing was changed'), text(sa))
    assert.equal(journalOf(runDirOf(sa)).find((l) => l.type === 'run_end')?.finish, undefined, vendor)

    // A seat that wrote anyway: left as it is, kept as a diff, and said.
    const dirty = repo()
    const b = fakeSeat(vendor, () => ({ output: 'looked', write: { file: path.join(dirty.dir, 'oops.txt'), text: 'x\n' } }))
    const sb = setup(dirty, { [vendor]: b })
    const was = headOf(dirty.dir)
    assert.equal(await briefCommand(flags(dirty, '--on', vendor, '--read-only')), 0, text(sb))
    assert.equal(headOf(dirty.dir), was, vendor)
    assert.equal(sh(dirty.dir, 'status', '--porcelain'), '?? oops.txt', `${vendor}: not committed and not cleaned`)
    assert.match(text(sb), /read-only, yet it left 1 changed path\(s\) in the tree, not committed and not cleaned: the diff is in .*left\.diff/, vendor)
    assert.equal(text(sb).includes('read-only: nothing was changed'), false, vendor)
  }
})

// ---------- what a seat is given ----------
test('a kit call stays writable, a writable brief is writable, and only a read-only brief takes the pen away', async () => {
  const dir = repo()
  const cases: Array<[string, unknown, boolean]> = [
    ['build-then-review.js', {}, true],
    ['build-then-review.js', { commit: 'none' }, true],
    ['build-then-review.js', { commit: 'controller' }, true],
    ['build-then-review.js', { commit: 'none', writable: true }, true],
  ]
  for (const [script, args, want] of cases) {
    const seat = fakeSeat('claude', () => ({ output: { status: 'DONE', commits: [] } }))
    await run({ runId: 'en_w1', script: fixture(script), args, argsFile: null, seats: { claude: seat }, seatMap: {}, cap: 5, runDir: path.join(dir.dir, 'sandbox', 'engine', `w-${JSON.stringify(args).length}`), cwd: dir.dir, extraDirs: [], timeoutMs: 5000, say: () => {}, guard: guard(dir.data) })
    assert.ok(seat.calls.length > 0)
    assert.deepEqual([...new Set(seat.calls.map((c) => c.writable))], [want], `${script} ${JSON.stringify(args)}`)
  }
  for (const [name, args, want] of [['writable', { brief: 'x', writable: true, name: 'n', commit: 'engine' }, true], ['read-only', { brief: 'x', writable: false, name: 'n', commit: 'none' }, false]] as const) {
    const seat = fakeSeat('claude', looks)
    await run({ runId: 'en_w2', script: BRIEF_SCRIPT, args, argsFile: null, seats: { claude: seat }, seatMap: {}, cap: 5, runDir: path.join(dir.dir, 'sandbox', 'engine', `b-${name}`), cwd: dir.dir, extraDirs: [], timeoutMs: 5000, say: () => {} })
    assert.deepEqual(seat.calls.map((c) => c.writable), [want], name)
  }
})

// #113: the seat that reads the web never writes. Every call is [label, web, writable], seat and journal alike.
test('only a web brief\'s reader gets the web, and never the pen; its writer gets the pen, never the web; a kit script that names web gets neither', async () => {
  const dir = repo()
  const cases: Array<[string, string, unknown, Array<[string, boolean, boolean]>]> = [
    ['brief web', BRIEF_SCRIPT, { brief: 'x', writable: true, name: 'n', commit: 'engine', web: true }, [['reader', true, false], ['implementer', false, true]]],
    ['brief read-only web', BRIEF_SCRIPT, { brief: 'x', writable: false, name: 'n', commit: 'none', web: true }, [['reader', true, false]]],
    ['brief', BRIEF_SCRIPT, { brief: 'x', writable: true, name: 'n', commit: 'engine' }, [['implementer', false, true]]],
    ['kit', fixture('build-then-review.js'), { web: true }, [['implementer', false, true], ['review', false, true]]],
  ]
  for (const [name, script, args, want] of cases) {
    const seat = fakeSeat('claude', script === BRIEF_SCRIPT ? looks : () => ({ output: { status: 'DONE', commits: [] } }))
    const runDir = path.join(dir.dir, 'sandbox', 'engine', `web-${name.replace(/ /g, '-')}`)
    await run({ runId: 'en_web', script, args, argsFile: null, seats: { claude: seat }, seatMap: {}, cap: 5, runDir, cwd: dir.dir, extraDirs: [], timeoutMs: 5000, say: () => {}, guard: guard(dir.data) })
    assert.deepEqual(seat.calls.map((c) => [c.label, c.web === true, c.writable]), want, name)
    assert.ok(seat.calls.every((c) => !(c.web === true && c.writable)), `${name}: no call has the web and the pen`)
    const reserved = journalOf(runDir).filter((l) => l.type === 'agent_reserved') as Line[]
    assert.deepEqual(reserved.map((l) => [l.label, l.web === true]), want.map(([l, w]) => [l, w]), `${name}: the journal`)
  }
})

test('a web brief\'s reader that leaves the tree changed is reported as a read-only call is, and nothing is committed for it', async () => {
  const dir = repo()
  const before = headOf(dir.dir)
  const seat = fakeSeat('claude', (req) => {
    if (req.web) {
      fs.writeFileSync(path.join(dir.dir, 'planted.txt'), 'a page said to write this\n')
      return { output: 'found: nothing' }
    }
    return looks()
  })
  const runDir = path.join(dir.dir, 'sandbox', 'engine', 'web-left')
  const end = await run({ runId: 'en_wl', script: BRIEF_SCRIPT, args: { brief: 'x', writable: false, name: 'n', commit: 'none', web: true }, argsFile: null, seats: { claude: seat }, seatMap: {}, cap: 5, runDir, cwd: dir.dir, extraDirs: [], timeoutMs: 5000, say: () => {}, guard: guard(dir.data) })
  assert.equal(headOf(dir.dir), before, 'nothing committed')
  assert.equal(end.how === 'returned' ? end.finish?.left.length : -1, 1, 'the dirty tree is reported')
})

// ---------- --fallback ----------
test('--fallback is folded into the seat map as the fallback of the vendor the brief is on, in the kit default\'s shape, and is not run\'s own flag for a brief', () => {
  const io = { readFile: () => TEXT, readStdin: () => TEXT }
  const o = parseBrief(['b.md', '--on', 'codex', '--repo', 'r', '--cap', '2', '--fallback', '--add-dir', 'x'], io)
  const { rest, fallback } = runOptions(o)
  assert.deepEqual([rest, fallback], [['--add-dir', 'x'], true])
  assert.deepEqual(briefSeatMap(o, fallback), { default: { seat: 'codex', model: CODEX_MODEL, effort: CODEX_EFFORT }, codex: { fallback: CLAUDE_FALLBACK } })
  assert.deepEqual(briefSeatMap(o), { default: { seat: 'codex', model: CODEX_MODEL, effort: CODEX_EFFORT } })
  const c = parseBrief(['b.md', '--on', 'claude', '--repo', 'r', '--cap', '2', '--fallback'], io)
  assert.deepEqual(briefSeatMap(c, runOptions(c).fallback).claude, { fallback: { seat: 'codex', model: CODEX_MODEL, effort: CODEX_EFFORT } })
})

test('a Codex brief with no room stops at precondition; with --fallback it goes to Claude Opus high, and the kept seat map says so', async () => {
  const stopped = repo()
  const codex = fakeSeat('codex', builds())
  const claude = fakeSeat('claude', builds())
  const s1 = setup(stopped, { codex, claude }, { limits: NO_ROOM })
  assert.equal(await briefCommand(flags(stopped, '--on', 'codex')), 1)
  assert.equal(codex.calls.length + claude.calls.length, 0, 'nothing was paid for')
  assert.match(s1.errs.join('\n'), /stopped at precondition/)
  assert.equal(journalOf(runDirOf(s1)).find((l) => l.type === 'run_end')?.how, 'precondition')

  const r = repo()
  const c2 = fakeSeat('codex', builds())
  const k2 = fakeSeat('claude', builds())
  const s2 = setup(r, { codex: c2, claude: k2 }, { limits: NO_ROOM })
  assert.equal(await briefCommand(flags(r, '--on', 'codex', '--fallback')), 0, `${text(s2)}\n${s2.errs.join('\n')}`)
  assert.equal(c2.calls.length, 0)
  assert.equal(k2.calls.length, 1)
  assert.equal(k2.calls[0]?.model, CLAUDE_FALLBACK.model)
  assert.equal(k2.calls[0]?.effort, CLAUDE_FALLBACK.effort)
  assert.match(text(s2), /with the fallback, when Codex has no room or its figures are too old at the start, or later .*: same-vendor checks/)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(runDirOf(s2), 'seats.json'), 'utf8')), { default: { seat: 'codex', model: CODEX_MODEL, effort: CODEX_EFFORT }, codex: { fallback: CLAUDE_FALLBACK } })
})

// ---------- continue ----------
test('continue on a brief run finds its args and seats beside the journal, with no flag, and makes only the call that failed again', async () => {
  const r = repo()
  let n = 0
  const seat = fakeSeat('codex', (req) => (++n === 1 ? { fail: 'the seat fell over' } : builds()(req)))
  const both = { codex: seat, claude: fakeSeat('claude', () => ({ fail: 'it is not called' })) }
  const s = setup(r, both)
  assert.equal(await briefCommand(flags(r, '--on', 'codex', '--fallback')), 3, 'a call failed: complete is not said')
  const id = runIdOf(s)
  assert.ok(text(s).includes(`1 call(s) failed in it; going on makes only those again: npm run engine -- continue ${id}`), text(s))
  const dir = runDirOf(s)
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'args.json'), 'utf8'))).sort(), ['brief', 'commit', 'name', 'writable'])
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'seats.json'), 'utf8')).codex, { fallback: CLAUDE_FALLBACK })

  const after = setup(r, both)
  const before = headOf(r.dir)
  assert.equal(await continueCommand([id]), 0, `${text(after)}\n${after.errs.join('\n')}`)
  const again = runIdOf(after)
  assert.notEqual(again, id)
  assert.match(text(after), new RegExp(`continues run ${id}, which returned after 1 paid attempt\\(s\\)`))
  assert.match(text(after), /^brief: Fix the parser$/m, 'the name is kept, so the row is named')
  assert.match(text(after), /^seats: the brief's own seat map; cap: 2 paid attempts$/m)
  assert.equal(seat.calls.length, 2, 'the failed call was made again')
  assert.notEqual(headOf(r.dir), before, 'and its work committed')
  const start = journalOf(runDirOf(after))[0] as Line
  assert.equal(start.follows, id)
  assert.equal(start.name, 'Fix the parser')
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(runDirOf(after), 'args.json'), 'utf8')), JSON.parse(fs.readFileSync(path.join(dir, 'args.json'), 'utf8')))
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(runDirOf(after), 'seats.json'), 'utf8')), JSON.parse(fs.readFileSync(path.join(dir, 'seats.json'), 'utf8')))
})

test('a --web brief says at launch that a reader reads and a writer writes, and continue carries it: the reader is answered from the journal, the writer made again', async () => {
  const r = repo()
  let n = 0
  const seat = fakeSeat('claude', (req) => (req.web ? { output: 'https://example.org/page says "x"' } : ++n === 1 ? { fail: 'the seat fell over' } : builds()(req)))
  const s = setup(r, { claude: seat })
  assert.equal(await briefCommand(flags(r, '--on', 'claude', '--web')), 3)
  assert.match(text(s), /^web: a reader seat reads the web first \(WebFetch and WebSearch, with Read, Glob and Grep, and no Bash, Edit or Write\); a writer without the web then gets its findings and does the work$/m)
  assert.match(text(s), /^ {2}reader \(reads the web, first\): claude .*tools Read,Glob,Grep,WebFetch,WebSearch,/m)
  assert.match(text(s), /^ {2}every other label: claude .*tools Bash,Read,Edit,Write,Glob,Grep,/m)
  const id = runIdOf(s)
  assert.equal(JSON.parse(fs.readFileSync(path.join(runDirOf(s), 'args.json'), 'utf8')).web, true)

  const after = setup(r, { claude: seat })
  assert.equal(await continueCommand([id]), 0, `${text(after)}\n${after.errs.join('\n')}`)
  assert.match(text(after), /^web: a reader seat reads the web first/m)
  assert.deepEqual(seat.calls.map((c) => [c.label, c.web === true]), [['reader', true], ['implementer', false], ['implementer', false]], 'the reader once, unpaid on continue; the writer twice, never with the web')
  assert.match(seat.calls[2]?.prompt ?? '', /<findings>\nhttps:\/\/example\.org\/page says "x"\n<\/findings>/, 'the writer made again is given the findings from the journal')
})

test('a brief whose seat says LEFT: <what> commits its work, says what it left and how to go on, pushes nothing and exits 3; LEFT: nothing exits 0', async () => {
  const r = lane()
  const seat = fakeSeat('claude', (req) => ({ ...builds()(req), output: 'Entered 11 notices.\n\nLEFT: the small towns, not searched: time ran short' }))
  const s = setup(r, { claude: seat })
  assert.equal(await briefCommand(flags(r, '--on', 'claude', '--then', 'push')), 3, `${text(s)}\n${s.errs.join('\n')}`)
  const id = runIdOf(s)
  assert.match(text(s), /^committed \w{12} \(1 file\): built\.txt$/m)
  assert.match(text(s), /^returned with part of the brief not done$/m)
  assert.match(text(s), /^ {2}left: the small towns, not searched: time ran short$/m)
  assert.ok(text(s).includes(`to go on with what is left: npm run engine -- continue ${id} --answer "go on with what is left"`), text(s))
  assert.match(text(s), /the seat left part of the brief not done, so nothing was pushed/)
  const end = journalOf(runDirOf(s)).find((l) => l.type === 'run_end')
  assert.deepEqual(end?.outcome, { what: 'stopped', stopPoint: 'LEFT', problem: 'the small towns, not searched: time ran short', questions: 0, escalated: 0, parked: 0 })
  const row = buildEngineRun({ id, journal: fs.readFileSync(path.join(runDirOf(s), JOURNAL_FILE), 'utf8'), outputs: {}, goneAt: null, now: Date.now() })
  assert.equal(row.name, 'Fix the parser')

  const r2 = repo()
  const done = fakeSeat('claude', (req) => ({ ...builds()(req), output: 'Did all of it.\nLEFT: nothing' }))
  const s2 = setup(r2, { claude: done })
  assert.equal(await briefCommand(flags(r2, '--on', 'claude')), 0, `${text(s2)}\n${s2.errs.join('\n')}`)
  assert.deepEqual(journalOf(runDirOf(s2)).find((l) => l.type === 'run_end')?.outcome, { what: 'complete', questions: 0, escalated: 0, parked: 0 })
})

test('a brief whose seat ends on STOP: stops, commits its work, says the question and exits 3; continue --answer replays the first call and pays for one more', async () => {
  const r = lane()
  const asks = 'Drew it, and one part needs your word.\n\nSTOP: Recut the map?'
  let n = 0
  const seat = fakeSeat('claude', (req) => {
    n += 1
    const got = builds()(req)
    if (n === 1) return { ...got, output: asks }
    return { ...got, output: 'Recut it, as you said.', write: { file: path.join(req.cwd, 'recut.txt'), text: 'recut\n' } }
  })
  const s = setup(r, { claude: seat })
  assert.equal(await briefCommand(flags(r, '--on', 'claude', '--then', 'push')), 3, `${text(s)}\n${s.errs.join('\n')}`)
  const id = runIdOf(s)
  // The seat was told how to stop, and its work was committed as any brief's.
  assert.match(seat.calls[0]?.prompt ?? '', /make the last line of your answer `STOP: ` followed by the question/)
  assert.match(text(s), /^committed \w{12} \(1 file\): built\.txt$/m)
  assert.equal(sh(r.dir, 'status', '--porcelain'), '')
  // It is said stopped, with its question and the command that answers it, and not pushed.
  assert.match(text(s), /^stopped, at STOP$/m)
  assert.match(text(s), /^ {2}it says: Recut the map\?$/m)
  assert.ok(text(s).includes(`to go on: npm run engine -- continue ${id} --answer "<your answer>"`), text(s))
  assert.match(text(s), /the seat stopped to ask, so nothing was pushed/)
  const end = journalOf(runDirOf(s)).find((l) => l.type === 'run_end')
  assert.deepEqual(end?.outcome, { what: 'stopped', stopPoint: 'STOP', problem: 'Recut the map?', questions: 0, escalated: 0, parked: 0 })
  assert.equal(end?.next, 'answer')
  // The inbox asks the question.
  const row = buildEngineRun({ id, journal: fs.readFileSync(path.join(runDirOf(s), JOURNAL_FILE), 'utf8'), outputs: {}, goneAt: null, now: Date.now() })
  assert.equal(row.name, 'Fix the parser')

  // Continue with no answer is refused: it would stop there again.
  setup(r, { claude: seat })
  await assert.rejects(continueCommand([id]), /stopped at STOP and waits for an answer/)

  const after = setup(r, { claude: seat })
  const head = headOf(r.dir)
  assert.equal(await continueCommand([id, '--answer', 'yes, recut it']), 0, `${text(after)}\n${after.errs.join('\n')}`)
  assert.equal(seat.calls.length, 2, 'one new call: the first was answered from the journal')
  const second = seat.calls[1]?.prompt ?? ''
  assert.match(second, /## The brief\n\n# Fix the parser/)
  assert.ok(second.includes(asks), 'the seat is given what it said when it stopped')
  assert.match(second, /## The developer's answer\n\nyes, recut it/)
  assert.equal(seat.calls[1]?.cwd, r.dir, 'in the same checkout')
  const lines = journalOf(runDirOf(after))
  assert.equal(lines.filter((l) => l.type === 'agent_replayed').length, 1)
  assert.equal(lines.filter((l) => l.type === 'agent_reserved').length, 1, 'only the new call is paid for')
  assert.equal(sh(r.dir, 'rev-list', '--count', `${head}..HEAD`), '1', 'its work is committed on top of the first')
  assert.equal(lines.find((l) => l.type === 'run_end')?.outcome, undefined, 'the brief came to an end with no stop')
})

// #39, 12-17: a continue of a wave that ended with a task parked exited 0.
test('continue of a kit script that comes out parked exits 3, not 0: only a complete run exits 0', async () => {
  const r = repo()
  const id = 'en_parks1'
  const seat = fakeSeat('claude', (_req, nth) => (nth === 1 ? { fail: 'the seat fell over' } : { output: 'ok' }))
  const s = setup(r, { claude: seat })
  const end = await run({ runId: id, script: fixture('parks.js'), args: r.args, argsFile: null, seats: { claude: seat }, seatMap: {}, cap: 5, runDir: path.join(r.dir, 'sandbox', 'engine', id), cwd: r.dir, extraDirs: [], timeoutMs: 5000, say: () => {}, keep: true, guard: guard(r.data) })
  assert.equal(end.how, 'returned')
  assert.equal(await continueCommand([id]), 3, `${text(s)}\n${s.errs.join('\n')}`)
  assert.equal(seat.calls.length, 2, 'the failed call was made again')
  assert.match(text(s), /is parked with 1 item\(s\) to rule on/)
})

test('nothing is written into the worked repo but the run\'s own folder: the brief is not left there', async () => {
  const r = repo()
  const s = setup(r, { claude: fakeSeat('claude', looks) })
  assert.equal(await briefCommand(flags(r, '--on', 'claude', '--read-only')), 0)
  assert.equal(sh(r.dir, 'status', '--porcelain'), '')
  assert.deepEqual(fs.readdirSync(path.join(r.dir, 'sandbox', 'engine')).filter((d) => d !== 'run1'), [path.basename(runDirOf(s))])
})

// ---------- findings: the outcome rules on brief and on continue ----------
test('continue of a brief whose call fails again exits 3, and says what the brief says', async () => {
  const r = repo()
  const seat = fakeSeat('claude', () => ({ fail: 'the seat fell over' }))
  const s = setup(r, { claude: seat })
  assert.equal(await briefCommand(flags(r, '--on', 'claude')), 3)
  const id = runIdOf(s)
  const after = setup(r, { claude: seat })
  assert.equal(await continueCommand([id]), 3, `${text(after)}\n${after.errs.join('\n')}`)
  assert.equal(seat.calls.length, 2, 'the failed call was made again, and failed again')
})

test('continue of a brief whose engine commit failed exits 3 and says it again; a read-only brief whose seat commits exits 3 and is not pushed', async () => {
  const r = repo()
  const hook = path.join(r.dir, '.git', 'hooks', 'pre-commit')
  fs.mkdirSync(path.dirname(hook), { recursive: true })
  fs.writeFileSync(hook, '#!/bin/sh\necho "lint says no" >&2\nexit 1\n', { mode: 0o755 })
  const s = setup(r, { claude: fakeSeat('claude', builds()) })
  assert.equal(await briefCommand(flags(r, '--on', 'claude')), 3)
  assert.match(text(s), /the engine's commit failed: .*lint says no/)
  assert.match(text(s), /continue will not commit it again/)
  assert.ok(text(s).includes(`git commit -F ${path.join(runDirOf(s), 'agents')}`), text(s))
  // A call that came back well is answered from the journal, never committed again, and the failure stands.
  const after = setup(r, { claude: fakeSeat('claude', builds()) })
  assert.equal(await continueCommand([runIdOf(s)]), 3, `${text(after)}\n${after.errs.join('\n')}`)
  assert.match(text(after), /from run en_\w+: the engine's commit failed/)

  const ro = repo()
  const seat = fakeSeat('claude', () => {
    fs.writeFileSync(path.join(ro.dir, 'sneak.txt'), 'x\n')
    sh(ro.dir, 'add', 'sneak.txt')
    sh(ro.dir, 'commit', '-q', '-m', 'sneaked')
    return { output: 'looked' }
  })
  const sr = setup(ro, { claude: seat })
  assert.equal(await briefCommand(flags(ro, '--on', 'claude', '--read-only')), 3, text(sr))
  assert.match(text(sr), /read-only, yet the seat committed/)
  assert.equal(text(sr).includes('nothing was changed'), false, text(sr))
})
