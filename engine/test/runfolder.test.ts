// The run folder: whose it is, who may write in it, and what a launch refused for it leaves.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
// The server's own listing of runs. The engine does not import it; this test does.
import { createEngineRuns } from '../../server/src/engine-runs.ts'
import type { Store } from '../../server/src/store.ts'
import { clearReport, journalSays, lockFile } from '../src/checkout.ts'
import type { ClearReport } from '../src/checkout.ts'
import { JOURNAL_FILE, Journal, readJournal } from '../src/journal.ts'
import type { Line } from '../src/journal.ts'
import { KEPT_FILE, keepLimits, keepOps, keepRun, runFolderNow } from '../src/keep.ts'
import { ROOT, dataDir, dataFolder, keptDir, locksDir, runsDir } from '../src/paths.ts'
import { run } from '../src/runtime.ts'
import type { RunEnd, RunSpec } from '../src/runtime.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { FakeSeat } from '../src/seats/fake.ts'
import { fixture, guard, repo, sh, tmp } from './helpers.ts'
import type { Repo } from './helpers.ts'

const read = (dir: string): Line[] => readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'))
const ok = (): FakeSeat => fakeSeat('claude', () => ({ output: 'ok' }))
const launch = (r: Pick<Repo, 'dir' | 'data' | 'args'>, runDir: string, o: Partial<RunSpec> = {}): Promise<RunEnd> =>
  run({ runId: 'en_launch1', script: fixture('labels.js'), args: { ...r.args, labels: [] }, argsFile: null, seats: { claude: ok() }, seatMap: {}, cap: 5, runDir, cwd: r.dir, extraDirs: [], timeoutMs: 5000, say: () => {}, guard: guard(r.data), keep: true, ...o })
const reasons = (e: RunEnd): string => (e.how === 'precondition' ? e.reasons.join(' | ') : `not refused: ${e.how}`)
// What a dead engine leaves: its lock, naming its run folder, and no process holding the checkout.
function deadLock(r: Repo, runDir: string, runId = 'en_dead01'): void {
  fs.mkdirSync(locksDir(r.data), { recursive: true })
  fs.writeFileSync(lockFile(r.data, r.dir), JSON.stringify({ runId, repo: r.dir, runDir, pid: 999_999_999, startedAt: new Date(0).toISOString(), touchedAt: new Date(Date.now() - 5 * 60_000).toISOString() }))
}
async function report(data: string, runId: string): Promise<ClearReport> {
  const got = await clearReport(data, runId)
  if (got === null || 'failed' in got) return assert.fail(`clear found nothing: ${JSON.stringify(got)}`)
  return got
}

// ---------- the run folder's local git exclusion ----------
test('a checkout that ignores nothing gets one default entry across two launches, with the old lines intact', async () => {
  const dir = tmp('engine-empty-')
  sh(dir, 'init', '-q', '.')
  const r = { dir, data: tmp('engine-data-'), args: {} }
  const exclude = path.join(dir, '.git', 'info', 'exclude')
  fs.mkdirSync(path.dirname(exclude), { recursive: true })
  fs.writeFileSync(exclude, '# first\r\n# last')
  const said: string[] = []
  for (const runId of ['en_first01', 'en_second1']) {
    const end = await launch(r, path.join(dir, 'sandbox', 'engine', runId), { runId, say: (line) => said.push(line) })
    assert.equal(end.how, 'returned', reasons(end))
    assert.equal(fs.readFileSync(exclude, 'utf8'), '# first\r\n# last\r\n/sandbox/engine/\r\n')
    assert.equal(sh(dir, 'status', '--porcelain'), '')
    assert.equal(fs.existsSync(path.join(dir, '.gitignore')), false)
  }
  assert.equal(said.filter((line) => line.includes('/sandbox/engine/') && line.includes('info/exclude')).length, 1)
})

