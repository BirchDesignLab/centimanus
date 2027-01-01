// --fallback either way round (#102): what is said of it, and the rules that guard money and who checked whom. The
// seats are stand-ins (both-rig.ts), the repos are throwaway, and nothing is paid for.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { known } from '../../conductor/src/known.ts'
import { parseProgram } from '../../conductor/src/program.ts'
import { runsFor } from '../../conductor/src/runs.ts'
import { stateOf } from '../../conductor/src/state.ts'
import { engineEvent, readEngineJournal } from '../../server/src/engine.ts'
import { reduce } from '../../server/src/reduce.ts'
import type { SessionState } from '../../server/src/types.ts'
import { keepClaudeLimits } from '../src/budget.ts'
import { JOURNAL_FILE } from '../src/journal.ts'
import { continueCommand, seams, waveCommand } from '../src/main.ts'
import { goOnAfter } from '../src/preflight.ts'
import { launchReasons } from '../src/runtime.ts'
import type { SeatMap, SeatRule } from '../src/runtime.ts'
import type { Limits } from '../src/seats/room.ts'
import { VENDORS } from '../src/seats/vendors.ts'
import { endedSays } from '../src/wait.ts'
import { installedKit } from '../src/wave.ts'
import { BOTH, CODEX, HOUR, OPUS, WALL, check, farOff, free, scriptOf, start, waveOf } from './both-rig.ts'
import type { Ran } from './both-rig.ts'
import { limits, repo, sh, signedIn } from './helpers.ts'
import type { Repo } from './helpers.ts'
import { head, labels, runs, text } from './review-rig.ts'
import type { Setup } from './review-rig.ts'

beforeEach(() => {
  for (const k of Object.keys(seams)) delete seams[k as keyof typeof seams]
})

const iso = (at: number | null | undefined): string => new Date(at as number).toISOString()
const reasonOf = (got: Ran): string => String((got.end as { reason?: string }).reason)

// ---------- with room on neither ----------
// What is told of a run that ended: what `wait` prints, the conductor's state of its step, and the inbox's row.
function toldOf(r: Repo, runId: string): string[] {
  const waits = endedSays(r.data, runId)
  assert.equal(waits.code, 3)
  const parsed = parseProgram(JSON.stringify({ version: 1, name: 'p', repo: r.dir, base: 'main', atOnce: 1, steps: [{ id: 'a', kind: 'session', brief: 'b.md', on: 'claude', cap: 1, branch: 'x', needs: [] }] }))
  assert.ok(parsed.ok, JSON.stringify(parsed))
  const [step] = stateOf(parsed.program, { prs: known({ byBranch: new Map(), truncated: false, complete: new Set() }), rulings: known([]), done: known([]), runs: new Map([['a', runsFor(r.dir, { data: r.data })]]) })
  let row: SessionState | undefined
  for (const l of readEngineJournal(fs.readFileSync(path.join(r.dir, 'sandbox', 'engine', runId, JOURNAL_FILE), 'utf8'))) row = reduce(row, engineEvent(runId, l), 1)
  return [waits.lines.join('\n'), String(step?.reason), String(row?.need?.headline)]
}

for (const [from, to] of [['claude', 'codex'], ['codex', 'claude']] as const) test(`with room on neither, the end says both resets and to go on after the earlier of the two, wherever it is told: ${from} first`, async () => {
  const r = repo()
  const runId = `en_mk000000000000${from === 'claude' ? '01' : '02'}`
  const soon = Date.now() + 2 * HOUR
  const week = farOff()
  let codex = free()
  const got = await start({ r, labels: [from === 'claude' ? 'a1' : 'r1'], own: { runId }, codexLimits: () => codex, [from]: () => {
    if (to === 'codex') codex = week
    else {
      codex = { at: Date.now(), windows: [{ usedPercent: 100, windowMinutes: 300, resetsAt: soon }, { usedPercent: 10, windowMinutes: 10080, resetsAt: soon + 90 * HOUR }] }
      keepClaudeLimits(r.data, week)
    }
    return WALL[from](soon)
  } })
  assert.equal(got.end.how, 'interrupted')
  const [a, b] = [VENDORS[from].name, VENDORS[to].name]
  const reason = reasonOf(got)
  assert.ok(reason.startsWith(`No room on either vendor: ${a}'s window opens at ${iso(soon)}, and ${b}'s at ${iso(week.windows[1]?.resetsAt)}. Go on from this run after the earlier of the two, ${iso(soon)}. Nothing more is started. `), reason)
  for (const told of toldOf(r, runId)) assert.ok(told.includes(`after the earlier of the two, ${iso(soon)}`), told)
})

