// --fallback either way round (#102): where a vendor has no room, at the launch, at a call or by a refusal for
// usage, its seats go to the other for the rest of the run, once. And a read-only Claude seat (#103). The seats
// are stand-ins, the repos are throwaway, and nothing is paid for.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { briefSeatMap, parseBrief } from '../src/brief.ts'
import { callsOut, keepClaudeLimits } from '../src/budget.ts'
import { readPrior } from '../src/continue.ts'
import type { Prior } from '../src/continue.ts'
import { JOURNAL_FILE, readJournal } from '../src/journal.ts'
import type { Line } from '../src/journal.ts'
import { describeSeats, seatsFor } from '../src/launch.ts'
import { branchCommand, briefCommand, continueCommand, reviewCommand, seams, waveCommand } from '../src/main.ts'
import { preflight, swapSeats } from '../src/preflight.ts'
import type { Guard, Launch } from '../src/preflight.ts'
import { ruleFor, run } from '../src/runtime.ts'
import type { Fallback, RunEnd, RunSpec, SeatMap, SeatRule } from '../src/runtime.ts'
import { BRIEF_SCRIPT, headOf } from '../src/seatcommit.ts'
import { taskDispatch } from '../src/kit.ts'
import { kitSeats } from '../src/seats/defaults.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { FakeReply, FakeSeat } from '../src/seats/fake.ts'
import type { Limits } from '../src/seats/room.ts'
import { CLAUDE_FALLBACK, CODEX_BUILD, CODEX_FALLBACK, CODEX_REVIEW_SEAT, CODEX_SEAT } from '../src/seats/tiers.ts'
import type { SeatRequest } from '../src/seats/types.ts'
import { VENDORS } from '../src/seats/vendors.ts'
import { installedKit } from '../src/wave.ts'
import { engineBooks } from '../../server/src/engine-run.ts'
import { fixture, guard, limits, repo, sh, signedIn, tmp } from './helpers.ts'
import type { Repo } from './helpers.ts'
import { head, labels, pushed, runs, setup, text } from './review-rig.ts'
import type { Setup } from './review-rig.ts'
import { lane } from './review-shape.ts'
import { flags, lookAt, paid, world } from './show-world.ts'
import type { World } from './show-world.ts'

beforeEach(() => {
  for (const k of Object.keys(seams)) delete seams[k as keyof typeof seams]
})

const HOUR = 3_600_000
const CODEX: SeatRule = { seat: 'codex', model: 'gpt-x', effort: 'high' }
const OPUS: SeatRule = { seat: 'claude', model: 'opus', effort: 'high' }
// Labels that begin with r are Codex's, all else is Claude's, and each may go to the other.
const BOTH: SeatMap = { default: { seat: 'claude' }, rules: { 'r*': CODEX }, claude: { fallback: { ...CODEX, model: 'gpt-y' } }, codex: { fallback: OPUS } }
const free = (): Limits => limits(Date.now(), 10, 10)
const farOff = (): Limits => limits(Date.now(), 10, 96)

// ---------- where each seat goes ----------
test('a kit run whose Claude has no room goes to Codex by role: what builds or fixes to the build seat, the reviewer to the review seat, all else by its tier', () => {
  const map = kitSeats('sdd-task', { builds: 'claude-only', fallback: true }) as SeatMap
  const got = swapSeats(map, 'claude', CODEX_FALLBACK)
  for (const l of ['implementer', 'implementer-retry', 'fixer', 'fixer-pre', 'fixer-r1', 'fixer-r3', 'fixer-retry']) assert.deepEqual(ruleFor(got, l), CODEX_BUILD, l)
  for (const l of ['review', 'reviewer', 'reviewer-deep-retry']) assert.deepEqual(ruleFor(got, l), CODEX_REVIEW_SEAT, l)
  for (const l of ['gate-0', 'committer-r1', 'ruler-review', 're-review-r1', 're-reviewer', 'verify-head-impl', 'checker', 'another']) assert.deepEqual(ruleFor(got, l), CODEX_SEAT, l)
  // A brief has no role: it goes to Codex's own default for one.
  const brief = briefSeatMap(parseBrief(['b.md', '--on', 'claude', '--repo', 'r', '--cap', '1'], { readFile: () => 'x', readStdin: () => '' }), true)
  assert.deepEqual(brief.claude?.fallback, { seat: 'codex', ...VENDORS.codex.models.brief })
})

test('each vendor with a seat gets its fallback, and nothing is in the map without --fallback', () => {
  for (const [builds, claude, codex] of [['claude', true, true], ['codex', true, true], ['claude-only', true, false], ['codex-only', false, true]] as const) {
    const map = seatsFor('sdd-wave', null, true, builds).map
    assert.deepEqual([map.claude?.fallback, map.codex?.fallback], [claude ? CODEX_FALLBACK : undefined, codex ? CLAUDE_FALLBACK : undefined], builds)
    assert.doesNotMatch(JSON.stringify(seatsFor('sdd-wave', null, false, builds).map), /fallback/)
  }
})

test("giving seats away changes that vendor's labels and no other, whatever rules overlap", () => {
  const maps: SeatMap[] = [
    {}, { default: CODEX }, { rules: { 'fix*': CODEX, 'fixer-r1': { seat: 'claude', model: 'haiku' }, 'rev*': { seat: 'claude' }, review: CODEX } },
    { default: CODEX, rules: { 'i*': { seat: 'claude' }, 'fixer-*': { seat: 'claude' } } },
  ]
  const fallbacks: Fallback[] = [CODEX_FALLBACK, { ...CODEX, rules: { 'fixer-r*': CODEX_BUILD, 'fix*': CODEX_SEAT, 'implementer-retry': CODEX_REVIEW_SEAT } }]
  const all = ['implementer', 'implementer-retry', 'fixer', 'fixer-pre', 'fixer-r1', 'fixer-r2', 'fix', 'review', 'reviewer', 'rev', 're-review-r1', 'gate-0', 'i']
  for (const map of maps) for (const to of fallbacks) for (const l of all) {
    const { rules, ...rest } = to
    const was = ruleFor(map, l)
    assert.deepEqual(ruleFor(swapSeats(map, 'claude', to), l), was.seat === 'claude' ? ruleFor({ default: rest, rules: rules ?? {} }, l) : was, `${l} of ${JSON.stringify(map)}`)
  }
})

