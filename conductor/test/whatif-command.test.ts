// The command `whatif`: three files in, text or one JSON object out, and nothing else touched. It is run
// in this process with an Env where every look fails, and once as a real process that Node itself keeps
// from writing, from starting a process and from reading outside this checkout and the three files.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { tmp } from '../../records/test/helpers.ts'
import { run } from '../src/main.ts'
import type { Env, Io } from '../src/main.ts'

const LANTERN = path.join(import.meta.dirname, 'fixtures', 'lantern')
const lantern = (name: string): string => fs.readFileSync(path.join(LANTERN, name), 'utf8')

// Whatever is looked at in it fails the test: the records file, the data folder, gh, liveness, folders.
const nothing = new Proxy({}, { get: (_, k) => assert.fail(`${String(k)} was looked at`), ownKeys: () => assert.fail('the environment was looked at') }) as Env

function cli(cwd: string, args: string[]): { code: number; out: string; err: string } {
  let out = ''
  let err = ''
  const io: Io = { cwd, now: () => assert.fail('the clock was read'), out: (s) => (out += s), err: (s) => (err += s), env: nothing }
  return { code: run(['whatif', ...args], io), out, err }
}

function folder(files: Record<string, string | Buffer>): string {
  const dir = tmp('whatif')
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text)
  return dir
}
const ARGS = ['p.json', '--facts', 'f.json', '--change', 'c.json']
const three = (over: Record<string, string | Buffer> = {}): string => folder({ 'p.json': lantern('program.json'), 'f.json': lantern('facts.json'), 'c.json': lantern('both.json'), ...over })

test('three files in, text or one JSON object out; the records, gh, the clock and the folders are not looked at', () => {
  const dir = three()
  const before = fs.readdirSync(dir)
  const text = cli(dir, ARGS)
  assert.deepEqual([text.code, text.err], [0, ''])
  assert.match(text.out, /Would become ready\n {2}review-signal {2}\(waits before\); a place would be free/)
  assert.match(text.out, /docs: crowded out by lens \(held by lane two\), review-signal \(ahead of it in the order\)/)
  const json = cli(dir, [...ARGS, '--json'])
  assert.deepEqual([json.code, json.err], [0, ''])
  assert.equal((JSON.parse(json.out) as { program: string }).program, 'lantern')
  assert.deepEqual(fs.readdirSync(dir), before)
})

const turned = (v: unknown): unknown => (Array.isArray(v) ? v.map(turned) : typeof v === 'object' && v !== null ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, turned(x)])) : v)
const turn = (text: string): string => JSON.stringify(turned(JSON.parse(text)))

test('the same files give the same bytes, and so do files with their keys in another order', () => {
  const plain = three()
  const other = three({ 'p.json': turn(lantern('program.json')), 'f.json': turn(lantern('facts.json')), 'c.json': turn(lantern('both.json')) })
  for (const args of [ARGS, [...ARGS, '--json']]) {
    const first = cli(plain, args).out
    assert.ok(first.length > 1000)
    assert.equal(cli(plain, args).out, first)
    assert.equal(cli(other, args).out, first)
  }
})

test('the problems of all three files are said at once, exit 2, and nothing is on standard output', () => {
  const dir = three({
    'p.json': JSON.stringify({ version: 1, name: 'n', repo: '.', base: 'main', steps: [{ id: 'a', kind: 'wave' }], extra: 1 }),
    'f.json': JSON.stringify({ version: 2, rulings: 'x', holds: [{ step: 'a' }], more: 1 }),
    'c.json': JSON.stringify({ version: 1, changes: [{ atOnce: 0 }, { merged: 'a', done: 'a' }] }),
  })
  const got = cli(dir, ARGS)
  assert.deepEqual([got.code, got.out], [2, ''])
  for (const said of [/p\.json does not pass its check, 4 problems/, /unknown key "extra"/, /a wave has no tasks/, /a wave has no cap/, /a wave has no branch/, /f\.json does not pass its check, 4 problems/, /version 2 is not one/, /rulings: it must be a list/, /holds\[0\]\.who/, /unknown key "more"/, /c\.json does not pass its check, 2 problems/, /atOnce must be a positive/, /exactly one of/]) assert.match(got.err, said)
  for (const [file, text] of [['p.json', 'no'], ['f.json', '[]'], ['c.json', '{']] as const) {
    const one = cli(three({ [file]: text }), ARGS)
    assert.deepEqual([one.code, one.out], [2, ''], file)
    assert.match(one.err, new RegExp(`${file.replace('.', '\\.')} does not pass its check, 1 problem`))
  }
})

