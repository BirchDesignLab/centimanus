// `conduct add`: a brief file becomes a session step of a program in the records. Run in this
// process with a temp records file and a stand-in `gh`; nothing touches the machine's own records.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { open } from '../../records/src/db.ts'
import { add as addEntry, drop, get, put } from '../../records/src/records.ts'
import type { Row } from '../../records/src/records.ts'
import { tmp } from '../../records/test/helpers.ts'
import type { Runner } from '../src/facts.ts'
import { run } from '../src/main.ts'
import type { Io } from '../src/main.ts'
import { ENGINE_OPTIONS } from '../src/program.ts'

type Seen = { code: number; out: string; err: string }

const slash = (p: string): string => p.replace(/\\/g, '/')

// A repository folder named mardiGras, so the program's project is mardiGras.
function world() {
  const root = tmp('conductor-add')
  const repo = path.join(root, 'mardiGras')
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true })
  const records = path.join(root, 'records.db')
  const data = path.join(root, 'data')
  fs.mkdirSync(data, { recursive: true })
  const exist = new Set<string>()
  const asked: string[][] = []
  const gh: Runner = (args) => {
    asked.push(args)
    return { ok: true, out: '[]' }
  }
  // Run at the first write's clock, which is after the program was read: a second writer.
  const hooks: { beforeWrite?: (n: number) => void } = {}
  const cli = (args: string[]): Seen => {
    let out = ''
    let err = ''
    let t = 1_700_000_000_000
    let n = 0
    const io: Io = {
      cwd: root,
      now: () => {
        hooks.beforeWrite?.(++n)
        return (t += 1000)
      },
      out: (s) => (out += s),
      err: (s) => (err += s),
      env: { records, data, gh, alive: () => true, exists: (f) => exist.has(f) },
    }
    const code = run(args, io)
    return { code, out, err }
  }
  const brief = (name: string, text: string | Buffer = '# Do the thing\n\nAll of it.\n'): string => {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
    return file
  }
  const inDb = <T>(f: (db: ReturnType<typeof open>) => T): T => {
    const db = open(records)
    try {
      return f(db)
    } finally {
      db.close()
    }
  }
  const heads = (kind: string, name: string, project = 'mardiGras'): Row[] =>
    inDb((db) => {
      const got = get(db, { project, kind, name })
      return got?.form === 'versioned' ? got.heads : []
    })
  const program = (name = 'build', project = 'mardiGras'): Record<string, unknown> & { steps: Record<string, unknown>[] } => JSON.parse(heads('program', name, project)[0]?.body ?? 'null')
  // `add build <file> --id A --branch b-a --new --repo <repo>` and whatever more.
  const first = (file: string, ...more: string[]): Seen => cli(['add', 'build', file, '--id', 'A', '--branch', 'b-a', '--new', '--repo', repo, ...more])
  return { root, repo, records, exist, asked, hooks, cli, brief, inDb, heads, program, first }
}

test('add --new: makes the program with one session step, keeps the brief, prints step, version, command, worktree and status; asks gh nothing', () => {
  const w = world()
  const file = w.brief('a.md')
  const s = w.first(file, '--cap', '3', '--on', 'codex', '--what', 'the first thing')
  assert.equal(s.code, 0, s.err)
  assert.deepEqual(w.program(), {
    version: 1,
    name: 'build',
    repo: slash(w.repo),
    base: 'main',
    steps: [{ id: 'A', kind: 'session', what: 'the first thing', branch: 'b-a', brief: slash(file), on: 'codex', cap: 3 }],
  })
  const folder = `${slash(w.repo)}-b-a`
  assert.match(s.out, /"id": "A"/)
  assert.match(s.out, /program build: version \d+ \(project mardiGras\)/)
  assert.ok(s.out.includes(`npm run engine -- brief ${slash(file)} --on codex --repo ${folder} --cap 3\n`), s.out)
  assert.ok(s.out.includes(`first: make the worktree ${folder} on branch b-a`), s.out)
  assert.ok(s.out.includes('npm run conduct -- status build'), s.out)
  assert.ok(!s.out.includes('gap'), s.out)
  assert.deepEqual(w.asked, [], 'gh is asked nothing')
})

