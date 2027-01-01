// `atlas work`, run in this process on a temp records file with a stand-in `gh`, which is never run.
// The lines the README gives are taken from it and run as they stand.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import type { Runner } from '../../../conductor/src/facts.ts'
import { run as conduct } from '../../../conductor/src/main.ts'
import { open } from '../../../records/src/db.ts'
import { run as records } from '../../../records/src/main.ts'
import { add, drop, entries, put } from '../../../records/src/records.ts'
import { tmp } from '../../../records/test/helpers.ts'
import { run } from '../../src/main.ts'
import type { StepView, View } from '../../src/work/view.ts'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const HEAD = 'c'.repeat(40)
const T = Date.parse('2026-12-10T12:00:00Z')

type Program = Record<string, unknown>
const LIST: unknown[] = []
// `gh` answers with a list, with what a function gives, or (null) not at all.
function world(o: { gh?: unknown[] | ((args: string[], file: string) => unknown[]) | null; project?: string; program?: Program } = {}) {
  const root = tmp('atlas-work')
  const file = path.join(root, 'records.db')
  const data = path.join(root, 'data')
  fs.mkdirSync(data)
  const calls: string[][] = []
  const answer = o.gh === undefined ? LIST : o.gh
  const gh: Runner = (args) => {
    calls.push(args)
    return answer === null ? { ok: false, why: 'gh exited 4: not signed in' } : { ok: true, out: JSON.stringify(typeof answer === 'function' ? answer(args, file) : answer) }
  }
  let t = T
  const cli = (go: (io: { cwd: string; now: () => number; out: (s: string) => void; err: (s: string) => void }) => number) => {
    let out = ''
    let err = ''
    const code = go({ cwd: root, now: () => (t += 1000), out: (s) => (out += s), err: (s) => (err += s) })
    return { code, out, err }
  }
  const env = { records: file, usual: file, data, gh, alive: () => true, exists: () => false }
  const work = (...args: string[]) => cli((io) => run(['work', ...args], { ...io, env }))
  const status = () => cli((io) => conduct(['status', 'site', '--project', o.project ?? 'example'], { ...io, env }))
  const program: Program = { version: 1, name: 'site', repo: `${root.replace(/\\/g, '/')}/example`, base: 'main', steps: [{ id: 'A', kind: 'session', branch: 'site-a' }], ...o.program }
  const inFile = (go: (db: DatabaseSync) => void): void => {
    const db = open(file)
    go(db)
    db.close()
  }
  const keep = (p: Program, project: string): void => inFile((db) => assert.ok(put(db, { project, kind: 'program', name: String(p.name), body: JSON.stringify(p), now: T }).ok))
  const say = (who: string, body: string, name = 'site/A', project = 'example'): void => inFile((db) => assert.ok(add(db, { project, kind: 'assignment', name, body, meta: { who }, now: T }).ok))
  keep(program, o.project ?? 'example')
  return { root, file, data, calls, work, say, keep, inFile, status, program }
}
type World = ReturnType<typeof world>
const step = (w: World, name = 'A'): StepView => {
  const got = w.work('site', '--json')
  assert.equal(got.code, 0, got.err)
  return (JSON.parse(got.out) as View).steps.find((s) => s.step === name) ?? assert.fail(name)
}
const why = (s: StepView): string => s.dispatch.reasons.map((r) => `${r.source}: ${r.text}`).join('\n')
const pr = (number: number, head: string, over: Record<string, unknown> = {}) => ({ number, state: 'OPEN', headRefName: head, baseRefName: 'main', mergedAt: null, url: `https://example.test/pull/${number}`, headRefOid: HEAD, ...over })
const all = (dir: string): Record<string, string> => Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true }).map((d) => [path.join(d.parentPath, d.name), d.isFile() ? fs.readFileSync(path.join(d.parentPath, d.name)).toString('base64') : 'folder']))

const README = fs.readFileSync(path.join(ROOT, 'atlas', 'README.md'), 'utf8').split(/\r?\n/).filter((l) => l.startsWith('npm run records -- add assignment '))

