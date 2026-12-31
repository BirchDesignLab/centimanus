// The rig a launch of a wave with a review is tried on, for wavereview.test.ts and scripts/probes/review-real-kit.mjs:
// the kit's scripts are stand-ins, the seats are fakes, `git push` and `gh` are written down and not run.

import fs from 'node:fs'
import path from 'node:path'
import { readPrior } from '../src/continue.ts'
import type { Prior } from '../src/continue.ts'
import { JOURNAL_FILE, readJournal } from '../src/journal.ts'
import type { Line } from '../src/journal.ts'
import { seams } from '../src/main.ts'
import { pushArgs } from '../src/outgoing.ts'
import { runIn } from '../src/review.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { FakeReply, FakeSeat } from '../src/seats/fake.ts'
import type { SeatRequest } from '../src/seats/types.ts'
import { installedKit } from '../src/wave.ts'
import { FIXTURES, KIT_INSTALLED, limits, sh, signedIn, tmp } from './helpers.ts'
import type { Repo } from './helpers.ts'
import { lane, reviewOf } from './review-shape.ts'

const PLAN = '# The plan\n\n### Task 1: Add the widget\n\nDo it.\n'
const WAVE = "export const meta = {\n  name: 'sdd-wave',\n}\nconst said = await agent('build it', { label: 'implementer', model: 'sonnet' })\nreturn said === null ? { status: 'stopped', stop: { task: 1, stopPoint: 'implementer' }, tasks: [] } : JSON.parse(said)\n"
// One reviewer, whose answer is the result as it wrote it; none, and the kit stops for an answer. Its prompt
// has the controller's questions as branch-review.js of tare 1.7.26 puts them there (read 12-31-26).
const ONE = `export const meta = {
  name: 'branch-review',
}
const asked = args.questions?.length ? 'Controller questions (answer each in answers, with file:line evidence):\\n' + args.questions.map((q, i) => (i + 1) + '. ' + q).join('\\n') : 'No controller questions.'
const said = await agent(\`Review \${args.base}..\${args.head}\\n\${asked}\`, { label: 'reviewer' })
return said === null ? ${JSON.stringify(reviewOf({ stopped: 'reviewer', reviewedSha: null, findings: [], residual: [] }))} : JSON.parse(said)
`
const COMPLETE = JSON.stringify({ status: 'complete', tasks: [] })

export type Setup = Repo & {
  base: string; origin: string; plan: string; argv: string[]; said: string[]; claude: FakeSeat; codex: FakeSeat
  outward: string[] // each `git push` and `gh`, as it would have run, but for the question below
  open: string // what `gh pr list` answers, asked which pull requests are open
  reply: (req: SeatRequest, on: string) => FakeReply | undefined
}
// `script`: the stand-in of the kit's review, one reviewer unless named. `linked`: the checkout is a linked
// worktree. By default the implementer commits and every review approves.
export function setup(script = ONE, linked = false): Setup {
  const r = lane(linked)
  const kit = installedKit(r.dir)
  fs.cpSync(KIT_INSTALLED, kit, { recursive: true })
  fs.writeFileSync(path.join(kit, 'sdd-wave.js'), WAVE)
  fs.writeFileSync(path.join(kit, 'branch-review.js'), script)
  const manifest = path.join(kit, 'sdd-kit.json')
  fs.writeFileSync(manifest, JSON.stringify({ ...(JSON.parse(fs.readFileSync(manifest, 'utf8')) as object), scriptPaths: Object.fromEntries(['sdd-wave', 'sdd-task', 'branch-review'].map((n) => [n, path.join(kit, `${n}.js`)])) }))
  fs.writeFileSync(path.join(r.dir, '.gitignore'), 'sandbox/\n.claude/\n')
  sh(r.dir, 'commit', '-q', '-am', 'the kit is ignored')
  const plan = path.join(r.dir, 'sandbox', 'plan.md')
  fs.mkdirSync(path.dirname(plan), { recursive: true })
  fs.writeFileSync(plan, PLAN)
  const s: Setup = { ...r, plan, argv: ['--plan', plan, '--task', '1', '--repo', r.dir, '--cap', '5', '--kit', path.join(FIXTURES, 'kit'), '--name', 'w1', '--then', 'pr'], said: [], outward: [], open: '[]', reply: () => undefined } as unknown as Setup
  const seat = (name: string): FakeSeat => fakeSeat(name, (req) => s.reply(req, name) ?? (req.label.startsWith('implementer') ? build(s) : { output: JSON.stringify(reviewOf({ verdict: 'approve', reviewedSha: head(s) })) }))
  s.claude = seat('claude')
  s.codex = seat('codex')
  process.env.CENTIMANUS_DATA = r.data
  process.env.CODEX_HOME = tmp('engine-codexhome-')
  const real = runIn(r.dir)
  Object.assign(seams, {
    seats: { claude: s.claude, codex: s.codex }, cli: (v: string) => `/bin/${v}`, signIn: signedIn, codexLimits: () => limits(Date.now(), 10, 10), codexLive: async () => null,
    say: (l: string) => s.said.push(l), err: (l: string) => s.said.push(l),
    push: (cmd: string, args: string[]) => {
      if (cmd !== 'gh' && args[0] !== 'push') return real(cmd, args)
      if (args[1] === 'list') return { status: 0, out: s.open }
      s.outward.push([cmd, ...args].join(' '))
      return { status: 0, out: cmd === 'gh' ? 'https://example.invalid/pull/7' : '' }
    },
  })
  return s
}
export const head = (r: Repo): string => sh(r.dir, 'rev-parse', 'HEAD')
export function build(r: Repo): FakeReply {
  sh(r.dir, 'commit', '-q', '--allow-empty', '-m', 'the task')
  return { output: COMPLETE }
}
export const text = (s: Setup): string => s.said.join('\n')
export const runs = (s: Setup): Array<{ p: Prior; lines: Line[] }> => [...text(s).matchAll(/^run (en_\w+)$/gm)].map((m) => {
  const p = readPrior(s.data, m[1] as string) as Prior
  return { p, lines: p.runDir ? readJournal(fs.readFileSync(path.join(p.runDir, JOURNAL_FILE), 'utf8')) : [] }
})
export const labels = (seat: FakeSeat): string[] => seat.calls.map((c) => c.label)
export const pushed = (s: Setup): string[] => [`git ${pushArgs(head(s), 'lane').join(' ')}`, 'gh pr create --fill --base main --head lane']