test('add: a worktree that is there is not asked for; a command with no --on or --cap says it has a gap', () => {
  const w = world()
  w.exist.add(`${slash(w.repo)}-b-a`)
  const s = w.first(w.brief('a.md'))
  assert.equal(s.code, 0, s.err)
  assert.ok(!s.out.includes('make the worktree'), s.out)
  assert.match(s.out, /gap to fill in: --on, --cap/)
})

test('add --new: --base and --at-once are kept, --repo is made a full path, and they are refused without --new', () => {
  const w = world()
  const file = w.brief('a.md')
  const s = w.cli(['add', 'build', file, '--id', 'A', '--branch', 'b-a', '--new', '--repo', 'mardiGras', '--base', 'trunk', '--at-once', '2'])
  assert.equal(s.code, 0, s.err)
  assert.equal(w.program().base, 'trunk')
  assert.equal(w.program().atOnce, 2)
  assert.equal(w.program().repo, slash(w.repo))
  for (const extra of [['--repo', w.repo], ['--base', 'main'], ['--at-once', '2']]) {
    const bad = w.cli(['add', 'build', file, '--id', 'B', '--branch', 'b-b', ...extra])
    assert.equal(bad.code, 2)
    assert.ok(bad.err.includes(`${extra[0]} goes with --new`), bad.err)
  }
})

test('add --new: needs --repo, and a repo that is a folder', () => {
  const w = world()
  const file = w.brief('a.md')
  for (const repo of [[], ['--repo', path.join(w.root, 'nope')], ['--repo', file]]) {
    const s = w.cli(['add', 'build', file, '--id', 'A', '--branch', 'b-a', '--new', ...repo])
    assert.equal(s.code, 2)
    assert.match(s.err, /--repo/)
  }
  assert.equal(fs.existsSync(w.records), false, 'nothing written')
})

test('add --new is refused when the program is kept; without --new a missing program is refused and --new is named', () => {
  const w = world()
  const file = w.brief('a.md')
  const none = w.cli(['add', 'build', file, '--id', 'A', '--branch', 'b-a'])
  assert.equal(none.code, 2)
  assert.match(none.err, /no program build.*--new/s)
  assert.equal(fs.existsSync(w.records), false)
  assert.equal(w.first(file).code, 0)
  const again = w.first(file)
  assert.equal(again.code, 2)
  assert.match(again.err, /program build is kept in mardiGras already/)
  const other = w.cli(['add', 'other', file, '--id', 'A', '--branch', 'b-a'])
  assert.match(other.err, /no program other.*--new/s)
})

test('add --new: a program that was dropped is made again, over the drop', () => {
  const w = world()
  const file = w.brief('a.md')
  assert.equal(w.first(file).code, 0)
  w.inDb((db) => drop(db, { project: 'mardiGras', kind: 'program', name: 'build', over: [w.heads('program', 'build')[0]?.id as number], now: 1 }))
  const s = w.first(file)
  assert.equal(s.code, 0, s.err)
  assert.equal(w.heads('program', 'build').length, 1)
})

test('add: a second step goes at the end, over the version that was read; check and status read the program, the first ready and the second waiting', () => {
  const w = world()
  assert.equal(w.first(w.brief('a.md'), '--cap', '2', '--on', 'claude').code, 0)
  const was = w.heads('program', 'build')[0]?.id as number
  const s = w.cli(['add', 'build', w.brief('b.md'), '--id', 'B', '--branch', 'b-b', '--needs', 'merged:A,done:A,ruled:layout'])
  assert.equal(s.code, 0, s.err)
  assert.deepEqual(w.program().steps.map((x) => x.id), ['A', 'B'])
  assert.deepEqual(w.program().steps[1]?.needs, ['merged:A', 'done:A', 'ruled:layout'])
  assert.deepEqual(w.inDb((db) => db.prepare('select over_id from overs where record_id = ?').all(w.heads('program', 'build')[0]?.id as number).map((r) => Number(r.over_id))), [was])

  const copy = w.brief('build.json', w.heads('program', 'build')[0]?.body ?? '')
  const c = w.cli(['check', copy])
  assert.equal(c.code, 0, c.err)
  assert.match(c.out, /longest chain \(2\): A -> B/)
  const st = w.cli(['status', 'build'])
  assert.equal(st.code, 0, st.err)
  assert.match(st.out, /\n {2}A\s+ready/)
  assert.match(st.out, /\n {2}B\s+waits/)
})

