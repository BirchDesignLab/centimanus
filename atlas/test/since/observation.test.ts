// An observation is one text, made of what the two commands print, and is read whole or refused.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readObservation, writeObservation } from '../../src/since/observation.ts'
import { LATER, NEXT, after, before, evidence, first, readingOf, second, work } from './example.ts'

type Loose = Record<string, any>
const raw = (o = after): Loose => JSON.parse(writeObservation(o)) as Loose
const why = (o: unknown): string => {
  const got = readObservation(typeof o === 'string' ? o : JSON.stringify(o))
  return got.ok ? 'it was read' : got.why
}

test('an observation is made of the very text the two commands print, and is read back whole', () => {
  // As `work --json` and `evidence --json` print them: with line ends, and nothing taken out.
  const view = JSON.stringify(work({ at: LATER }), null, 2)
  const reading = JSON.stringify(readingOf(NEXT, []), null, 2)
  const got = readObservation(`{ "v": 1, "at": ${LATER + 5}, "work": ${view}, "evidence": [${reading}] }`)
  assert.ok(got.ok, got.ok ? '' : got.why)
  assert.deepEqual(got.value, { at: LATER + 5, work: { known: true, value: JSON.parse(view) }, evidence: [JSON.parse(reading)] })
  for (const o of [before, after]) assert.deepEqual(readObservation(writeObservation(o)), { ok: true, value: JSON.parse(JSON.stringify(o)) })
})

test('work that could not be read is said with its reason, and evidence may be none', () => {
  const got = readObservation('{ "v": 1, "at": 5, "work": { "known": false, "why": "no such program" }, "evidence": [] }')
  assert.deepEqual(got, { ok: true, value: { at: 5, work: { known: false, why: 'no such program' }, evidence: [] } })
})

test('a field this version does not know is passed over', () => {
  const o = raw()
  o.note = 'x'
  o.work.more = 1
  o.evidence[0].more = { a: 1 }
  assert.equal(why(o), 'it was read')
})

test('what is no observation is refused with the reason, and nothing throws', () => {
  const cases: [string, unknown, RegExp][] = [
    ['cut short', writeObservation(after).slice(0, -20), /not whole JSON/],
    ['empty', '', /not whole JSON/],
    ['a list', [], /not an object/],
    ['null', 'null', /not an object/],
    ['the view alone', work(), /no version/],
    ['another version', { ...raw(), v: 2 }, /version 2/],
    ['no time', { ...raw(), at: undefined }, /at is not a time/],
    ['a time no date has', { ...raw(), at: 1e20 }, /at is not a time/],
    ['no work', { ...raw(), work: undefined }, /work is not an object/],
    ['work known with no view', { ...raw(), work: { known: true } }, /work\.known/],
    ['work not known with no reason', { ...raw(), work: { known: false } }, /work\.why/],
    ['evidence that is no list', { ...raw(), evidence: {} }, /evidence is not a list/],
  ]
  for (const [name, o, reason] of cases) assert.match(why(o), reason, name)
})

test('every part that is used is looked at: a field gone or of another kind is refused with the path to it', () => {
  const broken = (change: (o: Loose) => void): string => {
    const o = raw()
    change(o)
    return why(o)
  }
  assert.match(broken((o) => delete o.work.steps[1].ownership), /work\.steps\[1\]\.ownership is not an object/)
  assert.match(broken((o) => (o.work.steps[1].ownership.value.holders[0].who = 7)), /holders\[0\]\.who is not a text/)
  assert.match(broken((o) => (o.work.steps[0].eligibility.kind = 'fine')), /eligibility\.kind is not one of/)
  assert.match(broken((o) => (o.work.steps[3].dispatch.reasons = [{ source: 'program', text: 'x' }])), /dispatch is clear with 1 reasons/)
  assert.match(broken((o) => (o.work.steps[1].dispatch.reasons = [])), /dispatch is withheld with 0 reasons/)
  assert.match(broken((o) => o.work.sources.pop()), /nothing says when the engine runs were read/)
  assert.match(broken((o) => (o.evidence[0].recorded = undefined)), /evidence\[0\]\.recorded is not true or false/)
  assert.match(broken((o) => (o.evidence[0].runs.value.runs[0].jobs.value.jobs[0].ran = 'yes')), /jobs\[0\]\.ran is not one of/)
  assert.match(broken((o) => (o.evidence[0].runs.value.runs[0].createdAt = 'yesterday')), /createdAt is not a time in UTC/)
  assert.match(broken((o) => (o.evidence[0].source = 'another source')), /source is not one of "github actions"/)
})

