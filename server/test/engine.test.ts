import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { engineEvent, lockTouch, readEngineJournal, readRegistration } from '../src/engine.ts'
import type { EngineLine } from '../src/engine.ts'
import { createEngineRuns, ENGINE_LINES, sameFolder } from '../src/engine-runs.ts'
import { REDUCER_VERSION } from '../src/reduce.ts'
import { Store } from '../src/store.ts'

const T0 = Date.parse('2026-11-24T12:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()
// A run's journal as the engine writes it: numbered from 1, a second apart.
const journal = (...types: Array<string | [string, Record<string, unknown>]>): EngineLine[] =>
  types.map((t, i) => ({ seq: i + 1, t: iso(T0 + i * 1000), type: typeof t === 'string' ? t : t[0], ...(typeof t === 'string' ? {} : t[1]) }))
const text = (lines: EngineLine[]) => lines.map((l) => `${JSON.stringify(l)}\n`).join('')
const RUN = journal(
  ['run_start', { runId: 'en_abc123', script: 'C:\\kit\\sdd-task.js', cwd: 'C:\\src\\lab', cap: 12 }],
  ['preflight_ok', { repo: 'C:\\src\\lab' }],
  ['workflow_start', { trail: 'sdd-task', task: 4 }],
  ['agent_reserved', { key: 'k1', label: 'implementer', seat: 'claude', attempt: 1 }],
  ['agent_start', { key: 'k1', attempt: 1, pid: 4242 }],
  ['agent_end', { key: 'k1', attempt: 1, ok: true }],
  ['workflow_end', { trail: 'sdd-task', task: 4, how: 'returned' }],
  ['run_end', { how: 'returned', outcome: { what: 'complete', questions: 0, escalated: 0, parked: 0 }, next: 'nothing' }],
)
const tmp = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), name))

// ---------- the reader ----------
test('the lines come back in seq order, whatever order they are in the text', () => {
  const l = journal('a', 'b', 'c')
  assert.deepEqual(readEngineJournal(text([l[2]!, l[0]!, l[1]!])).map((x) => x.type), ['a', 'b', 'c'])
})

test('what is not JSON, or has no seq, time or type, is skipped', () => {
  const l = journal('a', 'b')
  const raw = `${JSON.stringify(l[0])}\nnot json\n{"t":"x","type":"no seq"}\n{"seq":2,"type":"no time"}\n{"seq":2,"t":"x"}\n[1,2]\nnull\n\n${JSON.stringify(l[1])}\n`
  assert.deepEqual(readEngineJournal(raw).map((x) => x.type), ['a', 'b'])
})

test('text after the last newline is a write in progress, not a line', () => {
  const l = journal('a', 'b')
  assert.deepEqual(readEngineJournal(text([l[0]!]) + JSON.stringify(l[1])).map((x) => x.type), ['a'])
  assert.deepEqual(readEngineJournal(''), [])
})

test('the reading stops at a gap', () => {
  const l = journal('a', 'b', 'c', 'd', 'e')
  assert.deepEqual(readEngineJournal(text([l[0]!, l[1]!, l[3]!, l[4]!])).map((x) => x.seq), [1, 2])
  assert.deepEqual(readEngineJournal(text([l[1]!, l[2]!])), [], 'with no first line there is nothing to take')
})

test('only the lines above the number already held are given', () => {
  const l = journal('a', 'b', 'c', 'd')
  assert.deepEqual(readEngineJournal(text(l), 2).map((x) => x.seq), [3, 4])
  assert.deepEqual(readEngineJournal(text(l), 4), [])
  // A gap is a gap from what is held, too.
  assert.deepEqual(readEngineJournal(text([l[0]!, l[3]!]), 2), [])
})

test('a number written twice is taken once, the first', () => {
  const l = journal('a', 'b')
  assert.deepEqual(readEngineJournal(text([l[0]!, { ...l[0]!, type: 'again' }, l[1]!])).map((x) => x.type), ['a', 'b'])
})

test("a line becomes an event under the run's id, with a name that begins Engine.", () => {
  const e = engineEvent('en_abc123', RUN[3]!)
  assert.equal(e.hook_event_name, 'Engine.agent_reserved')
  assert.equal(e.session_id, 'en_abc123')
  assert.equal(e.label, 'implementer')
})