test('a linked worktree excludes only the custom run folder in the common git directory', async () => {
  const r = repo()
  const dir = tmp('engine-linked-')
  sh(r.dir, 'worktree', 'add', '-q', '--detach', dir)
  const exclude = path.join(r.dir, '.git', 'info', 'exclude')
  fs.writeFileSync(exclude, '# keep\n')
  const end = await launch({ ...r, dir, args: {} }, path.join(dir, 'runs', 'one [2]'))
  assert.equal(end.how, 'returned', reasons(end))
  assert.equal(fs.readFileSync(exclude, 'utf8'), '# keep\n/runs/one \\[2]/\n')
  assert.equal(sh(dir, 'status', '--porcelain'), '')
})

test('an unignored work folder or --add-dir is still refused and gets no exclusion', async () => {
  const r = repo()
  const exclude = path.join(r.dir, '.git', 'info', 'exclude')
  const before = fs.readFileSync(exclude, 'utf8')
  const work = path.join(r.dir, 'work')
  for (const opts of [{ args: { labels: [], workDir: work } }, { extraDirs: [work] }]) {
    const end = await launch(r, r.runDir, opts)
    assert.match(reasons(end), /not ignored by git: .*work.*git-ignore it/)
    assert.equal(fs.existsSync(work), false)
    assert.equal(fs.readFileSync(exclude, 'utf8'), before)
  }
})

