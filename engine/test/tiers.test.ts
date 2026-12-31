// Which model a tier is, what the kit's ask comes to, and what a rule that names a tier sends (#124).

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { changedRule, laterSeat } from '../src/branch.ts'
import { briefSeatMap, parseBrief } from '../src/brief.ts'
import { JOURNAL_FILE, readJournal } from '../src/journal.ts'
import { DISPATCH_FILE, declaredDispatch, modelTierOf } from '../src/kit.ts'
import { describeSeats } from '../src/launch.ts'
import { preflight } from '../src/preflight.ts'
import { launchReasons, run, sentOf } from '../src/runtime.ts'
import type { SeatMap, SeatRule } from '../src/runtime.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import { CLAUDE_FALLBACK, CLAUDE_TIERS, CODEX_TIERS, PING_MODEL, MODEL_TIERS, isModelTier } from '../src/seats/tiers.ts'
import type { TierModels } from '../src/seats/tiers.ts'
import { VENDORS, VENDOR_NAMES } from '../src/seats/vendors.ts'
import { fixture, guard, limits, repo, tmp } from './helpers.ts'

// ---------- the table ----------
test('each vendor fills all four tiers, with the models ruled on 12-31', () => {
  assert.deepEqual([...MODEL_TIERS], ['probe', 'small', 'build', 'top'])
  const models = (v: 'claude' | 'codex') => MODEL_TIERS.map((t) => VENDORS[v].tiers[t].model)
  assert.deepEqual(models('claude'), ['haiku', 'haiku', 'sonnet', 'opus'])
  assert.deepEqual(models('codex'), ['gpt-6-luna', 'gpt-6-luna', 'gpt-6.3-astra', 'gpt-6.3-astra'])
  assert.deepEqual(MODEL_TIERS.map((t) => VENDORS.codex.tiers[t].effort), ['low', 'low', undefined, 'high'])
  assert.deepEqual(MODEL_TIERS.map((t) => VENDORS.claude.tiers[t].effort), [undefined, undefined, undefined, undefined])
  for (const v of VENDOR_NAMES) assert.deepEqual(Object.keys(VENDORS[v].tiers), [...MODEL_TIERS], v)
  // @ts-expect-error a vendor that leaves a tier out is no row
  const three: TierModels = { probe: { model: 'm' }, small: { model: 'm' }, build: { model: 'm' } }
  assert.equal(Object.keys(three).length, 3)
  for (const no of ['role', 'huge', '', 'toString', undefined, null, 1]) assert.equal(isModelTier(no), false, String(no))
})

test('what the engine names by itself is read from the table: the ping, the fallback, the brief, the build seat', () => {
  assert.equal(PING_MODEL, CLAUDE_TIERS.probe.model)
  assert.deepEqual(CLAUDE_FALLBACK, { seat: 'claude', model: CLAUDE_TIERS.top.model, effort: 'high' })
  assert.equal(VENDORS.claude.models.build.model, CLAUDE_TIERS.build.model)
  assert.equal(VENDORS.claude.models.brief.model, CLAUDE_TIERS.build.model)
  assert.equal(VENDORS.codex.models.brief.model, CODEX_TIERS.build.model)
})

// ---------- the kit's ask ----------
test("the kit's model and effort come to a tier in one place, and what is not known is build", () => {
  const is = (tier: string, asks: Array<Parameters<typeof modelTierOf>[0]>): void => {
    for (const a of asks) assert.equal(modelTierOf(a), tier, JSON.stringify(a))
  }
  is('probe', [{ model: 'haiku' }, { model: 'haiku', effort: 'high' }, { model: 'claude-haiku-4-5' }])
  is('small', [{ model: 'sonnet', effort: 'low' }, { model: 'claude-sonnet-5', effort: 'low' }])
  is('build', [{ model: 'sonnet' }, { model: 'sonnet', effort: 'medium' }, { model: 'sonnet', effort: 'high' }])
  is('top', [{ model: 'opus' }, { model: 'opus', effort: 'low' }, { model: 'claude-opus-5' }])
  // Never cheaper because nobody knew it.
  is('build', [{}, { effort: 'low' }, { model: '' }, { model: 'another', effort: 'low' }, { model: 'mini' }])
})

test('a kit that speaks tiers is taken at its word, over the model beside it; a tier nobody has counts for nothing', () => {
  for (const tier of MODEL_TIERS) assert.equal(modelTierOf({ tier, model: 'opus', effort: 'low' }), tier)
  assert.equal(modelTierOf({ tier: 'huge' }), 'build')
  assert.equal(modelTierOf({ tier: 'role', model: 'opus' }), 'top')
})