test("a run's registration and its lock are read from their text, and anything else is nothing known", () => {
  assert.deepEqual(readRegistration('{"runId":"en_abc123","runDir":"C:/r","repo":"C:/src/lab","lock":"C:/d/engine-locks/x.json"}'), { runId: 'en_abc123', runDir: 'C:/r', lock: 'C:/d/engine-locks/x.json' })
  assert.equal(readRegistration('{"runId":"en_abc123","runDir":"C:/r"}')?.lock, null)
  for (const bad of ['', 'not json', 'null', '{"runId":"../x","runDir":"C:/r"}', '{"runId":"wf_abc123","runDir":"C:/r"}', '{"runId":"en_abc123"}']) assert.equal(readRegistration(bad), null, bad)
  assert.equal(lockTouch(`{"runId":"en_abc123","touchedAt":"${iso(T0)}"}`, 'en_abc123'), T0)
  assert.equal(lockTouch(`{"runId":"en_other1","touchedAt":"${iso(T0)}"}`, 'en_abc123'), null, "another run's lock says nothing of this one")
  assert.equal(lockTouch('{"runId":"en_abc', 'en_abc123'), null)
})

// ---------- the store ----------
test('a line is journaled once, at its own time', () => {
  const store = new Store(':memory:')
  const now = T0 + 3600_000
  const first = store.ingestEngine('en_abc123', RUN[0]!, now)
  assert.equal(first?.firstEventAt, T0, "the line's time, not when it was read")
  assert.equal(store.ingestEngine('en_abc123', RUN[0]!, now), null)
  assert.equal(store.ingestEngine('en_abc123', { ...RUN[0]!, type: 'other' }, now), null, 'the number is what is held, whatever the line says the second time')
  assert.equal(store.stats().events, 1)
  assert.equal(store.engineSeq('en_abc123'), 1)
  // The same number in another run is another line.
  assert.ok(store.ingestEngine('en_other1', RUN[0]!, now))
  assert.equal(store.stats().events, 2)
  assert.equal(store.engineSeq('en_none00'), 0)
})

test('a run read in two parts is the same as a run read whole', () => {
  const whole = new Store(':memory:')
  for (const l of RUN) whole.ingestEngine('en_abc123', l, T0 + 60_000)
  const parts = new Store(':memory:')
  for (const l of readEngineJournal(text(RUN.slice(0, 4)), parts.engineSeq('en_abc123'))) parts.ingestEngine('en_abc123', l, T0 + 60_000)
  assert.equal(parts.engineSeq('en_abc123'), 4)
  for (const l of readEngineJournal(text(RUN), parts.engineSeq('en_abc123'))) parts.ingestEngine('en_abc123', l, T0 + 60_000)
  assert.deepEqual(parts.get('en_abc123'), whole.get('en_abc123'))
  assert.equal(parts.stats().events, RUN.length)
  assert.equal(whole.get('en_abc123')?.engine?.how, 'returned')
})

test('a rebuild gives the same states', () => {
  const store = new Store(':memory:')
  store.ingest({ hook_event_name: 'UserPromptSubmit', session_id: 'aaa', prompt: 'Ship it' }, 'claude-code', T0)
  for (const l of RUN) store.ingestEngine('en_abc123', l, T0 + 60_000)
  store.ingest({ hook_event_name: 'Stop', session_id: 'aaa', last_assistant_message: 'Done.' }, 'claude-code', T0 + 20_000)
  const before = structuredClone(store.all())
  store.rebuild()
  assert.deepEqual(store.all(), before)
})

