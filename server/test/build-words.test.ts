// The build page's words and rules: what each step is drawn as, what the sentence says, what would
// follow if something were done, what may be copied, and when anything is read.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  barOf,
  buildHash,
  buildRoute,
  commandLine,
  doneWords,
  due,
  freed,
  freeWords,
  itemKey,
  itemTargets,
  itemTitle,
  linkOf,
  looksOf,
  notes,
  offerOf,
  pickOf,
  placesWords,
  readFailed,
  rowWords,
  sentence,
  sinceWords,
  staleOf,
  stepName,
  tickable,
  unsureWords,
  viewsToRead,
  waitingCommands,
  withheld,
} from '../../web/src/build/words.ts'
import type { WorkProgramAnswer, WorkProgramRow, WorkView } from '../src/types.ts'
import { asking, failing, merged, MIN, MIXED, NOW, open, run, step, stood, viewWith } from './build-fixtures.ts'

const mixed = viewWith(MIXED)
const at = (v: WorkView, id: string) => v.steps.find((s) => s.step === id) ?? assert.fail(id)
const item = (v: WorkView, key: string) => v.waiting.items.find((w) => itemKey(w) === key) ?? assert.fail(key)
const look = (v: WorkView, id: string) => looksOf(v).get(id) ?? assert.fail(id)
const drawn = (v: WorkView) => v.steps.map((s) => [s.step, look(v, s.step).is, look(v, s.step).says])
const STALE = { at: NOW + MIN, read: NOW, why: 'gh did not answer in time', away: false }

test('a step is named by what it is when that is 28 characters or less, else by its id', () => {
  assert.equal(stepName({ step: 'a', what: 'x'.repeat(28) }), 'x'.repeat(28))
  assert.equal(stepName({ step: 'a', what: 'x'.repeat(29) }), 'a')
  assert.equal(stepName({ step: 'a', what: null }), 'a')
})

test('each state has its own mark and words', () => {
  assert.deepEqual(drawn(mixed), [
    ['tokens', 'done', '#41 is merged'],
    ['cart', 'done', '#43 is merged'],
    ['a11y', 'held', 'lane two has it'],
    ['search', 'ready', 'may start now'],
    ['checkout', 'running', 'running'],
    ['rates', 'stopped', 'stopped, asks you'],
    ['receipts', 'review', '#46 waits for your merge'],
    ['load', 'waits', 'waits for two'],
    ['refunds', 'waits', 'waits for receipts by email'],
    ['emails', 'waits', 'waits for two'],
    ['wording', 'yours', 'yours to do'],
    ['gifts', 'waits', 'waits for your ruling'],
  ])
})

test('a ready step that is withheld is not drawn as ready', () => {
  const full = viewWith({ steps: [step('a'), step('b')], atOnce: 1, held: { a: 'lane one' } })
  assert.deepEqual(drawn(full), [['a', 'held', 'lane one has it'], ['b', 'held', 'ready, held back']])
})

test('with GitHub away nothing that hangs on it is drawn as done, ready or waiting, and a live run is said', () => {
  const away = viewWith({ ...MIXED, prs: 'gh: could not connect' })
  for (const [id, is] of drawn(away)) assert.ok(is === 'unknown' || id === 'wording', `${id} is ${is}`)
  assert.equal(look(away, 'checkout').says, 'not known, a run is live')
  assert.equal(look(away, 'search').says, 'not known')
})

test('from an older reading a step is not said to be able to start now', () => {
  assert.equal(looksOf(mixed, STALE).get('search')?.says, 'could start when read')
  assert.equal(looksOf(mixed, STALE).get('tokens')?.says, '#41 is merged')
})

test('how long ago is said as a person would', () => {
  assert.equal(sinceWords(0), 'just now')
  assert.equal(sinceWords(4999), 'just now')
  assert.equal(sinceWords(2 * MIN), '2m ago')
})

test('why more may wait than is listed is counted', () => {
  const away = viewWith({ steps: [step('a'), step('b', ['a'])], prs: 'gh: no' })
  assert.equal(unsureWords(away), 'There may be some: two things are not known')
  const half = viewWith({ ...MIXED, problem: 'the program has two current versions' })
  assert.equal(unsureWords(half), 'And maybe more: one thing is not known')
})

test('the sentence says what waits on you and what may start', () => {
  const s = sentence(mixed, new Set(), null)
  assert.equal(s.warm, 'Four things wait on you.')
  assert.equal(s.rest, 'One step may start.')
  assert.equal(s.under, '')
  const two = viewWith({ steps: [step('a'), step('b')], atOnce: 2 })
  assert.equal(sentence(two, new Set(), null).rest, 'Two steps may start.')
})

