// The command line: how arguments are read, what each outcome exits with, and that `get` gives the
// body and nothing else on stdout. Most cases call `run` in this process; one spawns the real thing.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { run, parseArgs, parseIds } from '../src/main.ts'
import type { Io } from '../src/main.ts'
import { clock, mk, tmp } from './helpers.ts'

const MAIN = path.join(import.meta.dirname, '..', 'src', 'main.ts')

type Seen = { code: number; out: string; err: string }

// A command line run in this process, in `cwd`, with `stdin` as what is piped in (null: nothing).
function cli(db: string, cwd: string, args: string[], stdin: string | null = null, now = clock()): Seen {
  let out = ''
  let err = ''
  const io: Io = { cwd, now, stdin: () => stdin, out: (t) => (out += t), err: (t) => (err += t) }
  const code = run([...args, '--db', db], io)
  return { code, out, err }
}

function setup() {
  const dir = tmp('main')
  return { db: path.join(dir, 'records.db'), cwd: mk(dir, 'work'), dir }
}

test('arguments split into a command, words and flags; a value flag takes the next word or =; -- ends the flags', () => {
  const r = parseArgs(['put', 'plan', 'a/b', '--over', '3,4', '--text=hello world', '--json', '--', '--not-a-flag'])
  assert.deepEqual(r.ok && { command: r.parsed.command, pos: r.parsed.pos, value: r.parsed.value, flag: [...r.parsed.flag] }, { command: 'put', pos: ['plan', 'a/b', '--not-a-flag'], value: { over: '3,4', text: 'hello world' }, flag: ['json'] })
  assert.deepEqual(parseArgs(['--help']).ok && [...(parseArgs(['--help']) as { parsed: { flag: Set<string> } }).parsed.flag], ['help'])
  assert.deepEqual(parseArgs([]), { ok: true, parsed: { command: null, pos: [], value: {}, flag: new Set() } })
  assert.deepEqual(parseArgs(['get', '--nope']), { ok: false, error: 'unknown option --nope' })
  assert.deepEqual(parseArgs(['get', '--over']), { ok: false, error: '--over needs a value' })
  assert.deepEqual(parseArgs(['list', '--all=1']), { ok: false, error: '--all takes no value' })
  assert.deepEqual(parseIds('4'), [4])
  assert.deepEqual(parseIds('4, 5'), [4, 5])
  for (const bad of ['', '0', '-1', '1.5', 'a', '1,,2', '1,x']) assert.equal(parseIds(bad), null, bad)
})

test('no command and a wrong option are usage errors; --help is not', () => {
  const s = setup()
  const none = cli(s.db, s.cwd, [])
  assert.equal(none.code, 2)
  assert.match(none.err, /put <kind> <name>/)
  const help = cli(s.db, s.cwd, ['--help'])
  assert.deepEqual([help.code, help.err], [0, ''])
  assert.match(help.out, /Nothing is ever updated or deleted/)
  assert.equal(cli(s.db, s.cwd, ['frobnicate']).code, 2)
  assert.equal(cli(s.db, s.cwd, ['put', 'plan']).code, 2, 'a name is missing')
  assert.equal(cli(s.db, s.cwd, ['put', 'plan', 'a', '--bogus']).code, 2)
  assert.equal(fs.existsSync(s.db), false, 'a wrong command line makes no file')
})

test('with no project to be found, a write is refused with exit 2 and says to pass --project', () => {
  const s = setup()
  const r = cli(s.db, s.cwd, ['put', 'plan', 'a', '--text', 'x'])
  assert.equal(r.code, 2)
  assert.match(r.err, /Pass --project <name>/)
  assert.equal(cli(s.db, s.cwd, ['put', 'plan', 'a', '--text', 'x', '--project', 'lab']).code, 0)
})