test('a journal from before the engine gains the outside id by a migration, and keeps its rows', () => {
  const file = path.join(tmp('inbox-old-'), 'journal.db')
  const old = new DatabaseSync(file)
  old.exec(`
    CREATE TABLE events (id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, source TEXT NOT NULL, session_id TEXT NOT NULL, event TEXT NOT NULL, agent_id TEXT, payload TEXT NOT NULL);
    CREATE TABLE sessions (id TEXT PRIMARY KEY, state TEXT NOT NULL, last_event_at INTEGER NOT NULL);
    CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  `)
  const at = Date.now() - 1000
  old.prepare('INSERT INTO events (ts, source, session_id, event, agent_id, payload) VALUES (?, ?, ?, ?, NULL, ?)').run(at, 'claude-code', 'aaa', 'UserPromptSubmit', JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'aaa', prompt: 'Ship it' }))
  old.prepare('INSERT INTO meta (k, v) VALUES (?, ?)').run('reducer_version', String(REDUCER_VERSION - 1))
  old.close()

  const store = new Store(file)
  assert.equal(store.get('aaa')?.lastPrompt, 'Ship it', 'the old row is still there and still replays')
  const now = Date.now()
  const line = { ...RUN[0]!, t: iso(now) }
  assert.ok(store.ingestEngine('en_abc123', line, now))
  assert.equal(store.ingestEngine('en_abc123', line, now), null, 'the unique index is in place')
  store.ingest({ hook_event_name: 'Stop', session_id: 'aaa' }, 'claude-code', now)
  store.ingest({ hook_event_name: 'Stop', session_id: 'aaa' }, 'claude-code', now)
  assert.equal(store.stats().events, 4, 'rows with no outside id are not held to it')
  store.close()
  // Opened again, it is not migrated twice.
  const again = new Store(file)
  assert.equal(again.stats().events, 4)
  again.close()
})

test('a run older than what is kept is not put back', () => {
  const store = new Store(':memory:')
  const now = T0 + 31 * 86400_000
  for (const l of RUN) assert.equal(store.ingestEngine('en_abc123', l, now), null)
  assert.equal(store.get('en_abc123'), undefined)
  assert.equal(store.stats().events, 0)
})

// ---------- the loop, over a made-up clock ----------
function setup() {
  const dir = tmp('inbox-data-')
  const runDir = tmp('inbox-run-')
  const store = new Store(':memory:')
  let clock = T0 + 30_000
  let changes = 0
  const lock = path.join(dir, 'engine-locks', 'abc.json')
  fs.mkdirSync(path.join(dir, 'engine-runs'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'engine-locks'), { recursive: true })
  const register = (id = 'en_abc123', at: string = runDir) => fs.writeFileSync(path.join(dir, 'engine-runs', `${id}.json`), JSON.stringify({ runId: id, runDir: at, repo: 'C:/src/lab', lock }))
  const write = (lines: EngineLine[]) => fs.writeFileSync(path.join(runDir, 'journal.jsonl'), text(lines))
  const touch = (at: number, id = 'en_abc123') => fs.writeFileSync(lock, JSON.stringify({ runId: id, touchedAt: iso(at) }))
  const runs = createEngineRuns({ store, dir, now: () => clock, onChange: () => (changes += 1) })
  return { dir, runDir, store, runs, register, write, touch, lock, changes: () => changes, at: (ms: number) => (clock = ms), now: () => clock }
}

test('a run whose every post was dropped while the inbox stayed up is complete within one period', () => {
  const t = setup()
  assert.equal(t.runs.tick(), false, 'nothing is registered yet')
  t.register()
  t.write(RUN.slice(0, 5))
  // No post ever arrives. One turn of the loop reads what is there.
  assert.equal(t.runs.tick(), true)
  assert.equal(t.store.engineSeq('en_abc123'), 5)
  assert.equal(t.store.get('en_abc123')?.status, 'working')
  t.write(RUN)
  assert.equal(t.runs.tick(), true)
  assert.equal(t.store.get('en_abc123')?.engine?.how, 'returned')
  assert.equal(t.store.stats().events, RUN.length)
  assert.equal(t.changes(), 2)
  // Its end is in: the run is done with, and is not read again.
  assert.equal(t.runs.tick(), false)
  t.write([...RUN, { seq: 9, t: iso(T0 + 9000), type: 'log' }])
  assert.equal(t.runs.tick(), false)
  assert.equal(t.store.stats().events, RUN.length)
})

