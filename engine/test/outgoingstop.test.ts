// A stop that is asked for while what goes out is looked through: by the real `stop`, in a process of its own. The
// rest is as in outgoingpush.test.ts.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { readPrior } from '../src/continue.ts'
import type { Prior } from '../src/continue.ts'
import { briefCommand, reviewCommand, seams, waveCommand } from '../src/main.ts'
import { gitIn } from '../src/outgoing.ts'
import { stopFile } from '../src/paths.ts'
import { tmp } from './helpers.ts'
import { NAME, briefOf, builds, idOf, listed, onOrigin, world } from './outgoing-rig.ts'
import { setup, text } from './review-rig.ts'
import type { Setup } from './review-rig.ts'

beforeEach(() => {
  for (const k of Object.keys(seams)) delete seams[k as keyof typeof seams]
})

test('a stop that comes while it is looked through is not lost', async () => {
  for (const more of [[], ['--review', 'none']]) {
    const s = setup()
    listed(s)
    const was = seams.say as (l: string) => void
    let looks = 0
    seams.say = (l) => {
      was(l)
      if (l.startsWith('looked through') && ++looks === (more.length ? 1 : 2)) fs.writeFileSync(stopFile(s.data, idOf(s)), '')
    }
    assert.equal(await waveCommand([...s.argv, ...more]), 3, text(s))
    assert.deepEqual(s.outward, [])
    assert.match(text(s), /^nothing was pushed: the launch was stopped$/m)
  }
})

// The real `stop`, in a process of its own, while git is waited for in the look: `slow` for longer than it waits
// for an answer (stop.ts), or only until its request is there. `nth`: which look, `run`: which run is asked.
// `late`: not in the look but as its line is said, when git has been waited for and the launch hears nothing yet.
async function stoppedInLook(s: Setup, go: () => Promise<number>, slow: boolean, nth = 1, run = nth - 1, late = false): Promise<{ code: number; stop: number | null; out: string }> {
  let looks = 0
  let asked: Promise<number | null> | null = null
  const out = path.join(tmp('engine-stop-'), 'out')
  const wait = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  const ask = (): void => {
    if (++looks === nth) {
      const file = fs.openSync(out, 'w')
      const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(import.meta.dirname, '..', 'src', 'main.ts'), 'stop', idOf(s, run)], { env: { ...process.env, CENTIMANUS_DATA: s.data }, stdio: ['ignore', file, file], windowsHide: true })
      fs.closeSync(file)
      asked = new Promise((done) => child.on('exit', done))
      const until = Date.now() + 25_000
      while (Date.now() < until && !(slow ? fs.readFileSync(out, 'utf8').includes('is over') : fs.existsSync(stopFile(s.data, idOf(s, run))))) wait(50)
    }
  }
  const was = seams.say as (l: string) => void
  if (late) seams.say = (l) => {
    was(l)
    if (l.startsWith('looked through')) ask()
  }
  else seams.git = (cwd) => (args, input) => {
    if (args.includes('--parents')) ask()
    return gitIn(cwd)(args, input)
  }
  const code = await go()
  assert.ok(asked, text(s))
  return { code, stop: await (asked as Promise<number | null>), out: fs.readFileSync(out, 'utf8') }
}
const STOPS: Record<string, { nth: number; run?: number; reviews: number; go: (s: Setup) => Promise<number> }> = {
  'a brief': { nth: 1, reviews: 0, go: (s) => {
    s.reply = () => ({ ...builds(s, 'x'), output: 'done' })
    return briefCommand([...briefOf(s), '--then', 'push'])
  } },
  'a wave, before its review': { nth: 1, reviews: 0, go: (s) => waveCommand(s.argv) },
  'a wave, before its push': { nth: 2, reviews: 1, go: (s) => waveCommand(s.argv) },
  'a wave whose review is over, asked by its own run': { nth: 2, run: 0, reviews: 1, go: (s) => waveCommand(s.argv) },
  'a wave that nobody reviews': { nth: 1, reviews: 0, go: (s) => waveCommand([...s.argv, '--review', 'none']) },
  'a review': { nth: 1, reviews: 1, go: (s) => reviewCommand(['--repo', s.dir, '--plan', s.plan, '--cap', '6', '--on', 'codex', '--then', 'pr']) },
}
for (const [name, { nth, run, reviews, go }] of Object.entries(STOPS)) for (const slow of [true, false]) {
  test(`${name}: a stop during a ${slow ? 'slow' : 'quick'} look is heard before anything is pushed or started`, async () => {
    const s = world()
    const got = await stoppedInLook(s, () => go(s), slow, nth, run)
    assert.deepEqual([got.code, got.stop, s.codex.calls.length, s.outward, onOrigin(s)], [3, 0, reviews, [], [`main ${s.base}`]], `${got.out}\n${text(s)}`)
    assert.match(text(s), /^nothing was pushed: the launch was stopped$/m)
    assert.match(got.out, slow ? /is over, and its launch was looking through what would go out, and hears nothing meanwhile\. The request stays: if it still goes on, it hears it before anything is pushed or started/ : /is over, and what its launch had still to do is stopped: nothing more is started, and nothing is pushed/)
    assert.deepEqual(fs.readdirSync(path.join(s.data, 'engine-runs')).filter((f) => /\.(stop|push)$/.test(f)), [], 'nothing of it is left')
  })
}