test('the lines the README gives, as they are written, each does what it says', () => {
  assert.equal(README.length, 3)
  const w = world({ project: 'docs-site', program: { name: 'docs-site', steps: [{ id: 'A', kind: 'session', branch: 'docs-a' }] } })
  const before = process.env.CENTIMANUS_RECORDS
  process.env.CENTIMANUS_RECORDS = w.file
  const line = (n: number): string => {
    const words = [...(README[n] as string).matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? (m[2] as string))
    let err = ''
    assert.equal(records(words.slice(4), { cwd: w.root, now: () => T, stdin: () => null, out: () => {}, err: (s) => (err += s) }), 0, err)
    return w.work('docs-site').out
  }
  try {
    assert.match(w.work('docs-site').out, /^A {2}clear/m)
    assert.match(line(0), /assignments: it is offered to lane two by lead on branch docs-a/)
    const held = line(1)
    assert.match(held, /assignments: lane two says they hold it on branch docs-a in worktree \.\.\/docs-site-a \(request A-1\) \(record 3\)/)
    assert.doesNotMatch(held, /npm run engine/)
    assert.match(line(2), /^A {2}clear/m)
  } finally {
    if (before === undefined) delete process.env.CENTIMANUS_RECORDS
    else process.env.CENTIMANUS_RECORDS = before
  }
})

test('and pasted into PowerShell they are the same three records', { skip: process.platform !== 'win32' }, () => {
  const w = world({ project: 'docs-site', program: { name: 'docs-site' } })
  const env = { ...process.env, CENTIMANUS_RECORDS: w.file, CENTIMANUS_DATA: w.data }
  const got = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', README.join('\n')], { cwd: ROOT, env, encoding: 'utf8', timeout: 30_000 })
  assert.equal(got.status, 0, got.stderr)
  w.inFile((db) => assert.deepEqual(entries(db, { project: 'docs-site', kind: 'assignment', name: 'docs-site/A' }).map((r) => [r.meta.who, r.body]), README.map((l) => [/--who "([^"]*)"/.exec(l)?.[1], /--text "([^"]*)"/.exec(l)?.[1]])))
})

test('what this is for: the conductor alone, on the same facts, prints the command', () => {
  const w = world()
  w.say('ann', 'accept r-1')
  assert.match(w.status().out, /npm run engine -- brief/)
  assert.doesNotMatch(w.work('site').out, /npm run engine/)
})

test('reading changes no byte, makes no file, and starts nothing but gh pr list', () => {
  const w = world({ gh: [pr(4, 'site-a')] })
  w.say('lead', 'offer A-1; to: lane two')
  const before = all(w.root)
  const text = w.work('site')
  const json = w.work('site', '--json')
  assert.deepEqual([text.code, json.code], [0, 0])
  assert.deepEqual(all(w.root), before)
  assert.equal(w.calls.length, 4)
  for (const c of w.calls) assert.deepEqual(c.slice(0, 2), ['pr', 'list'])
  const view = JSON.parse(json.out) as View
  assert.deepEqual(view.steps[0]?.revision, { known: true, value: { id: HEAD, pull: 4, state: 'OPEN', url: 'https://example.test/pull/4' } })
  assert.ok(view.sources.every((s) => s.known && s.at > T && s.at <= view.at))
})

test('the version of a program is the id of its record: writing it anew makes it another one, a statement does not', () => {
  const w = world()
  const version = (): number => (JSON.parse(w.work('site', '--json').out) as View).version
  const first = version()
  assert.equal(first, 1)
  w.say('lead', 'offer A-1; to: lane two')
  assert.equal(version(), first)
  w.inFile((db) => assert.ok(put(db, { project: 'example', kind: 'program', name: 'site', body: JSON.stringify({ ...w.program, atOnce: 1 }), over: [first], now: T }).ok))
  assert.equal(version(), 3)
})

test('all it asks gh has one bound, the branches that statements name among them', () => {
  const given: (number | undefined)[] = []
  const w = world({ gh: Array.from({ length: 300 }, (_, i) => pr(1000 + i, `old${i}`)) })
  w.say('lead', 'offer A-1; to: lane two; branch: lane-two')
  const env = { records: w.file, usual: w.file, data: w.data, alive: () => true, gh: ((_args, _cwd, ms) => (given.push(ms), (at += 30_000), { ok: true, out: JSON.stringify(Array.from({ length: 300 }, (_, i) => pr(1000 + i, `old${i}`))) })) as Runner }
  let at = T
  assert.equal(run(['work', 'site'], { cwd: w.root, now: () => at, out: () => {}, err: () => {}, env }), 0)
  assert.deepEqual(given, [75_000, 45_000, 15_000], 'the list, the branch of the step, and the one in the statement')
})