test('a time with no zone, or a day there is not, is refused: this machine would read it as its own', () => {
  for (const time of ['2026-12-10T14:00:00', 'Dec 10 2026 14:00', '2026-02-31T12:00:00Z', '2026-12-10T14:00:00+02:00']) {
    const o = raw()
    o.evidence[0].runs.value.runs[0].startedAt = time
    assert.match(why(o), /startedAt is not a time in UTC/, time)
  }
})

test('a field nested deeper than anything the commands print is a refusal, and no crash', () => {
  for (const deep of [100, 5000, 100_000]) assert.match(why(writeObservation(after).replace('"holders":', `"more":${'['.repeat(deep)}${']'.repeat(deep)},"holders":`)), /nested more than 60 deep/)
})

test('a view that breaks its own rules for what is clear is refused', () => {
  const clear = (name: string, change: (s: Loose, view: Loose) => void = () => undefined): string => {
    const o = raw()
    const s = o.work.steps.find((x: Loose) => x.step === name)
    s.dispatch = { answer: 'clear', reasons: [], command: 'x' }
    change(s, o.work)
    return why(o)
  }
  assert.equal(clear('docs'), 'it was read')
  assert.match(clear('hold'), /step hold contradicts itself: a start is clear, and it is done/)
  assert.match(clear('format'), /step format contradicts itself: a start is clear, and it is waits/)
  assert.match(clear('release'), /contradicts itself: a start is clear, and it is the developer's own/)
  assert.match(clear('receipt'), /contradicts itself: a start is clear, and it is held, offered/)
  assert.match(clear('docs', (s) => (s.ownership = { known: false, why: 'x' })), /who holds it is not known/)
  assert.match(clear('docs', (s) => (s.evidence.pulls = { known: false, why: 'x' })), /its pull requests are not known/)
  assert.match(clear('docs', (s) => s.evidence.pulls.value.push({ branch: 'docs', number: 9, url: 'u', state: 'OPEN', base: 'main', head: null, mergedAt: null })), /or one is not closed/)
  assert.match(clear('docs', (s) => s.evidence.runs.value.push({ run: 'x', folder: 'y', is: 'live', how: null, cameTo: null })), /an engine run is live there/)
  assert.match(clear('docs', (_, view) => view.problems.push({ source: 'program', text: 'x' })), /the program has a problem/)
  assert.match(clear('docs', (_, view) => (view.room = 0)), /has room for none/)
  // What runs for it is said twice, by its runs and by its process, and a clear is refused by either.
  for (const seen of ['live', 'not known']) assert.match(clear('docs', (s) => Object.assign(s.process, { seen, runs: ['new'], text: 'engine run in progress' })), /step docs contradicts itself: a start is clear, and something is at it, or may be: "engine run in progress"/)
  const named = (name: string, open: boolean, what = 'branch', by = 'receipt') => (s: Loose, view: Loose): void => {
    s.branch = 'docs'
    view.steps.find((x: Loose) => x.step === by).ownership.value.named = [{ what, name, request: 'R-9', open, records: [9] }]
  }
  assert.match(clear('docs', named('docs', true)), /a start is clear, and its branch is named by an open request on step receipt/)
  for (const fine of [named('docs', false), named('other', true), named('docs', true, 'worktree'), named('docs', true, 'branch', 'hold'), named('docs', true, 'branch', 'docs')]) assert.equal(clear('docs', fine), 'it was read')
  const died = (...is: string[]) => (s: Loose): void => {
    s.process = { seen: 'ended', runs: ['r9'], lookedIn: ['C:/lab', 'C:/lab-2'], text: 'x' }
    s.evidence.runs.value = is.map((x, i) => ({ run: `r${9 - i}`, folder: 'C:/lab-2', is: x, how: null, cameTo: null }))
  }
  assert.match(clear('docs', died('died', 'ended')), /an engine run died in a worktree named for it/)
  assert.match(clear('docs', died('never began', 'died')), /an engine run died in a worktree named for it/)
  assert.equal(clear('docs', died('ended', 'died')), 'it was read')
})

test('what a step says of its process is held to its runs, clear or not', () => {
  const said = (seen: string, runs: unknown, lookedIn = ['C:/lab']): string => {
    const o = raw()
    const s = o.work.steps.find((x: Loose) => x.step === 'receipt')
    s.process = { seen, runs: [], lookedIn, text: 'x' }
    s.evidence.runs = Array.isArray(runs) ? { known: true, value: runs.map((is, i) => ({ run: `r${i}`, folder: 'C:/lab', is, how: null, cameTo: null })) } : { known: false, why: 'x' }
    return why(o)
  }
  const fits: [string, unknown][] = [['live', ['ended', 'live', 'not known']], ['not known', ['not known', 'ended']], ['not known', null], ['ended', ['never began', 'died']], ['none', ['never began']], ['none', []]]
  for (const [seen, runs] of fits) {
    assert.equal(said(seen, runs), 'it was read', `${seen} ${runs}`)
    for (const other of ['live', 'ended', 'none', 'not known']) if (other !== seen) assert.match(said(other, runs), new RegExp(`step receipt contradicts itself: what is seen at it is ${other}, and its engine runs come to ${seen}`))
  }
  for (const runs of [[], null]) assert.equal(said('none', runs, []), 'it was read', "the developer's own step is looked for nowhere")
})

test('taking any one field out of an observation never throws', () => {
  const o = raw()
  let tried = 0
  const walk = (v: unknown): void => {
    if (typeof v !== 'object' || v === null) return
    for (const k of Object.keys(v)) {
      const held = (v as Loose)[k]
      for (const other of [undefined, null, 7, '', [], {}]) {
        ;(v as Loose)[k] = other
        assert.doesNotThrow(() => readObservation(JSON.stringify(o)))
        tried += 1
      }
      ;(v as Loose)[k] = held
      walk(held)
    }
  }
  walk(o)
  assert.ok(tried > 1000)
})

test('a result under the name of another commit, run or job is refused', () => {
  const broken = (change: (o: Loose) => void): string => {
    const o = raw()
    change(o)
    return why(o)
  }
  const run = (o: Loose): Loose => o.evidence[0].runs.value.runs[0]
  assert.match(broken((o) => (run(o).ref.revision = NEXT)), /run 700 attempt 2 is under the name of another/)
  assert.match(broken((o) => (run(o).attempt = 1)), /run 700 attempt 1 is under the name of another/)
  assert.match(broken((o) => (run(o).filedUnder = NEXT)), /filed under another commit/)
  assert.match(broken((o) => (run(o).jobs.value.jobs[0].ref.run = 'actions-700-1')), /job 7011 is under the name of another/)
  assert.match(broken((o) => (o.evidence[0].asked.change = 'first/readers')), /under the name of another/)
  assert.match(broken((o) => (o.work.steps[1].change.change = 'second/writers')), /step writers is under the name of another change/)
  assert.match(broken((o) => run(o).jobs.value.jobs.push(run(o).jobs.value.jobs[0])), /job "7011" is there twice/)
  assert.match(broken((o) => o.evidence[0].runs.value.runs.push(run(o))), /run .* is there twice/)
  assert.match(broken((o) => o.work.steps.push(o.work.steps[0])), /step "hold" is there twice/)
})

test('one observation is of one project, and holds nothing read after it was finished', () => {
  assert.match(why(raw({ ...after, work: { known: true, value: work({ at: LATER, project: 'shop' }) } })), /more than one project: lab and shop/)
  assert.match(why(raw({ ...after, at: LATER - 1 })), /the work was read after the observation says it was finished/)
  assert.match(why(raw({ at: LATER - 1, work: { known: false, why: 'x' }, evidence: [readingOf(NEXT, [])] })), /evidence\[0\] was read after/)
})

test('two attempts of one run in one reading are two runs', () => {
  assert.equal(why(raw({ ...before, evidence: [evidence([first, second])] })), 'it was read')
})