test('a run that finished while the inbox was off is read at start, with its own times', () => {
  const t = setup()
  t.register()
  t.write(RUN)
  t.at(T0 + 6 * 3600_000)
  const stop = t.runs.start()
  stop()
  const s = t.store.get('en_abc123')
  assert.equal(s?.engine?.how, 'returned')
  assert.equal(s?.firstEventAt, T0)
  assert.equal(s?.lastEventAt, T0 + 7000, 'the same times as if it had been read while it ran')
})

test('a post reads one run now: only an id that is listed, and never a path', () => {
  const t = setup()
  t.register()
  t.write(RUN.slice(0, 2))
  assert.equal(t.runs.look('en_abc123'), true)
  assert.equal(t.store.engineSeq('en_abc123'), 2)
  assert.equal(t.runs.look('en_abc123'), false, 'nothing new')
  assert.equal(t.runs.look('en_unlisted'), false)
  assert.equal(t.runs.look(t.runDir), false)
  assert.equal(t.runs.look('../engine-runs/en_abc123'), false)
  assert.equal(t.runs.look('en_abc123/../../x'), false)
  assert.equal(t.store.all().length, 1)
})

test('a registration that is damaged, names another run, or points nowhere is nothing known', () => {
  const t = setup()
  fs.writeFileSync(path.join(t.dir, 'engine-runs', 'en_damaged.json'), '{"runId": "en_dam')
  fs.writeFileSync(path.join(t.dir, 'engine-runs', 'en_liar00.json'), JSON.stringify({ runId: 'en_other1', runDir: t.runDir }))
  fs.writeFileSync(path.join(t.dir, 'engine-runs', 'notes.txt'), 'x')
  t.register('en_nowhere', path.join(t.runDir, 'no-such-folder'))
  t.write(RUN)
  assert.equal(t.runs.tick(), false)
  assert.equal(t.runs.look('en_liar00'), false)
  assert.equal(t.store.all().length, 0)
})

test("a line that has not arrived holds back the ones after it, and they are taken when it does", () => {
  const t = setup()
  t.register()
  t.write([RUN[0]!, RUN[1]!, RUN[3]!])
  t.runs.tick()
  assert.equal(t.store.engineSeq('en_abc123'), 2)
  t.write(RUN.slice(0, 4))
  t.runs.tick()
  assert.equal(t.store.engineSeq('en_abc123'), 4)
})

test("a run's last touch is read from its lock's own text, and only its own lock in the inbox's folder", () => {
  const t = setup()
  t.register()
  t.write(RUN.slice(0, 2))
  t.runs.tick()
  assert.equal(t.runs.touch('en_abc123'), null, 'no lock file')
  t.at(t.now() + 5000)
  t.touch(T0 + 33_000)
  assert.equal(t.runs.touch('en_abc123'), T0 + 33_000)
  t.at(t.now() + 5000)
  t.touch(T0 + 40_000, 'en_other1')
  assert.equal(t.runs.touch('en_abc123'), null, 'the checkout is now another run\'s')
  assert.equal(t.runs.touch('en_unlisted'), null)
  // A registration that points its lock outside the inbox's folder is not followed.
  const outside = path.join(t.runDir, 'lock.json')
  fs.writeFileSync(outside, JSON.stringify({ runId: 'en_outside', touchedAt: iso(T0) }))
  fs.writeFileSync(path.join(t.dir, 'engine-runs', 'en_outside.json'), JSON.stringify({ runId: 'en_outside', runDir: t.runDir, lock: outside }))
  t.runs.tick()
  assert.equal(t.runs.touch('en_outside'), null)
})

// The same folder, spelled another way: another case, its short (8.3) name, or through a junction.
// The engine writes the lock file under its own spelling of CENTIMANUS_DATA and the inbox opens the
// folder by its own, so the two are compared as the disk names them, not as strings.
function spellings(dir: string): Array<[string, string]> {
  const out: Array<[string, string]> = []
  if (process.platform === 'win32') {
    out.push(['another case', dir.toUpperCase()])
    try {
      const short = (spawnSync('cmd.exe', ['/d', '/s', '/c', `"for %I in ("${dir}") do @echo %~sI"`], { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true }).stdout ?? '').trim()
      if (short && short.toLowerCase() !== dir.toLowerCase() && fs.existsSync(short)) out.push(['its short name', short])
    } catch {
      // No short names on this volume: that spelling is not tested here.
    }
  }
  const link = path.join(tmp('inbox-link-'), 'data')
  fs.symlinkSync(dir, link, 'junction')
  out.push(['a junction', link])
  return out
}

