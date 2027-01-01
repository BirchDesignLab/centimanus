// A build that a go-ahead works through, with nothing real in it: the real createGo and createAhead over an engine
// and an atlas that are made up here. The engine is no process. A start of it writes the run's journal as the
// engine does, and the run goes on until the test ends it. The atlas's view is its own code over the made-up facts.
// The clock is the test's: a minute is over when the test says so.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { TestContext } from 'node:test'
import type { PullRequest } from '../../conductor/src/facts.ts'
import { known } from '../../conductor/src/known.ts'
import type { Run } from '../../conductor/src/runs.ts'
import { createAhead, LOOK_MS } from '../src/ahead.ts'
import type { Engine, Ran } from '../src/child.ts'
import { createGo } from '../src/go.ts'
import type { Ahead, AheadLook, AheadLookAnswer, AheadStep, AheadWhat, WireAnswerResult, WorkProgramAnswer } from '../src/types.ts'
import { merged, NOW, open, run, step, viewWith } from './build-fixtures.ts'
import type { With } from './build-fixtures.ts'

export const KEY = 'k'.repeat(32)
export const DIGEST = `${'a'.repeat(64)}.${'b'.repeat(44)}`

// Two that can be worked on at once, one after the first, and one after both.
export const FOUR = [step('a'), step('b'), step('c', ['a']), step('d', ['b', 'c'])]

// How a run of the rig ends. `calls`: paid. `pr`: false for none. `runs`: more runs of the same launch, each with its
// paid calls: the review of a wave whose pull request it opens, else one that went on by itself. `is`: what the
// atlas reads of the run. `after`: once all of its runs are over, and right before its engine is.
export type End = { calls?: number; pr?: boolean; code?: number | null; runs?: number[]; is?: Partial<Run>; torn?: boolean; after?: () => void | Promise<void> }

type Out = { step: string; run: string; pid: number; args: string[]; exit: (code: number | null) => void }
const said = (v: unknown): Ran => ({ started: true, code: 0, stdout: typeof v === 'string' ? v : JSON.stringify(v), stderr: '', timedOut: false })