test('the project comes from the repository the folder is in, and --project overrides it', () => {
  const s = setup()
  const repo = mk(s.dir, 'lab')
  mk(repo, '.git')
  const inside = mk(repo, 'sub')
  assert.equal(cli(s.db, inside, ['put', 'plan', 'a', '--text', '1']).code, 0)
  assert.equal(cli(s.db, s.cwd, ['put', 'plan', 'a', '--text', '2', '--project', 'lab', '--over', '1']).code, 0, 'the same project, named')
  assert.match(cli(s.db, inside, ['projects']).out, /^lab {2}2 records .* \S+lab\n$/)
  assert.equal(JSON.parse(cli(s.db, inside, ['history', 'plan', 'a', '--json']).out).length, 2)
  assert.equal(cli(s.db, inside, ['list', '--project', 'other']).out, '')
})

test('a put on a name that exists is refused with exit 2, and the message gives the exact ids to pass', () => {
  const s = setup()
  cli(s.db, s.cwd, ['put', 'plan', 'a', '--text', '1', '--project', 'lab'])
  const r = cli(s.db, s.cwd, ['put', 'plan', 'a', '--text', '2', '--project', 'lab'])
  assert.equal(r.code, 2)
  assert.match(r.err, /--over 1\b/)
  assert.equal(r.out, '')
  cli(s.db, s.cwd, ['put', 'plan', 'a', '--text', 'ann', '--over', '1', '--project', 'lab'])
  const split = cli(s.db, s.cwd, ['put', 'plan', 'a', '--text', 'bo', '--over', '1', '--project', 'lab'])
  assert.equal(split.code, 3)
  const again = cli(s.db, s.cwd, ['put', 'plan', 'a', '--text', 'cy', '--project', 'lab'])
  assert.equal(again.code, 2)
  assert.match(again.err, /--over 2,3\b/)
})

test('a put over the head is done (0), an unchanged one is done too, two over one version exit 3 and name the heads', () => {
  const s = setup()
  const p = (text: string, over?: string) => cli(s.db, s.cwd, ['put', 'plan', 'a', '--text', text, '--project', 'lab', ...(over ? ['--over', over] : [])])
  assert.deepEqual([p('1').code, p('1', '1').code], [0, 0])
  assert.match(p('1', '1').out, /id 1 \(unchanged, nothing written\)/)
  assert.deepEqual([p('ann', '1').code, p('bo', '1').code], [0, 3])
  const split = p('cy', '1')
  assert.equal(split.code, 3)
  assert.match(split.err, /split.*Current versions: 2, 3, 4/)
  assert.match(split.out, /id 4/, 'it landed')
  assert.equal(p('settled', '2,3,4').code, 0)
  assert.equal(p('x', 'one').code, 2)
  assert.equal(p('x', '99').code, 2)
})

test('the body comes from --text, --file or standard input, and not from two at once', () => {
  const s = setup()
  const file = path.join(s.cwd, 'in.md')
  fs.writeFileSync(file, 'from a file\n')
  const w = (extra: string[], stdin: string | null = null, name = 'a') => cli(s.db, s.cwd, ['put', 'plan', name, '--project', 'lab', ...extra], stdin)
  assert.equal(w(['--file', 'in.md'], null, 'f').code, 0, 'a path is read from the folder the command is in')
  assert.equal(w([], 'piped\n', 'p').code, 0)
  assert.equal(w([], null, 'n').code, 2, 'no body at all')
  assert.equal(w(['--file', 'in.md', '--text', 'x'], null, 'b').code, 2)
  assert.equal(w(['--file', 'missing.md'], null, 'm').code, 2)
  assert.equal(cli(s.db, s.cwd, ['get', 'plan', 'f', '--project', 'lab']).out, 'from a file\n')
  assert.equal(cli(s.db, s.cwd, ['get', 'plan', 'p', '--project', 'lab']).out, 'piped\n')
  assert.equal(JSON.parse(cli(s.db, s.cwd, ['list', '--project', 'lab', '--json']).out).length, 2)
})

