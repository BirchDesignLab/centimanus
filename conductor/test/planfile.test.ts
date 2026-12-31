// What `conduct plan` reads out of a plan's text: the tasks' headings, the table under Steps, and
// the steps its rows say. Text in, values out; the plans here are made up.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { planTasks, rowSteps, stepsTable, taskFaults } from '../src/planfile.ts'

const plan = (...lines: string[]): string => `${lines.join('\n')}\n`
const names = (text: string): string[] => planTasks(text).map((t) => t.name)
const said = (faults: { line: number | null; text: string }[]): string => faults.map((f) => `${f.line ?? '-'}: ${f.text}`).join('\n')

// A table under Steps, the first line of the plan being line 1.
const table = (...rows: string[]): string => plan('## Steps', '', ...rows)
const read = (...rows: string[]) => {
  const t = stepsTable(table(...rows))
  assert.equal(said(t.faults), '')
  return t
}
const stepsOf = (...rows: string[]) => {
  const got = rowSteps(read(...rows), [])
  assert.equal(said(got.faults), '')
  return got.steps.map((s) => s.raw)
}

// ---------- the tasks ----------

test('a task heading: # marks, Task, a name, then a colon, a bracket, a comma, a dash or a space', () => {
  const text = plan('# Task 1: one', '## Task F2) two', '### Task c, three', '## Task d \u2014 four', '## Task e\u2014five', '## Task 6 - six', '#### Task SW-7', '## Task 8.', '## Task 9.1: nine')
  assert.deepEqual(names(text), ['1', 'F2', 'c', 'd', 'e', '6', 'SW-7', '8', '9.1'])
  assert.deepEqual(planTasks(text).map((t) => t.line), [1, 2, 3, 4, 5, 6, 7, 8, 9])
})

test('not a task heading: no space after the marks, another word, an indented line, a name the kit refuses', () => {
  assert.deepEqual(names(plan('##Task 1: x', '## Tasks', ' ## Task 2: x', '## The Task 3', '## Task (optional)', '## Task 01: x', 'Task 4: x')), [])
})

test('no heading is read inside a code fence, and a fence closes only on a bare run at least as long', () => {
  assert.deepEqual(names(plan('```', '## Task 1: x', '```', '~~~~md', '## Task 2: x', '~~~', '## Task 3: x', '~~~~ no', '## Task 4: x', '~~~~~', '## Task 5: x')), ['5'])
})

test('a line of a task belongs to the nearest task heading above it that no heading has closed', () => {
  const t = planTasks(plan('## Task a: x', 'one', '### notes', 'two', '## Background', 'three', '## Task b: y', 'four'))
  assert.deepEqual(t.map((x) => x.body.map((l) => l.text)), [['one', '### notes', 'two'], ['four']])
})

// ---------- the table ----------

test('the table under Steps: heads in any case and order, code marks off, an escaped bar, short rows', () => {
  const t = read('| WHAT | step | Tasks | timeout-min |', '|:--|--:|:-:|---|', '| a \\| b | `x` | `1`, `2` | 5 |', '| run ``npm test`` now | y |')
  assert.deepEqual(t.rows.map((r) => [r.line, r.cells]), [
    [5, { what: 'a | b', step: 'x', tasks: '1, 2', timeoutMin: '5' }],
    [6, { what: 'run npm test now', step: 'y' }],
  ])
})

test('an option column is named by its key or by its flag', () => {
  const t = read('| step | read-only | TIMEOUTMIN | then |', '|---|---|---|---|', '| a | yes | 3 | pr |')
  assert.deepEqual(t.rows[0]?.cells, { step: 'a', readOnly: 'yes', timeoutMin: '3', then: 'pr' })
})

test('a table with no bars at the ends is a table, and a heading of any level holds one', () => {
  const t = stepsTable(plan('###### steps ##', 'Step | Tasks', '--- | ---', 'a | 1', '', 'After.'))
  assert.equal(said(t.faults), '')
  assert.deepEqual(t.rows.map((r) => r.cells), [{ step: 'a', tasks: '1' }])
})

test('the section ends at the next heading of its level or higher; a lower one is part of it', () => {
  const inside = stepsTable(plan('## Steps', '### The table', '| step |', '|---|', '| a |', '## After', '| step |', '|---|', '| b |'))
  assert.equal(said(inside.faults), '')
  assert.deepEqual(inside.rows.map((r) => r.cells.step), ['a'])
})

