// `conduct plan`: the table under Steps in an approved plan becomes the program in the records. Run
// in this process with a temp records file and a stand-in `gh`; the plans are made up.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { open } from '../../records/src/db.ts'
import { add, drop, get, put } from '../../records/src/records.ts'
import type { Row } from '../../records/src/records.ts'
import { tmp } from '../../records/test/helpers.ts'
import type { Runner } from '../src/facts.ts'
import { run } from '../src/main.ts'
import type { Io } from '../src/main.ts'

type Seen = { code: number; out: string; err: string }

const slash = (p: string): string => p.replace(/\\/g, '/')

const HEADS = '| Step | Kind | Tasks | Needs | Cap | Branch | What |\n|---|---|---|---|---|---|---|'
const ROWS = ['| a | | 1, 2 | | 22 | lane-a | the store |', '| b | | 3 | a | 12 | lane-b | pruning |', '| go | you | | b | | | look at it |']
const TASKS = '## Task 1: one\n\n## Task 2: two\n\nDepends on task 1.\n\n## Task 3: three\n\n**Needs:** tasks 1 and 2 (the store), and a quiet afternoon.\n'
const planText = (rows: string[] = ROWS, heads = HEADS, tasks = TASKS): string => `# A made-up plan\n\n## Steps\n\n${heads}\n${rows.join('\n')}\n\n${tasks}`

// A repository folder named harbor, so the program's project is harbor, with a plan in it.
function world() {
  const root = tmp('conductor-plan')
  const repo = path.join(root, 'harbor')
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true })
  const records = path.join(root, 'records.db')
  const data = path.join(root, 'data')
  fs.mkdirSync(data, { recursive: true })
  const asked: string[][] = []
  const gh: Runner = (args) => {
    asked.push(args)
    return { ok: true, out: '[]' }
  }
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
      env: { records, data, gh, alive: () => true, exists: () => false },
    }
    const code = run(args, io)
    return { code, out, err }
  }
  const file = (name: string, text: string | Buffer): string => {
    const at = path.join(root, name)
    fs.mkdirSync(path.dirname(at), { recursive: true })
    fs.writeFileSync(at, text)
    return at
  }
  const PLAN = 'harbor/docs/plan.md'
  const write = (text: string = planText()): string => file(PLAN, text)
  const inDb = <T>(f: (db: ReturnType<typeof open>) => T): T => {
    const db = open(records)
    try {
      return f(db)
    } finally {
      db.close()
    }
  }
  const heads = (kind: string, name: string, project = 'harbor'): Row[] =>
    inDb((db) => {
      const got = get(db, { project, kind, name })
      return got?.form === 'versioned' ? got.heads : []
    })
  const program = (name = 'build', project = 'harbor'): Record<string, unknown> & { steps: Record<string, unknown>[] } => JSON.parse(heads('program', name, project)[0]?.body ?? 'null')
  // `plan build harbor/docs/plan.md` and whatever more.
  const plan = (...more: string[]): Seen => cli(['plan', 'build', PLAN, ...more])
  const first = (...more: string[]): Seen => plan('--repo', 'harbor', ...more)
  return { root, repo, records, asked, hooks, cli, file, write, inDb, heads, program, plan, first }
}

test('plan: an approved plan becomes a program; the words are kept, gh is asked nothing, and the two next commands are printed', () => {
  const w = world()
  w.write()
  const s = w.first()
  assert.equal(s.code, 0, s.err)
  assert.deepEqual(w.program(), {
    version: 1,
    name: 'build',
    repo: slash(w.repo),
    base: 'main',
    plan: 'docs/plan.md',
    steps: [
      { id: 'a', kind: 'wave', what: 'the store', tasks: '1,2', branch: 'lane-a', cap: 22 },
      { id: 'b', kind: 'wave', what: 'pruning', tasks: '3', branch: 'lane-b', cap: 12, needs: ['merged:a'] },
      { id: 'go', kind: 'you', what: 'look at it', needs: ['merged:b'] },
    ],
  })
  assert.equal(w.heads('plan', 'build')[0]?.body, planText())
  assert.match(s.out, /new: a \(wave\), b \(wave\), go \(you\)\n/)
  assert.match(s.out, /"tasks": "1,2"/)
  assert.ok(s.out.indexOf('"tasks": "1,2"') < s.out.indexOf('\nwritten\n'), s.out)
  assert.match(s.out, /plan build: version \d+ \(project harbor\)\nprogram build: version \d+ \(project harbor\)\nwritten\n/)
  assert.ok(s.out.endsWith('  npm run conduct -- status build\n  npm run conduct -- dry build\n'), s.out)
  assert.deepEqual(w.asked, [])
  assert.equal(w.cli(['status', 'build']).code, 0)
  assert.equal(w.cli(['dry', 'build']).code, 0)
})

test('plan: every problem at once, each with its line in the plan, and nothing is written', () => {
  const w = world()
  w.write(planText(['| a | | 1, 9 | | lots | lane-a | |', '| a | | 2 | nobody | 1 | lane-a | |', '| c | wave | | | | | |']))
  const s = w.first('--base', 'a;b')
  assert.equal(s.code, 2)
  assert.match(s.err, /^not made, nothing was written:\n/)
  for (const want of [
    /--base "a;b" is not a branch name/,
    /line 7: the plan has no heading for task 9/,
    /line 7: cap must be a positive whole number/,
    /line 8: id "a" is used by more than one step/,
    /line 7: steps a, a are on one branch, "lane-a" \(lines 7, 8\)/,
    /line 8: step a needs merged:nobody, and there is no step "nobody"/,
    /line 9: a wave has no tasks/,
    /line 9: a wave has no cap/,
    /line 9: a wave has no branch/,
  ]) assert.match(s.err, want)
  assert.equal(s.out, '')
  assert.equal(fs.existsSync(w.records), false)
})