// ---------- a rule that names a tier ----------
const LUNA = CODEX_TIERS.small.model
const ASTRA = CODEX_TIERS.build.model
const ROLE: SeatRule = { seat: 'codex', tier: 'role' }

test("what a rule and an ask come to: a named tier, the role's own, and a rule as it was before", () => {
  const sent = (rule: SeatRule, ask: Parameters<typeof sentOf>[1]): string => {
    const { model, effort } = sentOf(rule, ask)
    return `${model ?? '-'} ${effort ?? '-'}`
  }
  assert.equal(sent(ROLE, { model: 'haiku' }), `${LUNA} low`, "no effort is named, so the tier's own")
  assert.equal(sent(ROLE, { model: 'sonnet', effort: 'low' }), `${LUNA} low`)
  assert.equal(sent(ROLE, { model: 'sonnet', effort: 'medium' }), `${ASTRA} medium`)
  assert.equal(sent(ROLE, { model: 'opus', effort: 'low' }), `${ASTRA} low`, 'a ruler asked at low does not go high')
  assert.equal(sent(ROLE, { model: 'opus' }), `${ASTRA} high`)
  assert.equal(sent(ROLE, {}), `${ASTRA} -`)
  assert.equal(sent(ROLE, { tier: 'small', effort: 'medium' }), `${LUNA} medium`)
  assert.equal(sent({ ...ROLE, effort: 'max' }, { model: 'haiku', effort: 'low' }), `${LUNA} max`)
  assert.equal(sent({ seat: 'codex', tier: 'top', effort: 'high' }, { model: 'sonnet', effort: 'low' }), `${ASTRA} high`)
  assert.equal(sent({ seat: 'codex', tier: 'probe' }, { model: 'opus' }), `${LUNA} low`)
  assert.equal(sent({ seat: 'claude', tier: 'small' }, { model: 'opus', effort: 'low' }), 'haiku low')
  assert.equal(sent({ seat: 'claude', tier: 'role' }, { model: 'sonnet', effort: 'low' }), 'haiku low')
  // As it was: a model, or none.
  assert.equal(sent({ seat: 'codex', model: 'gpt-x' }, { model: 'haiku' }), 'gpt-x -')
  assert.equal(sent({ seat: 'codex' }, { model: 'haiku' }), '- -')
  assert.equal(sent({ seat: 'claude' }, { model: 'sonnet', effort: 'low' }), 'sonnet low', "a gate stays the kit's own")
  assert.equal(sent({ seat: 'claude', model: 'opus' }, { tier: 'probe' }), 'opus -')
  assert.equal(sent({ seat: 'another' }, { model: 'haiku', effort: 'low' }), '- low')
  // A kit that speaks tiers and no model must not leave a Claude review to the seat's own default.
  assert.equal(sent({ seat: 'claude' }, { tier: 'top', effort: 'medium' }), 'opus medium')
})