test("a lock is read when its folder is the inbox's own under another spelling, whichever side spells it", () => {
  const long = tmp('inbox-data-with-a-long-name-')
  for (const [how, other] of spellings(long)) {
    for (const [side, inboxDir, lockDir] of [['the inbox', other, long], ['the engine', long, other]] as const) {
      const t = setup()
      const lock = path.join(lockDir, 'engine-locks', 'abc.json')
      fs.mkdirSync(path.dirname(lock), { recursive: true })
      fs.writeFileSync(lock, JSON.stringify({ runId: 'en_abc123', touchedAt: iso(T0 + 33_000) }))
      fs.mkdirSync(path.join(inboxDir, 'engine-runs'), { recursive: true })
      fs.writeFileSync(path.join(inboxDir, 'engine-runs', 'en_abc123.json'), JSON.stringify({ runId: 'en_abc123', runDir: t.runDir, lock }))
      const runs = createEngineRuns({ store: t.store, dir: inboxDir, now: t.now })
      runs.tick()
      assert.equal(runs.touch('en_abc123'), T0 + 33_000, `${how}, spelled by ${side}`)
      // A look-alike folder is still not the inbox's own.
      const elsewhere = path.join(tmp('inbox-other-'), 'engine-locks', 'abc.json')
      fs.mkdirSync(path.dirname(elsewhere), { recursive: true })
      fs.writeFileSync(elsewhere, JSON.stringify({ runId: 'en_elsewh1', touchedAt: iso(T0 + 33_000) }))
      fs.writeFileSync(path.join(inboxDir, 'engine-runs', 'en_elsewh1.json'), JSON.stringify({ runId: 'en_elsewh1', runDir: t.runDir, lock: elsewhere }))
      assert.equal(runs.touch('en_elsewh1'), null)
    }
  }
})

// A run's journal of `n` lines, each padded to about `pad` bytes, as the engine writes one.
const padded = (id: string, n: number, pad: number): EngineLine[] =>
  Array.from({ length: n }, (_, i) => ({ seq: i + 1, t: iso(T0 + i * 1000), type: i === 0 ? 'run_start' : 'log', ...(i === 0 ? { runId: id, script: 'C:\kit\sdd-wave.js', cwd: 'C:\src\lab', cap: 4 } : { message: 'x'.repeat(pad) }) }))

async function settle(ready: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !ready(); i++) await new Promise((r) => setTimeout(r, 5))
}

test('the first look at many runs is bounded across all of them, and the rest is taken on the turns after', async () => {
  const t = setup()
  const ids = Array.from({ length: 6 }, (_, i) => `en_many00${i}`)
  for (const id of ids) {
    const runDir = tmp('inbox-run-')
    fs.writeFileSync(path.join(t.dir, 'engine-runs', `${id}.json`), JSON.stringify({ runId: id, runDir }))
    fs.writeFileSync(path.join(runDir, 'journal.jsonl'), text(padded(id, 50, 30_000)))
  }
  // About 1.5 MB each, 9 MB in all, and the first turn reads at most four steps of a megabyte.
  assert.equal(t.runs.tick(), true)
  const first = ids.filter((id) => t.store.get(id)).length
  assert.ok(first >= 1 && first <= 3, `${first} of 6 runs were read in the first turn`)
  await settle(() => ids.every((id) => t.store.engineSeq(id) === 50))
  assert.deepEqual(ids.map((id) => t.store.engineSeq(id)), [50, 50, 50, 50, 50, 50], 'every run is read in the end')
  assert.ok(t.changes() >= 2, 'the page hears of the later turns')
})