// ---------- a dead run's folder ----------
test("a folder a dead run's lock names is refused before anything is made or written in it", async () => {
  const r = repo()
  // The dead run's folder is gone; its lock still names it.
  const dead = path.join(r.dir, 'sandbox', 'engine', 'dead')
  deadLock(r, dead)
  const end = await launch(r, dead)
  assert.match(reasons(end), /the run folder is run en_dead01's, named by the lock .*No launch writes in a folder a lock or marker names/)
  assert.equal(fs.existsSync(dead), false, 'the folder was not made')
  // A folder inside it is the dead run's too.
  assert.match(reasons(await launch(r, path.join(dead, 'again'), { runId: 'en_launch2' })), /run en_dead01's/)
  assert.equal(fs.existsSync(dead), false)
})

test("clear reads a run's journal only when it is that run's: another run's journal in its folder tells nothing", async () => {
  const r = repo()
  const dead = path.join(r.dir, 'sandbox', 'engine', 'dead')
  deadLock(r, dead)
  // Another launch wrote in the dead run's folder: a retry, or a hand.
  const j = new Journal(dead)
  j.write('run_start', { runId: 'en_retry01' })
  j.write('preflight_failed', { reasons: ['held'] })
  j.write('run_end', { how: 'precondition' })
  const got = await report(r.data, 'en_dead01')
  assert.deepEqual(got.open, [])
  assert.equal(got.ended, false, "the retry's end is not the dead run's")
  assert.match(String(got.journal), /the journal in its folder is run en_retry01's, not run en_dead01's/)
  assert.match(String(journalSays(got)), /its journal tells nothing .*: nothing is known of the calls it started/)
  assert.doesNotMatch(String(journalSays(got)), /records no call/)
})

// ---------- a journal with lines missing ----------
test('clear over a journal with damaged lines says its history is incomplete, and lists the calls it can identify', async () => {
  const r = repo()
  const dead = path.join(r.dir, 'sandbox', 'engine', 'dead')
  deadLock(r, dead)
  const j = new Journal(dead)
  j.write('run_start', { runId: 'en_dead01' })
  j.write('agent_reserved', { key: 'a', label: 'implementer', seat: 'claude', attempt: 1 })
  j.write('agent_start', { key: 'a', attempt: 1, pid: 4242 })
  // A reservation whose line was damaged: a call that may be live, and that cannot be identified.
  fs.appendFileSync(path.join(dead, JOURNAL_FILE), '{"seq":4,"t":"x","type":"agent_reser\n')
  const got = await report(r.data, 'en_dead01')
  assert.deepEqual(got.open.map((c) => [c.label, c.pid]), [['implementer', 4242]], 'the call it can identify is listed')
  assert.match(String(got.incomplete), /1 line\(s\) cannot be read/)
  assert.match(String(journalSays(got)), /its journal is incomplete .*: the calls listed are the ones it can identify, and it may have started others/)

  // With nothing it can identify, it still never says no call is open.
  const r2 = repo()
  const dead2 = path.join(r2.dir, 'sandbox', 'engine', 'dead')
  deadLock(r2, dead2)
  new Journal(dead2).write('run_start', { runId: 'en_dead01' })
  fs.appendFileSync(path.join(dead2, JOURNAL_FILE), 'not json at all\n')
  const none = await report(r2.data, 'en_dead01')
  assert.deepEqual(none.open, [])
  assert.match(String(journalSays(none)), /its journal is incomplete .*: it lists no call it can identify as started and never ended, but one may have been/)
  assert.doesNotMatch(String(journalSays(none)), /records no call/)

  // A line lost whole leaves its number missing.
  const r3 = repo()
  const dead3 = path.join(r3.dir, 'sandbox', 'engine', 'dead')
  deadLock(r3, dead3)
  fs.mkdirSync(dead3, { recursive: true })
  fs.writeFileSync(path.join(dead3, JOURNAL_FILE), '{"seq":1,"t":"x","type":"run_start","runId":"en_dead01"}\n{"seq":3,"t":"x","type":"log","message":"m"}\n')
  assert.match(String((await report(r3.data, 'en_dead01')).incomplete), /1 line number\(s\) are missing/)
})

// ---------- two launches, one folder ----------
test('a folder another launch has claimed is refused, and nothing in it is looked at, moved or written', async () => {
  const r = repo()
  // What another launch holds while it looks in the folder: its claim. The folder also holds a
  // launch that was refused, which this launch would otherwise set aside.
  const dir = r.runDir
  const j = new Journal(dir)
  j.write('run_start', { runId: 'en_before1' })
  j.write('preflight_failed', { reasons: ['x'] })
  j.write('run_end', { how: 'precondition' })
  fs.writeFileSync(path.join(dir, 'launch.claim'), JSON.stringify({ runId: 'en_other1', pid: 4242 }))
  const before = fs.readdirSync(dir).sort()
  const journal = fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8')
  const end = await launch(r, dir)
  assert.match(reasons(end), /the run folder is claimed by launch en_other1 \(process 4242\)/)
  assert.deepEqual(fs.readdirSync(dir).sort(), before, 'nothing was set aside or written')
  assert.equal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'), journal)
})

test('the claim is held until the journal is made, then dropped: a launch that got it leaves no claim behind', async () => {
  const r = repo()
  let during: string[] = []
  const seat = fakeSeat('claude', () => {
    during = fs.readdirSync(r.runDir)
    return { output: 'ok' }
  })
  const end = await launch(r, r.runDir, { args: { ...r.args, labels: ['a'] }, seats: { claude: seat } })
  assert.equal(end.how, 'returned')
  assert.equal(during.includes('launch.claim'), false, 'dropped once the journal was made')
  assert.equal(during.includes(JOURNAL_FILE), true)
  // Two launches at once on one new folder: one runs, the other is refused, and the journal is one run's.
  const r2 = repo()
  const dir = path.join(r2.dir, 'sandbox', 'engine', 'both')
  const [a, b] = await Promise.all([launch(r2, dir, { runId: 'en_first01' }), launch(r2, dir, { runId: 'en_second1' })])
  assert.deepEqual([a.how, b.how].sort(), ['precondition', 'returned'])
  assert.deepEqual([...new Set(read(dir).map((l) => l.runId).filter(Boolean))], [a.how === 'returned' ? 'en_first01' : 'en_second1'])
})

// ---------- a link out of the repo ----------
test('a run folder reached through a junction that leads outside the repo is refused, and nothing is made there', async () => {
  const r = repo()
  const away = tmp('engine-away-')
  const link = path.join(r.dir, 'sandbox', 'out')
  fs.mkdirSync(path.dirname(link), { recursive: true })
  fs.symlinkSync(away, link, process.platform === 'win32' ? 'junction' : 'dir')
  const end = await launch(r, path.join(link, 'run'))
  assert.match(reasons(end), /leads outside the worked repo through a link or junction/)
  assert.deepEqual(fs.readdirSync(away), [], 'nothing was made where the junction leads')
  // The work folders the args name are held to the same.
  const args = { ...r.args, labels: [], workDir: path.join(link, 'kit') }
  assert.match(reasons(await launch(r, path.join(r.dir, 'sandbox', 'engine', 'run9'), { runId: 'en_launch9', args })), /leads outside the worked repo through a link or junction: .*kit/)
  assert.deepEqual(fs.readdirSync(away), [])
})

// ---------- setting a refused launch aside ----------
test('a set-aside cut short is finished by the next launch, and the journal set aside still names its own args', async () => {
  const r = repo()
  fs.writeFileSync(path.join(r.dir, 'stray.txt'), 'x')
  const first = await launch(r, r.runDir, { runId: 'en_refused1', args: { ...r.args, labels: [], mark: 'first' } })
  assert.equal(first.how, 'precondition')
  fs.rmSync(path.join(r.dir, 'stray.txt'))
  // The second launch's move fails part way, on the first file after the journal would have gone.
  const rename = fs.renameSync
  let moves = 0
  fs.renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
    if (++moves === 2) throw Object.assign(new Error('EBUSY: the disk said no'), { code: 'EBUSY' })
    return rename(from, to)
  }) as typeof fs.renameSync
  let second: RunEnd
  try {
    second = await launch(r, r.runDir, { runId: 'en_second1' }).catch((e: unknown) => ({ how: 'threw', error: String(e) }) as RunEnd)
  } finally {
    fs.renameSync = rename
  }
  assert.equal(second.how, 'precondition', JSON.stringify(second))
  // Named again, the folder is not refused for what the cut-short move left: the move is finished.
  const third = await launch(r, r.runDir, { runId: 'en_third01' })
  assert.equal(third.how, 'returned', reasons(third))
  assert.equal(read(r.runDir)[0]?.runId, 'en_third01')
  const aside = path.join(r.runDir, 'refused-en_refused1')
  assert.deepEqual(fs.readdirSync(aside).sort(), ['args.json', JOURNAL_FILE, 'seats.json'])
  // The set-aside journal's args are the refused launch's own, beside it.
  const argsFile = String(read(aside)[0]?.argsFile)
  assert.equal(JSON.parse(fs.readFileSync(path.resolve(aside, argsFile), 'utf8')).mark, 'first')
})