// ---------- at the launch ----------
const check = (r: Repo, map: SeatMap, g: Partial<Guard> = {}, o: Partial<Launch> = {}) =>
  preflight({ script: fixture('labels.js'), args: r.args, seatMap: map, cap: 5, cwd: r.dir, runDir: r.runDir, seatNames: ['claude', 'codex'], ...o }, guard(r.data, { codexLimits: free, ...g }))

test('a launch with no Claude room goes to Codex, which is then asked for its program, sign-in and room; with --wait, or figures that are old or not there, it stays', async () => {
  const map: SeatMap = { default: { seat: 'claude' }, claude: { fallback: CODEX } }
  const r = repo()
  const asked: string[] = []
  const g: Partial<Guard> = { onSignIn: (v) => void asked.push(v) }
  keepClaudeLimits(r.data, limits(Date.now(), 95, 20))
  const got = await check(r, map, g)
  assert.deepEqual([got.reasons, got.fell, got.fallback, got.sameVendor, got.seatMap.default, got.codex?.ok, got.claude?.ok], [[], ['claude'], true, true, CODEX, true, false])
  assert.deepEqual(asked, ['claude', 'codex'])
  // What stands in the way there is a refusal, as for any seat.
  const out = { ...signedIn, proc: async (b: string, args: string[], p: never) => (args[0] === 'login' ? { started: true, timedOut: false, ms: 1, code: 1, stdout: '', stderr: 'Not logged in\n' } : signedIn.proc?.(b, args, p)) } as typeof signedIn
  assert.match((await check(r, map, { signIn: out })).reasons.join('\n'), /codex login/)
  assert.match((await check(r, map, { cli: (s) => (s === 'codex' ? null : 'x') })).reasons.join('\n'), /"codex" command-line program was not found/)
  const waits = await check(r, map, {}, { waitMs: 5 * HOUR })
  assert.deepEqual([waits.reasons, waits.fell, waits.seatMap], [[], [], map])
  // Figures that are not known, or of windows that have reset since, are no reason to go.
  for (const figures of [null, limits(Date.now() - 60 * HOUR, 99, 99)]) {
    const o = repo()
    if (figures) keepClaudeLimits(o.data, figures)
    const c = await check(o, map)
    assert.deepEqual([c.reasons, c.fell, c.notes], [[], [], []])
  }
  // One that would be in the way later in the run is said, and refuses nothing.
  const later = await check(repo(), map, { signIn: out })
  assert.deepEqual([later.reasons, later.fell], [[], []])
  assert.match(later.notes.join('\n'), /^the fallback goes to Codex, and no call could be made there now: .*codex login/)
})

test('with room on neither, a launch is refused either way round and says both, and nothing goes back', async () => {
  const r = repo()
  keepClaudeLimits(r.data, limits(Date.now(), 95, 20))
  const full = { codexLimits: () => limits(Date.now(), 97, 20) }
  for (const [map, first, last] of [[{ default: { seat: 'claude' }, claude: { fallback: CODEX }, codex: { fallback: OPUS } }, 'Claude', 'Codex'], [BOTH, 'Codex', 'Claude'], [{ default: CODEX, codex: { fallback: OPUS } }, 'Codex', 'Claude']] as Array<[SeatMap, string, string]>) {
    const c = await check(r, map, full)
    assert.equal(c.reasons.length, 1, c.reasons.join('\n'))
    assert.match(c.reasons[0] as string, new RegExp(`^${last}'s five-hour window is at 9\\d percent, over 90, and ${first}'s seats came to it, since ${first} has no room either \\(${first}'s five-hour window is at 9\\d percent`))
    assert.deepEqual([c.fell, c.roomRefused?.map((x) => x.vendor)], [[first.toLowerCase()], [last.toLowerCase()]])
  }
})

test("Claude's ping that shows a full window has been paid for, and the launch goes to Codex; the ping is said", async () => {
  const r = repo()
  let pings = 0
  const c = await check(r, { default: { seat: 'claude' }, claude: { fallback: CODEX } }, { ping: async () => {
    pings += 1
    keepClaudeLimits(r.data, limits(Date.now(), 95, 20))
    return { ok: true, limits: null, ms: 1, costUsd: 0.01 }
  } })
  assert.deepEqual([c.reasons, c.fell, pings, c.notes.length], [[], ['claude'], 1, 1])
  assert.match(c.notes[0] as string, /Haiku/)
})