test('the lines journaled in one turn are bounded across all runs, not per run', async () => {
  const t = setup()
  const ids = Array.from({ length: 5 }, (_, i) => `en_lines00${i}`)
  for (const id of ids) {
    const runDir = tmp('inbox-run-')
    fs.writeFileSync(path.join(t.dir, 'engine-runs', `${id}.json`), JSON.stringify({ runId: id, runDir }))
    fs.writeFileSync(path.join(runDir, 'journal.jsonl'), text(padded(id, 300, 10)))
  }
  assert.equal(t.runs.tick(), true)
  assert.equal(t.store.stats().events, ENGINE_LINES, 'the cap, and no more, in the first turn')
  await settle(() => ids.every((id) => t.store.engineSeq(id) === 300))
  assert.deepEqual(ids.map((id) => t.store.engineSeq(id)), [300, 300, 300, 300, 300])
  assert.equal(t.store.stats().events, 1500)
})

test('the page hears once when a run goes quiet', () => {
  const t = setup()
  t.register()
  t.write(RUN.slice(0, 5))
  t.touch(t.now())
  t.runs.tick()
  const heard = t.changes()
  t.at(t.now() + 30_000)
  assert.equal(t.runs.tick(), false, 'touched half a minute ago: still running')
  t.at(t.now() + 31_000)
  assert.equal(t.runs.tick(), true, 'a minute with no touch')
  assert.equal(t.runs.tick(), false, 'said once')
  assert.equal(t.changes(), heard + 1)
})

test('two spellings of a folder that is not there are the same folder on Windows, and only there', () => {
  const here = path.join(os.tmpdir(), 'inbox-nowhere-0', 'Engine-Locks')
  assert.equal(sameFolder(here, here.toUpperCase()), process.platform === 'win32')
  assert.equal(sameFolder(here, path.join(here, '..', 'Other')), false)
})

test('a run that keeps touching its lock is not heard of as quiet, however old its last line', () => {
  const t = setup()
  t.register()
  t.write(RUN.slice(0, 5))
  t.touch(t.now())
  t.runs.tick()
  // Three minutes on, the journal has said nothing since T0 + 4 s, and the owner touched the lock a moment ago.
  t.at(T0 + 180_000)
  t.touch(T0 + 178_000)
  assert.equal(t.runs.tick(), false, 'running: nothing for the page to hear')
  // The owner stops: the lock's own touch is the clock the minute runs from.
  t.at(T0 + 178_000 + 59_000)
  assert.equal(t.runs.tick(), false)
  t.at(T0 + 178_000 + 61_000)
  assert.equal(t.runs.tick(), true)
})

// ---------- the engine's own journal ----------
// Written by the engine's tests (engine/test/kit.test.ts holds that the engine still writes these
// shapes): the kit's task script over seats that start nothing, with one fix round.
test("a journal the engine wrote reads to the end and reduces to a run that is complete", () => {
  const raw = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'engine-run', 'journal.jsonl'), 'utf8')
  const lines = readEngineJournal(raw)
  assert.equal(lines.length, raw.trimEnd().split('\n').length, 'every line is taken: no gap, none skipped')
  const store = new Store(':memory:')
  const now = Date.parse(lines.at(-1)!.t) + 1000
  for (const l of lines) assert.ok(store.ingestEngine('en_kit0001', l, now))
  const s = store.get('en_kit0001')
  assert.equal(s?.ended, true)
  assert.equal(s?.need, null)
  assert.equal(s?.title, 'sdd-task.js')
  assert.deepEqual(s?.engine, { script: 'sdd-task.js', repo: null, cap: 50, then: null, attempts: 8, how: 'returned', what: 'complete', next: 'nothing', stopPoint: null, stoppedTask: null, task: null, calls: [], unended: [], sessions: [] })
  // Halfway, it is at work on the task its args name, with the seats its journal says are open.
  const half = new Store(':memory:')
  const cut = lines.findIndex((l) => l.type === 'agent_reserved' && l.label === 'fixer-r1')
  for (const l of lines.slice(0, cut + 1)) half.ingestEngine('en_kit0001', l, now)
  assert.deepEqual([half.get('en_kit0001')?.status, half.get('en_kit0001')?.engine?.task, half.get('en_kit0001')?.engine?.calls.map((c) => c.label)], ['working', '7', ['fixer-r1']])
})