test('the commands carry the project that was found, and the records file only when a terminal would not find it by itself', () => {
  const w = world({ program: { steps: [{ id: 'A', kind: 'you' }] } })
  const other = path.join(w.root, 'other.db')
  fs.copyFileSync(w.file, other)
  const said = (...args: string[]): string[] => (JSON.parse(w.work('site', '--json', ...args).out) as View).waiting.items.flatMap((i) => i.commands)
  const own = ['npm run conduct -- done site A --project example']
  assert.deepEqual(said(), own)
  // As the server asks: it always names its file.
  assert.deepEqual(said('--db', w.file), own)
  assert.deepEqual(said('--db', other), [`${own[0]} --db ${other.replace(/\\/g, '/')}`])
})

test('no source under atlas/src starts a process or opens the records to write', () => {
  const src = path.resolve(import.meta.dirname, '..', '..', 'src')
  const files = fs.readdirSync(src, { recursive: true, withFileTypes: true }).filter((d) => d.isFile() && d.name.endsWith('.ts'))
  assert.ok(files.length >= 6)
  for (const d of files) {
    const code = fs.readFileSync(path.join(d.parentPath, d.name), 'utf8').replace(/^\s*\/\/.*$/gm, '')
    assert.doesNotMatch(code, /child_process|\bopenRecords\b|import \{[^}]*\bopen\b[^}]*\} from|writeFile|appendFile|mkdir|\brmSync|renameSync/, d.name)
  }
})

test('gh not signed in: still an answer, and it withholds', () => {
  const got = world({ gh: null }).work('site')
  assert.equal(got.code, 0)
  assert.match(got.out, /pull requests read .* not known: gh exited 4: not signed in/)
  assert.match(got.out, /^A {2}withheld/m)
  assert.doesNotMatch(got.out, /npm run engine/)
})

test('assignments that cannot be read, and a name that was put once, withhold, dropped or not', () => {
  const w = world()
  w.say('lane two', 'mine now')
  assert.match(why(step(w)), /a statement by lane two cannot be read: its first line/)
  const v = world()
  v.inFile((db) => assert.ok(put(db, { project: 'example', kind: 'assignment', name: 'site/A', body: 'accept A-1', meta: { who: 'x' }, now: T }).ok))
  assert.match(why(step(v)), /written with put once/)
  v.inFile((db) => assert.ok(drop(db, { project: 'example', kind: 'assignment', name: 'site/A', over: [2], now: T }).ok))
  assert.match(why(step(v)), /written with put once.*give the step another id/)
  v.inFile((db) => assert.ok(put(db, { project: 'example', kind: 'program', name: 'site', body: JSON.stringify({ ...v.program, steps: [{ id: 'A2', kind: 'session', branch: 'site-a' }] }), over: [1], now: T }).ok))
  assert.equal(step(v, 'A2').dispatch.answer, 'clear', 'the way out it names')
})

test('a program in two current versions withholds', () => {
  const w = world()
  w.inFile((db) => {
    for (const base of ['next', 'other']) put(db, { project: 'example', kind: 'program', name: 'site', body: JSON.stringify({ ...w.program, base }), over: [1], now: T })
  })
  assert.match(w.work('site').out, /program: program site has more than one current version/)
})

test('a name is another kept program\'s only when it is exactly a step of it', () => {
  const w = world()
  w.keep({ ...w.program, name: 'site/more' }, 'example')
  w.say('ann', 'accept r-1', 'site/more/A')
  assert.equal(step(w).dispatch.answer, 'clear')
  w.say('ann', 'accept r-2', 'site/more/B')
  assert.match(why(step(w)), /filed as "site\/more\/B", which is no step/)
})

test('filed under another project it counts, unless that project keeps a program of the name', () => {
  const w = world()
  w.say('ann', 'accept r-1', 'site/A', 'other')
  w.say('ann', 'accept r-2', 'elsewhere/A', 'other')
  assert.match(why(step(w)), /^assignments: ann says they hold it .*filed under project other/)
  assert.doesNotMatch(why(step(w)), /elsewhere/)
  w.keep(w.program, 'other')
  const got = w.work('site', '--project', 'example', '--json')
  assert.equal((JSON.parse(got.out) as View).steps[0]?.dispatch.answer, 'clear')
})

test('what is said while gh is asked is what is decided on', () => {
  const w = world({ gh: (_, file) => {
    const db = open(file)
    add(db, { project: 'example', kind: 'assignment', name: 'site/A', body: 'accept r-1', meta: { who: 'ann' }, now: T })
    db.close()
    return []
  } })
  assert.match(why(step(w)), /ann says they hold it/)
})