// ---------- a refused launch is recorded for the inbox ----------
test('a launch refused for its folder writes nothing there, and is recorded under the data folder as a run the inbox lists', async () => {
  const r = repo()
  const outside = tmp('engine-outside-')
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'unrelated')
  const end = await launch(r, outside, { runId: 'en_refused2' })
  assert.equal(end.how, 'precondition')
  assert.deepEqual(fs.readdirSync(outside), ['keep.txt'], 'nothing written in the refused folder')
  // The record: a journal under engine-refused/<run id>, saying the launch stopped at precondition, and why.
  const dir = path.join(r.data, 'engine-refused', 'en_refused2')
  const lines = read(dir)
  assert.deepEqual(lines.map((l) => l.type), ['run_start', 'preflight_failed', 'run_end'])
  assert.equal(lines[0]?.runId, 'en_refused2')
  assert.equal(lines[0]?.runDir, outside)
  assert.match(String((lines[1]?.reasons as string[])[0]), /outside the worked repo/)
  assert.equal(lines[2]?.how, 'precondition')
  assert.match(String((lines[2]?.reasons as string[])[0]), /outside the worked repo/)
  // Registered as the inbox lists runs today: engine-runs/<run id>.json naming that folder.
  const reg = JSON.parse(fs.readFileSync(path.join(runsDir(r.data), 'en_refused2.json'), 'utf8'))
  assert.equal(reg.runDir, dir)
  const runs = createEngineRuns({ store: {} as Store, dir: r.data })
  assert.equal(runs.registration('en_refused2')?.runDir, dir)
  assert.equal(sh(r.dir, 'status', '--porcelain'), '', 'the worked repo is as it was')
  // A tree rule can override info/exclude. Git must confirm the exclusion before a claim.
  fs.appendFileSync(path.join(r.dir, '.gitignore'), '!/runs/x/\n')
  for (const runId of ['en_refused3', 'en_refused4']) {
    const notIgnored = await launch(r, path.join(r.dir, 'runs', 'x'), { runId })
    assert.match(reasons(notIgnored), /not ignored by git/)
    assert.equal(fs.existsSync(path.join(r.dir, 'runs')), false)
    assert.ok(fs.existsSync(path.join(r.data, 'engine-refused', runId, JOURNAL_FILE)))
  }
  const linesAdded = fs.readFileSync(path.join(r.dir, '.git', 'info', 'exclude'), 'utf8').split(/\r?\n/)
  assert.equal(linesAdded.filter((line) => line === '/runs/x/').length, 1)
})