test('a heading, a table and a section inside a code fence or an HTML comment are not read', () => {
  const t = stepsTable(plan('```', '## Steps', '| step |', '|---|', '| no |', '```', '<!--', '## Steps', '| step |', '|---|', '| no |', '-->', '## Steps', '```', '| step |', '|---|', '| no |', '```', '| step |', '|---|', '| yes |'))
  assert.equal(said(t.faults), '')
  assert.deepEqual(t.rows.map((r) => r.cells.step), ['yes'])
})

test('a Steps heading under a task heading is that task\'s own, and is said when there is no other', () => {
  const own = plan('## Task 1: x', '### Steps', '1. do', '## Steps', '| step |', '|---|', '| a |')
  assert.deepEqual(stepsTable(own).rows.map((r) => r.cells.step), ['a'])
  const only = stepsTable(plan('## Task 1: x', '### Steps', '| step |', '|---|', '| a |'))
  assert.match(said(only.faults), /no Steps section.*line 2.*task 1/s)
  assert.deepEqual(only.rows, [])
})

test('no Steps section, two, no table in it, two: each says what to do', () => {
  const one = ['| step |', '|---|', '| a |']
  assert.match(said(stepsTable(plan('# A plan', '## Task 1: x')).faults), /no Steps section.*--draft/s)
  assert.match(said(stepsTable(plan('## Steps', ...one, '## Steps', ...one)).faults), /two Steps sections, at lines 1 and 5.*keep one/s)
  assert.match(said(stepsTable(plan('## Steps', 'Words.', '| step | tasks |', '| a | 1 |')).faults), /1: the Steps section has no table/)
  assert.match(said(stepsTable(plan('## Steps', ...one, '', ...one)).faults), /two tables, at lines 2 and 6.*keep one/s)
})

test('a head that is no field, or is there twice, and a table with no Step head, are problems', () => {
  const t = stepsTable(table('| step | owner |  | cap | Cap |', '|---|---|---|---|---|', '| a | me | x | 1 | 2 |'))
  assert.match(said(t.faults), /3: the column "owner" is not a field of a step.*Step, Kind, Tasks, Needs, Cap, Branch, What, On, Brief, builds/s)
  assert.match(said(t.faults), /3: the column "" is not a field/)
  assert.match(said(t.faults), /3: two columns say cap/)
  const none = stepsTable(table('| tasks |', '|---|', '| 1 |'))
  assert.match(said(none.faults), /3: the table has no Step column/)
  assert.deepEqual(none.rows, [])
})

test('nothing a person wrote in the section is dropped: a cell past the last column, a row cut off by a blank line or a comment', () => {
  assert.match(said(stepsTable(table('| step |', '|---|', '| a | more |')).faults), /5: .*more cells than the table has columns.*\\\|/s)
  for (const cut of ['', '<!-- later -->', '> note']) {
    const t = stepsTable(table('| step |', '|---|', '| a |', cut, '| b |', '| c |'))
    assert.match(said(t.faults), /7: this row is not part of the table/, cut)
    assert.match(said(t.faults), /8: this row is not part of the table/, cut)
  }
  assert.equal(said(stepsTable(table('| step |', '|---|', '| a | |')).faults), '', 'an empty one says nothing')
  assert.equal(said(stepsTable(table('| step |', '|---|', '| a | <!-- why --> |')).faults), '', 'a comment is not shown')
})

test('a row with nothing in it is passed over', () => {
  assert.deepEqual(read('| step | tasks |', '|---|---|', '| | |', '| a | 1 |').rows.map((r) => r.line), [6])
})

// ---------- the rows as steps ----------

test('a row is a step: an empty Kind is a wave, tasks and needs lose their spaces, numbers are numbers, yes and no are flags', () => {
  assert.deepEqual(stepsOf('| step | tasks | needs | cap | branch | what | builds | wait | fallback |', '|---|---|---|---|---|---|---|---|---|', '| a | F1, F2 | | 12 | lane-a | the store | claude-only | Yes | FALSE |'), [
    { id: 'a', kind: 'wave', what: 'the store', tasks: 'F1,F2', branch: 'lane-a', cap: 12, builds: 'claude-only', wait: true, fallback: false },
  ])
  const s = stepsOf('| step | kind | branch | brief | on | cap | read-only | web | timeout-min | then |', '|---|---|---|---|---|---|---|---|---|---|', '| s | session | b | brief.md | codex | 2 | true | no | 1.5 | push |')
  assert.deepEqual(s, [{ id: 's', kind: 'session', branch: 'b', brief: 'brief.md', on: 'codex', cap: 2, readOnly: true, web: false, timeoutMin: 1.5, then: 'push' }])
})

