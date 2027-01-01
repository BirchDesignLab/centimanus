// A yes given to an engine from before seats could go either way (#102) pays for nothing that its look did not show.
// That engine kept a fallback of Claude's that a seat map named, and the rules inside one of Codex's, and went by
// neither. The seats are stand-ins, the repos are throwaway, and nothing is paid for.
//
// fixtures/older-yes.json is what the engine at acd0dec printed and kept: the digest of a look at a wave, and of one
// at going on from it, what each digest was made of, and the seat map and options its run folder had. It was made by
// this very file, copied with no change into a checkout of acd0dec, and is not made again to fit:
//   OLDER_RECORD=1 node --disable-warning=ExperimentalWarning --test engine/test/olderyes.test.ts
// What hangs on the place is taken out of it: folders, commits and the hashes of files.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { JOURNAL_FILE } from '../src/journal.ts'
import { continueCommand, seams, waveCommand } from '../src/main.ts'
import type { SeatMap } from '../src/runtime.ts'
import { launchDigest } from '../src/show.ts'
import type { Facts, Look } from '../src/show.ts'
import { installedKit } from '../src/wave.ts'
import { FIXTURES, fixture, tmp } from './helpers.ts'
import { runs, setup, text } from './review-rig.ts'
import type { Setup } from './review-rig.ts'

beforeEach(() => {
  for (const k of Object.keys(seams)) delete seams[k as keyof typeof seams]
})

const CODEX = { seat: 'codex', model: 'gpt-x', effort: 'high' }
const OPUS = { seat: 'claude', model: 'opus', effort: 'high' }
const HAIKU = { seat: 'claude', model: 'haiku' }
// Every model is named, so that nothing but the fallback itself could tell the two engines' launches apart.
const MAPS: Record<string, SeatMap> = {
  'claude.fallback': { default: OPUS, rules: { 'review*': CODEX }, claude: { fallback: CODEX }, codex: { fallback: OPUS } } as SeatMap,
  'rules inside codex.fallback': { default: CODEX, codex: { fallback: { ...OPUS, rules: { 'implementer*': HAIKU } } as SeatMap['default'] } } as SeatMap,
}
const WAVE = "export const meta = {\n  name: 'sdd-wave',\n}\nawait agent('gate', { label: 'gate-0' })\nawait agent('build it', { label: 'implementer' })\nreturn { status: 'complete', tasks: [] }\n"

type Parts = Record<string, string>
type Kept = { digest: string; parts: Parts }
type Old = { look: Kept; seats: unknown; launch: unknown; goesOn: Kept }
const FILE = fixture('older-yes.json')
const RECORD = process.env.OLDER_RECORD === '1'
const old = (): Record<string, Old> => (fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : {}) as Record<string, Old>

// A look, and each field its digest is made of, as the one form of it that is hashed (show.ts, canonical).
async function looked(s: Setup, work: () => Promise<number>): Promise<{ look: Look; parts: Parts }> {
  const real = JSON.stringify
  const whole: string[] = []
  JSON.stringify = ((...a: Parameters<typeof real>) => {
    const out = real(...a)
    if (typeof out === 'string' && out.startsWith('["centimanus launch 1"')) whole.push(out)
    return out
  }) as typeof real
  s.said.length = 0
  try {
    assert.equal(await work(), 0, text(s))
  } finally {
    JSON.stringify = real
  }
  const [, ...parts] = JSON.parse(whole[0] as string) as [string, ...Array<[string, string]>]
  return { look: JSON.parse(s.said.find((l) => l.startsWith('{')) as string) as Look, parts: Object.fromEntries(parts) }
}
// No folder, commit, run or file's hash of this machine.
function plain(s: Setup, parts: Parts): Parts {
  const one = (v: string): string => {
    let out = v
    for (const [dir, name] of [[s.dir, '<repo>'], [fs.realpathSync.native(s.dir), '<repo>'], [s.data, '<data>'], [FIXTURES, '<fixtures>']] as const) {
      for (const form of [JSON.stringify(dir).slice(1, -1), dir.replaceAll('\\', '/')]) out = out.replaceAll(form, name)
    }
    return out.replaceAll('\\\\', '/').replace(/\b(?:[0-9a-f]{64}|[0-9a-f]{40})\b/g, '<hash>').replace(/\ben_\w+/g, '<run>')
  }
  return Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, one(v)]))
}
// The digest of an older look, as that engine would have printed it here: what it was made of there, in this place.
function digestHere(was: Kept, now: { look: Look; parts: Parts }, s: Setup): string {
  const { seats: _seats, ...rest } = plain(s, now.parts)
  const { seats, ...before } = was.parts
  assert.deepEqual(rest, before, 'nothing but the seats could tell the two apart')
  const tag = (was.digest.split('.')[1] as string).slice(12, 16)
  assert.equal(createHash('sha256').update(seats as string).digest('hex').slice(0, 4), tag, 'these are the seats of that digest')
  return launchDigest(Object.fromEntries(Object.entries({ ...now.parts, seats: seats as string }).map(([k, v]) => [k, JSON.parse(v)])) as Facts)
}

function wave(map: SeatMap): Setup {
  const s = setup()
  fs.writeFileSync(path.join(installedKit(s.dir), 'sdd-wave.js'), WAVE)
  const file = path.join(tmp('engine-seats-'), 'map.json')
  fs.writeFileSync(file, JSON.stringify(map))
  s.argv = [...s.argv.filter((a) => a !== '--then' && a !== 'pr'), '--seats', file]
  s.reply = () => ({ output: 'fine' })
  return s
}
const capped = (s: Setup): string[] => s.argv.map((a, i) => (s.argv[i - 1] === '--cap' ? '1' : a))
const calls = (s: Setup): number => s.claude.calls.length + s.codex.calls.length