test('with room on neither, one reset that is not known is said so; and where the last one has seats of its own that go nowhere, it is after its own', async () => {
  let codex = free
  const one = await start({ labels: ['a1'], codexLimits: () => codex(), claude: () => {
    codex = farOff
    return WALL.claude()
  } })
  assert.match(reasonOf(one), /^No room on either vendor: when Claude's window opens is not known, and Codex's window opens at (\S+)\. Go on from this run after \1\. /)
  const was: SeatMap = { default: { seat: 'claude' }, rules: { 'r*': CODEX }, claude: { fallback: CODEX } }
  const at = Date.now()
  const said = (map: SeatMap, a: number | null, b: number | null): string => goOnAfter(map, { vendor: 'claude', until: a }, { vendor: 'codex', until: b }, 'Go on', at)
  assert.ok(said(was, at + HOUR, at + 9 * HOUR).endsWith(`. Go on after Codex's, ${iso(at + 9 * HOUR)}`))
  assert.ok(said(was, at + HOUR, null).endsWith('. Go on once Codex has room'))
  assert.ok(said(BOTH, at + HOUR, null).endsWith(`, and when Codex's window opens is not known. Go on after ${iso(at + HOUR)}`))
  assert.ok(said(BOTH, null, null).endsWith('. Go on once one of them has room'))
  // One that had no room as the run began, hours ago.
  assert.equal(said(BOTH, at - HOUR, at + 9 * HOUR), `Claude's window opened at ${iso(at - HOUR)}, and Codex's window opens at ${iso(at + 9 * HOUR)}. Go on now`)
})

test('a vendor that had no room as the run began is counted by the reset it had then', async () => {
  const r = repo()
  keepClaudeLimits(r.data, limits(Date.now(), 95, 20))
  const soon = limits(Date.now(), 95, 20).windows[0]?.resetsAt as number
  let codex = free
  const got = await start({ r, labels: ['a', 'b'], script: 'labels.js', codexLimits: () => codex(), codex: () => {
    codex = farOff
    return { output: 'ok' }
  } })
  const m = /^No room on either vendor: Claude's window opens at (\S+), and .* the earlier of the two, \1\./.exec(reasonOf(got))
  assert.ok(m && Math.abs(Date.parse(m[1] as string) - soon) < 5000, reasonOf(got))
})

test('a refused call that is not made again, with room on neither, says both resets as it fails', async () => {
  const soon = Date.now() + 2 * HOUR
  const got = await start({ labels: ['a1'], claude: () => WALL.claude(soon), codex: () => WALL.codex(), own: { holdMaxMs: 1000 } })
  assert.match(got.logs, new RegExp(`^Codex refused "a1" for usage .*: it is not made again\\. Claude's window opens at ${iso(soon)}, and Codex's at .*\\. Go on from this run after the earlier of the two, `, 'm'))
})

test('a launch with room on neither says both resets, and to start after the earlier of the two', async () => {
  const r = repo()
  keepClaudeLimits(r.data, limits(Date.now(), 95, 20))
  const figures = limits(Date.now(), 10, 97)
  const full = (): Limits => figures
  const c = await check(r, { default: { seat: 'claude' }, claude: { fallback: CODEX } }, { codexLimits: full })
  const [a, b] = [iso(c.claude?.until), iso(c.codex?.until)]
  const both = `Claude's window opens at ${a}, and Codex's at ${b}. Start it again after the earlier of the two, ${a}`
  assert.equal(c.reasons.length, 1)
  assert.ok(c.reasons.join().endsWith(`. ${both}, or add --wait: it starts now and its first call waits, where one of them opens within the longest wait (--hold-max-min)`), c.reasons.join())
  // As --wait has it: one that opens in time is waited for.
  assert.deepEqual((await check(r, { default: { seat: 'claude' }, claude: { fallback: CODEX } }, { codexLimits: full }, { waitMs: 5 * HOUR })).reasons, [])
  const none = await check(r, { default: { seat: 'claude' }, claude: { fallback: CODEX } }, { codexLimits: full }, { waitMs: HOUR })
  assert.ok(none.reasons.join().endsWith(`. ${both}`), none.reasons.join())
})