test('a fallback that cannot be is refused before anything: Codex with no model, a rule of it that leads back, and the call a branch changed does not go', async () => {
  const r = repo()
  assert.match((await check(r, { claude: { fallback: { seat: 'codex' } } })).reasons.join('\n'), /rule "claude\.fallback" gives a seat to "codex" without naming a model/)
  assert.match((await check(r, { claude: { fallback: { ...CODEX, rules: { a: { seat: 'claude' } } } } })).reasons.join('\n'), /names Claude as Claude's own fallback/)
  assert.match((await check(r, { claude: { fallback: { ...CODEX, rules: { a: { seat: 'codex', tier: 'tpo' as 'top' } } } } })).reasons.join('\n'), /rule "claude\.fallback\.a" names a tier that does not exist/)
  keepClaudeLimits(r.data, limits(Date.now(), 95, 20))
  const c = await check(r, { default: CODEX, claude: { fallback: CODEX }, calls: { k1: OPUS } })
  assert.match(c.reasons.join('\n'), /the call this run changes is on Claude, which never goes to a fallback/)
  const said = describeSeats({ default: { seat: 'claude' }, claude: { fallback: CODEX }, calls: { k1: OPUS } }, { cap: 1, lean: true, from: 'branch' }).join('\n')
  assert.match(said, /the changed call k1: claude opus\/high, .*it never goes to a fallback/)
  assert.match(said, /^if Claude has no room later in the run, the other calls go to the fallback/m)
})

// ---------- in the middle of a run ----------
type Ran = { end: RunEnd; lines: Line[]; of: (type: string) => Line[]; logs: string; claude: FakeSeat; codex: FakeSeat; data: string }
type Reply = (req: SeatRequest, nth: number) => FakeReply
const ok: Reply = () => ({ output: 'ok' })
const WALL = { claude: (until: number | null = null): FakeReply => ({ fail: 'refused', failure: 'exit', wall: { until } }), codex: (): FakeReply => ({ fail: "codex failed: You've hit your usage limit.", failure: 'exit' }) }
let made = 0
async function start(o: { claude?: Reply; codex?: Reply; labels: string[]; script?: string; map?: SeatMap; codexLimits?: () => Limits; r?: Repo } & { own?: Partial<RunSpec> }): Promise<Ran> {
  const r = o.r ?? repo()
  const runId = `en_w${++made}`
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
const scriptOf = (body: string): string => {
  const file = path.join(tmp('engine-script-'), 's.js')
  fs.writeFileSync(file, `export const meta = {\n  name: 's',\n}\n${body}\n`)
  return file
}
const tries = (g: Ran, label: string): unknown[] => g.of('agent_reserved').filter((l) => l.label === label).map((l) => l.seat)

test('at a call: a Claude window past the longest wait sends its seats to Codex, and when Codex has none either the run ends with nothing paid to find that out', async () => {
  const fills: Reply = (_q, n) => ({ output: 'ok', ...(n === 1 ? { limits: farOff() } : {}) })
  const fell = await start({ labels: ['a', 'b', 'c'], script: 'labels.js', claude: fills })
  assert.equal(fell.end.how, 'returned')
  assert.deepEqual([labels(fell.claude), fell.codex.calls.map((c) => [c.label, c.model])], [['a'], [['b', 'gpt-y'], ['c', 'gpt-y'], ['agent-4', 'gpt-y']]])
  assert.match(fell.logs, /^Claude's weekly window is at 96 percent, over 90: Claude's seats go to the fallback \(codex gpt-y\/high\) for the rest of the run, so its checks may be same-vendor from here$/m)

  let codex = free
  const none = await start({ labels: ['a', 'b'], script: 'labels.js', claude: (q, n) => {
    codex = farOff
    return fills(q, n)
  }, codexLimits: () => codex() })
  assert.equal(none.end.how, 'interrupted')
  assert.match(String((none.end as { reason?: string }).reason), /^Codex's weekly window is at 96 percent, over 90 \(Claude has no room either, and its seats came here\), until /)
  assert.deepEqual([labels(none.claude), none.codex.calls.length, none.of('agent_reserved').length], [['a'], 0, 1])
})

for (const [from, to] of [['claude', 'codex'], ['codex', 'claude']] as const) {
  const name = VENDORS[from].name
  const its = from === 'claude' ? ['a1', 'a2', 'a3'] : ['r1', 'r2', 'r3']
  const others = from === 'claude' ? 'r9' : 'a9'

  test(`a refusal for usage among parallel calls: each of ${name}'s goes over once, the other's own call is let be, and nothing comes back`, async () => {
    // All are out before the first is refused, and each comes back in its own time.
    const refused: Reply = (q) => ({ ...WALL[from](), afterMs: 40 * Number(q.label.at(-1)) })
    const got = await start({ labels: [...its, others], [from]: refused, [to]: (q: SeatRequest) => ({ output: q.label, afterMs: q.label === others ? 200 : 0 }) })
    assert.deepEqual(got.end, { how: 'returned', result: [...its, others] })
    for (const l of its) assert.deepEqual(tries(got, l), [from, to], l)
    assert.deepEqual(tries(got, others), [to])
    assert.deepEqual([callsOut(got.data, 'claude', Date.now()), callsOut(got.data, 'codex', Date.now())], [0, 0], 'no mark of a call is left behind')
  })

  test(`${name}'s refused call finds the other refusing too: it waits there as with no fallback, says both, and never goes back`, async () => {
    // Codex's reset is in its figures, Claude's in its refusal.
    let codex = free
    const soon = (): Limits => limits(Date.now(), 10, 10, 0, 60)
    const once = (reply: () => FakeReply): Reply => (q, n) => {
      if (n > 1) return { output: 'ok' }
      if (to === 'codex') codex = () => ({ ...soon(), windows: soon().windows.map((w) => ({ ...w, usedPercent: 100, resetsAt: Date.now() + 60 })) })
      setTimeout(() => (codex = free), 50)
      return reply()
    }
    const got = await start({ labels: [its[0] as string], [from]: () => WALL[from](), [to]: once(() => WALL[to](Date.now() + 60)), codexLimits: () => codex() })
    assert.deepEqual(got.end, { how: 'returned', result: ['ok'] }, got.logs)
    assert.deepEqual(tries(got, its[0] as string), [from, to, to])
    assert.match(got.logs, new RegExp(`^${VENDORS[to].name} refused "\\w+" for usage \\(${name} has no room either, and its seats came here\\): the call is held until `, 'm'))
  })

  test(`${name}'s refused call finds no room at the other: no attempt is paid there, and the run ends to be gone on from`, async () => {
    const r = repo()
    let codex = free
    const got = await start({ r, labels: [its[0] as string], [from]: () => {
      if (to === 'codex') codex = farOff
      else keepClaudeLimits(r.data, farOff())
      return WALL[from]()
    }, codexLimits: () => codex() })
    assert.equal(got.end.how, 'interrupted')
    assert.match(String((got.end as { reason?: string }).reason), new RegExp(`${VENDORS[to].name}'s weekly window .*${name} has no room either`))
    assert.deepEqual(tries(got, its[0] as string), [from])
  })
}

test('a call that waits at a window goes along when another call sends the seats away', async () => {
  const r = repo()
  const near = (): Limits => limits(Date.now(), 95, 10)
  // The first is out before the window fills, and is refused while the last waits for it. Two go at once.
  const claude: Reply = () => {
    keepClaudeLimits(r.data, near())
    return { ...WALL.claude(), afterMs: 300 }
  }
  const got = await start({ r, labels: ['a1', 'r0', 'a2'], claude, codex: () => ({ output: 'ok', afterMs: 20 }), own: { maxAtOnce: 2 } })
  assert.deepEqual(got.end, { how: 'returned', result: ['ok', 'ok', 'ok'] })
  assert.match(got.logs, /"a2" waits: Claude's five-hour window is at 95 percent/)
  assert.deepEqual([tries(got, 'a1'), tries(got, 'a2')], [['claude', 'codex'], ['codex']])
})

test('without a fallback a refused Claude call waits as before, and goes nowhere', async () => {
  const got = await start({ labels: ['a1'], map: { default: { seat: 'claude' }, rules: { 'r*': CODEX } }, claude: (_q, n) => (n === 1 ? WALL.claude(Date.now() + 30) : { output: 'ok' }) })
  assert.deepEqual([got.end, tries(got, 'a1')], [{ how: 'returned', result: ['ok'] }, ['claude', 'claude']])
  assert.doesNotMatch(got.logs, /either|fallback/)
})

for (const builds of ['claude', 'claude-only', 'codex', 'codex-only'] as const) test(`what the look says each role goes to is what the other vendor is sent: --builds ${builds}`, async () => {
  const roles = taskDispatch({}, { task: 1, budget: 'strict', commit: 'controller', maxRounds: 5 }, { commitModes: true, committerRounds: true })
  const asks = roles.flatMap((d) => d.labels.filter((l) => !l.endsWith('-retry')).map((label) => ({ role: d.role, label, model: d.model, effort: d.effort })))
  const script = path.join(tmp('engine-script-'), 'all.js')
  fs.writeFileSync(script, "export const meta = {\n  name: 'all',\n}\nfor (const a of args.asks) await agent(a.role + ' ' + a.label, { label: a.label, model: a.model, ...(a.effort ? { effort: a.effort } : {}) })\n")
  for (const from of ['claude', 'codex'] as const) {
    const { map } = seatsFor('sdd-task', null, true, builds)
    if (!map[from]?.fallback) continue
    const said = describeSeats(map, { cap: 1, lean: true, from: 'kit default', dispatched: [{ who: 'task 1', roles }] })
    const at = said.findIndex((l) => l.startsWith(`with the fallback, when ${VENDORS[from].name} has no room`))
    const end = said.findIndex((l, i) => i > at && !l.startsWith(' '))
    const shown = new Map(said.slice(at + 1, end < 0 ? undefined : end).flatMap((l) => {
      const m = /^ +(\w+) \((.*?)\): (\w+) ([\w.-]+)(?:\/(\w+))?/.exec(l)
      return m ? (m[2] as string).split(', ').map((label): [string, string] => [`${m[1]} ${label}`, [m[3], m[4], m[5] ?? 'none'].join(' ')]) : []
    }))
    const got = await start({ labels: [], map, [from]: () => WALL[from](), own: { script, args: { asks }, cap: 200 } })
    assert.equal(got.end.how, 'returned')
    const sent = got.of('agent_reserved').filter((l) => l.seat !== from)
    assert.ok(sent.length > 0 && at > 0)
    const calls = (from === 'claude' ? got.codex : got.claude).calls
    assert.equal(calls.length, asks.length, 'from the first of its own on, and the other has the rest')
    for (const c of calls) assert.equal([from === 'claude' ? 'codex' : 'claude', c.model, c.effort ?? 'none'].join(' '), shown.get(c.prompt.split('\n')[0] as string), `${builds}, ${from}: ${c.prompt}`)
  }
})

// ---------- what hangs on whose seat it is ----------
// A script of one call under one label, whose seat is refused and goes to the other vendor in the middle. The seat
// that gets it writes a file and, when nobody told it not to, commits.
async function built(from: 'claude' | 'codex', linked: boolean, label: string, args: Record<string, unknown> = {}): Promise<Ran & { cwd: string; was: string }> {
  const r = lane(linked)
  const script = path.join(tmp('engine-script-'), 'one.js')
  fs.writeFileSync(script, `export const meta = {\n  name: 'one',\n}\nreturn await agent('do it', { label: ${JSON.stringify(label)}, model: 'sonnet', effort: 'medium' })\n`)
  const does: Reply = (q) => {
    fs.writeFileSync(path.join(r.dir, 'made.txt'), 'made\n')
    if (/Engine note/.test(q.prompt)) return { output: label.startsWith('committer') ? { committed: true, sha: '', subject: 's', committedFiles: [], ignored: [], failed: [], problem: '' } : { status: 'DONE', head: head(r), commits: [] } }
    sh(r.dir, 'add', '-A')
    sh(r.dir, 'commit', '-q', '-m', 'by the seat')
    return { output: { status: 'DONE', head: head(r), commits: [{ sha: head(r), subject: 'by the seat' }] } }
  }
  const to = from === 'claude' ? 'codex' : 'claude'
  const map = { default: from === 'claude' ? { seat: 'claude' } : CODEX, [from]: { fallback: from === 'claude' ? CODEX : OPUS } } as SeatMap
  const was = head(r)
  const got = await start({ r, labels: [], map, [from]: () => WALL[from](), [to]: does, own: { script, args, seatCommits: linked } })
  return { ...got, cwd: r.dir, was }
}

test("a Claude seat's build work that goes to Codex in a linked worktree is committed by the engine, and its reply names the commit; in a plain checkout Codex commits", async () => {
  for (const [label, args] of [['implementer', {}], ['fixer-r1', {}], ['committer', { commit: 'controller' }]] as const) {
    const got = await built('claude', true, label, args)
    const result = (got.end as { result: Record<string, unknown> }).result
    assert.doesNotMatch(got.claude.calls[0]?.prompt ?? '', /Engine note/, label)
    assert.match(got.codex.calls[0]?.prompt ?? '', /Engine note/, label)
    assert.notEqual(headOf(got.cwd), got.was, label)
    assert.equal(sh(got.cwd, 'log', '-1', '--format=%s'), `${label}: changes made by a Codex seat, committed by the engine`)
    assert.equal(result.sha ?? result.head, headOf(got.cwd), label)
    assert.deepEqual(got.of('seat_commit').map((l) => l.ok), [true], label)
  }
  // In controller mode what the implementer made is the committer's, on either vendor.
  assert.deepEqual((await built('claude', true, 'implementer', { commit: 'controller' })).of('seat_commit'), [])
  const plain = await built('claude', false, 'implementer')
  assert.doesNotMatch(plain.codex.calls[0]?.prompt ?? '', /Engine note/)
  assert.deepEqual([plain.of('seat_commit'), sh(plain.cwd, 'log', '-1', '--format=%s')], [[], 'by the seat'])
})

test("a Codex seat's build work that goes to Claude in a linked worktree is Claude's own to commit", async () => {
  const got = await built('codex', true, 'implementer')
  assert.match(got.codex.calls[0]?.prompt ?? '', /Engine note/)
  assert.doesNotMatch(got.claude.calls[0]?.prompt ?? '', /Engine note/)
  assert.deepEqual([got.of('seat_commit'), sh(got.cwd, 'log', '-1', '--format=%s')], [[], 'by the seat'])
})

test('a seat that was refused after it had committed: what Codex makes after it is still committed by the engine', async () => {
  const r = lane(true)
  const map: SeatMap = { default: { seat: 'claude' }, claude: { fallback: CODEX } }
  const script = path.join(tmp('engine-script-'), 'one.js')
  fs.writeFileSync(script, "export const meta = {\n  name: 'one',\n}\nreturn await agent('do it', { label: 'implementer' })\n")
  const got = await start({ r, labels: [], map, own: { script, seatCommits: true }, claude: () => {
    sh(r.dir, 'commit', '-q', '--allow-empty', '-m', 'half of it')
    return WALL.claude()
  }, codex: () => ({ output: 'done', write: { file: path.join(r.dir, 'rest.txt'), text: 'rest\n' } }) })
  assert.equal(got.end.how, 'returned')
  assert.deepEqual([sh(r.dir, 'log', '-2', '--format=%s').split('\n'), sh(r.dir, 'status', '--porcelain')], [['implementer: changes made by a Codex seat, committed by the engine', 'half of it'], ''])
})

// ---------- a brief ----------
test('brief --on claude --fallback: the look says where the seat would go, now or later, on which model; the start goes there', async () => {
  const w = world()
  const argv = flags(w, '--fallback')
  const later = await lookAt(w, briefCommand, argv)
  const seats = later.seats.join('\n')
  assert.match(seats, /^ {2}every label: claude sonnet\/high, .*tools Read,Glob,Grep, /m)
  assert.match(seats, /^with the fallback, when Claude has no room, at the start or later in the run: same-vendor checks\n {2}every label: codex gpt-6\.3-astra\/high, sandbox read-only, /m)
  assert.match(seats, /^limits in force: Claude .*; Codex /m)
  assert.doesNotMatch(later.notes.join('\n'), /has no room/)
  assert.notEqual((await lookAt(w, briefCommand, flags(w))).digest, later.digest)
  // Another effort there since the look, or no fallback named: refused before a ping or a call.
  const to = VENDORS.claude.models.fallback.brief
  const was = to.effort
  to.effort = 'low'
  try {
    assert.equal(await briefCommand([...argv, '--expect', later.digest]), 1, w.out.join('\n'))
  } finally {
    to.effort = was
  }
  assert.equal(await briefCommand([...flags(w), '--expect', later.digest]), 1, w.out.join('\n'))
  assert.deepEqual(paid(w), [])

  keepClaudeLimits(w.r.data, limits(Date.now(), 95, 20))
  const now = await lookAt(w, briefCommand, argv)
  assert.deepEqual(now.problems, [])
  assert.match(now.notes.join('\n'), /^Claude has no room \(Claude's five-hour window is at 95 percent.*\): its seats go to the fallback for the whole run$/m)
  assert.equal(await briefCommand([...argv, '--expect', now.digest]), 0, w.err.join('\n'))
  assert.deepEqual(paid(w).map((c) => c[0]), ['/bin/codex'])
  assert.match(w.out.join('\n'), /^Claude has no room .*its seats go to the fallback for the whole run, so the checks are same-vendor$/m)
})

test('a read-only brief: a Claude seat is told that it runs no command, a Codex one and a web reader are not, and what a run before was told is still answered', async () => {
  const args = { brief: 'Look.', writable: false, name: 'n', commit: 'none' }
  const note = /this call is read-only\. .*no `git` and no test[\s\S]*`LEFT:` line/
  const one = async (map: SeatMap, a: unknown = args, own: Partial<RunSpec> = {}) => start({ labels: [], map, own: { script: BRIEF_SCRIPT, args: a, ...own } })
  const claude = await one({ default: { seat: 'claude' } })
  assert.match(claude.claude.calls[0]?.prompt ?? '', note)
  assert.doesNotMatch((await one({ default: CODEX })).codex.calls[0]?.prompt ?? '', note)
  assert.doesNotMatch((await one({ default: { seat: 'claude' } }, { ...args, web: true })).claude.calls[0]?.prompt ?? '', note)
  assert.doesNotMatch((await one({ default: { seat: 'claude' } }, { ...args, writable: true, commit: 'engine' })).claude.calls[0]?.prompt ?? '', note)
  // One that goes to Codex in the middle is told what holds there.
  const fell = await start({ labels: [], map: { default: { seat: 'claude' }, claude: { fallback: CODEX } }, claude: () => WALL.claude(), own: { script: BRIEF_SCRIPT, args } })
  assert.match(fell.claude.calls[0]?.prompt ?? '', note)
  assert.doesNotMatch(fell.codex.calls[0]?.prompt ?? '', note)
  // The key is the script's own prompt's, as it was before the note: an older run's answer is taken, and a new call is told.
  const key = String(claude.of('agent_reserved')[0]?.key)
  const on = await one({ default: { seat: 'claude' } }, { ...args, answers: ['yes'] }, { follows: 'en_before', replay: new Map([[key, 'STOP: may I?']]) })
  assert.equal(on.of('agent_replayed').length, 1)
  assert.equal(on.claude.calls.length, 1)
  assert.match(on.claude.calls[0]?.prompt ?? '', note)
})

// ---------- a yes of before ----------
// A run of labels.js that was capped after its first call, kept as an engine before #102 kept it: with a fallback
// for Claude in its map that it did not go by.
async function before102(w: World): Promise<string> {
  const map: SeatMap = { default: { seat: 'claude' }, claude: { fallback: CODEX } }
  const got = await start({ r: w.r, labels: ['a', 'b'], script: 'labels.js', map, own: { cap: 1, keep: true } })
  assert.equal(got.end.how, 'capped')
  return `en_w${made}`
}

test("a run of before that kept a fallback of Claude's is gone on from without it, and with it only when --fallback is given again", async () => {
  const w = world()
  const id = await before102(w)
  keepClaudeLimits(w.r.data, limits(Date.now(), 95, 20))
  const kept = await lookAt(w, continueCommand, [id, '--cap', '5'])
  assert.match(kept.problems.join('\n'), /^Claude's five-hour window is at 95 percent/m, 'it is held to Claude as it was')
  assert.match(kept.notes.join('\n'), new RegExp(`^run ${id} names a fallback for Claude's seats and was made when none was gone by: it is left out\\. To go by it, give --fallback to continue$`, 'm'))
  assert.doesNotMatch(kept.seats.join('\n'), /: codex |with the fallback/)
  assert.deepEqual(paid(w), [])

  const again = await lookAt(w, continueCommand, [id, '--cap', '5', '--fallback'])
  assert.deepEqual(again.problems, [])
  assert.match(again.notes.join('\n'), /^Claude has no room .*its seats go to the fallback for the whole run$/m)
  assert.equal(await continueCommand([id, '--cap', '5', '--fallback', '--expect', again.digest]), 0, w.err.join('\n'))
  assert.deepEqual(paid(w).map((c) => c[0]), ['/bin/codex', '/bin/codex'], 'the answered call is not made again')
  // That one has said yes, so one after it goes by it with no word more.
  const next = String(/^run (en_\w+)$/m.exec(w.out.join('\n'))?.[1])
  assert.equal((readPrior(w.r.data, next) as Prior).launch?.claudeFalls, true)
})

test('a branch of such a run does not go by it either', async () => {
  const w = world()
  const id = await before102(w)
  assert.equal(await branchCommand([id, '--at', 'a', '--model', 'haiku', '--cap', '3']), 0, w.err.join('\n'))
  assert.match(w.out.join('\n'), /the changed call \w{8}: claude haiku/)
  assert.doesNotMatch(w.out.join('\n'), /: codex |with the fallback|go to the fallback/)
})

// ---------- the one that gets the seats ----------
test('Codex getting its first seats in the middle is asked for its program and sign-in first, once; one that cannot be called ends the run with nothing paid there', async () => {
  const map: SeatMap = { default: { seat: 'claude' }, claude: { fallback: CODEX } }
  for (const out of [false, true]) {
    let asked = 0
    const r = repo()
    const signIn = { ...signedIn, proc: async (b: string, args: string[], p: never) => {
      if (args[0] !== 'login') return signedIn.proc?.(b, args, p)
      asked += 1
      // It was signed in as the run began.
      return asked > 1 && out ? { started: true, timedOut: false, ms: 1, code: 1, stdout: '', stderr: 'Not logged in\n' } : signedIn.proc?.(b, args, p)
    } } as typeof signedIn
    // One after the other, so that the second finds the first has asked.
    const got = await start({ r, labels: ['a', 'b'], script: 'labels.js', map, claude: () => WALL.claude(), own: { guard: guard(r.data, { codexLimits: free, signIn }) } })
    assert.equal(asked, 2, 'once for the look ahead, once as it gets the seats')
    assert.equal(got.codex.calls.length, out ? 0 : 3)
    assert.equal(got.end.how, out ? 'interrupted' : 'returned')
    if (out) assert.match(String((got.end as { reason?: string }).reason), /^Codex got seats by the fallback, and no call can be made there: .*codex login/)
    assert.deepEqual([callsOut(r.data, 'claude', Date.now()), callsOut(r.data, 'codex', Date.now())], [0, 0])
  }
})

test('only a refusal for usage sends seats away: an ordinary failure, and one that says credits are needed, do not', async () => {
  for (const fail of ['it broke', 'Credit balance is too low']) {
    const got = await start({ labels: ['a1'], claude: () => ({ fail, failure: 'exit' }) })
    assert.deepEqual([got.codex.calls.length, new Set(tries(got, 'a1'))], [0, new Set(['claude'])], fail)
    assert.doesNotMatch(got.logs, /go to the fallback/)
  }
})

test('nothing is started once the run was ended: not by a call beside the one that ended it, nor by one that waited meanwhile', async () => {
  // Codex's own seats have no fallback and no room: the second call ends the run while the first may start.
  let codex = free
  const late: string[] = []
  const beside = await start({ labels: [], map: { default: { seat: 'claude' }, rules: { 'r*': CODEX }, claude: { fallback: { ...CODEX, rules: {} } } }, codexLimits: () => codex(), claude: (q) => {
    codex = farOff
    if (q.signal?.aborted) late.push(q.label)
    return q.label === 'a0' ? { output: 'ok' } : { never: true }
  }, own: { script: scriptOf("await agent('0', { label: 'a0' })\nreturn await parallel([() => agent('1', { label: 'a1' }), () => agent('2', { label: 'r1' })])") } })
  assert.deepEqual([beside.end.how, late], ['interrupted', []])

  // One waits for the sign-in of the vendor it goes to, before it was ever made or after it was refused, or for room there.
  for (const at of ['before it was made', 'after it was refused', 'for room'] as const) {
    const stop = new AbortController()
    const r = repo()
    let asked = 0
    const signIn = { ...signedIn, proc: async (b: string, args: string[], p: never) => {
      if (args[0] === 'login' && ++asked > 1) stop.abort()
      return signedIn.proc?.(b, args, p)
    } } as typeof signedIn
    const full = (): Limits => limits(Date.now(), 95, 10)
    const got = await start({
      r, labels: ['a', 'b'], script: 'labels.js', map: { default: { seat: 'claude' }, claude: { fallback: CODEX } },
      claude: (q) => (q.label === 'a' ? { output: 'ok', ...(at === 'before it was made' ? { limits: farOff() } : {}) } : WALL.claude()),
      own: { signal: stop.signal, guard: guard(r.data, { codexLimits: at === 'for room' ? full : free, signIn: at === 'for room' ? signedIn : signIn }), say: (l) => void (/"b" waits: Codex/.test(l) && stop.abort()) },
    })
    assert.equal(stop.signal.aborted, true, at)
    assert.deepEqual([got.end.how, got.codex.calls.length, tries(got, 'b')], ['interrupted', 0, at === 'before it was made' ? [] : ['claude']], at)
  }
})

// ---------- a whole wave ----------
// Two tasks, with the kit's labels: a gate, the implementer, its head check and the review of each.
const TWO = `export const meta = {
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
function waveOf(from: 'claude' | 'codex', linked: boolean): Setup {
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
const oks = (lines: Line[]): unknown[] => lines.filter((l) => l.type === 'agent_end' && l.ok === true).map((l) => l.key)

for (const linked of [false, true]) test(`a wave of two tasks whose Claude is refused in the first goes to its end on Codex${linked ? ', in a linked worktree' : ''}: each commit is there, and the books say who did what`, async () => {
  const s = waveOf('claude', linked)
  const argv = s.argv.filter((a) => a !== '--then' && a !== 'pr')
  assert.equal(await waveCommand(argv), 0, text(s))
  const [wave] = runs(s)
  const seats = (wave?.lines ?? []).filter((l) => l.type === 'agent_reserved').map((l) => `${l.label} ${l.seat} ${l.model}/${l.effort}`)
  const later = ['verify-head-impl codex gpt-6-luna/low', 'review codex gpt-6.3-astra/high']
  assert.deepEqual(seats, [
    'gate-0 claude haiku/low', 'implementer claude sonnet/medium', 'implementer codex gpt-6.3-astra/medium', ...later,
    'gate-0 codex gpt-6-luna/low', 'implementer codex gpt-6.3-astra/medium', ...later,
  ])
  assert.deepEqual(sh(s.dir, 'log', '--format=%s', `${s.head}..HEAD`).split('\n').filter((l) => l !== 'the kit is ignored'), Array(2).fill(linked ? 'implementer: changes made by a Codex seat, committed by the engine' : 'by codex'))
  const used = wave?.lines.at(-1)?.used as Record<string, { calls: number }>
  assert.deepEqual([used.claude?.calls, used.codex?.calls], [2, 7])
})

for (const from of ['claude', 'codex'] as const) test(`going on from a wave whose ${VENDORS[from].name} was refused pays for no answered call again`, async () => {
  const s = waveOf(from, true)
  const argv = s.argv.filter((a) => a !== '--then' && a !== 'pr').map((a, i, all) => (all[i - 1] === '--cap' ? '6' : a))
  assert.equal(await waveCommand(argv), 1, text(s))
  const first = runs(s)[0]
  assert.equal(first?.p.how, 'capped')
  assert.equal(await continueCommand([String(first?.p.runId), '--cap', '20']), 0, text(s))
  const second = runs(s)[1]
  const [a, b] = [oks(first?.lines ?? []), oks(second?.lines ?? [])]
  assert.deepEqual(b.filter((k) => a.includes(k)), [])
  assert.equal(new Set([...a, ...b]).size, 8, 'each of the eight calls was answered once')
  assert.equal(second?.lines.filter((l) => l.type === 'agent_replayed').length, a.length)
  assert.deepEqual(second?.p.seatMap, first?.p.seatMap, 'it keeps what its map says')
})

test('a second wave interrupted after the change-over is gone on from: what was answered, with the commits the engine named, is used again and nothing is paid for twice', async () => {
  const s = waveOf('claude', true)
  const argv = s.argv.filter((a) => a !== '--then' && a !== 'pr')
  assert.equal(await waveCommand(argv), 0, text(s))
  // The second: Claude is refused again in its first task, and no room is left on Codex once that task is built.
  const inner = s.reply
  let refused = false
  const before = s.codex.calls.length
  s.reply = (req, on) => {
    if (on === 'claude') {
      if (!refused && req.label !== 'implementer') return { output: 'fine' }
      refused = true
      return WALL.claude()
    }
    if (s.codex.calls.length - before >= 3) seams.codexLimits = farOff
    return inner(req, on)
  }
  s.said.length = 0
  assert.equal(await waveCommand([...argv.map((a) => (a === 'w1' ? 'w2' : a)), '--retries', '0']), 1, text(s))
  const first = runs(s)[0]
  assert.equal(first?.p.how, 'interrupted', text(s))
  const commits = first?.lines.filter((l) => l.type === 'seat_commit' && l.ok === true) ?? []
  assert.equal(commits.length, 1)
  // The refused try and the one that answered are one call, on two vendors.
  const built = first?.lines.filter((l) => l.type === 'agent_reserved' && l.label === 'implementer').slice(0, 2) ?? []
  assert.deepEqual([built.map((l) => l.seat), built.map((l) => l.attempt), new Set(built.map((l) => l.key)).size], [['claude', 'codex'], [1, 2], 1])

  seams.codexLimits = free
  s.reply = inner
  const was = s.claude.calls.length + s.codex.calls.length
  assert.equal(await continueCommand([String(first?.p.runId), '--cap', '20']), 0, text(s))
  const second = runs(s)[1]
  const [a, b] = [oks(first?.lines ?? []), oks(second?.lines ?? [])]
  assert.deepEqual(b.filter((k) => a.includes(k)), [])
  assert.equal(new Set([...a, ...b]).size, 8, 'each of the eight calls was answered once')
  assert.equal(s.claude.calls.length + s.codex.calls.length - was, second?.p.paid)
  const replayed = second?.lines.filter((l) => l.type === 'agent_replayed') ?? []
  assert.equal(replayed.length, a.length)
  for (const c of commits) {
    assert.match(JSON.stringify(c.output), /"commits":\[\{/, 'the engine put its commit in the reply')
    assert.deepEqual(replayed.find((l) => l.key === c.key)?.output, c.output)
  }
  assert.equal(sh(s.dir, 'status', '--porcelain'), '')
})

test("the inbox's books of such a wave name both vendors and each try", async () => {
  const s = waveOf('claude', false)
  assert.equal(await waveCommand(s.argv.filter((a) => a !== '--then' && a !== 'pr')), 0, text(s))
  const books = engineBooks(fs.readFileSync(path.join(runs(s)[0]?.p.runDir as string, JOURNAL_FILE), 'utf8'))
  const built = books.lines.filter((l) => l.label === 'implementer').map((l) => [l.vendor, l.model, l.attempt, l.state])
  assert.deepEqual(built, [['claude', 'sonnet', 1, 'failed'], ['codex', 'gpt-6.3-astra', 2, 'finished'], ['codex', 'gpt-6.3-astra', 1, 'finished']])
})

// ---------- who reviews ----------
test('a branch that Codex built all of in place of Claude is reviewed by Claude, as the look said, and Codex fixes', async () => {
  const s = waveOf('claude', true)
  sh(s.dir, 'push', '-q', 'origin', 'lane:main')
  sh(s.dir, 'fetch', '-q', 'origin')
  s.said.length = 0
  assert.equal(await waveCommand([...s.argv, '--show']), 0, text(s))
  const seen = JSON.parse(s.said.find((l) => l.startsWith('{')) as string) as { seats: string[]; digest: string }
  const at = seen.seats.findIndex((l) => l.startsWith("if Claude's seats went to Codex"))
  assert.match(String(seen.seats[at]), /the review is not independent\. But where it built every commit of the branch, Claude reviews and Codex fixes:$/)
  assert.match(seen.seats.slice(at).join('\n'), /reviewer.*: claude opus/)
  assert.match(seen.seats.slice(at).join('\n'), /fixer.*: codex gpt-6\.3-astra/)
  s.said.length = 0
  assert.equal(await waveCommand([...s.argv, '--expect', seen.digest]), 0, text(s))
  assert.match(text(s), /the whole branch is reviewed: Claude reviews, since Codex built all of it in its place$/m)
  assert.equal(labels(s.claude).at(-1), 'reviewer')
  // Told to do it later, the review asks the runs who built: a name here would be the one that did.
  assert.match(String(runs(s)[0]?.p.launch?.review), /engine -- review /)
  assert.doesNotMatch(String(runs(s)[0]?.p.launch?.review), /--on/)
  assert.equal(labels(s.codex).includes('reviewer'), false)
  assert.doesNotMatch(text(s), /not independent$/m)
  assert.deepEqual(s.outward, pushed(s))
})

test('the review by itself, after such a wave or one gone on from, goes by who did the work', async () => {
  const s = waveOf('claude', true)
  sh(s.dir, 'push', '-q', 'origin', 'lane:main')
  sh(s.dir, 'fetch', '-q', 'origin')
  const argv = s.argv.filter((a) => a !== '--then' && a !== 'pr').map((a, i, all) => (all[i - 1] === '--cap' ? '6' : a))
  assert.equal(await waveCommand(argv), 1, text(s))
  assert.equal(await continueCommand([String(runs(s)[0]?.p.runId), '--cap', '20']), 0, text(s))
  s.said.length = 0
  assert.equal(await reviewCommand(['--repo', s.dir, '--plan', s.plan, '--cap', '5']), 0, text(s))
  assert.equal(labels(s.claude).at(-1), 'reviewer')
  assert.equal(labels(s.codex).includes('reviewer'), false)
  assert.doesNotMatch(text(s), /not independent/)
})

test('a branch that both built, or that is not all known, is reviewed by the one the look named, and that it is not independent is said before and after', async () => {
  // The commit before the wave is of no run, so that Codex built all of it cannot be told.
  const s = waveOf('claude', true)
  assert.equal(await waveCommand(s.argv), 0, text(s))
  assert.equal(labels(s.codex).at(-1), 'reviewer')
  assert.match(text(s), /the whole branch is reviewed: Codex reviews, and it built here too \(run en_\w+\), so the review is not independent$/m)
  assert.match(text(s), /^Codex reviewed this branch and built in it too \(run en_\w+\): the review is not independent$/m)
})

test('a vendor that was refused before it did anything is not among those that built', async () => {
  const s = waveOf('codex', true)
  s.argv = [...s.argv, '--review', 'codex']
  assert.equal(await waveCommand(s.argv), 0, text(s))
  assert.ok(runs(s)[0]?.lines.some((l) => l.type === 'agent_reserved' && l.label === 'implementer' && l.seat === 'codex'))
  assert.match(text(s), /the whole branch is reviewed: Codex reviews, as --review says, and builds here too/)
  assert.doesNotMatch(text(s), /Codex reviewed this branch and built in it too/)
})