test('add: keys of the kept program that add does not touch stay as they were', () => {
  const w = world()
  const file = w.brief('p.json', JSON.stringify({ version: 1, name: 'build', repo: slash(w.repo), base: 'main', plan: 'plan.md', atOnce: 3, steps: [{ id: 'Y', kind: 'you', what: 'look' }] }))
  assert.equal(w.cli(['put', file]).code, 0)
  assert.equal(w.cli(['add', 'build', w.brief('a.md'), '--id', 'A', '--branch', 'b-a', '--needs', 'done:Y']).code, 0)
  assert.equal(w.program().plan, 'plan.md')
  assert.equal(w.program().atOnce, 3)
  assert.deepEqual(w.program().steps[0], { id: 'Y', kind: 'you', what: 'look' })
})

test('add: every problem is printed at once, and then nothing is written', () => {
  const w = world()
  assert.equal(w.first(w.brief('a.md')).code, 0)
  const was = w.heads('program', 'build')[0]?.id
  const s = w.cli(['add', 'build', path.join(w.root, 'nope.md'), '--id', 'A', '--branch', 'b-a', '--needs', 'merged:Z,soon:A', '--on', 'gemini', '--cap', 'lots', '--builds', 'codex', '--commit=x'])
  assert.equal(s.code, 2)
  for (const want of [/cannot read .*nope\.md/, /id "A" is used by more than one step/, /on one branch, "b-a"/, /no step "Z"/, /"soon:A" is not/, /on must be/, /cap must be a positive whole number/, /--builds is not taken by a session step/, /--commit is not taken by a session step/]) assert.match(s.err, want)
  assert.equal(w.heads('program', 'build')[0]?.id, was)
  assert.deepEqual(w.heads('brief', 'build/nope'), [])
  assert.equal(w.heads('brief', 'build/A').length, 1)
})

test('add, check and put refuse a step that would share a folder with another, naming both', () => {
  const w = world()
  assert.equal(w.first(w.brief('a.md')).code, 0)
  const s = w.cli(['add', 'build', w.brief('b.md'), '--id', 'B', '--branch', 'B/a'])
  assert.equal(s.code, 2)
  assert.match(s.err, /steps A, B would be worked in one folder/)
  assert.equal(w.program().steps.length, 1)
  const two = w.brief('two.json', JSON.stringify({ ...w.program(), steps: [...w.program().steps, { id: 'B', kind: 'session', branch: 'B/a' }] }))
  for (const command of ['check', 'put']) assert.match(w.cli([command, two]).err, /steps A, B would be worked in one folder/, command)
})

test('add: a step with no --id or --branch is refused by the program check', () => {
  const w = world()
  const s = w.cli(['add', 'build', w.brief('a.md'), '--new', '--repo', w.repo])
  assert.equal(s.code, 2)
  assert.match(s.err, /a step has no id/)
  assert.match(s.err, /has no branch/)
})

test('add: a brief that is missing, a folder, empty, blank, not UTF-8 or holds a NUL is refused and nothing is written', () => {
  const w = world()
  const bad: [string, RegExp][] = [
    [path.join(w.root, 'nope.md'), /cannot read/],
    [w.repo, /cannot read/],
    [w.brief('empty.md', ''), /is empty/],
    [w.brief('blank.md', '  \r\n\t\n'), /is empty/],
    [w.brief('bin.md', Buffer.from([0x41, 0xff, 0xfe, 0x41])), /is not UTF-8/],
    [w.brief('nul.md', 'a\u0000b'), /holds a NUL/],
  ]
  for (const [file, why] of bad) {
    const s = w.first(file)
    assert.equal(s.code, 2, file)
    assert.match(s.err, why)
  }
  assert.equal(fs.existsSync(w.records), false)
})