test('with something not known the sentence never says that nothing waits', () => {
  const away = viewWith({ steps: [step('a'), step('b', ['a'])], prs: 'gh: could not connect' })
  assert.equal(away.waiting.items.length, 0)
  const s = sentence(away, new Set(), null)
  assert.equal(s.warm, 'What waits on you is not all known.')
  assert.equal(s.rest, 'Nothing is offered to start.')
  const half = viewWith({ ...MIXED, problem: 'the program has two current versions' })
  assert.equal(sentence(half, new Set(), null).warm, 'Four things wait on you, and maybe more.')
})

test('nothing waiting, and a build that is all done, are said as they are', () => {
  const quiet = viewWith({ steps: [step('a'), step('b', ['a'])], runs: { a: [run('en_1')] } })
  assert.deepEqual([sentence(quiet, new Set(), null).warm, sentence(quiet, new Set(), null).rest], ['Nothing waits on you.', 'Nothing may start now.'])
  const all = viewWith({ steps: [step('a')], prs: [merged(1, 'b-a')] })
  assert.deepEqual([sentence(all, new Set(), null).warm, sentence(all, new Set(), null).rest], ['', 'Every step is done.'])
})

test('from an older reading the sentence is in the past and offers no start', () => {
  const s = sentence(mixed, new Set(), STALE)
  assert.equal(s.warm, 'Four things waited on you when this was read.')
  assert.equal(s.rest, 'No start is offered from it.')
  const quiet = viewWith({ steps: [step('a')], prs: [merged(1, 'b-a')] })
  assert.doesNotMatch(sentence(quiet, new Set(), STALE).rest, /Every step is done\.$/)
})

test('the places are free ones, from the view, and not the ready steps that fit', () => {
  assert.equal(placesWords(mixed), 'One of 3 places is free')
  assert.equal(placesWords(viewWith({ steps: [step('a'), step('b', ['a'])], atOnce: 1, prs: [open(1, 'b-a')] })), 'The one place is free')
  assert.equal(placesWords(viewWith({ steps: [step('a')], atOnce: 1, runs: { a: [run('en_1')] } })), 'No place is free')
})

test('only a merge, a step of yours and a ruling can be supposed done', () => {
  assert.deepEqual(mixed.waiting.items.map((w) => [itemKey(w), tickable(w)]), [
    ['answer:rates', false],
    ['merge:receipts', true],
    ['you:wording', true],
    ['ruling:gift-refunds', true],
  ])
})

test('a step that waits could start when every one of its blockers is supposed, one step deep', () => {
  const free = (...keys: string[]) => freed(mixed, new Set(keys))
  assert.deepEqual(free('merge:receipts'), { start: ['refunds'], yours: [] })
  assert.deepEqual(free('you:wording'), { start: [], yours: [] })
  assert.deepEqual(free('merge:receipts', 'you:wording'), { start: ['refunds', 'emails'], yours: [] })
  assert.deepEqual(free('ruling:gift-refunds'), { start: ['gifts'], yours: [] })
  // An answer is never supposed, so what waits for a stopped step stays waiting.
  assert.deepEqual(free('answer:rates'), { start: [], yours: [] })
  // A step of yours that is freed becomes yours to do; it does not start.
  const mine = viewWith({ steps: [step('a'), { id: 'try', kind: 'you', needs: ['merged:a'] }, step('b', ['done:try'])], prs: [open(1, 'b-a')] })
  assert.deepEqual(freed(mine, new Set(['merge:a'])), { start: [], yours: ['try'] })
})

test('the sentence says what would follow, and that nothing was changed', () => {
  const s = sentence(mixed, new Set(['merge:receipts', 'you:wording']), null)
  assert.equal(s.supposing, true)
  assert.equal(s.warm, 'refunds in the admin and order emails')
  assert.equal(`${s.lead}${s.warm}${s.rest}`, 'Then refunds in the admin and order emails could start.')
  assert.equal(s.under, 'Supposed only: nothing was changed. One of 3 places is free, so one of them at a time.')
  assert.equal(sentence(mixed, new Set(['you:wording']), null).rest, 'Then nothing more could start yet.')
  // A tick that is left over from an item that went is no supposing.
  assert.equal(sentence(mixed, new Set(['merge:gone']), null).supposing, false)
})

