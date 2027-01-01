// A pair works in two folders, and holds both as every run holds its one (runtime.ts, checkout.ts, pairsteps.ts). Real
// git and real `node --test`, stand-ins for both vendors.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { heldReason, readLock, lockFile, whoHolds } from '../src/checkout.ts'
import type { Lock } from '../src/checkout.ts'
import { clearCommand, seams } from '../src/main.ts'
import { run } from '../src/runtime.ts'
import type { Own, RunEnd, StepEnd } from '../src/runtime.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import { killTree } from '../src/seats/proc.ts'
import { builds, headIn, keptClean, labels, notLeft, pair, put, world } from './pair-rig.ts'
import type { Ran } from './pair-rig.ts'
import { guard, sh, tmp } from './helpers.ts'

beforeEach(() => {
  for (const k of Object.keys(seams)) delete seams[k as keyof typeof seams]
})

// Another run, of somebody's own script, that is started in a folder.
let nth = 0
const another = (cwd: string, data: string): Promise<RunEnd> => {
  const runId = `en_other${++nth}`
  return run({ runId, script: path.join(import.meta.dirname, '..', 'workflows', 'brief.js'), args: { brief: 'x', answers: [] }, argsFile: null, seats: { claude: fakeSeat('claude', () => ({ output: 'ok' })) }, seatMap: {}, cap: 1, runDir: path.join(cwd, 'sandbox', 'engine', runId), cwd, extraDirs: [], timeoutMs: 5000, say: () => {}, guard: guard(data) })
}
const why = (end: RunEnd): string => (end.how === 'precondition' ? end.reasons.join('\n') : end.how)
const holders = async (r: Ran): Promise<Array<string | null>> => Promise.all([r.w.dir, r.args.folder].map((f) => heldReason(r.w.data, f)))

test('no other run takes the second folder while a pair is at work in it, and a run that goes on holds it from its start', async () => {
  const w = world()
  const seen: string[] = []
  // A seat answers at once here, so what is asked of the folder meanwhile is asked as a step begins.
  const asks = (at: string) => (own: Own): Own => ({ ...own, step: async (name, input, c) => {
    if (name === at && !seen.length) {
      const [folder] = own.beside?.() as [string]
      const holder = (await whoHolds(w.data, folder)) as Lock | null
      seen.push(`${holder?.runId} ${holder?.repo === folder}`, why(await another(folder, w.data)))
    }
    return own.step(name, input, c)
  } })
  const r = await pair({ w, own: asks('judge the build'), plays: { implementer: builds(), faults: () => ({ fail: 'broke off' }) } })
  assert.equal(seen[0], `${r.runId} true`)
  assert.match(seen[1] ?? '', new RegExp(`the checkout is owned by run ${r.runId}, which is running`))
  assert.deepEqual(await holders(r), [null, null])

  // Nothing makes the folder in the run that goes on, so it is held from the start.
  seen.length = 0
  const next = await pair({ after: r, own: asks('original') })
  assert.equal(seen[0], `${next.runId} true`)
  assert.match(seen[1] ?? '', new RegExp(`owned by run ${next.runId}, which is running`))
  assert.deepEqual([next.result.status, labels(next), await holders(next)], ['complete', ['faults'], [null, null]])
  assert.equal(readLock(lockFile(w.data, r.args.folder)), null)
})

test('a command that would not go leaves both folders held, each with why, and clear names both and gives both back', async () => {
  const stays = (own: Own): Own => ({ ...own, step: async (name, input, c): Promise<StepEnd> => {
    if (name !== 'judge the base') return own.step(name, input, c)
    c.started(4242, 'npm test', 'there')
    return { output: { unknown: 'it would not go' }, known: false, unended: true }
  } })
  const r = await pair({ own: stays, over: { keep: true } })
  assert.equal(r.result.stopPoint, 'checks')
  assert.match(r.logs, /the second folder \S+ is not given back: 1 process\(es\) the engine could not end may still be running\. See it with/)
  for (const held of await holders(r)) assert.match(String(held), new RegExp(`left by run ${r.runId}, which is not running`))
  assert.match(why(await another(r.args.folder, r.w.data)), new RegExp(`left by run ${r.runId}`))
  // Nor is it gone on from so.
  const next = await pair({ after: r })
  assert.match(why(next.end), new RegExp(`${path.basename(r.args.folder)}: the checkout's lock was left by run ${r.runId}`))

  // As git and the disk name a folder: the temporary one may be given by its short name.
  const full = (f: string): string => fs.realpathSync.native(f)
  const out: string[] = []
  seams.say = (l) => void out.push(l)
  process.env.CENTIMANUS_DATA = r.w.data
  const clear = async (...argv: string[]): Promise<[number, string]> => {
    out.length = 0
    const code = await clearCommand(argv)
    return [code, [r.w.dir, r.args.folder].reduceRight((l, f) => l.replaceAll(f, full(f)), out.join('\n'))]
  }
  const [code, said] = await clear(r.runId)
  assert.equal(code, 0)
  assert.ok(said.startsWith(`run ${r.runId} holds ${full(r.w.dir)}\n`), said)
  assert.ok(said.includes(`it holds ${full(r.args.folder)} too, on purpose: 1 process(es) the engine could not end may still be running`), said)
  assert.deepEqual([(await holders(r)).every((h) => h !== null)], [true])
  const [gave, told] = await clear(r.runId, '--release')
  assert.deepEqual([gave, await holders(r)], [0, [null, null]], told)
  assert.ok(told.includes(`Released ${full(r.args.folder)}.\nReleased. Going again`), told)
  assert.match((await clear(r.runId))[1], /no checkout is held by run/)
  sh(r.args.folder, 'status')
})