test('add: the brief record holds the bytes of the file, a mark at the front and CR LF included, and stays when the file is gone', () => {
  const w = world()
  const bytes = Buffer.from('\ufeff# Café\r\n\r\nIts words: \u{1f600}\r\n', 'utf8')
  const file = w.brief('a.md', bytes)
  const s = w.first(file)
  assert.equal(s.code, 0, s.err)
  fs.rmSync(file)
  const kept = w.heads('brief', 'build/A')[0]
  assert.deepEqual(Buffer.from(kept?.body ?? '', 'utf8'), bytes)
})

test('add: a relative path, one with spaces and one with backslashes are kept as the full path with forward slashes', () => {
  const w = world()
  w.brief('my briefs/the first.md')
  const s = w.first(path.join('my briefs', 'the first.md'))
  assert.equal(s.code, 0, s.err)
  const full = `${slash(w.root)}/my briefs/the first.md`
  assert.equal(w.program().steps[0]?.brief, full)
  assert.ok(s.out.includes(`brief "${full}" --on`), s.out)
})

test('add: a Windows path with backslashes', { skip: process.platform !== 'win32' }, () => {
  const w = world()
  const file = w.brief('sub/a.md').replace(/\//g, '\\')
  assert.ok(file.includes('\\'))
  assert.equal(w.first(file).code, 0)
  assert.equal(w.program().steps[0]?.brief, `${slash(w.root)}/sub/a.md`)
})

test('add: a name or a branch that would break the printed command is refused', () => {
  const w = world()
  const file = w.brief('a.md')
  const tries: [string[], RegExp][] = [
    ...['a&b', 'a;b', 'a|b', 'a$b', 'a`b', '-a', 'a..b', 'a/', 'a b', 'a(1)', 'x.lock'].map((b): [string[], RegExp] => [['--branch', b], /branch/]),
    [['--branch', 'ok', '--name', 'say "hi"'], /--name/],
    [['--branch', 'ok', '--name', "it's $HOME"], /--name/],
    [['--branch', 'ok', '--model', 'a"b'], /--model/],
    [['--branch', 'ok', '--effort', 'a\nb'], /--effort/],
    [['--branch', 'ok', '--needs', 'ruled:a"b'], /ruled:/],
  ]
  for (const [args, why] of tries) {
    const s = w.cli(['add', 'build', file, '--id', 'A', '--new', '--repo', w.repo, ...args.map((a) => (a.startsWith('-a') ? `--branch=${a}` : a)).filter((a, i, all) => !(a === '--branch' && all[i + 1]?.startsWith('--branch=')))])
    assert.equal(s.code, 2, args.join(' '))
    assert.match(s.err, why, args.join(' '))
  }
  for (const name of ['my build', 'a/b', 'a;b']) {
    const s = w.cli(['add', name, file, '--id', 'A', '--branch', 'ok', '--new', '--repo', w.repo])
    assert.equal(s.code, 2, name)
    assert.match(s.err, /program name/)
  }
  const amp = w.brief("it's $x.md")
  assert.match(w.first(amp).err, /brief path/)
  assert.equal(w.cli(['add', 'build', file, '--id', 'A', '--branch', 'ok', '--new', '--repo', w.repo, '--base', 'a;b']).code, 2)
  assert.equal(fs.existsSync(w.records), false)
})

test('add: what the quoting rule can write is taken, and printed by that rule', () => {
  const w = world()
  const s = w.first(w.brief('a&b.md'), '--on', 'claude', '--cap', '1', '--name', 'cost $HOME', '--model', 'a;b', '--effort', '@x', '--needs', 'ruled:a&b')
  assert.equal(s.code, 0, s.err)
  assert.ok(s.out.includes(`brief "${slash(w.root)}/a&b.md" --on claude`), s.out)
  assert.ok(s.out.includes(`--model "a;b" --effort "@x" --name 'cost $HOME'\n`), s.out)
})

test('add: a plain name with a space is quoted and taken', () => {
  const w = world()
  const s = w.first(w.brief('a.md'), '--name', 'the first one')
  assert.equal(s.code, 0, s.err)
  assert.ok(s.out.includes('--name "the first one"'), s.out)
})

test('add: every engine option a session step takes is taken by the flag it prints as; one it does not take is refused by name', () => {
  const w = world()
  const args: string[] = []
  const want: Record<string, unknown> = {}
  for (const o of ENGINE_OPTIONS.filter((x) => x.kinds.includes('session'))) {
    const v = o.shape === 'flag' ? true : o.shape === 'minutes' ? 90 : o.shape === 'text' ? `v-${o.key}` : (o.shape[0] as string)
    want[o.key] = v
    args.push(o.flag, ...(v === true ? [] : [String(v)]))
  }
  const s = w.first(w.brief('a.md'), ...args)
  assert.equal(s.code, 0, s.err)
  for (const [k, v] of Object.entries(want)) assert.equal(w.program().steps[0]?.[k], v, k)
  for (const o of ENGINE_OPTIONS.filter((x) => !x.kinds.includes('session'))) {
    const bad = w.cli(['add', 'build', w.brief('a.md'), '--id', 'B', '--branch', 'b', o.flag, 'x'])
    assert.equal(bad.code, 2)
    assert.ok(bad.err.includes(`${o.flag} is not taken by a session step`), bad.err)
  }
  const unknown = w.first(w.brief('a.md'), '--frobnicate')
  assert.equal(unknown.code, 2)
  assert.match(unknown.err, /--frobnicate/)
})

test('add: an option given twice, a wrong number of words and --help', () => {
  const w = world()
  const file = w.brief('a.md')
  assert.match(w.first(file, '--cap', '1', '--cap', '2').err, /--cap is given twice/)
  const short = w.cli(['add', 'build'])
  assert.equal(short.code, 2)
  assert.match(short.err, /usage: conduct add/)
  const help = w.cli(['add', '--help'])
  assert.equal(help.code, 0)
  assert.match(help.out, /usage: conduct add/)
  assert.equal(fs.existsSync(w.records), false)
})

test('add --show: says all of it and writes nothing', () => {
  const w = world()
  const file = w.brief('a.md')
  const s = w.first(file, '--show')
  assert.equal(s.code, 0, s.err)
  assert.match(s.out, /nothing was written/)
  assert.match(s.out, /"id": "A"/)
  assert.match(s.out, /npm run engine -- brief /)
  assert.equal(fs.existsSync(w.records), false)
  assert.equal(w.first(file).code, 0)
  const was = w.heads('program', 'build')[0]?.id
  assert.equal(w.cli(['add', 'build', file, '--id', 'B', '--branch', 'b-b', '--show']).code, 0)
  assert.equal(w.heads('program', 'build')[0]?.id, was)
  assert.deepEqual(w.heads('brief', 'build/B'), [])
  assert.equal(w.cli(['add', 'build', file, '--id', 'A', '--branch', 'b-b', '--show']).code, 2, 'a refusal is a refusal with --show')
})

test('add: two writers on one version both land, the program is split, exit 3', () => {
  const w = world()
  assert.equal(w.first(w.brief('a.md')).code, 0)
  const was = w.heads('program', 'build')[0] as Row
  w.hooks.beforeWrite = (n) => {
    if (n === 1) w.inDb((db) => put(db, { project: 'mardiGras', kind: 'program', name: 'build', body: was.body.replace('"main"', '"other"'), over: [was.id], now: 1 }))
  }
  const s = w.cli(['add', 'build', w.brief('b.md'), '--id', 'B', '--branch', 'b-b'])
  assert.equal(s.code, 3, s.err)
  assert.match(s.err, /now split/)
  assert.equal(w.heads('program', 'build').length, 2)
  assert.match(s.out, /npm run engine -- brief /)
})

test('add: a program that is split is refused before anything is written, with how to settle it', () => {
  const w = world()
  assert.equal(w.first(w.brief('a.md')).code, 0)
  const was = w.heads('program', 'build')[0] as Row
  w.inDb((db) => {
    for (const base of ['x', 'y']) put(db, { project: 'mardiGras', kind: 'program', name: 'build', body: was.body.replace('"main"', `"${base}"`), over: [was.id], now: 1 })
  })
  const ids = w.heads('program', 'build').map((h) => h.id)
  for (const more of [[], ['--show'], ['--new', '--repo', w.repo]]) {
    const s = w.cli(['add', 'build', w.brief('b.md'), '--id', 'B', '--branch', 'b-b', ...more])
    assert.equal(s.code, 2)
    assert.match(s.err, /split/)
    for (const id of ids) assert.ok(s.err.includes(`npm run records -- get program build --project mardiGras --id ${id}`), s.err)
    assert.ok(s.err.includes(`npm run records -- put program build --project mardiGras --over ${[...ids].sort((a, b) => a - b).join(',')} --file <file>`), s.err)
  }
  assert.deepEqual(w.heads('brief', 'build/B'), [])
})

test('add: when the program write is refused, it says that the brief was kept and the program was not changed', () => {
  const w = world()
  w.hooks.beforeWrite = (n) => {
    // Another hand makes the program after add saw that there was none.
    if (n === 1) w.inDb((db) => put(db, { project: 'mardiGras', kind: 'program', name: 'build', body: '{}', now: 1 }))
  }
  const s = w.first(w.brief('a.md'))
  assert.equal(s.code, 2)
  assert.match(s.err, /brief was kept.*program was not changed/s)
  assert.equal(w.heads('brief', 'build/A').length, 1)
  assert.equal(w.heads('program', 'build')[0]?.body, '{}')
})

test('add: a brief record that will not take a put leaves the program unwritten', () => {
  const w = world()
  assert.equal(w.first(w.brief('a.md')).code, 0)
  const was = w.heads('program', 'build')[0]?.id
  w.inDb((db) => addEntry(db, { project: 'mardiGras', kind: 'brief', name: 'build/B', body: 'a list', now: 1 }))
  const s = w.cli(['add', 'build', w.brief('b.md'), '--id', 'B', '--branch', 'b-b'])
  assert.equal(s.code, 2)
  assert.match(s.err, /is a list/)
  assert.equal(w.heads('program', 'build')[0]?.id, was)
})

test('add: the brief record is written over the one that was there, with --who', () => {
  const w = world()
  w.inDb((db) => put(db, { project: 'mardiGras', kind: 'brief', name: 'build/A', body: 'an older try', now: 1 }))
  const s = w.first(w.brief('a.md', 'new words\n'), '--who', 'dev')
  assert.equal(s.code, 0, s.err)
  const kept = w.heads('brief', 'build/A')
  assert.equal(kept.length, 1)
  assert.equal(kept[0]?.body, 'new words\n')
  assert.equal(kept[0]?.meta.who, 'dev')
  assert.equal(w.heads('program', 'build')[0]?.meta.who, 'dev')
})

test('add --project: keeps the program and the brief there, and status is told which', () => {
  const w = world()
  const file = w.brief('a.md')
  assert.equal(w.first(file).code, 0)
  const s = w.first(file, '--project', 'lab')
  assert.equal(s.code, 0, s.err)
  assert.equal(w.heads('brief', 'build/A', 'lab').length, 1)
  assert.ok(s.out.includes('npm run conduct -- status build --project lab'), s.out)
  const two = w.cli(['add', 'build', file, '--id', 'B', '--branch', 'b-b'])
  assert.equal(two.code, 2)
  assert.match(two.err, /say which with --project/)
  assert.equal(w.cli(['add', 'build', file, '--id', 'B', '--branch', 'b-b', '--project', 'lab']).code, 0)
})

test('add --db: reads and writes that file', () => {
  const w = world()
  const s = w.first(w.brief('a.md'), '--db', 'else.db')
  assert.equal(s.code, 0, s.err)
  assert.equal(fs.existsSync(w.records), false)
  assert.equal(fs.existsSync(path.join(w.root, 'else.db')), true)
})
