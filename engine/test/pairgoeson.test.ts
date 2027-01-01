// A pair by its commands: how it ends, what is said of it, and how it goes on (main.ts, continue.ts, reader.ts,
// wave.ts, review.ts, pairsteps.ts). Stand-ins for both vendors, real git and real `node --test`.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { readPrior } from '../src/continue.ts'
import { JOURNAL_FILE, readJournal } from '../src/journal.ts'
import { branchCommand, continueCommand, pairCommand, seams } from '../src/main.ts'
import type { PairArgs } from '../src/pair.ts'
import { leftOfPair, notAsLeft } from '../src/pairsteps.ts'
import { runsDir } from '../src/paths.ts'
import { pairEnd, readResult } from '../src/reader.ts'
import { builderTold, buildersOf, ownChecks } from '../src/review.ts'
import { endedSays } from '../src/wait.ts'
import { sh } from './helpers.ts'
import { CHECK, GOOD, READING, TEST, builds, desk, headIn, put, world } from './pair-rig.ts'

beforeEach(() => {
  for (const k of Object.keys(seams)) delete seams[k as keyof typeof seams]
})

type Desk = ReturnType<typeof desk>
const runs = (d: Desk): string[] => (fs.existsSync(runsDir(d.w.data)) ? fs.readdirSync(runsDir(d.w.data)) : []).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5))
const dirOf = (d: Desk, id: string): string => (JSON.parse(fs.readFileSync(path.join(runsDir(d.w.data), `${id}.json`), 'utf8')) as { runDir: string }).runDir
// A command, its exit code, what it said and the run it made.
async function does(d: Desk, command: (argv: string[]) => Promise<number>, argv: string[]): Promise<{ code: number; text: string; id: string; paid: string[] }> {
  const [had, calls] = [runs(d), d.calls.length]
  d.out.length = d.err.length = 0
  const code = await command(argv)
  return { code, text: [...d.out, ...d.err].join('\n'), id: runs(d).find((r) => !had.includes(r)) ?? '', paid: d.calls.slice(calls).map((c) => c.label) }
}

// ---------- what an end is read as ----------
test('a pair is complete or parked only with its account beside it, saying what its result says', () => {
  const account = '# A\n\n**complete**: all.\n'
  const result = { status: 'complete', questions: [], parked: [], head: 'abc', account }
  const read = (r: unknown, text: string | null) => pairEnd(readResult('pair', r), r, text)
  assert.deepEqual([read(result, account).outcome.what, read(result, account).next], ['complete', 'nothing'])
  const parked = { ...result, status: 'parked', parked: ['x'], problem: 'why', account: account.replace('complete', 'parked') }
  assert.deepEqual([read(parked, parked.account).outcome.what, read(parked, parked.account).outcome.problem], ['parked', 'why'])
  for (const [r, text] of [[result, null], [result, `${account} `], [{ ...result, account: parked.account }, parked.account], [{ ...result, account: undefined }, account], ['complete', account], [null, null]] as const) {
    assert.deepEqual([read(r, text).outcome.what, /not known/.test(String(read(r, text).outcome.problem))], ['stopped', true], JSON.stringify(r))
  }
  const stopped = { status: 'stopped', stopPoint: 'build', questions: ['q'] }
  assert.deepEqual([read(stopped, null).outcome.stopPoint, read(stopped, null).next], ['build', 'answer'])
})