test('the other vendor signed out: when the first one opens is said beside it, either way round, at the launch and at the call', async () => {
  const out = (which: string) => ({ ...signedIn, proc: async (b: string, args: string[], p: never) => (args[0] === which ? { started: true, timedOut: false, ms: 1, code: 1, stdout: which === 'auth' ? '{"loggedIn":false}' : '', stderr: 'Not logged in\n' } : signedIn.proc?.(b, args, p)) }) as typeof signedIn
  const c = await check(repo(), { default: CODEX, codex: { fallback: OPUS } }, { codexLimits: farOff, signIn: out('auth') })
  assert.match(c.reasons.join('\n'), /Claude.*\. Codex's seats came to it, since Codex has no room: Codex's window opens at \d{4}/)
  const r = repo()
  keepClaudeLimits(r.data, farOff())
  const d = await check(r, { default: { seat: 'claude' }, claude: { fallback: CODEX } }, { codexLimits: free, signIn: out('login') })
  assert.match(d.reasons.join('\n'), /codex login.*\. Claude's seats came to it, since Claude has no room: Claude's window opens at \d{4}/)

  // At the call: Codex, which was signed in as the run began. Its sign-in is asked before the call is made.
  const soon = Date.now() + 2 * HOUR
  let gone = false
  const signIn = { ...signedIn, proc: async (b: string, args: string[], p: never) => (gone ? out('login') : signedIn).proc?.(b, args, p) } as typeof signedIn
  const w = repo()
  const got = await start({ r: w, labels: ['a1'], claude: () => {
    gone = true
    return WALL.claude(soon)
  }, map: { default: { seat: 'claude' }, claude: { fallback: CODEX } }, own: { guard: { data: w.data, cli: (s) => `/bin/${s}`, signIn, codexLimits: free } } })
  assert.ok(reasonOf(got).startsWith(`Codex got seats by the fallback, and no call can be made there. Go on from this run once that is mended, or once Claude has room: Claude's window opens at ${iso(soon)}. Nothing more is started. What is wrong: `), reasonOf(got))
  assert.ok(reasonOf(got).slice(0, 200).includes(iso(soon)), "the inbox's row has it")
  // And Claude, which asks as its call is made: that call fails, or the run ends where its sign-in was lost.
  for (const signInLost of [false, true]) {
    const on = await start({ labels: ['r1'], map: { default: CODEX, codex: { fallback: OPUS } }, codex: () => WALL.codex(), claude: () => ({ unstarted: true, fail: 'Claude is signed out', ...(signInLost ? { signInLost: true as const } : {}) }) })
    assert.match(signInLost ? reasonOf(on) : on.logs, /(signed out|could not be started)\. Codex's seats had come to Claude: Codex's window opens at \d{4}/)
  }
})

// ---------- a map that cannot be ----------
test('a seat that does not exist is refused in every rule of a map, a fallback\'s and those inside one too, whether a seat goes there yet or not, and before the ping', async () => {
  const typo: SeatRule = { seat: 'codx', model: 'm' }
  const maps: Array<[string, SeatMap]> = [
    ['claude.fallback', { default: { seat: 'claude' }, claude: { fallback: typo } }],
    ['claude.fallback.b*', { default: { seat: 'claude' }, claude: { fallback: { ...CODEX, rules: { 'b*': typo } } } }],
    ['codex.fallback', { default: CODEX, codex: { fallback: typo } }],
    ['codex.fallback.b*', { default: CODEX, codex: { fallback: { ...OPUS, rules: { 'b*': typo } } } }],
    ['codex.fallback', { default: { seat: 'claude' }, codex: { fallback: typo } }],
    ['b*', { default: { seat: 'claude' }, rules: { 'b*': typo }, claude: { fallback: CODEX } }],
  ]
  for (const [rule, map] of maps) for (const full of [false, true]) {
    const r = repo()
    if (full) keepClaudeLimits(r.data, farOff())
    const c = await check(r, map, { codexLimits: full ? farOff : free, ping: async () => assert.fail('it was paid for') })
    const said = `the seat map's rule "${rule}" names a seat that does not exist: "codx"`
    assert.equal(c.reasons.filter((x) => x === said).length, 1, `${rule}, ${full ? 'full' : 'free'}: ${c.reasons.join('\n')}`)
    assert.ok(launchReasons({ script: import.meta.filename, cap: 1, seatMap: map, seats: { claude: {}, codex: {} } as never }).includes(said), rule)
  }
})