// ---------- a finished run's folder, kept in the data folder (#120) ----------
// Every file under a folder, as paths relative to it with forward slashes, sorted.
function filesUnder(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string, rel: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) walk(path.join(d, e.name), r)
      else out.push(r)
    }
  }
  walk(dir, '')
  return out.sort()
}

test("a run that ends keeps its folder's files under the data folder, and a reader finds them there once the run folder is removed", async () => {
  const r = repo()
  const runDir = path.join(r.dir, 'sandbox', 'engine', 'en_kept01')
  const end = await launch(r, runDir, { runId: 'en_kept01', args: { ...r.args, labels: ['a'] } })
  assert.equal(end.how, 'returned')
  const kept = keptDir(r.data, 'en_kept01')
  assert.equal(kept, path.join(r.data, 'engine-runs', 'en_kept01'))
  const files = filesUnder(kept)
  for (const f of ['journal.jsonl', 'args.json', 'seats.json', 'result.json', KEPT_FILE]) assert.ok(files.includes(f), `${f} is kept: ${files.join(', ')}`)
  assert.ok(files.some((f) => /^agents\/\d+-a\/events\.jsonl$/.test(f)), `a seat's raw output is kept: ${files.join(', ')}`)
  assert.equal(fs.readFileSync(path.join(kept, JOURNAL_FILE), 'utf8'), fs.readFileSync(path.join(runDir, JOURNAL_FILE), 'utf8'), 'the journal is kept whole, its last line included')
  assert.equal(read(kept).at(-1)?.type, 'run_end')
  const manifest = JSON.parse(fs.readFileSync(path.join(kept, KEPT_FILE), 'utf8'))
  assert.equal(manifest.runId, 'en_kept01')
  assert.equal(manifest.from, runDir)
  assert.deepEqual(manifest.skipped, [])
  assert.ok(!files.includes('launch.claim'), 'the claim is not a record')
  // The registration still names the run folder, as the run-folder rules have it; the copy is beside it.
  assert.equal(JSON.parse(fs.readFileSync(path.join(runsDir(r.data), 'en_kept01.json'), 'utf8')).runDir, runDir)
  assert.equal(runFolderNow(r.data, 'en_kept01', runDir), runDir, 'while the run folder is there, it is read')
  fs.rmSync(runDir, { recursive: true, force: true })
  assert.equal(runFolderNow(r.data, 'en_kept01', runDir), kept, 'once it is gone, the kept copy is read')
  // The inbox's own listing reads the copy too.
  const runs = createEngineRuns({ store: {} as Store, dir: r.data })
  assert.equal(runs.registration('en_kept01')?.runDir, kept)
})

test('a run stopped at precondition after its journal was made is kept too; a launch refused before it wrote anything keeps nothing', async () => {
  const r = repo()
  const runDir = path.join(r.dir, 'sandbox', 'engine', 'en_pre01')
  const end = await launch(r, runDir, { runId: 'en_pre01', guard: guard(r.data, { cli: () => null }) })
  assert.equal(end.how, 'precondition')
  assert.equal(read(keptDir(r.data, 'en_pre01')).at(-1)?.how, 'precondition')
  const outside = tmp('engine-outside-')
  assert.equal((await launch(r, outside, { runId: 'en_out01' })).how, 'precondition')
  assert.equal(fs.existsSync(keptDir(r.data, 'en_out01')), false, 'nothing of a folder it never wrote in')
})

