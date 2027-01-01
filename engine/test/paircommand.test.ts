// The command `pair`: what it refuses, what its look says, and that the launch that was looked at is the one that
// starts (main.ts, pair.ts). Stand-ins for both vendors; nothing is paid for.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { pairCommand, runCommand, seams } from '../src/main.ts'
import { PAIR_SCRIPT, callsOf, pairSeatMap, parsePair } from '../src/pair.ts'
import type { Look } from '../src/show.ts'
import { tmp } from './helpers.ts'
import { BUILD, CHECK, CONTRACT, desk, headIn } from './pair-rig.ts'

beforeEach(() => {
  for (const k of Object.keys(seams)) delete seams[k as keyof typeof seams]
})

const io = { readFile: () => CONTRACT, readStdin: () => '' }
const WHOLE = ['c.md', '--repo', '.', '--check', CHECK, '--build', BUILD, '--cap', '9']
const without = (flag: string): string[] => WHOLE.filter((_, i) => WHOLE[i] !== flag && WHOLE[i - 1] !== flag)
const but = (flag: string, v: string): string[] => WHOLE.map((a, i) => (WHOLE[i - 1] === flag ? v : a))

test('what a pair is launched with, and each thing it refuses, with why', () => {
  const o = parsePair([...WHOLE, '--timeout-min', '9', '--wait'], io)
  assert.deepEqual([o.name, o.cap, o.builds, o.checkMin, o.rest], ['Slugs', 9, 'claude', 5, ['--timeout-min', '9', '--wait']])
  const rows: Array<[string[], RegExp]> = [
    [[], /usage: /],
    [without('--repo'), /--repo is needed/],
    [without('--check'), /--check is needed.*\{files\}/],
    [without('--build'), /--build is needed.*"none"/],
    [without('--cap'), /--cap is needed/],
    [but('--cap', '5'), /--cap must be a whole number of 6 or more, not "5": a pair that goes well makes 6 paid calls, and up to 9/],
    [but('--check', 'node --test'), /--check cannot be run: /],
    [[...WHOLE, '--check-min', '31'], /from 1 to 30/],
    [[...WHOLE, '--builds', 'both'], /--builds must be claude or codex/],
    [[...WHOLE, '--name', ' '], /--name is empty/],
    [[...WHOLE, '--then', 'pr'], /--then is not taken by a pair: a pair pushes nothing/],
    [[...WHOLE, '--seats', 'x'], /--seats is not taken/],
    [[...WHOLE, '--fallback'], /--fallback is not taken by a pair: it would put one vendor on both sides/],
    [[...WHOLE, '--args', 'x'], /--args is not taken/],
    [[...WHOLE, '--cwd', 'x'], /--cwd is not taken/],
    [[...WHOLE, '--add-dir', 'x'], /--add-dir is not taken/],
    [[...WHOLE, 'd.md'], /the contract is one file/],
  ]
  for (const [argv, re] of rows) assert.throws(() => parsePair(argv, io), re, argv.join(' '))
  assert.throws(() => parsePair(['-', ...WHOLE.slice(1)], io), /the contract is empty/)
  assert.deepEqual([callsOf(BUILD), callsOf('none')], [{ usual: 6, most: 9 }, { usual: 5, most: 8 }])
})

test('each vendor on each side is the same rules with the two changed about', () => {
  const sides = (map: ReturnType<typeof pairSeatMap>, a: string): unknown => Object.entries(map.rules ?? {}).map(([label, r]) => [label, r.seat === a ? 'builds' : 'checks', r.effort])
  assert.deepEqual(sides(pairSeatMap('claude'), 'claude'), sides(pairSeatMap('codex'), 'codex'))
  for (const v of ['claude', 'codex'] as const) assert.ok(!JSON.stringify(pairSeatMap(v)).includes('fallback'))
})

test('run does not start one', async () => {
  await assert.rejects(runCommand([PAIR_SCRIPT, '--cap', '9']), /a pair is not started with run/)
})

test('the look says who does what, the two commands and how they are run, and where the second folder goes', async () => {
  const d = desk()
  process.env.MADE_UP_API_KEY = 'never shown'
  try {
    const look = await d.look(pairCommand, d.argv())
    assert.deepEqual([look.problems, look.cap, look.title, look.branch, look.head], [[], 9, 'Slugs', 'step', d.w.head])
    const text = [...look.seats, ...look.notes].join('\n')
    assert.ok(text.includes(`with your rights and no sandbox, on code that the two seats wrote: --check: ${CHECK} ; --build: ${BUILD}`), text)
    assert.match(text, /At most 20 runs of the first and 18 of the second without you, each ended after 5 minutes\. Going on from a stop/)
    assert.match(text, /without what looks like a key or a token and without the two vendors' own names: [^\n]*\bMADE_UP_API_KEY\b[^\n]*A secret under another name, or in a file, is not known for one/)
    const quoted = await d.look(pairCommand, d.argv().map((a) => (a === BUILD ? "node -e 'process.exit(0)'" : a)))
    assert.deepEqual([text, quoted.notes.join('\n')].map((t) => /single quote/.test(t)), [false, process.platform === 'win32'])
    assert.ok(!text.includes('never shown') && !/blind/i.test(text))
    assert.match(text, /Claude builds, in a second folder that is made beside the repository: \S+slugs-build-[0-9a-f]{8}, on branch centimanus\/build-/)
    assert.match(text, /Usually 6 paid calls, at most 9 without you/)
    const seat = (label: string): string => look.seats.find((s) => s.trim().startsWith(`${label}:`)) ?? ''
    assert.match(seat('reading-check'), /codex .*sandbox read-only/)
    assert.match(seat('checks*'), /codex .*sandbox workspace-write/)
    assert.match(seat('implementer'), /claude .*tools Bash,Read,Edit,Write/)
    assert.match(seat('faults'), /claude .*tools Read,Glob,Grep/)
    assert.deepEqual([d.calls.length, fs.readdirSync(path.dirname(d.w.main))], [0, ['slugs']])
  } finally {
    delete process.env.MADE_UP_API_KEY
  }
})

test('the launch that was looked at starts, and with another command, contract or HEAD none does', async () => {
  const d = desk()
  const { digest } = await d.look(pairCommand, d.argv())
  const refused = async (argv: string[], words: RegExp): Promise<void> => {
    d.err.length = 0
    assert.equal(await pairCommand([...argv, '--expect', digest]), 1)
    assert.match(d.err.join('\n'), words)
    assert.equal(d.calls.length, 0)
  }
  await refused(d.argv().map((a) => (a === BUILD ? 'node --version' : a)), /not the launch that was looked at: the args.*Nothing was started/)
  await refused(d.argv().map((a) => (a === CHECK ? `${CHECK} --test-concurrency=1` : a)), /the args/)
  fs.writeFileSync(d.contract, `${CONTRACT}More.\n`)
  await refused(d.argv(), /the args/)
  fs.writeFileSync(d.contract, CONTRACT)
  const file = path.join(tmp('engine-id-'), 'id')
  assert.equal(await pairCommand([...d.argv(), '--expect', digest, '--run-id-file', file]), 0, [...d.out, ...d.err].join('\n'))
  assert.equal(d.calls.length, 6)
  assert.match(fs.readFileSync(file, 'utf8'), /^en_/)
  assert.notEqual(headIn(d.w.dir), d.w.head)
  // Another HEAD is another launch.
  const before = d.calls.length
  d.err.length = 0
  assert.equal(await pairCommand([...d.argv(), '--expect', digest]), 1)
  assert.match(d.err.join('\n'), /HEAD/)
  assert.equal(d.calls.length, before)
})