// ---------- --fallback given to continue ----------
// A wave with no review, capped in its first task. `flag`: whether it was started with --fallback.
async function capped(flag: boolean): Promise<{ s: Setup; id: string }> {
  const s = waveOf('claude', true)
  const argv = s.argv.filter((a) => a !== '--then' && a !== 'pr' && (flag || a !== '--fallback')).map((a, i, all) => (all[i - 1] === '--cap' ? '1' : a))
  assert.equal(await waveCommand(argv), 1, text(s).slice(-3000))
  const [first] = runs(s)
  assert.equal(first?.p.how, 'capped')
  return { s, id: String(first?.p.runId) }
}

test('--fallback given again to a run that already goes by its fallbacks is taken and changes nothing', async () => {
  const { s, id } = await capped(true)
  const look = async (...more: string[]): Promise<{ seats: string[]; notes: string[]; digest: string }> => {
    s.said.length = 0
    assert.equal(await continueCommand([id, '--cap', '9', ...more, '--show']), 0, text(s).slice(-3000))
    return JSON.parse(s.said.find((l) => l.startsWith('{')) as string)
  }
  const [without, again] = [await look(), await look('--fallback')]
  assert.deepEqual([again.seats, again.notes, again.digest], [without.seats, without.notes, without.digest])
  assert.match(again.seats.join('\n'), /^with the fallback, when Claude has no room/m)
})

