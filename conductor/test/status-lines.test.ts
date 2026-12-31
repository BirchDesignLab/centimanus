// What `status` prints for each thing that waits on the developer, held to the byte: the lines are
// made in one place (waitingLines), and the atlas shows the same ones.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { statusText, waitingLines } from '../src/main.ts'
import type { Program } from '../src/program.ts'
import { queue } from '../src/state.ts'
import type { StepState } from '../src/state.ts'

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