test('plan: a plan that is not there, is not UTF-8 or has no Steps section writes nothing', () => {
  const w = world()
  assert.match(w.first().err, /cannot read harbor\/docs\/plan\.md/)
  w.file('harbor/docs/plan.md', Buffer.from([0x41, 0xff, 0x41]))
  assert.match(w.first().err, /is not UTF-8/)
  w.write('# A plan\n\n## Task 1: x\n')
  const none = w.first()
  assert.equal(none.code, 2)
  assert.match(none.err, /no Steps section.*--draft/s)
  w.write(planText([]))
  assert.match(w.first().err, /line 5: the table under Steps has no row/)
  assert.equal(fs.existsSync(w.records), false)
})

test('plan: a task that no step names is said, and is no problem', () => {
  const w = world()
  w.write(planText(['| a | | 1 | | 2 | lane-a | |']))
  const s = w.first()
  assert.equal(s.code, 0, s.err)
  assert.match(s.out, /note: no step names task 2, 3\n/)
})

test('plan: what goes into a printed command is held to the checks add has, at the row\'s line', () => {
  const w = world()
  w.file('harbor/it\'s $x.md', 'words\n')
  w.write(planText(['| a | | 1 | ruled:a"b | 1 | a;b | |', '| s | session | | | | ok | |'], HEADS))
  const s = w.first()
  assert.equal(s.code, 2)
  assert.match(s.err, /line 7: the branch "a;b" is not a branch name/)
  assert.match(s.err, /line 7: the need "ruled:a\\"b" would break the printed command/)

  w.write(planText(['| s | session | ok | it\'s $x.md | say "hi" |'], '| step | kind | branch | brief | name |\n|---|---|---|---|---|'))
  const t = w.first()
  assert.equal(t.code, 2)
  assert.match(t.err, /line 7: the brief path .* would break the printed command/)
  assert.match(t.err, /line 7: name "say \\"hi\\"" would break the printed command/)

  w.write()
  const u = w.cli(['plan', 'my build', 'harbor/docs/plan.md', '--repo', 'harbor'])
  assert.equal(u.code, 2)
  assert.match(u.err, /the program name "my build" must be letters/)
  w.file('harbor/$a\'s plan.md', planText())
  const v = w.cli(['plan', 'build', 'harbor/$a\'s plan.md', '--repo', 'harbor'])
  assert.equal(v.code, 2)
  assert.match(v.err, /the plan path .* would break the printed command/)
  assert.equal(fs.existsSync(w.records), false)
})

test('plan: a Brief is read from the repository and kept as its full path; one that cannot be read is a problem', () => {
  const w = world()
  w.file('harbor/briefs/s.md', 'Do it.\n')
  const heads = '| step | kind | branch | brief | on | cap |\n|---|---|---|---|---|---|'
  w.write(planText(['| s | session | b-s | briefs/s.md | codex | 2 |'], heads))
  const s = w.first()
  assert.equal(s.code, 0, s.err)
  assert.equal(w.program().steps[0]?.brief, `${slash(w.repo)}/briefs/s.md`)
  w.write(planText(['| s | session | b-s | briefs/none.md | codex | 2 |'], heads))
  const bad = w.plan()
  assert.equal(bad.code, 2)
  assert.match(bad.err, /line 7: cannot read briefs\/none\.md/)
})

test('plan: the program\'s plan is the path from the repository when it is inside, else the full path', () => {
  const w = world()
  const outside = w.file('plans/outside.md', planText())
  const s = w.cli(['plan', 'build', outside, '--repo', 'harbor'])
  assert.equal(s.code, 0, s.err)
  assert.equal(w.program().plan, slash(outside))
  w.file('harbor/..p.md', planText())
  assert.equal(w.cli(['plan', 'build', 'harbor/..p.md']).code, 0)
  assert.equal(w.program().plan, '..p.md')
})

test('plan: a new program needs --repo; --base and --at-once are kept', () => {
  const w = world()
  w.write()
  const none = w.plan()
  assert.equal(none.code, 2)
  assert.match(none.err, /a new program needs --repo <dir>/)
  assert.match(w.plan('--repo', 'nope').err, /--repo nope is not a folder/)
  assert.equal(fs.existsSync(w.records), false)
  assert.equal(w.first('--base', 'trunk', '--at-once', '2').code, 0)
  assert.equal(w.program().base, 'trunk')
  assert.equal(w.program().atOnce, 2)
})

test('plan: the words are a version only when they change, and the program is written over the version that was read', () => {
  const w = world()
  w.write()
  assert.equal(w.first('--who', 'dev').code, 0)
  const was = { plan: w.heads('plan', 'build')[0]?.id as number, program: w.heads('program', 'build')[0]?.id as number }
  assert.equal(w.heads('plan', 'build')[0]?.meta.who, 'dev')

  // New words, the same steps: the words are kept, the program is not written.
  w.write(planText().replace('A made-up plan', 'A made-up plan, again'))
  const s = w.plan()
  assert.equal(s.code, 0, s.err)
  assert.match(s.out, /the program is as it is kept; the plan's words are new/)
  assert.notEqual(w.heads('plan', 'build')[0]?.id, was.plan)
  assert.equal(w.heads('program', 'build')[0]?.id, was.program)

  // A changed step: the program is written over the version that was read; the words stay.
  w.write(planText([ROWS[0]?.replace('22', '30') as string, ROWS[1] as string, ROWS[2] as string]))
  assert.equal(w.plan().code, 0)
  const now = w.heads('program', 'build')
  assert.equal(now.length, 1)
  assert.deepEqual(w.inDb((db) => db.prepare('select over_id from overs where record_id = ?').all(now[0]?.id as number).map((r) => Number(r.over_id))), [was.program])
})

test('plan: no change at all says so and writes nothing', () => {
  const w = world()
  w.write()
  assert.equal(w.first().code, 0)
  const was = [w.heads('plan', 'build')[0]?.id, w.heads('program', 'build')[0]?.id]
  for (const more of [[], ['--show']]) {
    const s = w.plan(...more)
    assert.equal(s.code, 0, s.err)
    assert.match(s.out, /no change/)
    assert.doesNotMatch(s.out, /would be written/)
    assert.doesNotMatch(s.out, /\nwritten\n/)
    assert.deepEqual([w.heads('plan', 'build')[0]?.id, w.heads('program', 'build')[0]?.id], was)
  }
})

test('plan: a cell that reads like the word for an empty one is still a change', () => {
  const w = world()
  w.write(planText(['| a | | 1 | | 2 | lane-a | |']))
  assert.equal(w.first().code, 0)
  w.write(planText(['| a | | 1 | | 2 | lane-a | (none) |']))
  const s = w.plan()
  assert.equal(s.code, 0, s.err)
  assert.match(s.out, /changed a: what \(none\) -> \(none\)\n/)
  assert.equal(w.program().steps[0]?.what, '(none)')
})

test('plan --show: new steps, changed ones field by field, kept ones, notes and the program as JSON, and nothing is written', () => {
  const w = world()
  w.write()
  const fresh = w.first('--show')
  assert.equal(fresh.code, 0, fresh.err)
  assert.match(fresh.out, /--show: nothing was written/)
  assert.match(fresh.out, /new: a \(wave\)/)
  assert.match(fresh.out, /"id": "go"/)
  assert.doesNotMatch(fresh.out, /npm run conduct/)
  assert.equal(fs.existsSync(w.records), false)

  assert.equal(w.first().code, 0)
  w.write(planText(['| a | | 1, 2 | | 30 | lane-a | |', '| c | you | | a | | | think |']))
  const s = w.plan('--show', '--base', 'trunk')
  assert.equal(s.code, 0, s.err)
  for (const want of [/changed base: main -> trunk\n/, /new: c \(you\)\n/, /changed a: what "the store" -> \(none\)\n/, /changed a: cap 22 -> 30\n/, /kept, no row names them: b, go\n/]) assert.match(s.out, want)
  assert.doesNotMatch(s.out, /no step names/, 'the kept step b names task 3')
  assert.equal(w.program().steps.length, 3)
  assert.equal(w.program().base, 'main')
  assert.equal(w.heads('plan', 'build')[0]?.body, planText())
})

test('plan on a program that is there: its repo, base and at-once hold unless given; a row takes the place of its step whole; no step is dropped', () => {
  const w = world()
  w.write()
  assert.equal(w.first('--base', 'trunk', '--at-once', '3').code, 0)
  w.file('a.md', 'words\n')
  assert.equal(w.cli(['add', 'build', 'a.md', '--id', 'extra', '--branch', 'lane-x', '--needs', 'merged:b']).code, 0)
  w.write(planText(['| b | | 3 | | 12 | lane-b | |', '| a | | 1, 2 | | 22 | lane-a | the store |']))
  const s = w.plan()
  assert.equal(s.code, 0, s.err)
  assert.equal(w.program().base, 'trunk')
  assert.equal(w.program().atOnce, 3)
  assert.equal(w.program().repo, slash(w.repo))
  assert.deepEqual(w.program().steps.map((x) => x.id), ['b', 'a', 'go', 'extra'])
  assert.deepEqual(w.program().steps[0], { id: 'b', kind: 'wave', tasks: '3', branch: 'lane-b', cap: 12 })
  assert.equal(w.program().steps[3]?.brief, `${slash(w.root)}/a.md`)
  assert.match(s.out, /changed b: what pruning -> \(none\)\n/)
  assert.match(s.out, /changed b: needs merged:a -> \(none\)\n/)
  assert.match(s.out, /kept, no row names them: go, extra\n/)
  assert.match(s.out, /changed order: a, b, go, extra -> b, a, go, extra\n/)
  const t = w.plan('--at-once', '1')
  assert.match(t.out, /changed atOnce: 3 -> 1\n/)
  assert.equal(w.program().atOnce, 1)
})

test('plan: a need of a kept step is read by its kind', () => {
  const w = world()
  w.write()
  assert.equal(w.first().code, 0)
  w.write(planText(['| c | | 3 | go, a | 1 | lane-c | |']))
  assert.equal(w.plan().code, 0)
  assert.deepEqual(w.program().steps[0]?.needs, ['done:go', 'merged:a'])
})

test('plan: a task named by a row and by a kept step is said, and a kept wave when the plan is another file', () => {
  const w = world()
  w.write()
  assert.equal(w.first().code, 0)
  w.file('harbor/docs/next.md', planText(['| a2 | | 1, 2 | | 22 | lane-a2 | |'], HEADS, '## Task 1: x\n\n## Task 2: y\n'))
  const s = w.cli(['plan', 'build', 'harbor/docs/next.md'])
  assert.equal(s.code, 0, s.err)
  assert.match(s.out, /changed plan: docs\/plan\.md -> docs\/next\.md\n/)
  assert.match(s.out, /note: task 1 is named by step a2 and by the kept step a\n/)
  assert.match(s.out, /note: the kept step a is a wave: its tasks are now read from docs\/next\.md\n/)
  assert.match(s.out, /note: the kept step b is a wave: its tasks are now read from docs\/next\.md, which has no heading for task 3\n/)
})

test('plan: one line for a changed step that may be under way or done, only when its branch, tasks, kind or brief changed', () => {
  const w = world()
  w.write()
  assert.equal(w.first().code, 0)
  const notes = (rows: string[]): string[] => {
    w.write(planText(rows))
    const s = w.plan('--show')
    assert.equal(s.code, 0, s.err)
    return s.out.split('\n').filter((l) => l.startsWith('note: step '))
  }
  assert.deepEqual(notes(['| a | | 1, 2 | | 99 | lane-a | other words |', ROWS[1] as string, ROWS[2] as string]), [], 'cap and what are no danger')
  assert.deepEqual(notes(['| a | | 1, 2 | | 22 | lane-z | the store |']), ['note: step a: its branch changed, so what the conductor knows of the old branch lane-a no longer counts for it'])
  assert.deepEqual(notes(['| a | | 1 | | 22 | lane-a | the store |']), ['note: step a: its tasks changed and its branch did not: a pull request or a run on lane-a still counts for it'])
  assert.deepEqual(notes(['| a | session | | | 22 | lane-a | the store |']), ['note: step a: its kind and tasks changed and its branch did not: a pull request or a run on lane-a still counts for it'])
  assert.deepEqual(notes(['| go | | 1 | | 2 | lane-g | |']), ['note: step go: its kind changed, so a done said for it no longer counts'])
  assert.deepEqual(notes(['| b | you | | | | | pruning |', '| go | you | | b | | | look at it |']), ['note: step b: its branch changed, so what the conductor knows of the old branch lane-b no longer counts for it'])
})

test('plan: two writers on one version both land, exit 3; a split program is refused with the words add uses', () => {
  const w = world()
  w.write()
  assert.equal(w.first().code, 0)
  const was = w.heads('program', 'build')[0] as Row
  w.hooks.beforeWrite = (n) => {
    if (n === 2) w.inDb((db) => put(db, { project: 'harbor', kind: 'program', name: 'build', body: was.body.replace('"main"', '"other"'), over: [was.id], now: 1 }))
  }
  w.write(planText(['| a | | 1, 2 | | 30 | lane-a | |']))
  const s = w.plan()
  assert.equal(s.code, 3, s.err)
  assert.match(s.err, /program build is now split/)
  delete w.hooks.beforeWrite

  const refused = w.plan()
  assert.equal(refused.code, 2)
  w.file('a.md', 'words\n')
  const add = w.cli(['add', 'build', 'a.md', '--id', 'z', '--branch', 'z'])
  assert.ok(add.err.includes(refused.err.slice(refused.err.indexOf('program build in harbor is split'))), `${refused.err}\n---\n${add.err}`)
})

test('plan: a program that will not take the write says that the words were kept and the program was not changed', () => {
  const w = world()
  w.write()
  w.hooks.beforeWrite = (n) => {
    if (n === 2) w.inDb((db) => put(db, { project: 'harbor', kind: 'program', name: 'build', body: '{}', now: 1 }))
  }
  const s = w.first()
  assert.equal(s.code, 2)
  assert.match(s.err, /The plan's words were kept as plan build .*The program was not changed/s)
  assert.doesNotMatch(s.out, /\nwritten\n/)
  assert.equal(w.heads('program', 'build')[0]?.body, '{}')
})

test('plan: a program that was dropped is made again over the drop; a kept one that fails its check is refused', () => {
  const w = world()
  w.write()
  assert.equal(w.first().code, 0)
  w.inDb((db) => drop(db, { project: 'harbor', kind: 'program', name: 'build', over: [w.heads('program', 'build')[0]?.id as number], now: 1 }))
  assert.match(w.plan().err, /a new program needs --repo/)
  assert.equal(w.first().code, 0)
  assert.equal(w.heads('program', 'build').length, 1)
  w.inDb((db) => put(db, { project: 'harbor', kind: 'program', name: 'build', body: '{}', over: [w.heads('program', 'build')[0]?.id as number], now: 1 }))
  assert.match(w.plan().err, /program build in harbor does not pass its check/)
})

test('plan: a program kept in another project than --repo is in is not guessed at', () => {
  const w = world()
  w.write()
  assert.equal(w.first('--project', 'lab').code, 0)
  const s = w.first()
  assert.equal(s.code, 2)
  assert.match(s.err, /a program build is kept in lab, and --repo is in harbor: say which with --project/)
  const named = w.plan()
  assert.equal(named.code, 0, named.err)
  assert.ok(named.out.includes('npm run conduct -- status build\n'), named.out)
  assert.equal(w.first('--project', 'harbor').code, 0)
  const two = w.plan()
  assert.match(two.err, /a program build is kept in harbor and lab: say which with --project/)
  const one = w.plan('--project', 'lab', '--db', 'records.db')
  assert.equal(one.code, 0, one.err)
  assert.ok(one.out.includes(`npm run conduct -- dry build --project lab --db ${slash(w.records)}\n`), one.out)
})

test('plan: wrong usage and --help', () => {
  const w = world()
  w.write()
  for (const args of [['plan'], ['plan', 'build'], ['plan', 'build', 'a', 'b'], ['plan', 'build', 'x', '--frobnicate'], ['plan', 'build', 'x', '--show', '--draft'], ['plan', 'build', 'x', '--base', 'a', '--base', 'b']]) {
    const s = w.cli(args)
    assert.equal(s.code, 2, args.join(' '))
    assert.match(s.err, /usage: conduct plan/)
  }
  const help = w.cli(['plan', '--help'])
  assert.equal(help.code, 0)
  assert.match(help.out, /usage: conduct plan/)
  assert.match(w.cli(['--help']).out, /plan <name> <plan\.md>/)
})

test('plan --draft: a Steps section for the plan, a row for each task, needs read from the text and said so; nothing is written', () => {
  const w = world()
  const tasks = '## Task 1: one\n\n```\nDepends on task 3.\n```\n\n## Task 2: two\n\nNeeds a ruling first.\n\n## Task F3: three\n\n- **Depends on:** tasks 1, `2` and nothing else, not task 4.\n\n## Task 4: four\n\nDepends on task 1 (the store).\nNeeds 2.\n'
  w.write(`# A plan\n\n${tasks}`)
  const s = w.plan('--draft')
  assert.equal(s.code, 0, s.err)
  assert.ok(s.out.includes('| Step | Tasks | Needs | Cap | Branch |\n|---|---|---|---|---|\n| 1 | 1 |  |  | build-1 |\n| 2 | 2 | 1 |  | build-2 |\n| F3 | F3 | 1, 2 |  | build-F3 |\n| 4 | 4 | 1, 2 |  | build-4 |\n'), s.out)
  assert.ok(s.out.indexOf('read from the text') < s.out.indexOf('## Steps'), s.out)
  assert.match(s.out, /look at them/)
  assert.match(s.out, /from a line of its section: F3 \(line 15\), 4 \(lines 19, 20\)\n/)
  assert.match(s.out, /no need read from a line, so the step before it: 1, 2\n/)
  assert.equal(fs.existsSync(w.records), false)
  assert.deepEqual(fs.readdirSync(path.join(w.repo, 'docs')), ['plan.md'])

  // Put into the plan with its caps filled in, the draft is a program.
  const table = s.out.slice(s.out.indexOf('## Steps')).replaceAll('|  | build-', '| 3 | build-')
  w.write(`# A plan\n\n${table}\n${tasks}`)
  const made = w.first()
  assert.equal(made.code, 0, made.err)
  assert.deepEqual(w.program().steps.map((x) => [x.id, x.tasks, x.needs]), [['1', '1', undefined], ['2', '2', ['merged:1']], ['F3', 'F3', ['merged:1', 'merged:2']], ['4', '4', ['merged:1', 'merged:2']]])
})

test('plan --draft: a plan with no task heading, or one twice, and a name that makes no branch are refused', () => {
  const w = world()
  w.write('# A plan\n\nWords.\n')
  assert.match(w.plan('--draft').err, /the plan has no task heading/)
  w.write('## Task 1: a\n\n## Task 1: b\n')
  const twice = w.plan('--draft')
  assert.equal(twice.code, 2)
  assert.match(twice.err, /line 3: task 1 has a second heading, after the one at line 1/)
  w.write('## Task 1: a\n')
  assert.match(w.cli(['plan', 'my build', 'harbor/docs/plan.md', '--draft']).err, /the program name/)
})

test('plan --draft: a line that GitHub and the kit read apart is refused, as it is without --draft', () => {
  const w = world()
  w.write('```npm test``` runs it.\n\n```\ncode\n```\n\n## Task 1: a\n')
  const s = w.plan('--draft')
  assert.equal(s.code, 2)
  assert.match(s.err, /line 1: .*inline code/)
})

test('plan: a task inside an HTML comment is refused in a row, not missed when no row names it, and left out of a draft that says so', () => {
  const w = world()
  const tasks = '<!--\n## Task 2: withdrawn\n-->\n\n## Task 1: one\n\n## Task 3: three\n'
  w.write(planText(['| a | | 1, 2 | | 2 | lane-a | |'], HEADS, tasks))
  const bad = w.first()
  assert.equal(bad.code, 2)
  assert.match(bad.err, /line 7: task 2 is inside an HTML comment, at line 10/)
  w.write(planText(['| a | | 1 | | 2 | lane-a | |'], HEADS, tasks))
  assert.match(w.first('--show').out, /note: no step names task 3\n/)
  const s = w.plan('--draft')
  assert.equal(s.code, 0, s.err)
  assert.ok(s.out.includes('|---|---|---|---|---|\n| 1 | 1 |  |  | build-1 |\n| 3 | 3 | 1 |  | build-3 |\n'), s.out)
  assert.match(s.out, /left out, inside an HTML comment: 2 \(line 10\)\n/)
  w.write('<!--\n## Task 2: withdrawn\n-->\n')
  assert.match(w.plan('--draft').err, /the plan has no task heading outside an HTML comment/)
})

test('plan: a you step with other words is said, since a done said for it still counts', () => {
  const w = world()
  w.write()
  assert.equal(w.first().code, 0)
  assert.equal(w.cli(['done', 'build', 'go']).code, 0)
  w.write(planText([ROWS[0] as string, ROWS[1] as string, '| go | you | | b | | | sign the contract |']))
  const s = w.plan()
  assert.equal(s.code, 0, s.err)
  assert.match(s.out, /note: step go: its what changed: if you said it is done, that still counts\n/)
})

test('plan --draft: what is left of a needs line after the last task it names is said, not read', () => {
  const w = world()
  const needs = ['Depends on tasks 1 to 3.', 'Depends on tasks 1-3.', 'Depends on: nothing.', 'Depends on task 1 (the store), `2`.', 'Needs 1 and 2']
  w.write(`## Task 1: a\n\n## Task 2: b\n\n## Task 3: c\n\n${needs.map((n, i) => `## Task ${i + 4}: x\n\n${n}\n`).join('\n')}`)
  const s = w.plan('--draft')
  assert.equal(s.code, 0, s.err)
  assert.match(s.out, /\n  not understood, so look at each: line 9 \("to 3\."\), line 13 \("1-3\."\), line 17 \("nothing\."\)\n/)
  assert.match(s.out, /from a line of its section: 4 \(line 9\), 7 \(line 21\), 8 \(line 25\)\n/)
  assert.match(s.out, /no need read from a line, so the step before it: 1, 2, 3, 5, 6\n/)
})

test('plan: the versions of the plan record it writes over are said, one kept by hand and a split one too', () => {
  const w = world()
  w.write()
  const hand = (body: string, over?: number[]): number => {
    const r = w.inDb((db) => put(db, { project: 'harbor', kind: 'plan', name: 'build', body, ...(over ? { over } : {}), now: 1 }))
    assert.ok(r.ok)
    return r.id
  }
  const one = hand('kept by hand')
  assert.match(w.first('--show').out, new RegExp(`go in as plan build, over version ${one}\\n`))
  assert.match(w.first().out, new RegExp(`go in as plan build, over version ${one}\\n`))
  const at = w.heads('plan', 'build')[0]?.id as number
  const [x, y] = [hand('mine', [at]), hand('yours', [at])]
  assert.match(w.plan().out, new RegExp(`the plan's words are new, over versions ${x} and ${y}\\n`))
  assert.equal(w.heads('plan', 'build').length, 1)
  const v = world()
  v.write()
  assert.match(v.first().out, /go in as plan build\n/)
})

// ---------- --json and --expect ----------

type Json = Record<string, unknown> & { ok: boolean; digest: string; problems: string[]; steps: Record<string, unknown>[]; changes: string[]; notes: string[] }
const json = (s: Seen): Json => {
  assert.equal(s.err, '', 'the answer is one object, and nothing beside it')
  return JSON.parse(s.out) as Json
}

test('plan --show --json: one object with each step, what changes, what is kept and a digest, and nothing is written', () => {
  const w = world()
  w.write()
  const s = w.first('--show', '--json')
  assert.equal(s.code, 0, s.err)
  const { digest, ...look } = json(s)
  assert.match(digest, /^[0-9a-f]{32}(\.[0-9a-f]{32}){4}$/)
  assert.deepEqual(look, {
    ok: true,
    name: 'build',
    project: 'harbor',
    repo: slash(w.repo),
    base: 'main',
    atOnce: 1,
    plan: 'docs/plan.md',
    writes: { program: true, plan: true },
    steps: [
      { id: 'a', kind: 'wave', is: 'new', needs: [], branch: 'lane-a', on: null, cap: 22, then: null, what: null },
      { id: 'b', kind: 'wave', is: 'new', needs: ['merged:a'], branch: 'lane-b', on: null, cap: 12, then: null, what: null },
      { id: 'go', kind: 'you', is: 'new', needs: ['merged:b'], branch: null, on: null, cap: null, then: null, what: 'look at it' },
    ],
    changes: ['new: a (wave), b (wave), go (you)'],
    notes: [],
  })
  assert.equal(fs.existsSync(w.records), false)

  assert.equal(w.first().code, 0)
  w.write(planText([ROWS[0]?.replace('22', '30') as string, ROWS[1] as string]))
  const next = json(w.plan('--show', '--json'))
  assert.deepEqual(next.steps.map((x) => [x.id, x.is]), [['a', 'changed'], ['b', 'same'], ['go', 'kept']])
  assert.deepEqual(next.changes, [`the words of the plan go in as plan build, over version ${w.heads('plan', 'build')[0]?.id}`, 'changed a: cap 22 -> 30', 'kept, no row names them: go'])
  assert.deepEqual(next.writes, { program: true, plan: true })
  w.write()
  const none = json(w.plan('--show', '--json'))
  assert.deepEqual([none.writes, none.changes], [{ program: false, plan: false }, []])
})

test('plan --show --json: the versions of the kept words that are written over are among the changes, both of a split', () => {
  const w = world()
  w.write()
  assert.deepEqual(json(w.first('--show', '--json')).changes.filter((l: string) => /over version/.test(l)), [])
  assert.equal(w.first().code, 0)
  const [was] = w.heads('plan', 'build').map((h) => h.id) as [number]
  for (const body of ['one', 'two']) w.inDb((db) => put(db, { project: 'harbor', kind: 'plan', name: 'build', body, over: [was], now: 1 }))
  const [x, y] = w.heads('plan', 'build').map((h) => h.id).sort((a, b) => a - b)
  w.write(`${planText()}\nOne more line.\n`)
  assert.equal(json(w.first('--show', '--json')).changes[0], `the words of the plan go in as plan build, over versions ${x} and ${y}`)
})

test('plan --show --json: a step says what comes after it is done, push or pr, and only a you step has words', () => {
  const w = world()
  w.write(planText(['| a | | 1 | | 22 | lane-a | the store | pr |', '| b | | 2 | a | 12 | lane-b | | push |', '| go | you | | b | | | "look" at it | |', '| end | you | | go | | | | |'], '| Step | Kind | Tasks | Needs | Cap | Branch | What | Then |\n|---|---|---|---|---|---|---|---|'))
  assert.deepEqual(json(w.first('--show', '--json')).steps.map((s) => [s.id, s.then, s.what]), [['a', 'pr', null], ['b', 'push', null], ['go', null, '"look" at it'], ['end', null, null]])
})

test('plan --json: every problem with its line, and with no table the draft of one; there is no digest', () => {
  const w = world()
  w.write(planText(['| a | | 1, 9 | | lots | lane-a | |']))
  for (const more of [['--show'], []]) {
    const s = w.first('--json', ...more)
    assert.equal(s.code, 2)
    assert.deepEqual(json(s), { ok: false, problems: ['line 7: the plan has no heading for task 9: "## Task 9: <title>"', 'line 7: cap must be a positive whole number'], draft: null })
  }
  const draft = (text: string): { says: string[]; text: string } | null => {
    w.write(text)
    const got = json(w.first('--show', '--json'))
    assert.equal('digest' in got, false)
    return got.draft as ReturnType<typeof draft>
  }
  const all = draft(`# A plan\n\n${TASKS}`)
  assert.match(all?.text ?? '', /^## Steps\n\n\| Step \| Tasks \| Needs \| Cap \| Branch \|\n.*\n\| 1 \| 1 \|  \|  \| build-1 \|\n/)
  assert.ok(w.cli(['plan', 'build', 'harbor/docs/plan.md', '--draft']).out.endsWith(all?.text ?? '-'), 'as --draft prints it')
  assert.match(all?.says.join('\n') ?? '', /no need read from a line, so the step before it: 1/)
  // The heading is there already: a second one would be a problem of its own.
  assert.match(draft(`# A plan\n\n## Steps\n\nNone yet.\n\n${TASKS}`)?.text ?? '', /^\| Step \|/)
  assert.equal(draft(`# A plan\n\n## Steps\n\n${HEADS}\n${ROWS.join('\n')}\n\n## Steps\n\n${TASKS}`), null, 'two sections are not none')
  w.write('# Notes\n\nNothing of a plan.\n')
  const bare = json(w.first('--show', '--json'))
  assert.equal(bare.draft, null)
  assert.match(bare.problems.join('\n'), /no Steps section.*\nthe plan has no task heading/)
  assert.equal(fs.existsSync(w.records), false)
})

test('plan --json: a write says the versions, and one that is refused halfway says what was kept', () => {
  const w = world()
  w.write()
  const s = w.first('--json')
  assert.equal(s.code, 0)
  assert.deepEqual(json(s), { ok: true, name: 'build', project: 'harbor', wrote: { program: w.heads('program', 'build')[0]?.id, plan: w.heads('plan', 'build')[0]?.id }, split: [] })
  assert.deepEqual(json(w.plan('--json')).wrote, { program: null, plan: null })

  const x = world()
  x.write()
  x.hooks.beforeWrite = (n) => {
    if (n === 2) x.inDb((db) => put(db, { project: 'harbor', kind: 'program', name: 'build', body: '{}', now: 1 }))
  }
  const half = x.first('--json')
  assert.equal(half.code, 2)
  assert.match(json(half).problems.join(), /^The plan's words were kept as plan build .*The program was not changed/)
})

test('plan --expect: what was looked at is written, by its digest', () => {
  const w = world()
  w.write()
  const { digest } = json(w.first('--show', '--json'))
  assert.equal(w.first('--expect', digest).code, 0)
  assert.equal(w.program().steps.length, 3)
  assert.equal(w.heads('plan', 'build')[0]?.body, planText())
})

test('plan --expect: another plan, another version of the program or another option is refused by name, and nothing is written', () => {
  const w = world()
  w.write()
  assert.equal(w.first().code, 0)
  const text = planText([ROWS[0]?.replace('22', '30') as string, ROWS[1] as string])
  w.write(text)
  const { digest } = json(w.plan('--show', '--json'))
  const before = [w.heads('program', 'build')[0]?.id, w.heads('plan', 'build')[0]?.id]
  const refused = (want: RegExp, ...more: string[]): void => {
    const s = w.plan('--expect', digest, ...more)
    assert.equal(s.code, 2)
    assert.equal(s.out, '')
    assert.match(s.err, want)
    assert.equal(json(w.plan('--json', '--expect', digest, ...more)).ok, false)
    assert.deepEqual([w.heads('program', 'build')[0]?.id, w.heads('plan', 'build')[0]?.id], before)
  }
  refused(/^not what was looked at, nothing was written: the options\b/, '--base', 'trunk')
  refused(/^not what was looked at, nothing was written: the options\b/, '--who', 'another')
  w.write(`${text}\nOne more line.\n`)
  refused(/^not what was looked at, nothing was written: the words of the plan changed/)
  w.write(text)
  const head = w.heads('program', 'build')[0] as Row
  const by = w.inDb((db) => put(db, { project: 'harbor', kind: 'program', name: 'build', body: `${head.body}\n`, over: [head.id], now: 1 }))
  before[0] = by.ok ? by.id : 0
  refused(/^not what was looked at, nothing was written: the program that is there changed/)
  for (const bad of ['x', `${digest}0`, '']) assert.match(w.plan('--expect', bad).err, /--expect takes the digest that --show --json gives/)
  assert.match(w.plan('--expect', digest, '--show').err, /--expect is for a write/)
  assert.match(w.plan('--json', '--draft').err, /--json is not for --draft/)
})

test('plan --expect: other words of the plan kept since the look are not written over, whether some were kept before it or none', () => {
  for (const kept of [true, false]) {
    for (const late of [false, true]) {
      const w = world()
      w.write()
      if (kept) assert.equal(w.first().code, 0)
      const text = `${planText()}\nOne more line.\n`
      w.write(text)
      const { digest, writes } = json(w.first('--show', '--json'))
      assert.deepEqual(writes, { program: !kept, plan: true })
      const over = w.heads('plan', 'build').map((h) => h.id)
      const other = (): void => {
        const got = w.inDb((db) => put(db, { project: 'harbor', kind: 'plan', name: 'build', body: 'By another hand.\n', ...(over.length > 0 ? { over } : {}), now: 1 }))
        assert.ok(got.ok)
      }
      const program = w.heads('program', 'build')[0]?.id
      // Before the check, or after it and before the write.
      if (late) w.hooks.beforeWrite = (n) => void (n === 1 && other())
      else other()
      const s = w.first('--expect', digest)
      assert.equal(s.code, 2, s.out)
      assert.match(s.err, /^not what was looked at, nothing was written: the kept words of the plan changed\. Look/)
      assert.deepEqual(w.heads('plan', 'build').map((h) => h.body), ['By another hand.\n'])
      assert.equal(w.heads('program', 'build')[0]?.id, program)
    }
  }
})

test('plan --expect: a new program whose folder is another project\'s by now is refused, and neither project gets a record', () => {
  for (const late of [false, true]) {
    const w = world()
    w.write()
    fs.mkdirSync(path.join(w.root, 'quay', '.git'), { recursive: true })
    // A linked worktree: its `.git` is a file that names the main checkout.
    const pointer = (main: string): string => w.file('lane/.git', `gitdir: ${slash(path.join(w.root, main))}/.git/worktrees/lane\n`)
    pointer('harbor')
    const { digest, project } = json(w.plan('--repo', 'lane', '--show', '--json'))
    assert.equal(project, 'harbor')
    if (late) w.hooks.beforeWrite = (n) => void (n === 1 && pointer('quay'))
    else pointer('quay')
    const s = w.plan('--repo', 'lane', '--expect', digest)
    assert.equal(s.code, 2, s.out)
    assert.match(s.err, /^not what was looked at, nothing was written: the options are not the same\. Look/)
    for (const at of ['harbor', 'quay']) for (const kind of ['plan', 'program']) assert.deepEqual(w.heads(kind, 'build', at), [], `${kind} in ${at}`)
  }
})

test('plan --expect: what changes after the check and before the write is seen too, and then neither record is written', () => {
  for (const change of ['program', 'plan'] as const) {
    const w = world()
    w.write()
    const { digest } = json(w.first('--show', '--json'))
    w.hooks.beforeWrite = (n) => {
      if (n !== 1) return
      if (change === 'plan') w.write(`${planText()}\nOne more line.\n`)
      else w.inDb((db) => put(db, { project: 'harbor', kind: 'program', name: 'build', body: JSON.stringify({ version: 1, name: 'build', repo: slash(w.repo), base: 'main', steps: [{ id: 'z', kind: 'you', what: 'x' }] }), now: 1 }))
    }
    const s = w.first('--expect', digest)
    assert.equal(s.code, 2, s.out)
    assert.match(s.err, change === 'plan' ? /the words of the plan changed/ : /the program that is there changed/)
    assert.equal(w.heads('plan', 'build').length, 0)
    assert.equal(w.heads('program', 'build').length, change === 'plan' ? 0 : 1)
  }
})

test('plan --expect: a records file that will not take the second write keeps nothing of the first', () => {
  const w = world()
  w.write()
  // A list of this name takes no version, which only the write itself finds out.
  w.inDb((db) => add(db, { project: 'harbor', kind: 'program', name: 'build', body: 'x', now: 1 }))
  const { digest } = json(w.first('--show', '--json'))
  const s = w.first('--expect', digest)
  assert.equal(s.code, 2)
  assert.match(s.err, /^Nothing was written: .*is a list/)
  assert.equal(w.heads('plan', 'build').length, 0)
})