test('each thing that waits says what it frees', () => {
  const words = (key: string) => freeWords(mixed, item(mixed, key), null)
  assert.equal(words('merge:receipts'), 'Frees refunds in the admin')
  assert.equal(words('you:wording'), 'Frees order emails, once the rest is in')
  assert.equal(words('answer:rates'), 'It goes on from there')
  assert.equal(words('ruling:gift-refunds'), 'Frees gifts')
  assert.equal(freeWords(mixed, item(mixed, 'merge:receipts'), STALE), 'Frees refunds in the admin, as it was read')
})

test('a ruling has a thread to each step that needs it, anything else to its own step', () => {
  const two = viewWith({ steps: [step('a', ['ruled:paint']), step('b', ['ruled:paint'])] })
  assert.deepEqual(itemTargets(two, item(two, 'ruling:paint')), ['a', 'b'])
  assert.deepEqual(itemTargets(mixed, item(mixed, 'merge:receipts')), ['receipts'])
  assert.equal(itemTitle(mixed, item(mixed, 'merge:receipts')), 'Merge receipts by email')
  assert.equal(itemTitle(mixed, item(mixed, 'answer:rates')), 'Answer rate limits')
  assert.equal(itemTitle(mixed, item(mixed, 'you:wording')), 'approve the wording')
  assert.equal(itemTitle(mixed, item(mixed, 'ruling:gift-refunds')), 'Rule on gift-refunds')
})

test('a start is copied only when it is clear and the reading is current', () => {
  const clear = offerOf(mixed, at(mixed, 'search'), null)
  assert.match(clear?.command ?? '', /^npm run engine -- brief .* --on codex /)
  assert.deepEqual([clear?.folder, clear?.branch], ['C:/work/example-b-search', 'b-search'])
  assert.equal(offerOf(mixed, at(mixed, 'search'), STALE), null)
  assert.equal(offerOf(mixed, at(mixed, 'a11y'), null), null)
  assert.equal(offerOf(mixed, at(mixed, 'load'), null), null)
})

test('why a start is withheld is said, without the conductor\'s own reason a second time', () => {
  assert.deepEqual(withheld(at(mixed, 'load')), [])
  assert.match(withheld(at(mixed, 'a11y'))[0] ?? '', /^assignments: lane two says they hold it/)
  assert.deepEqual(withheld(at(mixed, 'tokens')), [])
})

test('a thing that waits has its commands, but not for a step somebody holds, nor a paid one from an old reading', () => {
  const answer = item(mixed, 'answer:rates')
  assert.match(waitingCommands(mixed, answer, null).commands[0] ?? '', /^npm run engine -- continue en_rates1 --answer/)
  assert.deepEqual(waitingCommands(mixed, answer, STALE).commands, [])
  assert.ok(waitingCommands(mixed, answer, STALE).why)
  const held = viewWith({ ...MIXED, held: { rates: 'lane six' } })
  const got = waitingCommands(held, item(held, 'answer:rates'), null)
  assert.deepEqual(got.commands, [])
  assert.match(got.why ?? '', /lane six/)
  assert.deepEqual(waitingCommands(mixed, item(mixed, 'you:wording'), STALE).commands, ['npm run conduct -- done site wording --project example'])
})

test('what is not known is said, with since when and what is still current', () => {
  const away = viewWith({ ...MIXED, prs: 'gh: could not connect' })
  const said = notes(away, null, NOW + 39_000)
  assert.equal(said.length, 1)
  assert.equal(said[0], 'GitHub did not answer 40s ago, so what has landed is not known: gh: could not connect. The engine runs and the records are current.')
  assert.deepEqual(notes(mixed, null, NOW), [])
  const blind = viewWith({ steps: [step('a')], runs: { a: 'the folder cannot be read' } })
  assert.match(notes(blind, null, NOW)[0] ?? '', /^Not all engine runs could be read/)
  const split = viewWith({ steps: [step('a')], problem: 'program site has more than one current version' })
  assert.deepEqual(notes(split, null, NOW), ['program site has more than one current version'])
  assert.equal(notes(mixed, STALE, NOW + 2 * MIN)[0], 'The last reading failed 1m ago: gh did not answer in time. What is shown was read 2m ago, and no start is offered from it.')
  assert.equal(notes(mixed, { ...STALE, away: true }, NOW + 2 * MIN)[0], 'The inbox has not answered for 1m. What is shown was read 2m ago, and no start is offered from it.')
  assert.match(notes(mixed, { ...STALE, away: true }, NOW + MIN)[0] ?? '', /^The inbox stopped answering just now\. /)
})

const good: WorkProgramAnswer = { known: true, at: NOW, view: mixed, failed: null }