test('bytes that are not UTF-8 are refused, and the mark Windows writes first is let through', () => {
  const mark = Buffer.from([0xef, 0xbb, 0xbf])
  const plain = cli(three(), ARGS)
  assert.deepEqual(cli(three({ 'f.json': Buffer.concat([mark, Buffer.from(lantern('facts.json'))]) }), ARGS), plain)
  for (const file of ['p.json', 'f.json', 'c.json']) {
    for (const bytes of [Buffer.from('{ "caf\u00e9": 1 }', 'latin1'), Buffer.from('\ufeff{}', 'utf16le')]) {
      const got = cli(three({ [file]: bytes }), ARGS)
      assert.deepEqual([got.code, got.out], [2, ''])
      assert.match(got.err, new RegExp(`${file.replace('.', '\\.')} is not UTF-8`))
    }
  }
})

test('a program with a key twice or a control character in a name is refused here, and check still takes it', () => {
  const twice = lantern('program.json').replace('"atOnce": 2', '"atOnce": 1, "atOnce": 2')
  const forged = lantern('program.json').replace('ruled:evidence-format', 'ruled:x\\u001b[2K')
  for (const [text, said] of [[twice, /atOnce: the key "atOnce" is there twice/], [forged, /steps\[1\]\.needs\[1\]: it holds a control character/]] as const) {
    const dir = three({ 'p.json': text })
    const got = cli(dir, ARGS)
    assert.deepEqual([got.code, got.out], [2, ''])
    assert.match(got.err, said)
    assert.equal(run(['check', 'p.json'], { cwd: dir, now: () => 0, out: () => {}, err: () => {}, env: {} as Env }), 0)
  }
  const broken = cli(three({ 'f.json': '{"version":1,"a\\nb":1}' }), ARGS)
  assert.doesNotMatch(broken.err, /a\nb/, 'a refusal keeps to its lines as well')
})

test('a file that cannot be read, a missing or repeated option and one of another command are refused', () => {
  const dir = three()
  const wrong = [['p.json'], ['p.json', '--facts', 'f.json'], ['--facts', 'f.json', '--change', 'c.json'], [...ARGS, 'q.json'], [...ARGS, '--change', 'c.json'], [...ARGS, '--db', 'x.db'], ['nope.json', '--facts', 'nope.json', '--change', 'c.json']]
  for (const args of wrong) {
    const got = cli(dir, args)
    assert.deepEqual([got.code, got.out], [2, ''], args.join(' '))
    assert.notEqual(got.err, '')
  }
  assert.equal(cli(dir, ['--help']).code, 0)
})

test('the example in the README prints what the README says', () => {
  const readme = fs.readFileSync(path.join(import.meta.dirname, '..', 'README.md'), 'utf8').replace(/\r\n/g, '\n')
  const part = readme.slice(readme.indexOf('## What if'), readme.indexOf('### The facts file'))
  const [p, f, alone, both] = [...part.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1] as string)
  const said = [...part.matchAll(/```\n([A-Z][\s\S]*?)```/g)].map((m) => m[1] as string)
  assert.equal(said.length, 2)
  for (const [i, c] of [alone, both].entries()) assert.ok(cli(folder({ 'p.json': p ?? '', 'f.json': f ?? '', 'c.json': c ?? '' }), ARGS).out.includes(said[i] ?? 'a block that is not there'))
})

test('as a process that may not write, start a process or read anything else, it says the same', () => {
  const root = path.resolve(import.meta.dirname, '..', '..')
  const dir = three()
  // Any look at the machine's data folder, where the records are, would be a read that is not allowed.
  const env = { ...process.env, NODE_OPTIONS: '', CENTIMANUS_DATA: tmp('whatif-data') }
  const node = (args: string[]): ReturnType<typeof spawnSync> => spawnSync(process.execPath, ['--permission', `--allow-fs-read=${path.join(root, 'conductor')}`, `--allow-fs-read=${path.join(root, 'records')}`, `--allow-fs-read=${path.join(root, 'package.json')}`, `--allow-fs-read=${dir}`, '--disable-warning=ExperimentalWarning', path.join(root, 'conductor', 'src', 'main.ts'), ...args], { cwd: dir, encoding: 'utf8', env, timeout: 30_000, windowsHide: true })
  const got = node(['whatif', ...ARGS])
  assert.equal(got.stderr, '')
  assert.equal(got.stdout, cli(dir, ARGS).out)
  assert.equal(got.status, 0)
  assert.notEqual(node(['status', 'lantern']).status, 0, 'the same process cannot read the records')
})

test('what whatif is made of opens no file, no records and no process', () => {
  const src = path.resolve(import.meta.dirname, '..', 'src')
  for (const file of ['given.ts', 'whatif.ts', 'whatif-text.ts']) {
    const text = fs.readFileSync(path.join(src, file), 'utf8').replace(/^\s*\/\/.*$/gm, '')
    for (const [, from] of text.matchAll(/from '([^']+)'/g)) assert.match(from as string, /^\.\/[a-z-]+\.ts$/, file)
    assert.doesNotMatch(text, /\bDate\b|Math\.random|process\.|fetch\(|import\(/, file)
  }
})