for (const [name, map] of Object.entries(MAPS)) {
  if (RECORD) {
    test(`recorded: ${name}`, async () => {
      const s = wave(map)
      const first = await looked(s, () => waveCommand([...s.argv, '--show']))
      s.said.length = 0
      assert.equal(await waveCommand(capped(s)), 1, text(s))
      const run = runs(s)[0]
      const id = String(run?.p.runId)
      const seats = JSON.parse(fs.readFileSync(path.join(String(run?.p.runDir), 'seats.json'), 'utf8')) as unknown
      const next = await looked(s, () => continueCommand([id, '--cap', '5', '--show']))
      const kept = (l: typeof first): Kept => ({ digest: l.look.digest, parts: plain(s, l.parts) })
      fs.writeFileSync(FILE, `${JSON.stringify({ ...old(), [name]: { look: kept(first), seats, launch: { ...run?.p.launch, plan: undefined }, goesOn: kept(next) } }, null, 1)}\n`)
    })
    continue
  }

  test(`a look of before at a map with ${name} starts nothing now, and says that it is the seats; a look of now does`, async () => {
    const s = wave(map)
    const now = await looked(s, () => waveCommand([...s.argv, '--show']))
    const digest = digestHere(old()[name]?.look as Kept, now, s)
    s.said.length = 0
    assert.equal(await waveCommand([...s.argv, '--expect', digest]), 1, text(s))
    assert.match(text(s), /this is not the launch that was looked at: the seat map \(vendor, model, effort\) differs\. Nothing was started\. Look again with --show/)
    assert.equal(calls(s), 0)
    assert.equal(await waveCommand([...s.argv, '--expect', now.look.digest]), 0, text(s))
  })

  test(`a run of before whose kept map has ${name} is gone on from without it, and that is said; --fallback takes it up, and a look of before starts nothing`, async () => {
    const s = wave(map)
    assert.equal(await waveCommand(capped(s)), 1, text(s))
    const run = runs(s)[0]
    const [id, dir] = [String(run?.p.runId), String(run?.p.runDir)]
    // Its folder as that engine left it.
    const was = old()[name] as Old
    fs.writeFileSync(path.join(dir, 'seats.json'), JSON.stringify(was.seats))
    const journal = path.join(dir, JOURNAL_FILE)
    fs.writeFileSync(journal, fs.readFileSync(journal, 'utf8').split('\n').map((l) => (l.includes('"type":"run_start"') ? JSON.stringify({ ...(JSON.parse(l) as object), seatMap: was.seats, launch: was.launch }) : l)).join('\n'))
    const paid = calls(s)

    const without = await looked(s, () => continueCommand([id, '--cap', '5', '--show']))
    const left = without.look.notes.filter((l) => l.startsWith(`run ${id} names `))
    assert.equal(left.length, 1, without.look.notes.join('\n'))
    assert.match(left[0] as string, /was made when .* gone by: .* left out\. To go by (it|that), give --fallback to continue$/)
    const inForce = (JSON.parse(without.parts.seats as string) as { map: SeatMap }).map
    assert.deepEqual([inForce.claude?.fallback, inForce.codex?.fallback], [undefined, OPUS])

    assert.equal(await continueCommand([id, '--cap', '5', '--expect', digestHere(was.goesOn, without, s)]), 1, text(s))
    assert.match(text(s), /not the launch that was looked at: the seat map \(vendor, model, effort\) differs/)
    assert.equal(calls(s), paid)

    const taken = await looked(s, () => continueCommand([id, '--cap', '5', '--fallback', '--show']))
    assert.deepEqual((JSON.parse(taken.parts.seats as string) as { map: SeatMap }).map, was.seats)
    s.said.length = 0
    assert.equal(await continueCommand([id, '--cap', '5', '--fallback', '--expect', taken.look.digest]), 0, text(s))
    // That one has said yes, so one after it goes by it with no word more.
    assert.equal(runs(s)[0]?.p.launch?.fallbacks, 'all')
  })
}

if (!RECORD) test('where a vendor with a seat has no fallback, --fallback would be refused, so a seat map is asked for; and one that is given is gone by', async () => {
  const both = MAPS['claude.fallback'] as SeatMap
  const { codex: _codex, ...map } = both
  const s = wave(map)
  assert.equal(await waveCommand(capped(s)), 1, text(s))
  const run = runs(s)[0]
  const journal = path.join(String(run?.p.runDir), JOURNAL_FILE)
  fs.writeFileSync(journal, fs.readFileSync(journal, 'utf8').replace(',"fallbacks":"all"', ''))
  const argv = [String(run?.p.runId), '--cap', '5']
  const { look } = await looked(s, () => continueCommand([...argv, '--show']))
  assert.match(look.notes.join('\n'), /left out\. To go by it, give continue a seat map with --seats that names a fallback for Codex's seats too$/m)
  const file = path.join(tmp('engine-seats-'), 'map.json')
  fs.writeFileSync(file, JSON.stringify(both))
  const given = await looked(s, () => continueCommand([...argv, '--seats', file, '--show']))
  assert.doesNotMatch(given.look.notes.join('\n'), /left out/)
  assert.deepEqual((JSON.parse(given.parts.seats as string) as { map: SeatMap }).map, both)
})