test('a reading that fails keeps the good one before it, beside why', () => {
  const next: WorkProgramAnswer = { known: false, at: NOW + MIN, reason: 'too many reads are waiting' }
  assert.deepEqual(readFailed(good, next), { ...good, failed: { at: NOW + MIN, reason: 'too many reads are waiting' } })
  assert.equal(readFailed(null, next), next)
  assert.equal(readFailed(good, good), good)
  assert.deepEqual(staleOf({ answer: good, away: null }), null)
  assert.deepEqual(staleOf({ answer: { ...good, failed: { at: NOW + 1, reason: 'r' } }, away: null }), { at: NOW + 1, read: NOW, why: 'r', away: false })
  assert.deepEqual(staleOf({ answer: good, away: NOW + 5 }), { at: NOW + 5, read: NOW, why: '', away: true })
})

const row = (name: string, written: number, over: Partial<WorkProgramRow> = {}): WorkProgramRow => ({ project: 'p', name, repo: 'C:/work/p', steps: 9, written, trouble: null, ...over })

test('the views read for the rows are of the 8 written last that can be read', () => {
  const rows = Array.from({ length: 11 }, (_, i) => row(`n${i}`, i))
  rows.push(row('broken', 99, { repo: null, steps: null, trouble: { is: 'unreadable', why: 'w' } }))
  assert.deepEqual(viewsToRead(rows).map((r) => r.name), ['n10', 'n9', 'n8', 'n7', 'n6', 'n5', 'n4', 'n3'])
  assert.equal(rows[0]?.name, 'n0', 'the list itself is left as it is')
})

test('a row says what waits, or how many steps until it is read', () => {
  const r = row('site', 1)
  assert.deepEqual(rowWords(r, undefined), { text: '9 steps', tone: 'plain' })
  assert.deepEqual(rowWords(r, { answer: good, away: null }), { text: 'Four things wait on you', tone: 'warm' })
  assert.deepEqual(rowWords(r, { answer: good, away: NOW }), { text: 'Four things waited on you', tone: 'warm' })
  assert.deepEqual(rowWords(r, { answer: { known: false, at: NOW, reason: 'x' }, away: null }), { text: 'Not known', tone: 'clay' })
  const away = viewWith({ steps: [step('a')], prs: 'gh: no' })
  assert.deepEqual(rowWords(r, { answer: { ...good, view: away }, away: null }), { text: 'Not all is known', tone: 'clay' })
  const quiet = viewWith({ steps: [step('a')], prs: [merged(1, 'b-a')] })
  assert.deepEqual(rowWords(r, { answer: { ...good, view: quiet }, away: null }), { text: 'Nothing waits on you', tone: 'plain' })
  assert.deepEqual(rowWords(r, { answer: { ...good, view: quiet }, away: NOW }), { text: 'Nothing waited on you', tone: 'plain' })
  assert.deepEqual(rowWords(row('b', 1, { steps: null, trouble: { is: 'unreadable', why: 'w' } }), undefined), { text: 'Cannot be read', tone: 'clay' })
  assert.deepEqual(rowWords(row('s', 1, { trouble: { is: 'split', why: 'w' } }), { answer: good, away: null }), { text: 'In two versions', tone: 'clay' })
  assert.deepEqual(barOf(mixed).slice(0, 4), ['done', 'done', 'running', 'held'])
  assert.equal(barOf(mixed).length, mixed.steps.length)
})

test('a thing is due when it was never asked for or its time has passed', () => {
  assert.equal(due(null, MIN, NOW), true)
  assert.equal(due(NOW - MIN, MIN, NOW), true)
  assert.equal(due(NOW - MIN + 1000, MIN, NOW), true, 'a timer that fires a moment early still counts')
  assert.equal(due(NOW - 30_000, MIN, NOW), false)
})

test('a line of the conductor is copied without what it says beside the command', () => {
  assert.deepEqual(commandLine('npm run engine -- continue en_1 --answer <text>'), { command: 'npm run engine -- continue en_1 --answer <text>', note: null })
  assert.deepEqual(commandLine("npm run engine -- clear en_1 --release   (gives the checkout back: on the developer's word only)"), { command: 'npm run engine -- clear en_1 --release', note: "gives the checkout back: on the developer's word only" })
  assert.deepEqual(commandLine('then start it again: npm run engine -- wave --plan p.md'), { command: 'npm run engine -- wave --plan p.md', note: 'Then start it again:' })
})