test('a copy never follows a link or junction out of the run folder, and a run folder that is itself a link is not copied', () => {
  const data = tmp('engine-data-')
  const runDir = path.join(tmp('engine-run-'), 'en_link01')
  new Journal(runDir).write('run_start', { runId: 'en_link01' })
  const away = tmp('engine-away-')
  fs.writeFileSync(path.join(away, 'secret.txt'), "not the run's")
  fs.mkdirSync(path.join(runDir, 'agents', '01-a'), { recursive: true })
  fs.writeFileSync(path.join(runDir, 'agents', '01-a', 'events.jsonl'), '{}\n')
  const kind = process.platform === 'win32' ? 'junction' : 'dir'
  fs.symlinkSync(away, path.join(runDir, 'agents', '01-a', 'out'), kind)
  fs.symlinkSync(away, path.join(runDir, 'away'), kind)
  const got = keepRun(data, 'en_link01', runDir)
  assert.ok('kept' in got, JSON.stringify(got))
  assert.deepEqual(filesUnder(got.kept), ['agents/01-a/events.jsonl', 'journal.jsonl', KEPT_FILE].sort())
  assert.deepEqual(got.skipped.map((x) => x.path).sort(), ['agents/01-a/out', 'away'])
  assert.ok(got.skipped.every((x) => /a link or junction/.test(x.why)))
  assert.deepEqual(fs.readdirSync(away), ['secret.txt'], 'nothing was written where the junctions lead')
  // A run folder that is a junction itself is not followed at all.
  const linked = path.join(tmp('engine-run-'), 'en_link02')
  const real = path.join(tmp('engine-run-'), 'real')
  new Journal(real).write('run_start', { runId: 'en_link02' })
  fs.symlinkSync(real, linked, kind)
  const refused = keepRun(data, 'en_link02', linked)
  assert.ok('not' in refused, JSON.stringify(refused))
  assert.match(refused.not, /a link or junction/)
  assert.equal(fs.existsSync(keptDir(data, 'en_link02')), false)
})

test("only the run's own folder is kept: another run's journal there, a bad id, or no journal keeps nothing", () => {
  const data = tmp('engine-data-')
  const runDir = path.join(tmp('engine-run-'), 'x')
  assert.ok('not' in keepRun(data, 'en_none01', runDir), 'no folder')
  new Journal(runDir).write('run_start', { runId: 'en_other1' })
  const other = keepRun(data, 'en_mine01', runDir)
  assert.ok('not' in other && /run en_other1's/.test(other.not), JSON.stringify(other))
  assert.ok('not' in keepRun(data, '../en_other1', runDir), 'an id that is not a run id names no folder')
  assert.deepEqual(fs.existsSync(runsDir(data)) ? fs.readdirSync(runsDir(data)) : [], [])
})

test('a file over the limit, or past the total, is left out and named in kept.json; the journal is kept first', () => {
  const data = tmp('engine-data-')
  const runDir = path.join(tmp('engine-run-'), 'en_big01')
  new Journal(runDir).write('run_start', { runId: 'en_big01' })
  fs.mkdirSync(path.join(runDir, 'agents', '01-a'), { recursive: true })
  fs.writeFileSync(path.join(runDir, 'agents', '01-a', 'events.jsonl'), 'x'.repeat(2000))
  fs.writeFileSync(path.join(runDir, 'result.json'), '"ok"')
  const before = { ...keepLimits }
  try {
    keepLimits.fileBytes = 1000
    const got = keepRun(data, 'en_big01', runDir)
    assert.ok('kept' in got, JSON.stringify(got))
    assert.deepEqual(got.skipped.map((x) => x.path), ['agents/01-a/events.jsonl'])
    assert.match(got.skipped[0]?.why ?? '', /2000 bytes, over 1000/)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(got.kept, KEPT_FILE), 'utf8')).skipped, got.skipped)
    assert.ok(fs.existsSync(path.join(got.kept, 'result.json')))
    keepLimits.fileBytes = before.fileBytes
    keepLimits.totalBytes = 10
    const tight = keepRun(data, 'en_big01', runDir)
    assert.ok('kept' in tight)
    assert.deepEqual(filesUnder(tight.kept), [JOURNAL_FILE, KEPT_FILE].sort(), 'kept again over the first copy, the journal whatever its size')
  } finally {
    Object.assign(keepLimits, before)
  }
})

