// `atlas programs`: every current program in the records, on a temp records file. No process is started.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { open } from '../../../records/src/db.ts'
import { add, drop, put } from '../../../records/src/records.ts'
import { tmp } from '../../../records/test/helpers.ts'
import { run } from '../../src/main.ts'
import type { Programs } from '../../src/work/programs.ts'

const T = Date.parse('2026-12-10T12:00:00Z')

const body = (name: string, steps = 2, repo = 'C:/work/example'): string => JSON.stringify({ version: 1, name, repo, base: 'main', steps: Array.from({ length: steps }, (_, i) => ({ id: `s${i}`, kind: 'you' })) })

function world() {
  const root = tmp('atlas-programs')
  const file = path.join(root, 'records.db')
  const calls: string[][] = []
  const env = { records: file, usual: file, data: path.join(root, 'data'), gh: (args: string[]) => (calls.push(args), { ok: false as const, why: 'no' }), alive: () => assert.fail('no process is looked for') }
  const programs = (...args: string[]) => {
    let out = ''
    let err = ''
    const code = run(['programs', ...args], { cwd: root, now: () => T + 60_000, out: (s) => (out += s), err: (s) => (err += s), env })
    return { code, out, err }
  }
  const inFile = (go: (db: DatabaseSync) => void): void => {
    const db = open(file)
    go(db)
    db.close()
  }
  const keep = (project: string, name: string, text: string, over?: number[], at = T): void => inFile((db) => assert.ok(put(db, { project, kind: 'program', name, body: text, ...(over ? { over } : {}), now: at }).ok))
  const read = (...args: string[]): Programs => {
    const got = programs(...args, '--json')
    assert.equal(got.code, 0, got.err)
    return JSON.parse(got.out) as Programs
  }
  return { root, file, calls, programs, read, keep, inFile }
}

test('every current program: project, name, repo, steps and when its current version was written', () => {
  const w = world()
  w.keep('beta', 'site', body('site', 3, 'C:/work/beta'))
  w.keep('alpha', 'site', body('site', 1))
  w.keep('alpha', 'site', body('site', 4), [2], T + 5000)
  w.keep('alpha', 'gone', body('gone'))
  w.inFile((db) => assert.ok(drop(db, { project: 'alpha', kind: 'program', name: 'gone', over: [4], now: T }).ok))
  assert.deepEqual(w.read(), {
    at: T + 60_000,
    programs: [
      { project: 'alpha', name: 'site', repo: 'C:/work/example', steps: 4, written: T + 5000, trouble: null },
      { project: 'beta', name: 'site', repo: 'C:/work/beta', steps: 3, written: T, trouble: null },
    ],
  })
  assert.deepEqual(w.read('--project', 'beta').programs.map((p) => p.project), ['beta'])
  assert.deepEqual(w.calls, [], 'gh is not asked')
})

test('one that cannot be read is listed with why, and one that is split says so', () => {
  const w = world()
  w.keep('example', 'bad', JSON.stringify({ version: 1, name: 'bad', repo: 'C:/work/example', base: 'main', steps: [{ id: 'A', kind: 'session', branch: 'a', needs: ['merged:Z'] }] }))
  w.keep('example', 'split', body('split', 1))
  w.keep('example', 'split', body('split', 2), [2])
  w.keep('example', 'split', body('split', 3), [2], T + 1000)
  w.inFile((db) => assert.ok(add(db, { project: 'example', kind: 'program', name: 'listed', body: body('listed'), now: T }).ok))
  const got = w.read().programs
  assert.deepEqual(got.map((p) => [p.name, p.repo, p.steps, p.trouble?.is]), [
    ['bad', null, null, 'unreadable'],
    ['listed', null, null, 'unreadable'],
    ['split', 'C:/work/example', 3, 'split'],
  ])
  assert.match(got[0]?.trouble?.why ?? '', /does not pass its check: steps\[0\]: step A needs merged:Z/)
  assert.match(got[1]?.trouble?.why ?? '', /written with add.*conduct put/)
  assert.match(got[2]?.trouble?.why ?? '', /more than one current version.*conduct put/)
  assert.equal(got[2]?.written, T + 1000)
})

test('a records file that is not there is not known, with the reason, and never an empty list', () => {
  const w = world()
  for (const args of [[], ['--json']]) {
    const got = w.programs(...args)
    assert.deepEqual([got.code, got.out], [2, ''])
    assert.match(got.err, /there is no records file at/)
  }
  assert.equal(fs.existsSync(w.file), false)
})

test('a records file with no program is an empty list; --db names another file; a word too many is refused', () => {
  const w = world()
  w.inFile(() => {})
  assert.deepEqual(w.read().programs, [])
  assert.match(w.programs().out, /no program/)
  assert.equal(w.programs('--db', 'nowhere.db').code, 2)
  assert.match(w.programs('site').err, /usage: atlas programs/)
})

test('as text, a line for each, and reading changes no byte', () => {
  const w = world()
  w.keep('example', 'site', body('site'))
  w.keep('example', 'bad', 'not json')
  const before = fs.readFileSync(w.file)
  const got = w.programs()
  assert.equal(got.code, 0, got.err)
  assert.match(got.out, /^site {2}project example {2}2 steps {2}written 2026-12-10T12:00:00Z {2}C:\/work\/example$/m)
  assert.match(got.out, /^bad {2}project example {2}written 2026-12-10T12:00:00Z {2}unreadable: .*not JSON/m)
  assert.deepEqual(fs.readFileSync(w.file), before)
})
