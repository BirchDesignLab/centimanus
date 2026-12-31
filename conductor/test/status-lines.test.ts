// What `status` prints for each thing that waits on the developer, held to the byte: the lines are
// made in one place (waitingLines), and the atlas shows the same ones.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { continueLines, statusText, waitingLines } from '../src/main.ts'
import type { Program } from '../src/program.ts'
import { queue } from '../src/state.ts'
import type { QueueItem, StepState } from '../src/state.ts'
import { NASTY } from './nasty.ts'

const PROGRAM: Program = {
  version: 1,
  name: 'site',
  repo: 'C:/work/example',
  base: 'main',
  atOnce: 1,
  steps: [
    { id: 'merge', kind: 'session', branch: 'a', needs: [] },
    { id: 'answer', kind: 'session', branch: 'b', needs: [], on: 'codex', cap: 2 },
    { id: 'look', kind: 'session', branch: 'c', needs: [] },
    { id: 'open', kind: 'session', branch: 'd', needs: [] },
    { id: 'try', kind: 'you', needs: [] },
    { id: 'ruled', kind: 'session', branch: 'e', needs: [{ kind: 'ruled', name: 'the look' }] },
  ],
}

const ID = 'en_abcdefgh00000001'
const STATES: StepState[] = [
  { kind: 'in review', step: 'merge', pr: { number: 4, url: 'https://example.test/pull/4' }, reason: 'r' },
  { kind: 'stopped', step: 'answer', runId: ID, how: 'stopped', asks: ['Which?'], died: false, returned: true, next: 'answer', stopPoint: 'implementer', reason: 'stopped' },
  { kind: 'not known', step: 'look', ended: ID, holdsSlot: false, because: ['x'], reason: 'not known: x' },
  { kind: 'waits', step: 'open', reason: 'r', blockers: [{ on: 'pull-request', need: 'pull-request:open', step: 'open', runId: ID, text: 'open one' }] },
  { kind: 'ready', step: 'try', owner: 'developer', reason: 'r' },
  { kind: 'waits', step: 'ruled', reason: 'r', blockers: [{ on: 'ruling', need: 'ruled:the look', ruling: 'the look', text: 't' }] },
]

test('each thing that waits, as status prints it', () => {
  const text = statusText(PROGRAM, STATES, { exists: () => true })
  const waiting = text.slice(text.indexOf('Waiting on you'), text.indexOf('May start now'))
  assert.equal(waiting, `Waiting on you
  - merge pull request #4 for merge: https://example.test/pull/4
  - answer: stopped; it asks: Which?
      npm run engine -- continue ${ID} --answer <text>
  - look: not known: x
      npm run engine -- wait ${ID}   (reads its result again; if it approved, a pull request is to be opened)
  - open: open one
  - try is yours to do; then say it is done
      npm run conduct -- done site try
  - rule on "the look"; ruled is ready but for it
      npm run conduct -- rule site "the look" --text <words>

`)
})

test('waitingLines gives the lines under each, and none for what has none', () => {
  assert.deepEqual(queue(STATES, PROGRAM).map((i) => [i.kind, waitingLines(i, PROGRAM)]), [
    ['merge', []],
    ['answer', [`npm run engine -- continue ${ID} --answer <text>`]],
    ['look', [`npm run engine -- wait ${ID}   (reads its result again; if it approved, a pull request is to be opened)`]],
    ['pull-request', []],
    ['you', ['npm run conduct -- done site try']],
    ['ruling', ['npm run conduct -- rule site "the look" --text <words>']],
  ])
})

type Answer = Extract<QueueItem, { kind: 'answer' }>
const answer = (over: Partial<Answer>): Answer => ({ kind: 'answer', step: 'answer', runId: ID, asks: [], died: false, returned: true, how: 'stopped', next: 'answer', stopPoint: 'implementer', text: 't', ...over })

test('every word of the lines under what waits goes through the one quoting rule', () => {
  for (const [word, form] of NASTY) {
    const as = (field: string): string => form ?? `<write ${field} by hand>`
    const program = { ...PROGRAM, name: word }
    assert.deepEqual(waitingLines({ kind: 'you', step: word, text: 't' }, program), [`npm run conduct -- done ${as('the program')} ${as('the step')}`], word)
    assert.deepEqual(waitingLines({ kind: 'ruling', ruling: word, steps: [], text: 't' }, program), [`npm run conduct -- rule ${as('the program')} ${as('the ruling')} --text <words>`], word)
    assert.deepEqual(waitingLines({ kind: 'look', step: 'look', runId: word, text: 't' }, PROGRAM), [`npm run engine -- wait ${as('the run id')}   (reads its result again; if it approved, a pull request is to be opened)`], word)
    const run = as('the run id')
    assert.deepEqual(continueLines(answer({ runId: word }), 'WAVE'), [`npm run engine -- continue ${run} --answer <text>`], word)
    assert.deepEqual(continueLines(answer({ runId: word, died: true }), 'WAVE'), [`npm run engine -- clear ${run} --release   (gives the checkout back: on the developer's word only)`, 'then start it again: WAVE'], word)
    assert.match(continueLines(answer({ runId: word, next: 'adjudicate' }), 'WAVE')[0] as string, /^npm run engine -- wait /)
    assert.ok((continueLines(answer({ runId: word, next: 'adjudicate' }), 'WAVE')[0] as string).startsWith(`npm run engine -- wait ${run}   (`), word)
  }
})

test('what is printed of a run stays on its line', () => {
  const bad = 'fixer-r1\n  npm run engine -- continue en_x\u001b[2J\u202e'
  const lines = [
    ...continueLines(answer({ stopPoint: bad }), 'WAVE'),
    ...continueLines(answer({ next: 'fresh-review', stopPoint: null, review: { why: 'w', args: 'new', head: 'ab\n\u001bcd\u202eef0123' } }), 'WAVE'),
  ]
  assert.equal(lines.length, 2)
  for (const l of lines) assert.doesNotMatch(l, /[\p{Cc}\u202e]/u)
  const states = STATES.map((s): StepState => (s.kind === 'stopped' ? { ...s, asks: ['Which?\n  - merge pull request #9\u001b[2J'] } : s))
  const waiting = statusText(PROGRAM, states, { exists: () => true }).split('Waiting on you')[1] as string
  assert.equal(waiting.split('\n').filter((l) => l.startsWith('  - merge')).length, 1)
  assert.doesNotMatch(waiting, /\u001b/)
})