test('both folders stay held also where the command that would not go left something that the engine then trips over', async () => {
  const w = world()
  const at = path.join(tmp('engine-stays-'), 'pid')
  // In the second folder alone it commits, so that the build is not where it was, and stays.
  put(w.dir, 'stays.mjs', `import { execFileSync } from 'node:child_process'\nimport fs from 'node:fs'\nif (process.cwd().includes('-build-')) {\n  execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'mine'])\n  fs.writeFileSync(${JSON.stringify(`${at}.part`)}, String(process.pid))\n  fs.renameSync(${JSON.stringify(`${at}.part`)}, ${JSON.stringify(at)})\n  setInterval(() => {}, 1000)\n}\n`)
  sh(w.dir, 'add', '.')
  sh(w.dir, 'commit', '-q', '-m', 'a build that stays')
  let over = false
  const there = (async () => {
    while (!over && !fs.existsSync(at)) await sleep(20)
  })()
  try {
    const r = await pair({ w: { ...w, head: headIn(w.dir) }, build: 'node stays.mjs', proc: { overdue: there, endWaitMs: 50, kill: () => {} } })
    assert.equal(r.result.stopPoint, 'faults', JSON.stringify(r.result))
    assert.match(String(r.result.problem), /is not at [0-9a-f]{12}, where the build ended/)
    assert.deepEqual(r.of('step_end', 'original').map((l) => [l.known, l.unended]), [[false, true]])
    for (const held of await holders(r)) assert.match(String(held), new RegExp(`left by run ${r.runId}, which is not running`))
    assert.match(r.logs, /the second folder \S+ is not given back: 1 process\(es\) the engine could not end/)
  } finally {
    over = true
    if (fs.existsSync(at)) killTree(Number(fs.readFileSync(at, 'utf8')))
  }
})

test('where somebody holds the second folder that a pair made, the pair stops and leaves it as it is', async () => {
  const r = await pair({ own: (own) => ({ ...own, step: (name, input, c) => own.step(name, input, { ...c, claim: async (folder) => {
    throw new Error(`${folder}: the checkout is owned by somebody`)
  } }) }) })
  assert.deepEqual([r.result.stopPoint, labels(r)], ['readings', []])
  assert.match(String(r.result.problem), /owned by somebody$/)
  assert.match(r.logs, /is there and is not held by this run, so it is left as it is/)
})

test("the step's branch is moved only while it is the one checked out: another name, also at the same commit, ends the step with both names", async () => {
  const w = world()
  const heads = (): string[] => ['step', 'other'].map((b) => sh(w.dir, 'rev-parse', b))
  const r = await pair({ w, plays: { implementer: (q, n) => {
    sh(w.dir, 'checkout', '-q', '-b', 'other')
    return builds()(q, n)
  } } })
  assert.equal(r.result.stopPoint, 'build')
  assert.match(String(r.result.problem), /slugs is on other and not on step: nothing was moved there$/)
  assert.deepEqual(heads(), [w.head, w.head])
  assert.match(notLeft(r), /is on other and was on step/)
  sh(w.dir, 'checkout', '-q', 'step')
  assert.equal(notLeft(r), '')

  // The same as the checks are committed.
  const next = await pair({ after: r, own: (own) => ({ ...own, step: async (name, input, c) => {
    if (name === 'commit the checks') sh(w.dir, 'checkout', '-q', '-B', 'other')
    return own.step(name, input, c)
  } }) })
  assert.match(String(next.result.problem), /^the checks could not be committed: \S+slugs is on other and not on step: nothing was moved there$/)
  const built = headIn(next.args.folder)
  assert.deepEqual(heads(), [built, built])
  keptClean(next)
  sh(w.dir, 'checkout', '-q', 'step')
  const last = await pair({ after: next })
  assert.deepEqual([last.result.status, labels(last), heads()], ['complete', [], [last.result.head, built]])
})