test('who, the folder, the worktree and the branch are kept on a write', () => {
  const s = setup()
  const repo = mk(s.dir, 'lab')
  mk(repo, '.git')
  fs.writeFileSync(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/topic\n')
  cli(s.db, repo, ['put', 'plan', 'a', '--text', 'x', '--who', 'lane 3'])
  const [row] = JSON.parse(cli(s.db, repo, ['history', 'plan', 'a', '--json']).out)
  assert.deepEqual(row.meta, { who: 'lane 3', cwd: repo, worktree: null, branch: 'topic' })
})

test('add, drop, list, history and search work through the command line', () => {
  const s = setup()
  const c = (...args: string[]) => cli(s.db, s.cwd, [...args, '--project', 'lab'])
  assert.equal(c('add', 'ledger', 'runs', '--text', 'first').code, 0)
  assert.equal(c('add', 'ledger', 'runs', '--text', 'second', '--over', '1').code, 2, 'add takes no over')
  assert.equal(c('put', 'ledger', 'runs', '--text', 'x').code, 2, 'a list takes add')
  c('put', 'plan', 'a', '--text', 'needle in a haystack')
  assert.equal(c('drop', 'plan', 'a').code, 2, 'a drop needs over')
  assert.match(c('search', 'needle').out, /^2 {2}plan {2}a {2}.*\[needle\]/)
  assert.equal(c('drop', 'plan', 'a', '--over', '2').code, 0)
  assert.equal(c('list').out.includes('plan  a'), false)
  assert.match(c('list', '--all').out, /plan {2}a {2}2 versions .* head 3 {2}dropped/)
  assert.match(c('list', 'ledger').out, /^ledger {2}runs {2}1 entry /)
  assert.match(c('history', 'plan', 'a').out, /id 3 .* drop .* over 2 /)
  assert.equal(c('search', 'needle').out, '', 'a dropped record is not found')
  assert.match(c('search', 'needle', '--all').out, /needle/)
  assert.equal(c('search', '--kind', 'ledger', 'first').code, 0)
  assert.equal(c('search').code, 2)
  assert.equal(c('history', 'plan', 'nothing').code, 2)
})

test('get of a dropped record says so, and gives the id to put over, with exit 2', () => {
  const s = setup()
  const c = (...args: string[]) => cli(s.db, s.cwd, [...args, '--project', 'lab'])
  c('put', 'plan', 'a', '--text', 'x')
  c('drop', 'plan', 'a', '--over', '1')
  const r = c('get', 'plan', 'a')
  assert.deepEqual([r.code, r.out], [2, ''])
  assert.match(r.err, /dropped.*--over 2/)
  assert.equal(c('get', 'plan', 'a', '--id', '1').out, 'x', 'an old version can still be read by its id')
  assert.equal(c('get', 'plan', 'a', '--id', '7').code, 2)
  assert.equal(c('get', 'plan', 'missing').code, 2)
})

test('get of a split record gives the newest head, names the others, and exits 3; a list prints each entry', () => {
  const s = setup()
  const c = (...args: string[]) => cli(s.db, s.cwd, [...args, '--project', 'lab'])
  c('put', 'plan', 'a', '--text', 'one')
  c('put', 'plan', 'a', '--text', 'ann', '--over', '1')
  c('put', 'plan', 'a', '--text', 'bo', '--over', '1')
  const r = c('get', 'plan', 'a')
  assert.deepEqual([r.code, r.out], [3, 'bo'])
  assert.match(r.err, /id 3 .* split: also 2/)
  assert.equal(JSON.parse(c('get', 'plan', 'a', '--json').out).heads.length, 2)
  c('add', 'ledger', 'runs', '--text', 'one')
  c('add', 'ledger', 'runs', '--text', 'two\n')
  const list = c('get', 'ledger', 'runs')
  assert.equal(list.code, 0)
  assert.match(list.out, /^--- id 4 .*\none\n--- id 5 .*\ntwo\n$/)
})

test('import prints counts and what it skipped, and --dry writes nothing', () => {
  const s = setup()
  const folder = mk(s.dir, 'notes')
  fs.writeFileSync(path.join(folder, 'one.md'), 'one')
  fs.writeFileSync(path.join(folder, 'bin.md'), Buffer.from([0, 1, 2]))
  const c = (...args: string[]) => cli(s.db, s.cwd, [...args, '--project', 'lab'])
  assert.equal(c('import', folder).code, 2, 'a kind is needed')
  assert.equal(c('import', path.join(s.dir, 'nowhere'), '--kind', 'note').code, 2)
  const dry = c('import', folder, '--kind', 'note', '--dry')
  assert.match(dry.out, /^1 files: would add 1, would change 0, same 0, skipped 1\nskipped bin: binary/)
  assert.equal(c('list').out, '', 'nothing was written')
  assert.match(c('import', folder, '--kind', 'note').out, /^1 files: add 1, change 0, same 0, skipped 1\n/)
  assert.match(c('import', '../notes', '--kind', 'note', '--ext', 'md').out, /same 1/, 'a folder is read from where the command is, an extension may lack its dot')
})

test('scratch makes a folder and prints it; --list shows it; --sweep --older only prints', () => {
  const s = setup()
  const data = mk(s.dir, 'data')
  const had = process.env.CENTIMANUS_DATA
  process.env.CENTIMANUS_DATA = data
  try {
    let t = Date.parse('2026-12-01T00:00:00Z')
    const made = cli(s.db, s.cwd, ['scratch', '--label', 'trial', '--project', 'lab'], null, () => t)
    assert.equal(made.code, 0)
    const folder = made.out.trim()
    assert.equal(path.dirname(path.dirname(folder)), path.join(data, 'scratch'))
    assert.equal(fs.statSync(folder).isDirectory(), true)
    assert.match(cli(s.db, s.cwd, ['scratch', '--list', '--project', 'lab']).out, /there {2}.*trial\n$/)
    t = Date.parse('2026-12-14T00:00:00Z')
    const swept = cli(s.db, s.cwd, ['scratch', '--sweep', '--older', '7'], null, () => t)
    assert.equal(swept.out, `${folder}\n`)
    assert.match(swept.err, /Nothing was removed/)
    assert.equal(fs.existsSync(folder), true)
    assert.equal(cli(s.db, s.cwd, ['scratch', '--sweep', '--older', '30'], null, () => t).out, '')
    assert.equal(cli(s.db, s.cwd, ['scratch', '--sweep'], null, () => t).code, 2, 'the age is needed')
    assert.equal(cli(s.db, s.cwd, ['scratch']).code, 2, 'no project from here')
  } finally {
    if (had === undefined) delete process.env.CENTIMANUS_DATA
    else process.env.CENTIMANUS_DATA = had
  }
})

test('spawned: get writes only the body to stdout, exactly as stored; the header goes to stderr', () => {
  const s = setup()
  const body = 'line one\r\néè two\n\nno final newline'
  const node = (args: string[], input?: string) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN, ...args, '--db', s.db, '--project', 'lab'], { cwd: s.cwd, input, encoding: 'utf8', windowsHide: true })
  const put = node(['put', 'plan', 'a', '--who', 'ann'], body)
  assert.equal(put.status, 0, put.stderr)
  const got = node(['get', 'plan', 'a'])
  assert.equal(got.status, 0)
  assert.equal(got.stdout, body)
  assert.match(got.stderr, /^id 1 {2}\S+ {2}put {2}by ann\n$/)
  const refused = node(['put', 'plan', 'a', '--text', 'again'])
  assert.equal(refused.status, 2)
  assert.match(refused.stderr, /--over 1/)
  assert.equal(refused.stdout, '')
})