test('a rule names a model or a tier, never both, and one that there is: refused before anything is paid', async () => {
  const r = repo()
  const WRONG: Array<[SeatMap, RegExp]> = [
    [{ default: { seat: 'codex', model: 'm', tier: 'small' } }, /rule "default" names a model \("m"\) and a tier \("small"\): name one of them/],
    [{ rules: { a: { seat: 'claude', model: 'haiku', tier: 'role' } } }, /rule "a" names a model/],
    [{ rules: { a: { seat: 'codex', tier: 'huge' as 'top' } } }, /rule "a" names a tier that does not exist: "huge"\. It is probe, small, build or top, or role for the role's own/],
    [{ rules: { a: { seat: 'fake', tier: 'top' } } }, /rule "a" names a tier, and "fake" is no vendor that has models for one/],
    [{ default: ROLE, calls: { 1: { seat: 'codex', model: 'm', tier: 'top' } } }, /names a model \("m"\) and a tier \("top"\)/],
    [{ default: ROLE, calls: { 1: { seat: 'codex', tier: 'huge' as 'top' } } }, /names a tier that does not exist: "huge"/],
    // The fallback is looked at too, though this run may never come to it.
    [{ default: ROLE, codex: { fallback: { seat: 'claude', tier: 'tpo' as 'top' } } }, /rule "codex\.fallback" names a tier that does not exist/],
  ]
  const seats = Object.fromEntries(['claude', 'codex', 'fake'].map((n) => [n, fakeSeat(n, () => ({ output: 'ok' }))]))
  const check = (seatMap: SeatMap) => preflight({ script: fixture('labels.js'), args: r.args, seatMap, cap: 5, cwd: r.dir, runDir: r.runDir, seatNames: Object.keys(seats) }, guard(r.data, { codexLimits: () => limits(Date.now(), 10, 20) }))
  for (const [seatMap, like] of WRONG) {
    const { reasons } = await check(seatMap)
    assert.equal(reasons.length, 1, reasons.join(' | '))
    assert.match(reasons[0] as string, like)
    assert.match(launchReasons({ seats, seatMap, cap: 1, script: fixture('labels.js') }).join(), like, 'and with no guard')
    assert.match(describeSeats(seatMap, { cap: 1, lean: true, from: 'file' }).join('\n'), /refused: it names a/, 'and shown as refused')
  }
  assert.deepEqual((await check({ default: ROLE, rules: { a: { seat: 'claude', tier: 'small' } } })).reasons, [])
})

// The labels fixture asks opus at high for each label, and nothing for the call with none.
test('a seat map file with tiers: each call is sent, printed and journaled with the model it gets', async () => {
  const dir = tmp('engine-run-')
  const said: string[] = []
  const seats = { claude: fakeSeat('claude', () => ({ output: 'ok' })), codex: fakeSeat('codex', () => ({ output: 'ok' })) }
  const seatMap: SeatMap = { default: ROLE, rules: { small: { seat: 'codex', tier: 'small', effort: 'low' }, cheap: { seat: 'claude', tier: 'small' }, old: { seat: 'codex', model: 'gpt-x' } } }
  const end = await run({ runId: 'en_t', script: fixture('labels.js'), args: { labels: ['role', 'small', 'cheap', 'old'] }, argsFile: null, seats, seatMap, cap: 9, runDir: dir, cwd: dir, extraDirs: [], timeoutMs: 5000, say: (l) => said.push(l) })
  assert.equal(end.how, 'returned')
  const want = [['codex', ASTRA, 'high'], ['codex', LUNA, 'low'], ['claude', 'haiku', 'high'], ['codex', 'gpt-x', 'high'], ['codex', ASTRA, undefined]]
  assert.deepEqual(readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8')).filter((l) => l.type === 'agent_reserved').map((l) => [l.seat, l.model, l.effort]), want)
  assert.deepEqual(seats.codex.calls.map((c) => c.model), [ASTRA, LUNA, 'gpt-x', ASTRA])
  assert.ok(said.some((l) => l.includes(`> small  [codex ${LUNA}/low]`)), said.join('\n'))
})

test('no line says only a tier: a role by its model where the roles are known, every model it may be where not', async () => {
  const map: SeatMap = { default: ROLE, rules: { a: { seat: 'codex', tier: 'probe' }, b: { seat: 'claude', tier: 'small' }, c: { seat: 'claude', tier: 'role' }, d: { seat: 'claude', tier: 'build' }, e: { ...ROLE, effort: 'max' } } }
  const lines = describeSeats(map, { cap: 1, lean: true, from: 'file' })
  const has = (label: string, text: string): void => {
    const line = lines.find((l) => l.startsWith(`  ${label}: `)) ?? ''
    assert.ok(line.startsWith(`  ${label}: ${text}`), line)
  }
  const either = `the model of the tier the call asks for (probe and small ${LUNA}, build and top ${ASTRA})`
  has('every other label', `codex, ${either}, the effort the script asks for, else the tier's own (probe and small low, top high), sandbox`)
  has('a', `codex ${LUNA}, the effort the script asks for, else low, sandbox`)
  has('b', 'claude haiku, no effort, permission')
  has('c', 'claude, the model of the tier the call asks for (probe and small haiku, build sonnet, top opus), the effort the script asks for, permission')
  has('d', 'claude sonnet, the effort the script asks for, permission')
  has('e', `codex, ${either}, effort xhigh, sandbox`)
  // A kit that says its roles in tiers.
  const dir = tmp('kit-says-')
  fs.writeFileSync(path.join(dir, 'sdd-task.js'), '')
  fs.writeFileSync(path.join(dir, DISPATCH_FILE), "export const dispatch = () => [{ who: 'sdd-task', roles: [{ role: 'gate', labels: ['gate-0'], tier: 'small' }, { role: 'reviewer', labels: ['review'], tier: 'top', effort: 'medium' }] }]\n")
  const dispatched = await declaredDispatch('sdd-task', path.join(dir, 'sdd-task.js'), {})
  const on = (m: SeatMap): string => describeSeats(m, { cap: 1, lean: true, from: 'file', dispatched }).join('\n')
  assert.ok(on({ default: ROLE }).includes(`gate (gate-0): codex ${LUNA}/low, sandbox`), on({ default: ROLE }))
  assert.ok(on({ default: ROLE }).includes(`reviewer (review): codex ${ASTRA}/medium (the kit's effort for the role), sandbox`))
  assert.match(on({}), /gate \(gate-0\): claude haiku, no effort[^]*reviewer \(review\): claude opus\/medium/)
})

test("a branch: a named model takes the tier's place, and a later call says the model it goes to", () => {
  const was: SeatRule = { seat: 'codex', model: LUNA, effort: 'low' } // as the journal has it
  assert.deepEqual(changedRule(was, { model: 'gpt-x' }), { seat: 'codex', model: 'gpt-x', effort: 'low' })
  assert.deepEqual(changedRule(was, { effort: 'high' }), { seat: 'codex', model: LUNA, effort: 'high' })
  assert.equal(laterSeat(ROLE, was), `codex ${LUNA}/low`)
  assert.equal(laterSeat({ seat: 'codex', tier: 'small' }, was), `codex ${LUNA}/low`)
  // It ran on the fallback, or on a model that no tier has any more.
  const fell: SeatRule = { seat: 'claude', model: 'opus', effort: 'high' }
  const either = `codex, the model of the tier (probe and small ${LUNA}, build and top ${ASTRA}) and effort the script asks for`
  assert.equal(laterSeat(ROLE, fell), `${either}, was claude opus/high`)
  assert.equal(laterSeat(ROLE, { seat: 'codex', model: 'gpt-old', effort: 'low' }), `${either}, was codex gpt-old/low`)
  assert.equal(laterSeat({ seat: 'codex', tier: 'top', effort: 'high' }, fell), `codex ${ASTRA}/high, was claude opus/high`)
  assert.equal(laterSeat({ seat: 'codex', tier: 'top', effort: 'high' }, was), `codex ${ASTRA}/high, was codex ${LUNA}/low`)
})

// Which tier the call had is not on record: it may have been the one that has another model now.
test('a branch: a model that its tiers no longer share is not said to be the one a later call goes to', () => {
  const small = CODEX_TIERS.small.model
  CODEX_TIERS.small.model = 'gpt-next'
  try {
    const either = `codex, the model of the tier (probe ${LUNA}, small gpt-next, build and top ${ASTRA}) and effort the script asks for`
    assert.equal(laterSeat(ROLE, { seat: 'codex', model: LUNA, effort: 'low' }), `${either}, was codex ${LUNA}/low`)
    assert.equal(laterSeat(ROLE, { seat: 'codex', model: ASTRA, effort: 'medium' }), `codex ${ASTRA}/medium`)
  } finally {
    CODEX_TIERS.small.model = small
  }
})

// ---------- a brief ----------
test("brief --tier: the tier's model, and --effort, else the tier's own, else the brief's default", () => {
  const brief = (on: string, ...more: string[]) => parseBrief(['b.md', '--on', on, '--repo', '/repo', '--cap', '2', ...more], { readFile: () => 'the brief', readStdin: () => '' })
  const got = (on: string, ...more: string[]): string => {
    const b = brief(on, ...more)
    return `${b.model}/${b.effort}`
  }
  assert.deepEqual(MODEL_TIERS.map((t) => got('codex', '--tier', t)), ['gpt-6-luna/low', 'gpt-6-luna/low', 'gpt-6.3-astra/high', 'gpt-6.3-astra/high'])
  assert.deepEqual(MODEL_TIERS.map((t) => got('claude', '--tier', t)), ['haiku/high', 'haiku/high', 'sonnet/high', 'opus/high'])
  assert.equal(got('codex', '--tier', 'small', '--effort', 'medium'), 'gpt-6-luna/medium')
  assert.deepEqual([got('codex'), got('claude')], ['gpt-6.3-astra/high', 'sonnet/high'], 'without either it stays as it was')
  assert.throws(() => brief('codex', '--tier', 'small', '--model', 'gpt-x'), /--tier and --model both name the model: give one of them/)
  for (const no of ['huge', 'role', '']) assert.throws(() => brief('codex', '--tier', no), /--tier must be probe, small, build or top, not/)
  // The map names the model, so the run, its digest and what goes on from it hold to that one. The reader too.
  const web = brief('codex', '--tier', 'small', '--web')
  assert.deepEqual(briefSeatMap(web), { default: { seat: 'codex', model: 'gpt-6-luna', effort: 'low' } })
  const said = describeSeats(briefSeatMap(web), { cap: 2, lean: true, from: 'brief', web: true })
  assert.equal(said.filter((l) => /codex gpt-6-luna\/low, sandbox/.test(l)).length, 2, said.join('\n'))
  assert.match(describeSeats(briefSeatMap(brief('claude', '--tier', 'small')), { cap: 2, lean: true, from: 'brief' }).join('\n'), /claude haiku, no effort/)
})
