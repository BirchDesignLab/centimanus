// The engine command of a step: its arguments first, then the text a person pastes. The text is read
// back by the real shells, with a script of this test's own in the engine's place (shells.ts).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { commandFor, engineArgs, quote } from '../src/main.ts'
import { parseProgram } from '../src/program.ts'
import type { Program, Step } from '../src/program.ts'
import { received, shells } from './shells.ts'
import { NASTY } from './nasty.ts'

const asProgram = (o: unknown): Program => {
  const p = parseProgram(JSON.stringify(o))
  return p.ok ? p.program : assert.fail(JSON.stringify(p.problems))
}

const one = (step: Record<string, unknown>, over: Record<string, unknown> = {}): [Step, Program] => {
  const p = asProgram({ version: 1, name: 'n', repo: 'C:/my repos/app', base: 'main', steps: [step], ...over })
  return [p.steps[0] as Step, p]
}

const SHELLS = shells()

// A wave and a session with everything said, and words a shell would take apart.
const COMPLETE: [Step, Program][] = [
  one({ id: 'W', kind: 'wave', tasks: '1.0,2.0', branch: 'w', cap: 3, builds: 'codex', commit: 'a;b', then: 'pr', needs: [] }, { plan: 'C:/plans/the plan.md' }),
  one({ id: 'S', kind: 'session', branch: 's', brief: 'C:\\a b\\the brief.md', on: 'claude', cap: 2, name: "it's here", model: '-x.y', effort: '@x', readOnly: true, timeoutMin: 90 }),
]

test('engineArgs: the arguments from brief or wave on, as the values are, with nothing made up', () => {
  const [wave, session] = COMPLETE as [[Step, Program], [Step, Program]]
  assert.deepEqual(engineArgs(...wave), {
    args: ['wave', '--plan', 'C:/plans/the plan.md', '--task', '1.0,2.0', '--repo', 'C:/my repos/app-w', '--cap', '3', '--builds', 'codex', '--commit', 'a;b', '--then', 'pr'],
    missing: [],
  })
  assert.deepEqual(engineArgs(...session), {
    args: ['brief', 'C:\\a b\\the brief.md', '--on', 'claude', '--repo', 'C:/my repos/app-s', '--cap', '2', '--model', '-x.y', '--effort', '@x', '--read-only', '--name', "it's here", '--timeout-min', '90'],
    missing: [],
  })
})

test('engineArgs: what is missing is said beside the list; the printed text keeps its placeholder', () => {
  const [step, program] = one({ id: 'S', kind: 'session', branch: 's', needs: [] })
  assert.deepEqual(engineArgs(step, program), {
    args: ['brief', '--repo', 'C:/my repos/app-s'],
    missing: [
      { what: 'brief file', hole: '<brief file>' },
      { what: '--on', hole: '<claude|codex>' },
      { what: '--cap', hole: '<n>' },
    ],
  })
  assert.equal(commandFor(step, program), 'npm run engine -- brief <brief file> --on <claude|codex> --repo "C:/my repos/app-s" --cap <n>')
  const [wave, without] = one({ id: 'W', kind: 'wave', tasks: '1', branch: 'w', cap: 3, needs: [] })
  assert.deepEqual(engineArgs(wave, without), {
    args: ['wave', '--task', '1', '--repo', 'C:/my repos/app-w', '--cap', '3'],
    missing: [{ what: '--plan', hole: '<plan.md>' }],
  })
  assert.equal(commandFor(wave, without), 'npm run engine -- wave --plan <plan.md> --task 1 --repo "C:/my repos/app-w" --cap 3')
})

test('quote: bare when no shell touches it, else double quotes, else single quotes, else a placeholder that names the field', () => {
  for (const [value, text] of NASTY) assert.equal(quote(value, '--name'), text ?? '<write --name by hand>', JSON.stringify(value))
})

test('quote: a slash at the front, or after an =, is rewritten by Git Bash on Windows, so there it has no form', () => {
  const win = process.platform === 'win32'
  for (const v of ['/foo', '/c/git/app', '//x', 'k=/v', '-I/x', '@/x']) assert.equal(quote(v, '--name') === '<write --name by hand>', win, v)
  for (const v of ['//server/share/app', 'a/b', 'C:/x', 'a,/b']) assert.ok(quote(v, '--name').includes(v), v)
})

test('a value with no form in both shells is a placeholder in the text and stays itself in the list', () => {
  const [step, program] = one({ id: 'S', kind: 'session', branch: 's', brief: 'b.md', on: 'claude', cap: 1, name: 'say "hi"' })
  assert.ok(commandFor(step, program).endsWith(' --name <write --name by hand>'), commandFor(step, program))
  assert.deepEqual(engineArgs(step, program).args.slice(-2), ['--name', 'say "hi"'])
  const [other, at] = one({ id: 'S', kind: 'session', branch: 's', brief: 'a\nb.md', on: 'claude', cap: 1 })
  assert.ok(commandFor(other, at).startsWith('npm run engine -- brief <write the brief file by hand> --on claude '), commandFor(other, at))
})

for (const f of SHELLS) {
  test(`what ${f.name} reads back from the printed command is the list`, { skip: 'why' in f ? f.why : false }, () => {
    assert.ok('shell' in f)
    const got = received(f.shell, COMPLETE.map((c) => commandFor(...c)))
    assert.deepEqual(got, COMPLETE.map((c) => engineArgs(...c).args))
  })

  test(`every word of the table that has a form arrives whole through ${f.name}`, { skip: 'why' in f ? f.why : false }, () => {
    assert.ok('shell' in f)
    const values = NASTY.filter(([, text]) => text !== null).map(([value]) => value)
    const [got] = received(f.shell, ['npm run engine -- ' + values.map((v) => quote(v)).join(' ')])
    assert.deepEqual(got, values)
  })
}