test("a wave's review is said in the table like any option: who makes it, and its cap as a number", () => {
  assert.deepEqual(stepsOf('| step | tasks | then | review | review-cap |', '|---|---|---|---|---|', '| a | F1 | pr | codex | 6 |'), [{ id: 'a', kind: 'wave', tasks: 'F1', then: 'pr', review: 'codex', reviewCap: 6 }])
})

test('a need said by its step alone is merged: for a step with a branch and done: for a you step; the others are taken as they are', () => {
  const got = rowSteps(read('| step | kind | needs |', '|---|---|---|', '| a | | |', '| s | session | a |', '| go | you | s |', '| z | | go, kept, keptGo, merged:a, done:a, ruled:x, nobody |'), [{ id: 'kept', kind: 'wave' }, { id: 'keptGo', kind: 'you' }])
  assert.deepEqual(got.steps.map((s) => s.raw.needs), [undefined, ['merged:a'], ['merged:s'], ['done:go', 'merged:kept', 'done:keptGo', 'merged:a', 'done:a', 'ruled:x', 'merged:nobody']])
})

test('the * row holds for every row of a kind that takes the field and leaves it empty', () => {
  const rows = stepsOf(
    '| step | kind | cap | on | builds | wait | then |',
    '|---|---|---|---|---|---|---|',
    '| * | | 22 | claude | claude-only | yes | pr |',
    '| a | | | | | | |',
    '| b | | 12 | | codex-only | no | |',
    '| s | session | | | | | push |',
    '| go | you | | | | | |',
  )
  assert.deepEqual(rows, [
    { id: 'a', kind: 'wave', cap: 22, builds: 'claude-only', wait: true, then: 'pr' },
    { id: 'b', kind: 'wave', cap: 12, builds: 'codex-only', wait: false, then: 'pr' },
    { id: 's', kind: 'session', on: 'claude', cap: 22, wait: true, then: 'push' },
    { id: 'go', kind: 'you' },
  ])
  assert.deepEqual(stepsOf('| step | kind |', '|---|---|', '| * | session |', '| a | |'), [{ id: 'a', kind: 'session' }])
})

test('the * row never says Step, Tasks, Needs, Branch, Brief or What, there is one at most, and its values are read once, at its line', () => {
  const bad = stepsTable(table('| step | tasks | needs | branch | brief | what |', '|---|---|---|---|---|---|', '| * | 1 | a | b | c | d |', '| * | | | | | |', '| a | | | | | |'))
  for (const head of ['Tasks', 'Needs', 'Branch', 'Brief', 'What']) assert.match(said(bad.faults), new RegExp(`5: the \\* row cannot say ${head}`))
  assert.match(said(bad.faults), /6: a second \* row/)
  const got = rowSteps(stepsTable(table('| step | kind | cap | on | wait | then | timeout-min |', '|---|---|---|---|---|---|---|', '| * | waves | lots | gemini | maybe | merge | 0 |', '| a | | | | | | |', '| b | | | | | | |')), [])
  assert.deepEqual(got.faults.map((f) => f.line), [5, 5, 5, 5, 5, 5])
  for (const want of [/kind is wave, session or you/, /cap must be a positive whole number/, /on must be/, /wait must be true or false/, /then must be "push" or "pr"/, /timeoutMin must be/]) assert.match(said(got.faults), want)
})

// ---------- the tasks a step names ----------