// `data`: the folder of another one, to be a second server over it.
export function rig(t: Pick<TestContext, 'after'>, o: { steps?: Record<string, unknown>[]; atOnce?: number; plan?: string; cap?: number; data?: string; port?: number; waitMs?: number } = {}) {
  const data = o.data ?? fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-ahead-'))
  if (o.data === undefined) t.after(() => fs.rmSync(data, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }))
  const briefs = path.join(data, 'briefs')
  fs.mkdirSync(briefs, { recursive: true })
  const brief = (id: string): string => path.join(briefs, `${id}.md`)
  const steps = (o.steps ?? FOUR).map((s) => {
    if (s.kind !== 'session') return s
    fs.writeFileSync(brief(String(s.id)), `# ${String(s.id)}\n`)
    return { on: 'codex', cap: o.cap ?? 3, then: 'pr', brief: brief(String(s.id)), ...s }
  })
  const plan = path.join(briefs, 'plan.md')
  fs.writeFileSync(plan, '# The plan\n')

  let at = NOW
  // What the made-up world is like. A test changes it as it goes.
  const world = {
    prs: [] as PullRequest[] | string,
    // By the number of a pull request that is open.
    standings: {} as NonNullable<With['standings']>,
    runs: {} as Record<string, Run[] | string>,
    held: {} as Record<string, string>,
    done: [] as string[],
    rulings: [] as string[],
    tips: {} as Record<string, string>,
    version: 1,
    problem: undefined as string | undefined,
    // In place of the view: what the server's own read came to.
    answer: null as WorkProgramAnswer | null,
    // What the engine says of a launch, over what is said by itself.
    look: {} as Record<string, unknown>,
    seats: null as string[] | null,
    small: undefined as unknown,
    // What the wire says of any key.
    key: null as (() => WireAnswerResult) | null,
    ask: null as ((args: string[]) => Ran | null | Promise<Ran | null>) | null,
    // Right after the atlas was asked: what is so when it is asked again.
    read: null as (() => void | Promise<void>) | null,
    // In place of all of the read.
    anew: null as (() => Promise<WorkProgramAnswer>) | null,
    // What a start comes to: a run, no run and why, or an engine that cannot be started.
    start: 'run' as 'run' | 'silent' | { code: number; err: string } | { error: string },
  }
  const view = (): With => ({ steps, atOnce: o.atOnce ?? 2, prs: world.prs, standings: world.standings, runs: world.runs, held: world.held, done: world.done, rulings: world.rulings, tips: world.tips, version: world.version, ...(world.problem === undefined ? {} : { problem: world.problem }), ...(o.plan === undefined ? {} : { plan }) })

  const seen = { reads: 0, notified: 0, asks: [] as string[][], starts: [] as string[][] }
  const outs: Out[] = []
  // The engines that named no run, each by what ends it.
  const silent: ((code: number | null) => void)[] = []
  let made = 0
  const valueOf = (args: string[], flag: string): string | null => (args.includes(flag) ? (args[args.indexOf(flag) + 1] ?? null) : null)
  const seatsOf = (args: string[]): string[] => world.seats ?? [`every label: ${valueOf(args, '--on') ?? 'claude'}, permission mode auto`, 'limits in force: 90']
  // As engine/test/seatsonly.test.ts holds it to be for a kit where both vendors build.
  const smallOf = (args: string[]): number => (args[0] === 'wave' ? (valueOf(args, '--then') === 'pr' ? 3 : 1) : Number(valueOf(args, '--on') === 'claude' || args.includes('--fallback')))
  const stepIn = (args: string[]): string => /example-b-([^/\\]+)$/.exec(valueOf(args, '--repo') ?? '')?.[1] ?? assert.fail(args.join(' '))
  const dir = path.join(data, 'engine-runs')
  const journal = (id: string): string => path.join(data, 'folders', id, 'journal.jsonl')
  const put = (id: string, ...lines: Record<string, unknown>[]): void => {
    const had = fs.existsSync(journal(id)) ? fs.readFileSync(journal(id), 'utf8').trim().split('\n').length : 0
    fs.appendFileSync(journal(id), lines.map((l, i) => `${JSON.stringify({ seq: had + i + 1, t: new Date(at).toISOString(), ...l })}\n`).join(''))
  }
  // A run as the engine registers it: its id has the time it was made in it.
  const begin = (pid: number, cwd: string, more: Record<string, unknown> = {}): string => {
    const id = `en_${at.toString(36).padStart(8, '0')}${String(++made).padStart(8, '0')}`
    fs.mkdirSync(path.dirname(journal(id)), { recursive: true })
    fs.mkdirSync(dir, { recursive: true })
    put(id, { type: 'run_start', runId: id, script: 'brief.js', cwd, cap: 3, pid, ...more })
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ runId: id, runDir: path.dirname(journal(id)), repo: cwd }))
    return id
  }
  const pay = (id: string, calls: number, what = 'complete'): void => put(id, ...Array.from({ length: calls }, () => ({ type: 'agent_reserved', label: 'x' })), { type: 'run_end', how: 'returned', next: 'nothing', outcome: { what } })

  const engine: Engine = {
    async ask(args) {
      seen.asks.push(args)
      const own = await world.ask?.(args)
      if (own) return own
      if (args[0] === 'folder') return said({ folder: valueOf(args, '--at'), made: true, from: 'origin/main' })
      const cap = Number(valueOf(args, '--cap'))
      if (args.includes('--seats-only')) return said({ seats: seatsOf(args), cap, small: world.small ?? smallOf(args), problems: [] })
      if (args.includes('--show')) return said({ digest: DIGEST, title: 't', name: null, repo: 'r', branch: 'b', head: null, cap, follows: null, then: valueOf(args, '--then'), wait: false, seats: seatsOf(args), problems: [], notes: [], notChecked: [], room: [], ...world.look })
      return assert.fail(`the engine was asked ${args.join(' ')}`)
    },
    async start(args, files) {
      seen.starts.push(args)
      const how = world.start
      if (typeof how === 'object' && 'error' in how) return { ok: false, error: how.error }
      fs.writeFileSync(files.out, '')
      fs.writeFileSync(files.err, typeof how === 'object' ? how.err : '')
      const pid = 700_000_000 + seen.starts.length
      if (how === 'silent') return { ok: true, pid, exited: new Promise((exit) => silent.push(exit)) }
      if (typeof how === 'object') return { ok: true, pid, exited: Promise.resolve(how.code) }
      const id = stepIn(args)
      const runId = begin(pid, String(valueOf(args, '--repo')), args[0] === 'wave' ? { script: 'C:\\kit\\sdd-wave.js' } : {})
      fs.writeFileSync(valueOf(args, '--run-id-file') as string, `${runId}\n`)
      world.runs[id] = [run(runId)]
      return { ok: true, pid, exited: new Promise((exit) => outs.push({ step: id, run: runId, pid, args, exit })) }
    },
  }

  const work = {
    anew: async (): Promise<WorkProgramAnswer> => {
      seen.reads++
      if (world.anew) return world.anew()
      const now = world.answer ?? { known: true, at, view: viewWith(view()), failed: null }
      await world.read?.()
      return now
    },
    forget: () => {},
  }
  let timer: { ms: number; fn: () => void } | null = null
  const make = () => {
    const go = createGo({
      data, db: path.join(data, 'records.db'), engine, work,
      conduct: async (args) => assert.fail(`the conductor was asked ${args.join(' ')}`),
      key: async (key) => world.key?.() ?? (key === KEY ? { ok: true } : { ok: false, error: 'that is not the key', key: true }),
      runs: { waits: () => 'no', known: () => true, over: () => true, left: async () => ({ left: '' }), look: () => {} },
      now: () => at,
      waitMs: o.waitMs ?? 300,
    })
    const ahead = createAhead({
      data, port: o.port ?? 7001, engine, work, way: go.way, now: () => at, onChange: () => void seen.notified++,
      later: (ms, fn) => {
        assert.equal(timer, null, 'one look to come')
        const mine = (timer = { ms, fn })
        return () => void (timer === mine && (timer = null))
      },
    })
    return { go, ahead }
  }
  const { go, ahead } = make()

  const until = async (what: string, is: () => boolean): Promise<void> => {
    for (const end = performance.now() + 10_000; !is(); await new Promise((r) => setImmediate(r))) assert.ok(performance.now() < end, `${what}: ${JSON.stringify(ahead.read(), null, 1)}`)
  }
  const state = (): Ahead => ahead.read() ?? assert.fail('there is no go-ahead')
  // Until it has looked and waits for its next look, or is over.
  const settled = (): Promise<void> => until('it did not settle', () => timer !== null || !state().live || state().other !== null)

  // The time to its next look goes by, `ms` of it.
  const next = async (): Promise<{ ms: number; a: Ahead }> => {
    const mine = timer ?? assert.fail('no look is to come')
    timer = null
    at += mine.ms
    mine.fn()
    await settled()
    return { ms: mine.ms, a: state() }
  }

  const what = (over: Partial<AheadWhat> = {}): AheadWhat => ({ project: 'example', program: 'site', steps: steps.filter((s) => s.kind !== 'you').map((s): AheadStep => ({ id: String(s.id) })), cap: 24, hours: 6, ...over })
  const look = (over: Partial<AheadWhat> = {}, key = KEY): Promise<AheadLookAnswer> => ahead.look({ key, what: what(over) })
  const looked = async (over: Partial<AheadWhat> = {}): Promise<{ look: AheadLook; ticket: string }> => {
    const l = await look(over)
    return l.ok ? l : assert.fail(l.error)
  }
  return {
    data, steps, briefs, brief, plan, world, seen, outs, silent, go, ahead, make, state, settled, until, what, look, looked, begin, pay, put, journal,
    file: path.join(data, 'go', 'ahead.json'),
    clock: () => at,
    view: () => viewWith(view()),
    later: (ms: number) => void (at += ms),
    /** The yes, and the first look that follows it. */
    async yes(over: Partial<AheadWhat> = {}): Promise<Ahead> {
      const { ticket } = await looked(over)
      const a = await ahead.start({ key: KEY, ticket })
      assert.ok(a.ok, JSON.stringify(a))
      await settled()
      return state()
    },
    /** A minute goes by, and with it the time to its next look. */
    async minute(): Promise<Ahead> {
      assert.equal(timer?.ms, LOOK_MS, 'the next look is in a minute')
      return (await next()).a
    },
    next,
    ticking: () => timer !== null,
    started: () => state().started.map((r) => r.step),
    /** The run of a step ends, and so does its engine. */
    async finish(id: string, end: End = {}): Promise<Ahead> {
      const i = outs.findIndex((x) => x.step === id)
      const [x] = outs.splice(i, 1)
      if (i === -1 || !x) return assert.fail(`no run of ${id} is out`)
      at += 1000
      const reviews = x.args[0] === 'wave' && valueOf(x.args, '--then') === 'pr'
      pay(x.run, end.calls ?? 1, end.runs && !reviews ? 'stopped' : 'complete')
      if (end.torn) fs.writeFileSync(journal(x.run), 'x\n')
      for (const calls of end.runs ?? []) pay(begin(x.pid, 'r', reviews ? { script: 'branch-review.js' } : { ...(x.args[0] === 'wave' ? { script: 'sdd-wave.js' } : {}), follows: x.run }), calls)
      await end.after?.()
      world.runs[id] = [run(x.run, { ended: known(true), how: known('returned'), what: known('complete'), ownerAlive: known(false), ...end.is })]
      if (end.pr !== false && typeof world.prs !== 'string') world.prs = [...world.prs, open(made, `b-${id}`)]
      const entry = state().started.find((r) => r.run === x.run)
      timer = null
      x.exit(end.code === undefined ? 0 : end.code)
      await until('the end was not seen', () => entry?.out !== true)
      await settled()
      return state()
    },
    /** The person merges a step's pull request. */
    merge(id: string): void {
      if (typeof world.prs !== 'string') world.prs = world.prs.map((p) => (p.headRefName === `b-${id}` ? merged(p.number, p.headRefName) : p))
    },
  }
}
export type Rig = ReturnType<typeof rig>