test('a copy that fails loses only itself: the run ends as it would have, says so, and leaves no half copy', async () => {
  const r = repo()
  const said: string[] = []
  const runDir = path.join(r.dir, 'sandbox', 'engine', 'en_fail01')
  const was = keepOps.copy
  keepOps.copy = () => {
    throw new Error('the disk said no')
  }
  let end: RunEnd
  try {
    end = await launch(r, runDir, { runId: 'en_fail01', say: (l) => said.push(l) })
  } finally {
    keepOps.copy = was
  }
  assert.equal(end.how, 'returned')
  assert.equal(read(runDir).at(-1)?.how, 'returned', 'the run folder is as it was')
  assert.ok(said.some((l) => /the run's record could not be kept in the data folder: .*the disk said no.*it is still in /.test(l)), said.join('\n'))
  assert.deepEqual(fs.readdirSync(runsDir(r.data)).filter((n) => n.startsWith('en_fail01')), ['en_fail01.json'], 'no copy and no part of one')
})

test("clear of a run that died keeps a copy of its folder: the engine's end never ran", () => {
  const r = repo()
  const runDir = path.join(r.dir, 'sandbox', 'engine', 'en_dead01')
  const j = new Journal(runDir)
  j.write('run_start', { runId: 'en_dead01' })
  j.write('agent_reserved', { key: 'a', label: 'implementer', seat: 'claude', attempt: 1 })
  deadLock(r, runDir)
  fs.mkdirSync(runsDir(r.data), { recursive: true })
  fs.writeFileSync(path.join(runsDir(r.data), 'en_dead01.json'), JSON.stringify({ runId: 'en_dead01', runDir, repo: r.dir, lock: lockFile(r.data, r.dir) }))
  const got = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'engine', 'src', 'main.ts'), 'clear', 'en_dead01'], { encoding: 'utf8', env: { ...process.env, CENTIMANUS_DATA: r.data }, timeout: 30_000 })
  assert.equal(got.status, 0, got.stderr)
  const kept = keptDir(r.data, 'en_dead01')
  assert.ok(got.stdout.includes(`its folder is kept in ${kept}`), got.stdout)
  assert.deepEqual(read(kept).map((l) => l.type), ['run_start', 'agent_reserved'])
  assert.ok(fs.existsSync(lockFile(r.data, r.dir)), 'clear without --release releases nothing')
})

// The data folder: the same rule, and the same cases, as server/test/config.test.ts and records/test/where.test.ts.
// Folders shaped as git shapes them (gitrepository-layout): a main checkout with a `.git` folder, and
// a linked worktree whose `.git` file names <main>/.git/worktrees/<name>, which holds `commondir`.
function dataLayout() {
  const top = tmp('engine-data-')
  const main = path.join(top, 'main')
  const entry = path.join(main, '.git', 'worktrees', 'side')
  fs.mkdirSync(entry, { recursive: true })
  fs.writeFileSync(path.join(entry, 'commondir'), '../..\n')
  const side = path.join(top, 'side')
  fs.mkdirSync(side)
  fs.writeFileSync(path.join(side, '.git'), `gitdir: ${entry.replace(/\\/g, '/')}\n`)
  return { top, main, side, entry }
}