// ---------- from a question to the end ----------
test('a pair that asks, is answered and comes out complete: what each command says, and who is said to have built', async () => {
  const d = desk({ w: world(true), plays: { 'reading-check': () => ({ output: { ...READING, asks: ['are digits kept?'] } }) } })
  const first = await does(d, pairCommand, d.argv())
  assert.equal(first.code, 3)
  assert.match(first.text, new RegExp(`stopped, at readings\\n  it says: One answer goes to all of it.*\\n  it asks: Codex asks: are digits kept\\?\\nto go on: npm run engine -- continue ${first.id} --answer "<your answer>"`))
  await assert.rejects(continueCommand([first.id]), /stopped at readings and waits for an answer.*Pass --answer "<text>"/)
  for (const [argv, re] of [[['--args', 'x'], /--args is not taken by a pair/], [['--seats', 'x'], /--seats is not taken/], [['--fallback'], /one vendor on both sides/], [['--decide', 'a=fix:b'], /--decide is not taken by a pair/], [['--then', 'pr'], /neither/]] as Array<[string[], RegExp]>) {
    await assert.rejects(continueCommand([first.id, '--answer', 'yes', ...argv]), re)
  }
  await assert.rejects(branchCommand([first.id]), /a pair is not branched/)

  const go = [first.id, '--answer', 'Digits are kept.']
  const look = await d.look(continueCommand, go)
  assert.deepEqual([look.problems, look.follows, look.cap], [[], { run: first.id, answered: 5 }, 6])
  assert.match(look.notes.join('\n'), /in a second folder that is there beside the repository/)
  const next = await does(d, continueCommand, [...go, '--expect', look.digest])
  assert.equal(next.code, 0, next.text)
  assert.deepEqual(next.paid, ['checks', 'implementer', 'faults'])
  // The account is printed, and the free and the paid way on.
  assert.match(next.text, /\n# Slugs: what came of the pair\n/)
  const said = endedSays(d.w.data, next.id)
  assert.equal(said.code, 0)
  assert.match(said.lines.join('\n'), /complete, at HEAD [0-9a-f]{12}\. What was shown, and what is only trusted: .*account\.md\n.*paid for: npm run engine -- review --repo .* --plan .*contract\.md.* --then pr\nthe second folder .*worktree remove '?.*slugs-build-.*branch -d centimanus\/build-/)
  await assert.rejects(continueCommand([next.id]), /is complete: nothing is left/)
  assert.ok(![first.text, next.text, ...look.notes, ...said.lines].some((t) => /blind/i.test(t)))

  const made = buildersOf(d.w.data, d.w.dir, d.w.head, headIn(d.w.dir))
  assert.deepEqual([[...made.by], [...made.checks], made.whole], [[['claude', [next.id]]], [['codex', [next.id]]], true])
  assert.equal((builderTold(made) as { builder: string }).builder, 'claude')
  assert.match(ownChecks(made, 'codex') ?? '', /^Codex reviews this branch and wrote the checks in it too/)
  assert.equal(ownChecks(made, 'claude'), null)

  // An account that is changed, or gone, is no account.
  const file = path.join(dirOf(d, next.id), 'account.md')
  fs.appendFileSync(file, 'and more')
  assert.match(endedSays(d.w.data, next.id).lines.join('\n'), /what the pair came to is not known/)
  fs.rmSync(file)
  assert.equal(endedSays(d.w.data, next.id).code, 3)
  const p = readPrior(d.w.data, next.id)
  assert.ok(!('refused' in p) && p.outcome?.what === 'stopped')
})

// ---------- what it goes on from ----------
test('a pair goes on only from both folders and the sealed checks as it left them, before anything is paid for', async () => {
  const d = desk({ plays: { implementer: builds(GOOD.replace("'-'", "'+'"), { asks: ['which dash?'] }) } })
  const first = await does(d, pairCommand, d.argv())
  assert.match(first.text, /stopped, at build\n  it says: .*1 of 2 checks.*\n  it asks: which dash\?/)
  const dir = dirOf(d, first.id)
  const lines = readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'))
  const args = JSON.parse(fs.readFileSync(path.join(dir, 'args.json'), 'utf8')) as PairArgs
  const seatMap = JSON.parse(fs.readFileSync(path.join(dir, 'seats.json'), 'utf8')) as unknown
  const now = (): string => notAsLeft({ args, seatMap, cwd: d.w.dir, runId: first.id, runDir: dir, data: d.w.data }).join()
  assert.equal(now(), '')
  // Each thing that is changed, what is said of it, and how it is put back.
  const head = headIn(d.w.dir)
  const sealed = (lines.find((l) => l.type === 'step_end' && l.name === 'seal')?.output as { seal: { copy: string } }).seal.copy
  const text = fs.readFileSync(path.join(sealed, TEST), 'utf8')
  const rows: Array<[() => unknown, RegExp, () => unknown]> = [
    [() => put(args.folder, 'src/new.mjs', 'x'), /slugs-build-\S+ has changes that are in no commit: src\/new\.mjs/, () => fs.rmSync(path.join(args.folder, 'src/new.mjs'))],
    [() => put(d.w.dir, 'new.mjs', 'x'), /slugs has changes that are in no commit: new\.mjs/, () => fs.rmSync(path.join(d.w.dir, 'new.mjs'))],
    [() => sh(d.w.dir, 'commit', '-q', '--allow-empty', '-m', 'mine'), /slugs is at [0-9a-f]{12} and was at/, () => sh(d.w.dir, 'reset', '-q', '--hard', head)],
    [() => sh(d.w.dir, 'checkout', '-q', '-b', 'other'), /is on other and was on step/, () => sh(d.w.dir, 'checkout', '-q', 'step')],
    [() => sh(args.folder, 'checkout', '-q', '--detach'), /is on no branch and was on centimanus/, () => sh(args.folder, 'checkout', '-q', args.made)],
    [() => fs.appendFileSync(path.join(sealed, TEST), '//'), /the sealed checks: in the copy test\/slug\.pair\.test\.mjs is not what was sealed/, () => fs.writeFileSync(path.join(sealed, TEST), text)],
  ]
  for (const [change, re, back] of rows) {
    change()
    assert.match(now(), re)
    back()
    assert.equal(now(), '')
  }
  // What is kept of the launch, and the journal: by the command, since that is where they are read.
  const answer = [first.id, '--answer', 'The minus sign.']
  for (const [file, change, re] of [
    ['args.json', (t: string) => t.replace(CHECK, `${CHECK} --other`), /the args that were kept are not the ones it was launched with/],
    ['seats.json', (t: string) => t.replace('"effort": "high"', '"effort": "low"'), /the seats that were kept are not the ones it was launched with/],
    [JOURNAL_FILE, (t: string) => t.replace('"step_end"', '"step_end'), /the journal of run \S+ is not whole: 1 line\(s\) cannot be read, 1 line\(s\) are missing/],
    [JOURNAL_FILE, (t: string) => t.replace(/^.*"agent_start".*\n/m, ''), /the journal of run \S+ is not whole: 1 line\(s\) are missing/],
  ] as Array<[string, (t: string) => string, RegExp]>) {
    const was = fs.readFileSync(path.join(dir, file), 'utf8')
    assert.notEqual(change(was), was)
    fs.writeFileSync(path.join(dir, file), change(was))
    const not = await does(d, continueCommand, answer)
    assert.deepEqual([not.code, not.paid], [1, []], file)
    assert.match(not.text, re)
    fs.writeFileSync(path.join(dir, file), was)
  }
  // By the command: nothing is paid for, and the look says it too.
  put(args.folder, 'src/new.mjs', 'x')
  put(d.w.dir, TEST, 'x')
  const go = [first.id, '--answer', 'The minus sign.']
  assert.match((await d.look(continueCommand, go)).problems.join(), /it is not as run \S+ left it/)
  const refused = await does(d, continueCommand, go)
  assert.deepEqual([refused.code, refused.paid], [1, []])
  assert.match(refused.text, /start a new pair/)
  // What `clear` says of a pair that died with such a thing left, also where git knows the check but no commit has it.
  sh(d.w.dir, 'add', TEST)
  assert.match(leftOfPair(dir, d.w.dir).join('\n'), /the pair's checks lie in .*: test\/slug\.pair\.test\.mjs\. The sealed ones are in .*\n.*second folder is .*, on branch centimanus\/build-.*, with changes in no commit: src\/new\.mjs$/)
  sh(d.w.dir, 'rm', '-q', '--cached', TEST)
  // And of one that died with a fault in: nobody is to take that for the builder's.
  fs.writeFileSync(path.join(dir, 'planted.json'), JSON.stringify({ id: 'F2', file: 'src/new.mjs' }))
  assert.match(leftOfPair(dir, d.w.dir).join('\n'), /\nthe change in src\/new\.mjs there is no work of the builder's: the engine had put the fault F2 into it on purpose/)
  fs.rmSync(path.join(dir, 'planted.json'))
  fs.rmSync(path.join(args.folder, 'src/new.mjs'))
  fs.rmSync(path.join(d.w.dir, 'test'), { recursive: true })
  d.plays.fixer = builds(GOOD)
  const next = await does(d, continueCommand, go)
  assert.deepEqual([next.code, next.paid], [0, ['fixer-r1', 'faults']], next.text)
})

test('a call that failed is made again with no answer, and a pair that is parked is not gone on with', async () => {
  const d = desk({ plays: { implementer: () => ({ fail: 'broke off' }) } })
  const first = await does(d, pairCommand, d.argv())
  assert.match(first.text, /stopped, at build\n  it says: the call "implementer" failed\n1 call\(s\) failed in it; going on makes only those again: npm run engine -- continue \S+$/m)
  await assert.rejects(continueCommand([first.id, '--answer', 'x']), /takes no answer where it ended: go on without one/)
  d.plays.implementer = builds()
  d.plays.faults = () => ({ output: { faults: [] } })
  const next = await does(d, continueCommand, [first.id])
  assert.deepEqual([next.code, next.paid], [3, ['implementer', 'faults']], next.text)
  assert.match(next.text, /\nparked\n  it says: 0 of 2 demands .*\nwhat it came to: .*account\.md\nnothing goes on from here/)
  await assert.rejects(continueCommand([next.id]), /is parked, and a pair does not go on from there/)
})