test('a second reading that fails leaves who holds it not known, and one of another program is said', () => {
  const second = (sql: string): World => world({ gh: (_, file) => {
    const db = open(file)
    db.exec(sql)
    db.close()
    return []
  } })
  const lost = step(second('pragma user_version = 2'))
  assert.match(why(lost), /who holds it is not known: .* is of version 2/)
  assert.equal(lost.ownership.known, false)
  assert.match(why(step(second("insert into records (at, project_id, kind, name, how, body, sha, meta) select at, project_id, kind, name, how, replace(body, 'site-a', 'site-z'), sha, meta from records; insert into overs values (2, 1)"))), /program site was changed while it was read/)
})

test('the rulings and the dones are the records\' own', () => {
  const steps = [{ id: 'A', kind: 'session', branch: 'site-a', needs: ['ruled:look', 'done:try'] }, { id: 'try', kind: 'you' }]
  const w = world({ program: { steps } })
  assert.match(why(step(w)), /the ruling "look" has not been made; try has not been said done/)
  w.inFile((db) => {
    put(db, { project: 'example', kind: 'ruling', name: 'look', body: 'plain', now: T })
    put(db, { project: 'example', kind: 'done', name: 'site/try', body: '', now: T })
  })
  assert.equal(step(w).dispatch.answer, 'clear')
})

test('on a cut list a branch a request names is asked for by name', () => {
  const full = Array.from({ length: 300 }, (_, i) => pr(1000 + i, `x-${i}`))
  const w = world({ gh: (args) => (!args.includes('--head') ? full : args.includes('ann-a') ? [pr(9, 'ann-a')] : []) })
  w.say('ann', 'accept r-1; branch: ann-a')
  w.say('ann', 'release r-1')
  assert.match(why(step(w)), /#9 is open from branch ann-a, which request r-1 named/)
  assert.deepEqual(w.calls.map((c) => c[c.indexOf('--head') + 1]).slice(1), ['site-a', 'ann-a'])
})

test('a live run in a worktree a request names is found from the program\'s repo', () => {
  const w = world()
  const runId = 'en_abcdefgh01234567'
  const folder = path.join(w.root, 'ann')
  const runDir = path.join(w.root, 'run')
  for (const d of [folder, runDir, path.join(w.data, 'engine-runs')]) fs.mkdirSync(d)
  fs.writeFileSync(path.join(w.data, 'engine-runs', `${runId}.json`), JSON.stringify({ runId, runDir, repo: folder }))
  fs.writeFileSync(path.join(runDir, 'journal.jsonl'), `${JSON.stringify({ seq: 1, type: 'run_start', runId, pid: 1 })}\n`)
  assert.equal(step(w).dispatch.answer, 'clear')
  w.say('ann', 'accept r-1; worktree: ../ann')
  w.say('ann', 'release r-1')
  assert.match(why(step(w)), /engine run en_abcdefgh01234567 is live in worktree \.\.\/ann/)
})

test('refused with 2 and nothing made: no file, no such program, another project, a flag it does not take, no command', () => {
  const w = world()
  const none = path.join(w.root, 'none', 'records.db')
  const bad: [string[], RegExp][] = [
    [['site', '--db', none], /there is no records file/],
    [['other'], /no program other/],
    [['site', '--project', 'else'], /no program site in else/],
    [['site', '--all'], /takes no --all/],
    [[], /usage: atlas work/],
  ]
  for (const [args, why] of bad) {
    const got = w.work(...args)
    assert.equal(got.code, 2, args.join(' '))
    assert.match(got.err, why)
    assert.equal(got.out, '')
  }
  assert.equal(fs.existsSync(path.dirname(none)), false)
  assert.deepEqual(w.calls, [], 'gh is not asked for a program that was not found')
})

test('what waits, as --json has it, is what conduct status prints', () => {
  const steps = [{ id: 'A', kind: 'session', branch: 'site-a' }, { id: 'try', kind: 'you' }, { id: 'B', kind: 'session', branch: 'site-b', needs: ['ruled:look'] }]
  const w = world({ program: { steps }, gh: [pr(4, 'site-a')] })
  const got = w.work('site', '--json')
  assert.equal(got.code, 0, got.err)
  const items = (JSON.parse(got.out) as View).waiting.items
  assert.deepEqual(items.map((i) => i.kind), ['merge', 'you', 'ruling'])
  const printed = w.status().out
  const block = printed.slice(printed.indexOf('Waiting on you\n'), printed.indexOf('\nMay start now'))
  assert.equal(block, `Waiting on you\n${items.map((i) => [`  - ${i.text}`, ...i.commands.map((c) => `      ${c}`)].join('\n')).join('\n')}\n`)
})