for (const [name, nth, argv] of [['a wave that nobody reviews', 1, ['--review', 'none']], ['a wave whose review approved', 2, []]] as const) {
  test(`${name}: a stop that waits its six seconds out between the look and the push is heard as well`, async () => {
    const s = world()
    const got = await stoppedInLook(s, () => waveCommand([...s.argv, ...argv]), true, nth, nth - 1, true)
    assert.deepEqual([got.code, got.stop, s.outward, onOrigin(s)], [3, 0, [], [`main ${s.base}`]], `${got.out}\n${text(s)}`)
    assert.match(text(s), /^nothing was pushed: the launch was stopped$/m)
    assert.deepEqual(fs.readdirSync(path.join(s.data, 'engine-runs')).filter((f) => /\.(stop|push)$/.test(f)), [], 'nothing of it is left')
  })
}

test('a stop of a brief whose look finds something, or of one that is asked before the look, is taken too; without --then a brief is as it was', async () => {
  const s = world()
  listed(s)
  const got = await stoppedInLook(s, () => {
    s.reply = () => ({ ...builds(s, NAME), output: 'done' })
    return briefCommand([...briefOf(s), '--then', 'push'])
  }, true)
  assert.deepEqual([got.code, got.stop, s.outward], [3, 0, []])
  assert.match(text(s), /^nothing was pushed: what would go out holds/m)
  assert.ok(!fs.existsSync(stopFile(s.data, idOf(s))))

  const t = world()
  t.reply = () => ({ ...builds(t, 'x'), output: 'done' })
  const was = seams.say as (l: string) => void
  seams.say = (l) => {
    was(l)
    if (l.startsWith('full result')) fs.writeFileSync(stopFile(t.data, idOf(t)), '')
  }
  assert.equal(await briefCommand([...briefOf(t), '--then', 'push']), 3, text(t))
  assert.match(text(t), /^nothing was pushed: the launch was stopped$/m)
  assert.deepEqual([t.outward, text(t).includes('looked through')], [[], false])

  const goesOn = (u: Setup): unknown => (readPrior(u.data, idOf(u)) as Prior).launch?.goesOn
  const u = world()
  u.reply = () => ({ ...builds(u, 'x'), output: 'done' })
  assert.equal(await briefCommand(briefOf(u)), 0, text(u))
  assert.deepEqual([goesOn(t), goesOn(u)], [true, undefined])
})
