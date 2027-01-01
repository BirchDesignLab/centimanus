// What the tests of --fallback share (#102): a run whose seats may go either way, on stand-ins, and a whole wave of
// two tasks. The repos are throwaway, and nothing is paid for.

import fs from 'node:fs'
import path from 'node:path'
import { JOURNAL_FILE, readJournal } from '../src/journal.ts'
import type { Line } from '../src/journal.ts'
import { preflight } from '../src/preflight.ts'
import type { Guard, Launch } from '../src/preflight.ts'
import { run } from '../src/runtime.ts'
import type { RunEnd, RunSpec, SeatMap, SeatRule } from '../src/runtime.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { FakeReply, FakeSeat } from '../src/seats/fake.ts'
import type { Limits } from '../src/seats/room.ts'
import type { SeatRequest } from '../src/seats/types.ts'
import { installedKit } from '../src/wave.ts'
import { fixture, guard, limits, repo, sh, tmp } from './helpers.ts'
import type { Repo } from './helpers.ts'
import { head, setup } from './review-rig.ts'
import type { Setup } from './review-rig.ts'

export const HOUR = 3_600_000
export const CODEX: SeatRule = { seat: 'codex', model: 'gpt-x', effort: 'high' }
export const OPUS: SeatRule = { seat: 'claude', model: 'opus', effort: 'high' }
// Labels that begin with r are Codex's, all else is Claude's, and each may go to the other.
export const BOTH: SeatMap = { default: { seat: 'claude' }, rules: { 'r*': CODEX }, claude: { fallback: { ...CODEX, model: 'gpt-y' } }, codex: { fallback: OPUS } }
export const free = (): Limits => limits(Date.now(), 10, 10)
export const farOff = (): Limits => limits(Date.now(), 10, 96)

export const check = (r: Repo, map: SeatMap, g: Partial<Guard> = {}, o: Partial<Launch> = {}) =>
  preflight({ script: fixture('labels.js'), args: r.args, seatMap: map, cap: 5, cwd: r.dir, runDir: r.runDir, seatNames: ['claude', 'codex'], ...o }, guard(r.data, { codexLimits: free, ...g }))


// ---------- a run ----------
export type Ran = { end: RunEnd; lines: Line[]; of: (type: string) => Line[]; logs: string; claude: FakeSeat; codex: FakeSeat; data: string }
export type Reply = (req: SeatRequest, nth: number) => FakeReply
export const ok: Reply = () => ({ output: 'ok' })
export const WALL = { claude: (until: number | null = null): FakeReply => ({ fail: 'refused', failure: 'exit', wall: { until } }), codex: (): FakeReply => ({ fail: "codex failed: You've hit your usage limit.", failure: 'exit' }) }
let made = 0
export async function start(o: { claude?: Reply; codex?: Reply; labels: string[]; script?: string; map?: SeatMap; codexLimits?: () => Limits; r?: Repo } & { own?: Partial<RunSpec> }): Promise<Ran> {
  const r = o.r ?? repo()
  const runId = o.own?.runId ?? `en_w${++made}`
  const dir = path.join(r.dir, 'sandbox', 'engine', runId)
  const [claude, codex] = [fakeSeat('claude', o.claude ?? ok), fakeSeat('codex', o.codex ?? ok)]
  const end = await run({
    runId, script: fixture(o.script ?? 'fan.js'), args: { labels: o.labels }, argsFile: null, seats: { claude, codex }, seatMap: o.map ?? BOTH, cap: 20, runDir: dir, cwd: r.dir,
    extraDirs: [], timeoutMs: 5000, say: () => {}, lookMs: 5, holdSpareMs: 5, guard: guard(r.data, { codexLimits: o.codexLimits ?? free }), ...o.own,
  })
  const lines = readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'))
  const of = (type: string) => lines.filter((l) => l.type === type)
  return { end, lines, of, logs: of('log').map((l) => String(l.message)).join('\n'), claude, codex, data: r.data }
}
export const scriptOf = (body: string): string => {
  const file = path.join(tmp('engine-script-'), 's.js')
  fs.writeFileSync(file, `export const meta = {\n  name: 's',\n}\n${body}\n`)
  return file
}
export const tries = (g: Ran, label: string): unknown[] => g.of('agent_reserved').filter((l) => l.label === label).map((l) => l.seat)


export const lastId = (): string => `en_w${made}`

// ---------- a whole wave ----------
// Two tasks, with the kit's labels: a gate, the implementer, its head check and the review of each.
export const TWO = `export const meta = {
  name: 'sdd-wave',
}
const tasks = []
for (const t of args.tasks) {
  const stop = (at) => ({ status: 'stopped', stop: { task: t.task, stopPoint: at }, tasks })
  if ((await agent('gate ' + t.task, { label: 'gate-0', model: 'haiku', effort: 'low' })) === null) return stop('gate')
  const done = await agent('build ' + t.task, { label: 'implementer', model: 'sonnet', effort: 'medium' })
  if (done === null) return stop('implementer')
  if ((await agent('is HEAD ' + done.head, { label: 'verify-head-impl', model: 'haiku' })) === null) return stop('verify-head')
  if ((await agent('review ' + done.head, { label: 'review', model: 'opus', effort: 'high' })) === null) return stop('review')
  tasks.push({ task: t.task, status: 'complete' })
}
return { status: 'complete', tasks }
`
// `from`: the vendor that refuses the first build, and all after it. By the time of the review it has room again.
export function waveOf(from: 'claude' | 'codex', linked: boolean): Setup {
  const s = setup(undefined, linked)
  fs.writeFileSync(path.join(installedKit(s.dir), 'sdd-wave.js'), TWO)
  fs.writeFileSync(s.plan, '# The plan\n\n### Task 1: Add the widget\n\nDo it.\n\n### Task 2: Wire the widget\n\nThen this.\n')
  s.argv = [...s.argv.map((a, i) => (s.argv[i - 1] === '--task' ? '1,2' : s.argv[i - 1] === '--cap' ? '20' : a)), '--fallback', ...(from === 'codex' ? ['--builds', 'codex'] : [])]
  let [gone, reviewing] = [false, false]
  s.reply = (req, on) => {
    if ((reviewing ||= /^Review /.test(req.prompt))) return undefined
    if (on === from && (gone || req.label === 'implementer')) {
      gone = true
      return WALL[from]()
    }
    if (req.label !== 'implementer') return { output: 'fine' }
    const n = sh(s.dir, 'rev-list', '--count', 'HEAD')
    fs.writeFileSync(path.join(s.dir, `task-${n}.txt`), 'made\n')
    if (/Engine note/.test(req.prompt)) return { output: { status: 'DONE', head: head(s), commits: [] } }
    sh(s.dir, 'add', '-A')
    sh(s.dir, 'commit', '-q', '-m', `by ${on}`)
    return { output: { status: 'DONE', head: head(s), commits: [{ sha: head(s), subject: `by ${on}` }] } }
  }
  return s
}
export const oks = (lines: Line[]): unknown[] => lines.filter((l) => l.type === 'agent_end' && l.ok === true).map((l) => l.key)