test('a task a row names has its heading in the plan, once, and no task is in the table twice', () => {
  const tasks = planTasks(plan('## Task F1: x', '## Task F2: y', '## Task F3: z', '## Task F3: again'))
  const steps = [
    { line: 10, raw: { id: 'a', tasks: 'F1,F4' } },
    { line: 11, raw: { id: 'b', tasks: 'f1,F3' } },
    { line: 12, raw: { id: 'c', tasks: 'F2,F2' } },
  ]
  const s = said(taskFaults(steps, tasks))
  assert.match(s, /10: the plan has no heading for task F4: "## Task F4: <title>"/)
  assert.match(s, /11: task f1 is named twice: here and at line 10/)
  assert.match(s, /11: the plan has no heading for task f1/, 'a name is its heading\'s, letter for letter')
  assert.match(s, /11: task F3 has 2 headings in the plan, at lines 3 and 4/)
  assert.doesNotMatch(s, /12:/, 'twice in one row is the program\'s check\'s to say')
  assert.deepEqual(taskFaults([{ line: 1, raw: { id: 'a', tasks: 'F1,F2' } }], tasks), [])
})

test('a value of the * row that no row\'s kind takes is a problem at its line', () => {
  const heads = ['| step | kind | cap | model | on | builds |', '|---|---|---|---|---|---|', '| * | | 3 | haiku | codex | |']
  const waves = rowSteps(stepsTable(table(...heads, '| a | | | | | |', '| go | you | | | | |')), [])
  assert.equal(said(waves.faults), '5: the * row says model, which only a session takes, and no row is one\n5: the * row says on, which only a session takes, and no row is one')
  assert.equal(said(rowSteps(stepsTable(table(...heads, '| a | | | | | |', '| s | session | | | | |')), []).faults), '')
  assert.match(said(rowSteps(stepsTable(table(...heads, '| go | you | | | | |')), []).faults), /5: the \* row says cap, which only a wave or a session takes/)
})

test('a line that is inline code on GitHub and a fence to the kit is a problem at its line, and the table that is shown is the one that is read', () => {
  const t = stepsTable(plan('```npm test``` runs it.', '## Steps', '| step |', '|---|', '| real |', '', '```', '## Steps', '| step |', '|---|', '| old |', '```'))
  assert.match(said(t.faults), /^1: .*inline code.*fence/)
  assert.deepEqual(t.rows.map((r) => r.cells.step), ['real'])
  const inside = plan('~~~', '```npm test``` runs it.', '~~~', '````', '```a``` b', '````', '## Steps', '| step |', '|---|', '| a |')
  assert.equal(said(stepsTable(inside).faults), '', 'inside a fence it is only code')
})

test('an HTML comment opens only outside a fence, and a fence only outside a comment', () => {
  const t = stepsTable(plan('```html', '<!-- the start of a page', '```', '<!--', '```', '-->', '## Steps', '| step |', '|---|', '| a |'))
  assert.equal(said(t.faults), '')
  assert.deepEqual(t.rows.map((r) => r.cells.step), ['a'])
})

test('a task heading inside an HTML comment is marked, since the kit reads it; it takes no line of the task before it', () => {
  const tasks = planTasks(plan('## Task 1: x', 'one', '<!--', '## Task 2: withdrawn', 'Depends on task 1.', '-->', 'two', '```', '<!--', '```', '## Task 3: y'))
  assert.deepEqual(tasks.map((t) => [t.name, t.line, t.hidden]), [['1', 1, false], ['2', 4, true], ['3', 11, false]])
  assert.deepEqual(tasks[0]?.body.map((l) => l.text), ['one', 'two'])
  assert.equal(said(taskFaults([{ line: 9, raw: { id: 'a', tasks: '1,2' } }], tasks)), '9: task 2 is inside an HTML comment, at line 4: nobody sees it on GitHub, and a run would still read it')
})

test('a row cut off by a blank line is said with no bar in front, and when it is indented as code', () => {
  for (const row of ['b | 2', 'go | |', '    | b | 2 |', '\t| b |', '      b | 2']) {
    assert.match(said(stepsTable(table('Step | Tasks', '--- | ---', 'a | 1', '', row)).faults), /^7: this row is not part of the table/, row)
  }
  assert.equal(said(stepsTable(table('Step | Tasks', '--- | ---', 'a | 1', '', 'Words with a \\| in them.', '', 'More words.')).faults), '')
})

test('a title that reads as a task is named by its line when Steps is under it', () => {
  assert.match(said(stepsTable(plan('# Task board rewrite', '', '## Steps', '| step |', '|---|', '| a |')).faults), /The heading Steps at line 3 is under task board \(line 1, "# Task board rewrite"\), so it is that task's own\./)
})
