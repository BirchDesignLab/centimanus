// `atlas work`, run in this process on a temp records file with a stand-in `gh`. The assignments are
// written by the records' own command line, with the lines the README gives. `gh` is never run.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import type { Runner } from '../../../conductor/src/facts.ts'
import { run as conduct } from '../../../conductor/src/main.ts'
import { open } from '../../../records/src/db.ts'
import { run as records } from '../../../records/src/main.ts'
import { put } from '../../../records/src/records.ts'
import { tmp } from '../../../records/test/helpers.ts'
import { run } from '../../src/main.ts'
import type { View } from '../../src/work/view.ts'

const HEAD = 'c'.repeat(40)
const T = Date.parse('2026-12-10T12:00:00Z')

function world(list: unknown[] | null = []) {
  const root = tmp('atlas-work')
  const file = path.join(root, 'records.db')
  const data = path.join(root, 'data')
  fs.mkdirSync(data)
  const calls: string[][] = []
  const gh: Runner = (args) => {
    calls.push(args)
    return list === null ? { ok: false, why: 'gh exited 4: not signed in' } : { ok: true, out: JSON.stringify(list) }
  }
  let t = T
  const cli = (go: (io: { cwd: string; now: () => number; out: (s: string) => void; err: (s: string) => void }) => number) => {
    let out = ''
    let err = ''
    const code = go({ cwd: root, now: () => (t += 1000), out: (s) => (out += s), err: (s) => (err += s) })
    return { code, out, err }
  }
  const env = { records: file, data, gh, alive: () => false, exists: () => false }
  const work = (...args: string[]) => cli((io) => run(['work', ...args], { ...io, env }))
  const add = (who: string, text: string, name = 'site/A') => cli((io) => records(['add', 'assignment', name, '--project', 'example', '--who', who, '--text', text, '--db', file], { ...io, stdin: () => null }))
  const status = () => cli((io) => conduct(['status', 'site'], { ...io, env }))
  const program = { version: 1, name: 'site', repo: `${root.replace(/\\/g, '/')}/example`, base: 'main', steps: [{ id: 'A', kind: 'session', branch: 'site-a' }] }
  const db = open(file)
  put(db, { project: 'example', kind: 'program', name: 'site', body: JSON.stringify(program), now: T })
  db.close()
  return { root, file, data, calls, work, add, status, program, env }
}
const all = (dir: string): Record<string, string> => Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true }).map((d) => [path.join(d.parentPath, d.name), d.isFile() ? fs.readFileSync(path.join(d.parentPath, d.name)).toString('base64') : 'folder']))

test('the lines the README gives: an offer, an accept, a release, each written by the records\' own command', () => {
  const w = world()
  assert.match(w.work('site').out, /^A {2}clear/m)
  assert.equal(w.add('lead', 'offer A-1; to: lane two; branch: site-a').code, 0)
  assert.match(w.work('site').out, /assignments: it is offered to lane two by lead on branch site-a/)
  assert.equal(w.add('lane two', 'accept A-1; worktree: ../example-site-a').code, 0)
  const held = w.work('site')
  assert.equal(held.code, 0)
  assert.match(held.out, /assignments: lane two says they hold it on branch site-a in worktree \.\.\/example-site-a \(request A-1\) \(record 3\)/)
  // What this is for: the conductor alone, on the same facts, prints the command.
  assert.match(w.status().out, /npm run engine -- brief/)
  assert.doesNotMatch(held.out, /npm run engine/)
  assert.equal(w.add('lane two', 'release A-1').code, 0)
  assert.match(w.work('site').out, /^A {2}clear/m)
})

test('reading changes no byte, makes no file, and starts nothing but gh pr list', () => {
  const w = world([{ number: 4, state: 'OPEN', headRefName: 'site-a', baseRefName: 'main', mergedAt: null, url: 'https://example.test/pull/4', headRefOid: HEAD }])
  w.add('lead', 'offer A-1; to: lane two')
  const before = all(w.root)
  const text = w.work('site')
  const json = w.work('site', '--json')
  assert.deepEqual([text.code, json.code], [0, 0])
  assert.deepEqual(all(w.root), before)
  assert.equal(w.calls.length, 2)
  for (const c of w.calls) assert.deepEqual(c.slice(0, 2), ['pr', 'list'])
  const view = JSON.parse(json.out) as View
  assert.deepEqual(view.steps[0]?.revision, { known: true, value: { id: HEAD, pull: 4, state: 'OPEN', url: 'https://example.test/pull/4' } })
  assert.ok(view.sources.every((s) => s.known && s.at > T && s.at <= view.at))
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
  const got = world(null).work('site')
  assert.equal(got.code, 0)
  assert.match(got.out, /pull requests read .* not known: gh exited 4: not signed in/)
  assert.match(got.out, /^A {2}withheld/m)
  assert.doesNotMatch(got.out, /npm run engine/)
})

test('assignments that cannot be read, and ones written with put, withhold', () => {
  const w = world()
  w.add('lane two', 'mine now')
  assert.match(w.work('site').out, /a statement by lane two cannot be read: it says none of offer/)
  const v = world()
  const db = open(v.file)
  const first = put(db, { project: 'example', kind: 'assignment', name: 'site/A', body: 'accept A-1', meta: { who: 'x' }, now: T })
  db.close()
  assert.ok(first.ok)
  assert.match(v.work('site').out, /written with put/)
})

test('a program in two current versions withholds', () => {
  const w = world()
  const db = open(w.file)
  for (const base of ['next', 'other']) put(db, { project: 'example', kind: 'program', name: 'site', body: JSON.stringify({ ...w.program, base }), over: [1], now: T })
  db.close()
  assert.match(w.work('site').out, /program: program site has more than one current version/)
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