test('--fallback given to a run whose map has none for a vendor with a seat is refused, and says why: it keeps its map, and a new wave takes the flag', async () => {
  const { s, id } = await capped(false)
  await assert.rejects(continueCommand([id, '--cap', '9', '--fallback']), new RegExp(`^Error: run ${id}'s seat map names no fallback for Claude's or Codex's seats, and a run that goes on keeps the map it was made with, so --fallback is not taken here: start a new wave or brief with it$`))
  // One of an engine from before #102 has Codex's alone.
  const old = await capped(true)
  const file = path.join(String(runs(old.s)[0]?.p.runDir), 'seats.json')
  const { claude: _claude, ...map } = JSON.parse(fs.readFileSync(file, 'utf8')) as SeatMap
  fs.writeFileSync(file, JSON.stringify(map))
  await assert.rejects(continueCommand([old.id, '--cap', '9', '--fallback']), /names no fallback for Claude's seats, and a run that goes on keeps the map/)
  assert.deepEqual([s.codex.calls.length, old.s.codex.calls.length], [0, 0])
})

// ---------- who reviews, where the builder's seats may go ----------
// A wave every commit of which is known. `also`: done as the last call of its last task comes.
function knownWave(also: (s: Setup) => void = () => {}, from: 'claude' | 'codex' = 'claude'): Setup {
  const s = waveOf(from, true)
  sh(s.dir, 'push', '-q', 'origin', 'lane:main')
  sh(s.dir, 'fetch', '-q', 'origin')
  const { reply } = s
  let reviews = 0
  s.reply = (req, on) => {
    const said = reply(req, on)
    if (req.label === 'review' && said?.output === 'fine' && ++reviews === 2) also(s)
    return said
  }
  return s
}

test('a wave that stops short of its review, before it is known who built, names nobody in the command that reviews later', async () => {
  // The journal of a run whose git could not be asked at its end has no such line.
  const noHead = (s: Setup): void => {
    const say = seams.say as (l: string) => void
    seams.say = (l) => {
      say(l)
      for (const { p } of runs(s)) {
        if (!p.runDir) continue
        const file = path.join(p.runDir, JOURNAL_FILE)
        const was = fs.readFileSync(file, 'utf8')
        if (was.includes('"type":"run_end"')) fs.writeFileSync(file, was.split('\n').filter((x) => !x.includes('"type":"files_added"')).join('\n'))
      }
    }
  }
  const stops: Array<[RegExp, (s: Setup) => void]> = [
    [/review script is not the one it was/, (s) => fs.appendFileSync(path.join(installedKit(s.dir), 'branch-review.js'), '// x\n')],
    [/would now go into other, and not into main/, (s) => {
      sh(s.dir, 'update-ref', 'refs/remotes/origin/other', 'refs/remotes/origin/main')
      sh(s.dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/other')
    }],
    [/the commit the wave ended at is not known/, noHead],
    [/has no commit that main has not/, (s) => sh(s.dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD')],
  ]
  for (const [why, also] of stops) {
    const s = knownWave(also)
    assert.equal(await waveCommand(s.argv), 3, text(s).slice(-3000))
    assert.match(text(s), why)
    const line = /^ *to review the branch as it is: (.*)$/m.exec(text(s))?.[1] ?? ''
    assert.match(line, /engine -- review --repo /, text(s))
    assert.doesNotMatch(line, /--on/, String(why))
    assert.deepEqual([labels(s.codex).includes('reviewer'), s.outward], [false, []])
  }
})

test("a wave's next try keeps the command its first was launched with for the review: one that names nobody", async () => {
  const s = knownWave()
  const { reply } = s
  let failed = false
  s.reply = (req, on) => {
    if (req.label !== 'review' || failed) return reply(req, on)
    failed = true
    return { fail: 'it broke' }
  }
  assert.equal(await waveCommand([...s.argv, '--retries', '1']), 0, text(s).slice(-3000))
  const waves = runs(s).filter(({ p }) => p.root === 'sdd-wave')
  assert.equal(waves.length, 2, text(s).slice(-3000))
  const [one, two] = waves.map(({ p }) => String(p.launch?.review))
  assert.match(String(one), /engine -- review /)
  assert.doesNotMatch(String(one), /--on/)
  assert.equal(two, one)
})

for (const [from, to] of [['claude', 'codex'], ['codex', 'claude']] as const) test(`the look names the reviewer as planned, and where the builder has no room now it says first who reviews then: ${from} builds`, async () => {
  const [a, b] = [VENDORS[from].name, VENDORS[to].name]
  const s = knownWave(undefined, from)
  const look = async (...more: string[]): Promise<string[]> => {
    s.said.length = 0
    assert.equal(await waveCommand([...s.argv, ...more, '--show']), 0, text(s).slice(-3000))
    return (JSON.parse(s.said.find((l) => l.startsWith('{')) as string) as { seats: string[] }).seats
  }
  const at = (seats: string[], start: string): number => {
    const n = seats.findIndex((l) => l.startsWith(start))
    assert.ok(n >= 0, `${start}\n${seats.join('\n')}`)
    return n
  }
  const open = await look()
  assert.ok(at(open, `as planned, the review of the whole branch, before its pull request into main: ${b} reviews, since ${a} builds here`) < at(open, `if ${a}'s seats went to ${b}, ${b} reviews a branch it built in`))
  assert.doesNotMatch(open.join('\n'), /has no room now/)

  if (from === 'claude') keepClaudeLimits(s.data, farOff())
  else seams.codexLimits = farOff
  const full = await look()
  assert.equal(full.filter((l) => l === `${a} has no room now: its seats go to the fallback for the whole run`).length, 1, full.join('\n'))
  const now = at(full, `then the review of the whole branch, before its pull request into main: ${a} has no room now, so ${b} builds. Where it built every commit of the branch, ${a} reviews and ${b} fixes; else ${b} reviews, and the review is not independent`)
  const then = at(full, `as planned, where ${a} builds: ${b} reviews, since ${a} builds here`)
  assert.ok(now < then)
  assert.match(full.slice(now, then).join('\n'), new RegExp(`reviewer.*: ${from} `))
  assert.match(full.slice(now, then).join('\n'), new RegExp(`fixer.*: ${to} `))
  assert.match(full.slice(then).join('\n'), new RegExp(`reviewer.*: ${to} `))
  // One that was named reviews also what it built.
  const named = await look('--review', to)
  assert.match(String(named[at(named, 'then the review')]), new RegExp(`: ${a} has no room now, so ${b} builds and reviews: the review is not independent`))
})

test('a vendor that did all of a task, and was refused before it could say so, has built here; and so may one that left a changed file', async () => {
  const wave = (left: (s: Setup) => void, next: (s: Setup, prompt: string) => object | undefined): Setup => {
    const s = knownWave()
    const { reply } = s
    let gone = false
    s.reply = (req, on) => {
      if (req.label === 'implementer' && on === 'claude' && !gone) {
        gone = true
        left(s)
      } else if (req.label === 'implementer') {
        const output = next(s, req.prompt)
        if (output) return { output }
      }
      return reply(req, on)
    }
    return s
  }
  // Codex finds the first task done, the tree as clean as Claude's call found it, and only the commit another.
  const all = () => wave((s) => sh(s.dir, 'commit', '-q', '--allow-empty', '-m', 'by claude'), (s, prompt) => (prompt.startsWith('build 1') ? { status: 'DONE', head: head(s), commits: [] } : undefined))
  // What Codex commits is of both, with the commit still the one Claude's call found.
  const file = () => wave((s) => fs.writeFileSync(path.join(s.dir, 'half.txt'), 'half\n'), () => undefined)
  for (const made of [all, file]) {
    const s = made()
    assert.equal(await waveCommand(s.argv), 0, text(s).slice(-3000))
    assert.match(text(s), /the whole branch is reviewed: Codex reviews, .*not independent$/m)
    assert.equal(labels(s.codex).at(-1), 'reviewer')
  }
})

for (const [from, to] of [['codex', 'claude'], ['claude', 'codex']] as const) test(`a reviewer that was named, and whose only attempt to build was refused, is not said to have built: ${from}`, async () => {
  const [a, b] = [VENDORS[from].name, VENDORS[to].name]
  const s = knownWave(undefined, from)
  assert.equal(await waveCommand([...s.argv, '--review', from]), 0, text(s).slice(-3000))
  assert.match(text(s), new RegExp(`the whole branch is reviewed: ${a} reviews, as --review says, and ${b} built all of it in its place$`, 'm'))
  assert.doesNotMatch(text(s), /^.*(built this branch and reviewed it|built in it too).*$/m)
  assert.equal(labels(s[from]).at(-1), 'reviewer')
  // Where it built, that is said as before.
  const own = knownWave(undefined, from)
  own.reply = (req) => (/^Review /.test(req.prompt) || req.label === 'implementer' ? undefined : { output: 'fine' })
  assert.equal(await waveCommand([...own.argv, '--review', from]), 0, text(own).slice(-3000))
  assert.match(text(own), new RegExp(`the whole branch is reviewed: ${a} reviews, as --review says, and builds here too, so the review is not independent$`, 'm'))
  assert.match(text(own), new RegExp(`^${a} reviewed this branch and built in it too`, 'm'))
})

test('a call that waited for room at the other vendor asks the cap once more: what was paid for meanwhile counts', async () => {
  // Claude refuses all three, and Codex has room for one of them at a time: two wait, and the cap is for one.
  const got = await start({
    labels: [], map: { ...BOTH, codex: { fallback: OPUS, reserve: 10 } },
    own: { cap: 5, lookMs: 5, holdSpareMs: 5, script: scriptOf("return await parallel([1, 2, 3].map((i) => () => agent('x' + i, { label: 'a' + i })))") },
    claude: () => WALL.claude(), codex: () => ({ output: 'ok', afterMs: 500 }), codexLimits: () => limits(Date.now(), 85, 10),
  })
  assert.equal(got.of('agent_reserved').length, 5, got.logs)
  assert.equal(got.end.how, 'capped')
})
