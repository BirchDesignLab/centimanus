// The engine command of a step: its arguments first, then the text a person pastes. The text is read
// back by the real shells, with a script of this test's own in the engine's place (shells.ts).

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { REVIEW_CAP as ENGINE_CAP, byHand, parseReview } from '../../engine/src/review.ts'
import { commandFor, engineArgs, openLines, quote, reviewArgs, reviewCommand, statusText, stepFolder } from '../src/main.ts'
import { parseProgram } from '../src/program.ts'
import type { Program, Step } from '../src/program.ts'
import type { StepState } from '../src/state.ts'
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
  one({ id: 'W', kind: 'wave', tasks: '1.0,2.0', branch: 'w', cap: 3, builds: 'codex', commit: 'a;b', then: 'pr', review: 'claude', reviewCap: 6, needs: [] }, { plan: 'C:/plans/the plan.md' }),
  one({ id: 'S', kind: 'session', branch: 's', brief: 'C:\\a b\\the brief.md', on: 'claude', cap: 2, name: "it's here", model: '-x.y', effort: '@x', readOnly: true, timeoutMin: 90 }),
]

test('engineArgs: the arguments from brief or wave on, as the values are, with nothing made up', () => {
  const [wave, session] = COMPLETE as [[Step, Program], [Step, Program]]
  assert.deepEqual(engineArgs(...wave), {
    args: ['wave', '--plan', 'C:/plans/the plan.md', '--task', '1.0,2.0', '--repo', 'C:/my repos/app-w', '--cap', '3', '--builds', 'codex', '--commit', 'a;b', '--then', 'pr', '--review', 'claude', '--review-cap', '6'],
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

test("a relative repo is taken from the folder the conductor runs in, as gh and the plan's path take it", () => {
  const here = process.cwd().replace(/\\/g, '/')
  const step = { id: 'S', branch: 'docs/release-notes' }
  assert.equal(stepFolder(step, { repo: '.' }), `${here}-docs-release-notes`)
  assert.equal(stepFolder(step, { repo: './' }), `${here}-docs-release-notes`)
  assert.equal(stepFolder(step, { repo: '..' }), `${path.posix.dirname(here)}-docs-release-notes`)
  assert.equal(stepFolder(step, { repo: 'sub/app' }), `${here}/sub/app-docs-release-notes`)
  const release = parseProgram(fs.readFileSync(path.join(import.meta.dirname, '../../docs/examples/release.json'), 'utf8'))
  assert.ok(release.ok)
  const notes = release.program.steps[1] as Step
  assert.equal(engineArgs(notes, release.program).args[5], `${here}-docs-release-notes`)
  const [wave, program] = one({ id: 'W', kind: 'wave', tasks: '1', branch: 'w', cap: 1 }, { repo: '.', plan: 'docs/plan.md' })
  assert.equal(engineArgs(wave, program).args[2], `${here}/docs/plan.md`)
})

test('an absolute repo and plan are left as written, a Windows one on every system', () => {
  const step = { id: 'S', branch: 'b' }
  for (const [repo, folder] of [['C:/git/app', 'C:/git/app-b'], ['C:\\git\\app\\', 'C:/git/app-b'], ['/home/x/app', '/home/x/app-b'], ['//server/share/app', '//server/share/app-b']] as [string, string][]) assert.equal(stepFolder(step, { repo }), folder, repo)
  const [wave, program] = one({ id: 'W', kind: 'wave', tasks: '1', branch: 'w', cap: 1 }, { repo: 'C:/git/app', plan: 'docs/plan.md' })
  assert.equal(engineArgs(wave, program).args[2], 'C:/git/app/docs/plan.md')
  const [other, at] = one({ id: 'W', kind: 'wave', tasks: '1', branch: 'w', cap: 1 }, { repo: '.', plan: 'C:/plans/plan.md' })
  assert.equal(engineArgs(other, at).args[2], 'C:/plans/plan.md')
})

test('status: text from a run or a program stays on its own line, with no control characters; the state keeps it whole', () => {
  const [step, program] = one({ id: 'S', kind: 'session', branch: 's', brief: 'b.md', on: 'claude', cap: 1 }, { name: 'n\nMay start now', repo: 'C:/git/app\n  forged\u001b[2J' })
  const said = 'a\r\nb\nc\rd\u2028e\u2029f\u000bg\u001b[31mh\u0007i\u202ej'
  const states: StepState[] = [{ kind: 'ready', step: step.id, owner: 'conductor', reason: said }]
  const lines = statusText(program, states, { exists: () => false }).split('\n')
  assert.ok(lines.includes('  S  ready  a b c d e f g[31mhij'), lines.join('\n'))
  assert.equal(lines[0], 'n May start now  C:/git/app   forged[2J  base main  1 at once')
  assert.ok(lines.includes('      first: make the worktree C:/git/app   forged[2J-s on branch s'), lines.join('\n'))
  // eslint-disable-next-line no-control-regex
  assert.doesNotMatch(lines.join('\n'), /[\u0000-\u0009\u000b-\u001f\u007f\u2028\u2029\u202e]/)
  assert.equal(states[0]?.reason, said)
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


test("the review of a wave's branch: its own arguments and cap, with its pull request, and a reviewer only where the step names one", () => {
  const [step, program] = COMPLETE[0] as [Step, Program]
  const args = (over: Partial<Step>): string[] => {
    const { args, missing } = reviewArgs({ ...step, ...over }, program)
    assert.deepEqual(missing, [])
    return args
  }
  const front = ['review', '--repo', 'C:/my repos/app-w', '--plan', 'C:/plans/the plan.md', '--cap']
  assert.deepEqual(args({}), [...front, '6', '--on', 'claude', '--then', 'pr'])
  const { review: _r, reviewCap: _c, ...bare } = step
  assert.deepEqual(reviewArgs(bare, program).args, [...front, String(ENGINE_CAP), '--then', 'pr'], "with the engine's own cap")
  assert.deepEqual(args({ review: 'none' }), [...front, '6', '--then', 'pr'])
  assert.equal(reviewCommand(step, program), 'npm run engine -- review --repo "C:/my repos/app-w" --plan "C:/plans/the plan.md" --cap 6 --on claude --then pr')
  const { plan: _p, ...noPlan } = program
  assert.deepEqual(reviewArgs(step, noPlan).missing, [{ what: '--plan', hole: '<plan.md>' }])
  // The engine takes them as they are.
  const o = parseReview(args({}).slice(1), new Set())
  assert.deepEqual([o.on, o.then, o.rest, path.basename(o.plan)], ['claude', 'pr', ['--cap', '6'], 'the plan.md'])
})

test('the pull request of an approved commit, by hand: the push and the base as the engine prints them', () => {
  const [step, program] = COMPLETE[0] as [Step, Program]
  const sha = 'a'.repeat(40)
  const [look, push, pull] = openLines(step, program, 'w', sha)
  assert.match(look ?? '', /^npm run engine -- outgoing --repo "C:\/my repos\/app-w" {3}# first: /)
  const [itsPush, itsPull] = byHand({ sha, branch: 'w', onto: 'main', then: 'pr', pushed: false })
  assert.equal(push?.replace(' -C "C:/my repos/app"', ''), itsPush)
  assert.equal(pull, `${itsPull}   # in C:/my repos/app`)
})