test('the data folder: a main checkout, a linked worktree, a bare gitdir, an unreadable .git, CENTIMANUS_DATA', () => {
  const l = dataLayout()
  const none = {}
  assert.deepEqual(dataFolder(l.main, none), { dir: path.join(l.main, 'data'), why: 'this checkout' })
  assert.deepEqual(dataFolder(l.side, none), { dir: path.join(l.main, 'data'), why: 'main checkout' })
  // A relative gitdir finds the same place.
  const rel = path.join(l.top, 'rel')
  fs.mkdirSync(rel)
  fs.writeFileSync(path.join(rel, '.git'), 'gitdir: ../main/.git/worktrees/side\n')
  assert.deepEqual(dataFolder(rel, none), { dir: path.join(l.main, 'data'), why: 'main checkout' })
  // A gitdir with no commondir (a submodule, say) is a checkout of its own.
  const bare = path.join(l.top, 'bare')
  fs.mkdirSync(path.join(bare, '..', 'gitdata'), { recursive: true })
  fs.mkdirSync(bare)
  fs.writeFileSync(path.join(bare, '.git'), 'gitdir: ../gitdata\n')
  assert.deepEqual(dataFolder(bare, none), { dir: path.join(bare, 'data'), why: 'this checkout' })
  // Unreadable or unexpected: a file that says nothing, a gitdir that is not there, a common dir that is
  // not a `.git` folder, no `.git` at all. None throws; each is this checkout's own.
  const odd = (name: string, text: string | null, commondir?: string): string => {
    const dir = path.join(l.top, name)
    fs.mkdirSync(dir)
    if (text !== null) fs.writeFileSync(path.join(dir, '.git'), text)
    if (commondir !== undefined) {
      fs.mkdirSync(path.join(l.top, `${name}-entry`))
      fs.writeFileSync(path.join(l.top, `${name}-entry`, 'commondir'), commondir)
    }
    return dir
  }
  for (const dir of [
    odd('garbage', 'not a git file\n'),
    odd('empty', ''),
    odd('missing', `gitdir: ${path.join(l.top, 'nowhere').replace(/\\/g, '/')}\n`),
    odd('notgit', 'gitdir: ../notgit-entry\n', '../main'),
    odd('nogit', null),
  ]) assert.deepEqual(dataFolder(dir, none), { dir: path.join(dir, 'data'), why: 'this checkout' }, dir)
  // CENTIMANUS_DATA wins, in a worktree too, and an empty one is not set.
  const elsewhere = path.join(l.top, 'elsewhere')
  assert.deepEqual(dataFolder(l.side, { CENTIMANUS_DATA: elsewhere }), { dir: elsewhere, why: 'CENTIMANUS_DATA' })
  assert.deepEqual(dataFolder(l.side, { CENTIMANUS_DATA: '' }), { dir: path.join(l.main, 'data'), why: 'main checkout' })
})


test('dataDir() is the folder dataFolder() names for this checkout and the environment', () => {
  assert.equal(dataDir(), dataFolder(ROOT, process.env).dir)
})

test("clear of a run that died writes run:died into the run's feedback file, once, and only for a run that never ended", () => {
  const r = repo()
  const runDir = path.join(r.dir, 'sandbox', 'engine', 'en_dead02')
  const j = new Journal(runDir)
  j.write('run_start', { runId: 'en_dead02' })
  j.write('agent_reserved', { key: 'a', label: 'implementer', seat: 'claude', attempt: 1 })
  deadLock(r, runDir, 'en_dead02')
  fs.mkdirSync(runsDir(r.data), { recursive: true })
  fs.writeFileSync(path.join(runsDir(r.data), 'en_dead02.json'), JSON.stringify({ runId: 'en_dead02', runDir, repo: r.dir, lock: lockFile(r.data, r.dir) }))
  const clear = () => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'engine', 'src', 'main.ts'), 'clear', 'en_dead02'], { encoding: 'utf8', env: { ...process.env, CENTIMANUS_DATA: r.data }, timeout: 30_000 })
  const died = (): Array<Record<string, unknown>> => {
    const top = path.join(r.data, 'feedback')
    if (!fs.existsSync(top)) return []
    return fs.readdirSync(top).flatMap((m) => {
      const f = path.join(top, m, 'centimanus-engine-en_dead02.jsonl')
      return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : []
    })
  }
  const first = clear()
  assert.equal(first.status, 0, first.stderr)
  assert.deepEqual(died().map((s) => [s.signature, s.run, s.project]), [['run:died', 'en_dead02', path.basename(r.dir)]])
  assert.equal(clear().status, 0)
  assert.equal(died().length, 1, 'a second clear adds nothing')

  // A run whose journal has its end did not die: it left its checkout held on purpose.
  const e = repo()
  const endedDir = path.join(e.dir, 'sandbox', 'engine', 'en_held01')
  const k = new Journal(endedDir)
  k.write('run_start', { runId: 'en_held01' })
  k.write('run_end', { how: 'broke', error: 'x' })
  deadLock(e, endedDir, 'en_held01')
  const held = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'engine', 'src', 'main.ts'), 'clear', 'en_held01'], { encoding: 'utf8', env: { ...process.env, CENTIMANUS_DATA: e.data }, timeout: 30_000 })
  assert.equal(held.status, 0, held.stderr)
  assert.ok(!fs.existsSync(path.join(e.data, 'feedback')))
})