test('the address names a program and gives it back, whatever is in the names', () => {
  for (const [project, name] of [['harbor-site', 'checkout'], ['a b', 'x/y#z?.%']] as const) {
    assert.deepEqual(buildRoute(buildHash(project, name)), { project, name })
  }
  assert.equal(buildRoute('wire/3'), null)
  assert.equal(buildRoute('en_demo'), null)
  assert.equal(buildRoute('build/a/%E0%A4%A'), null, 'an address that cannot be decoded opens nothing')
  assert.equal(buildRoute(null), null)
})

test('only an https address becomes a link', () => {
  assert.equal(linkOf('https://example.test/pull/1'), 'https://example.test/pull/1')
  for (const url of ['http://example.test/', 'javascript:alert(1)', 'file:///c:/x', ' https://x.test', 'https:\nx', '']) assert.equal(linkOf(url), null, url)
})

test('the chosen step stays chosen over a new reading, and falls back to what needs you most', () => {
  assert.equal(pickOf(mixed, 'step:load'), 'step:load')
  assert.equal(pickOf(mixed, 'item:ruling:gift-refunds'), 'item:ruling:gift-refunds')
  assert.equal(pickOf(mixed, null), 'step:rates')
  assert.equal(pickOf(mixed, 'step:gone'), 'step:rates')
  const review = viewWith({ steps: [step('a'), step('b')], prs: [open(2, 'b-b')] })
  assert.equal(pickOf(review, null), 'step:b')
  const two = viewWith({ steps: [step('a'), step('b')], runs: { b: [asking('en_2', 'q')] } })
  assert.equal(pickOf(two, null), 'step:b')
})

test('the head says how many steps are done, or that it is not known', () => {
  assert.equal(doneWords(mixed), '2 of 12 done')
  assert.equal(doneWords(viewWith({ ...MIXED, prs: 'gh: no' })), 'what is done is not all known')
})

test('a pull request that cannot be merged is drawn as stopped and is to be mended, with its commands', () => {
  const v = stood(failing(['Build']))
  assert.deepEqual(drawn(v)[0], ['a', 'stopped', '#7 failed its checks'])
  assert.deepEqual(drawn(stood(failing([], { conflicts: 'yes', checks: { is: 'passed' } })))[0], ['a', 'stopped', '#7 has conflicts'])
  assert.deepEqual(drawn(stood(failing(['Build'], { conflicts: 'yes' })))[0], ['a', 'stopped', '#7 has conflicts, and its checks failed'])
  const w = item(v, 'red:a')
  assert.deepEqual([itemTitle(v, w), freeWords(v, w, null), tickable(w), itemTargets(v, w)], ['Mend a', 'Its pull request failed its checks', false, ['a']])
  assert.deepEqual(waitingCommands(v, w, null).commands.map((c) => commandLine(c).command), ['gh run rerun 5 --failed --repo o/r', 'npm run conduct -- fix site a --project example'])
  assert.equal(commandLine(w.commands[0] as string).note, 'free: a check can fail by chance')
  // An address is no command to copy: the step has it as a link.
  const outside = stood({ head: null, conflicts: 'no', checks: { is: 'failed', running: false, failed: [{ name: 'ext', url: 'https://ci.example.test/9' }] } })
  assert.ok(item(outside, 'red:a').commands.includes('# see https://ci.example.test/9'))
  assert.deepEqual(waitingCommands(outside, item(outside, 'red:a'), null).commands.map((c) => commandLine(c).command), ['npm run conduct -- fix site a --project example'])
  assert.deepEqual(waitingCommands(v, w, STALE).commands, [])
  const held = stood(failing(['Build']), { held: { a: 'lane two' } })
  assert.deepEqual(waitingCommands(held, item(held, 'red:a'), null).commands, [])
  assert.equal(pickOf(v, null), 'step:a')
  assert.deepEqual(rowWords(row('site', 1), { answer: { ...good, view: v }, away: null }), { text: 'One thing waits on you, one to mend', tone: 'warm' })
})

test('while the checks run nothing is asked for; passed, none and not known wait for the merge as before', () => {
  const v = stood({ head: null, checks: { is: 'running' }, conflicts: 'no' })
  assert.deepEqual([drawn(v)[0], v.waiting.items], [['a', 'review', '#7 runs its checks'], []])
  for (const checks of [{ is: 'passed' }, { is: 'none' }, { is: 'not known', why: 'w' }] as const) {
    const w = stood({ head: null, checks, conflicts: 'no' })
    assert.deepEqual([drawn(w)[0], itemTitle(w, item(w, 'merge:a'))], [['a', 'review', '#7 waits for your merge'], 'Merge a'], checks.is)
  }
})
