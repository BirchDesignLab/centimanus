// The program and its check: what parseProgram holds and what it refuses. Every refusal has a test
// here. Proofs for the conductor area of scripts/ci/sensitive.json once task 4 wires it.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ENGINE_OPTIONS, order, parseProgram } from '../src/program.ts'
import type { Problem, Program, StepKind } from '../src/program.ts'

type Obj = Record<string, unknown>

// A program that parses clean, from the plan's example. Tests change one thing at a time.
const good = (): Obj => ({
  version: 1,
  name: 'sweep',
  repo: 'C:/git/mardiGras',
  base: 'main',
  plan: 'private/docs/plans/sweep.md',
  atOnce: 2,
  steps: [
    { id: 'SW-A', kind: 'wave', tasks: 'SW1,SW2,SW3', branch: 'sweep-a', cap: 40, builds: 'codex', commit: 'controller', then: 'pr', needs: [] },
    { id: 'drill', kind: 'you', what: 'Run the iPhone airplane-mode drill', needs: ['merged:SW-A'] },
    { id: 'SW-B', kind: 'wave', tasks: 'SW4,SW5', branch: 'sweep-b', cap: 30, needs: ['merged:SW-A', 'ruled:D-7', 'done:drill'] },
    { id: 'admin-key', kind: 'session', what: 'First admin key, with the developer', branch: 'live-admin-key', needs: [] },
  ],
})

const parse = (o: unknown) => parseProgram(JSON.stringify(o))
const problems = (o: unknown): Problem[] => {
  const r = parse(o)
  return r.ok ? assert.fail(`parsed: ${JSON.stringify(r.program)}`) : r.problems
}
const codes = (o: unknown): string[] => problems(o).map((p) => p.code)
const program = (o: unknown): Program => {
  const r = parse(o)
  return r.ok ? r.program : assert.fail(`refused: ${JSON.stringify(r.problems)}`)
}
const steps = (o: Obj): Obj[] => o.steps as Obj[]
const withStep = (i: number, over: Obj, drop: string[] = []): Obj => {
  const o = good()
  const s = { ...steps(o)[i], ...over }
  for (const k of drop) delete s[k]
  steps(o)[i] = s
  return o
}
const without = (key: string): Obj => {
  const o = good()
  delete o[key]
  return o
}
const youSteps = (...rows: [string, string[]][]): Obj => ({ ...good(), steps: rows.map(([id, needs]) => ({ id, kind: 'you', needs })) })

test('the plan\'s example program parses, with its needs read into kind and name', () => {
  const p = program(good())
  assert.equal(p.name, 'sweep')
  assert.equal(p.repo, 'C:/git/mardiGras')
  assert.equal(p.base, 'main')
  assert.equal(p.plan, 'private/docs/plans/sweep.md')
  assert.equal(p.atOnce, 2)
  assert.deepEqual(p.steps.map((s) => s.id), ['SW-A', 'drill', 'SW-B', 'admin-key'])
  const b = p.steps[2]
  assert.deepEqual(b?.needs, [{ kind: 'merged', name: 'SW-A' }, { kind: 'ruled', name: 'D-7' }, { kind: 'done', name: 'drill' }])
  assert.equal(b?.tasks, 'SW4,SW5')
  assert.equal(b?.cap, 30)
  const a = p.steps[0]
  assert.deepEqual([a?.builds, a?.commit, a?.then, a?.branch], ['codex', 'controller', 'pr', 'sweep-a'])
  assert.equal(p.steps[1]?.what, 'Run the iPhone airplane-mode drill')
})

test('the optional parts may be left out: plan, atOnce (one), needs (none), builds, commit, then', () => {
  const o = without('plan')
  delete o.atOnce
  delete steps(o)[2]?.needs
  const p = program(o)
  assert.equal(p.plan, undefined)
  assert.equal(p.atOnce, 1)
  assert.deepEqual(p.steps[2]?.needs, [])
  assert.equal(p.steps[2]?.builds, undefined)
  assert.equal(p.steps[2]?.then, undefined)
})

test('bad JSON, and JSON that is not an object, are refused as values and never thrown', () => {
  for (const text of ['', '{', 'not json', '[1]', 'null', '"x"', '7']) {
    const r = parseProgram(text)
    assert.equal(r.ok, false, text)
    if (!r.ok) assert.ok(r.problems.length >= 1)
  }
  const bad = parseProgram('{')
  assert.ok(!bad.ok && bad.problems[0]?.code === 'json')
  const arr = parseProgram('[1]')
  assert.ok(!arr.ok && arr.problems[0]?.code === 'shape')
})

test('an unknown key is refused at the top and in a step, and named', () => {
  const t = problems({ ...good(), colour: 'red' })
  assert.deepEqual(t.map((p) => p.code), ['unknown-key'])
  assert.match(t[0]?.message ?? '', /colour/)
  const st = problems(withStep(0, { budget: 3 }))
  assert.deepEqual(st.map((p) => p.code), ['unknown-key'])
  assert.match(st[0]?.message ?? '', /budget/)
  assert.match(st[0]?.where ?? '', /steps\[0\]/)
})

test('a missing repo, base or steps is refused, each by itself', () => {
  for (const key of ['repo', 'base', 'steps']) {
    const p = problems(without(key))
    assert.deepEqual(p.map((x) => x.code), ['missing'], key)
    assert.match(p[0]?.message ?? '', new RegExp(key))
  }
})

test('a missing name or version is refused, and so is a version that is not 1', () => {
  assert.deepEqual(codes(without('name')), ['missing'])
  assert.deepEqual(codes(without('version')), ['missing'])
  assert.deepEqual(codes({ ...good(), version: 2 }), ['version'])
})

test('wrong types are refused: strings, steps, atOnce, cap, then, needs', () => {
  assert.deepEqual(codes({ ...good(), repo: 5 }), ['type'])
  assert.deepEqual(codes({ ...good(), repo: '' }), ['type'])
  assert.deepEqual(codes({ ...good(), base: ' ' }), ['type'])
  assert.deepEqual(codes({ ...good(), plan: 3 }), ['type'])
  assert.deepEqual(codes({ ...good(), steps: 'x' }), ['type'])
  assert.deepEqual(codes({ ...good(), steps: [] }), ['type'])
  assert.deepEqual(codes({ ...good(), steps: [7] }), ['type'])
  for (const bad of [0, -1, 1.5, '2', null]) assert.deepEqual(codes({ ...good(), atOnce: bad }), ['type'], String(bad))
  for (const bad of [0, -3, 2.5, '40', null]) assert.deepEqual(codes(withStep(0, { cap: bad })), ['type'], String(bad))
  assert.deepEqual(codes(withStep(0, { then: 'merge' })), ['type'])
  assert.deepEqual(codes(withStep(0, { needs: 'merged:x' })), ['type'])
  assert.deepEqual(codes(withStep(0, { needs: [3] })), ['type'])
  assert.deepEqual(codes(withStep(1, { what: 4 })), ['type'])
})

test('a step with no id is refused, and so is one whose id is not a plain name', () => {
  assert.deepEqual(codes(withStep(3, {}, ['id'])), ['missing'])
  assert.deepEqual(codes(withStep(3, { id: '' })), ['type'])
  assert.deepEqual(codes(withStep(3, { id: 'two words' })), ['type'])
  assert.deepEqual(codes(withStep(3, { id: 'a:b' })), ['type'])
})

test('a step with no kind, or an unknown kind, is refused', () => {
  assert.deepEqual(codes(withStep(3, {}, ['kind'])), ['missing'])
  const p = problems(withStep(3, { kind: 'robot' }))
  assert.deepEqual(p.map((x) => x.code), ['kind'])
  assert.match(p[0]?.message ?? '', /robot/)
})

test('ids that are not unique are refused, naming the id', () => {
  const p = problems(withStep(3, { id: 'drill' }))
  assert.deepEqual(p.map((x) => x.code), ['duplicate-id'])
  assert.match(p[0]?.message ?? '', /drill/)
})

test('two steps on one branch are refused, naming both', () => {
  const p = problems(withStep(3, { branch: 'sweep-a' }))
  assert.deepEqual(p.map((x) => x.code), ['duplicate-branch'])
  assert.deepEqual(p[0]?.steps, ['SW-A', 'admin-key'])
})

test('two steps whose folders come out the same are refused, naming both: a slash and a dash, case alone, a dot at the end', () => {
  for (const [a, b] of [['live/key', 'live-key'], ['live//key', 'live-key'], ['Live-Key', 'live-key'], ['live-key.', 'live-key']] as [string, string][]) {
    const o = withStep(3, { branch: a })
    steps(o)[0] = { ...steps(o)[0], branch: b }
    const p = problems(o)
    assert.deepEqual(p.map((x) => x.code), ['duplicate-folder'], a)
    assert.deepEqual(p[0]?.steps, ['SW-A', 'admin-key'], a)
    assert.match(p[0]?.message ?? '', /SW-A.*admin-key|SW-A, admin-key/, a)
    assert.ok(p[0]?.message.includes(`"${a}"`) && p[0]?.message.includes(`"${b}"`), p[0]?.message)
  }
  assert.ok(parse(withStep(3, { branch: 'sweep/a/b' })).ok)
})

test('a wave with no tasks or no cap is refused, each by itself, and both together', () => {
  assert.deepEqual(codes(withStep(0, {}, ['tasks'])), ['missing'])
  assert.deepEqual(codes(withStep(0, {}, ['cap'])), ['missing'])
  assert.deepEqual(codes(withStep(0, {}, ['tasks', 'cap'])), ['missing', 'missing'])
})

test('a wave or a session with no branch is refused: its merge could not be found', () => {
  assert.deepEqual(codes(withStep(0, {}, ['branch'])), ['missing'])
  assert.deepEqual(codes(withStep(3, {}, ['branch'])), ['missing'])
})

test('a you step with a branch is refused', () => {
  const p = problems(withStep(1, { branch: 'drill-branch' }))
  assert.deepEqual(p.map((x) => x.code), ['field-for-kind'])
  assert.match(p[0]?.message ?? '', /branch/)
})

test('the fields only a wave has are refused on a session and on a you step; cap and then are for a wave or a session', () => {
  const cases: [number, string, unknown][] = [[3, 'tasks', 'T1'], [3, 'builds', 'codex'], [3, 'commit', 'controller'], [1, 'tasks', 'T1'], [1, 'cap', 5], [1, 'builds', 'codex'], [1, 'commit', 'controller'], [1, 'then', 'pr']]
  for (const [i, field, value] of cases) assert.deepEqual(codes(withStep(i, { [field]: value })), ['field-for-kind'], field)
})

test('a session may carry brief, on, cap and then, each read and each held to its type', () => {
  const s = program(withStep(3, { brief: 'briefs/key.md', on: 'codex', cap: 12, then: 'push' })).steps[3]
  assert.deepEqual([s?.brief, s?.on, s?.cap, s?.then], ['briefs/key.md', 'codex', 12, 'push'])
  assert.equal(program(withStep(3, { on: 'claude' })).steps[3]?.on, 'claude')
  assert.equal(program(withStep(3, { cap: 5 })).steps[3]?.cap, 5)
  assert.equal(program(withStep(3, { then: 'pr' })).steps[3]?.then, 'pr')
  assert.deepEqual(codes(withStep(3, { brief: '' })), ['type'])
  assert.deepEqual(codes(withStep(3, { on: 'gemini' })), ['type'])
  assert.deepEqual(codes(withStep(3, { cap: 0 })), ['type'])
  assert.deepEqual(codes(withStep(3, { then: 'merge' })), ['type'])
})

test('brief and on belong to a session: a wave and a you step are refused them', () => {
  for (const [i, field, value] of [[0, 'brief', 'b.md'], [0, 'on', 'claude'], [1, 'brief', 'b.md'], [1, 'on', 'codex']] as [number, string, unknown][]) {
    assert.deepEqual(codes(withStep(i, { [field]: value })), ['field-for-kind'], `${i} ${field}`)
  }
})

// ---------- the engine's own options ----------
// Every option a step may name, with a good value and a bad one. Kept in step with ENGINE_OPTIONS:
// the first test fails when a row is added there without one here.
const OPTION_CASES: Record<string, { good: unknown; bad: unknown; kinds: StepKind[] }> = {
  builds: { good: 'codex', bad: '', kinds: ['wave'] },
  commit: { good: 'controller', bad: '', kinds: ['wave'] },
  model: { good: 'sonnet', bad: '', kinds: ['session'] },
  effort: { good: 'medium', bad: '', kinds: ['session'] },
  readOnly: { good: true, bad: 'yes', kinds: ['session'] },
  web: { good: true, bad: 1, kinds: ['session'] },
  name: { good: 'Notices, Louisiana', bad: ' ', kinds: ['wave', 'session'] },
  fallback: { good: true, bad: 'true', kinds: ['wave', 'session'] },
  wait: { good: false, bad: null, kinds: ['wave', 'session'] },
  timeoutMin: { good: 90, bad: 0, kinds: ['wave', 'session'] },
  then: { good: 'pr', bad: 'merge', kinds: ['wave', 'session'] },
  review: { good: 'none', bad: 'yes', kinds: ['wave'] },
  reviewCap: { good: 3, bad: 2.5, kinds: ['wave'] },
}
const AT: Record<StepKind, number> = { wave: 0, you: 1, session: 3 }

test('every engine option a step may name has a case here, and each is read for its kinds, kept, and shape-checked', () => {
  assert.deepEqual(ENGINE_OPTIONS.map((o) => o.key).sort(), Object.keys(OPTION_CASES).sort())
  for (const [key, c] of Object.entries(OPTION_CASES)) {
    for (const kind of ['wave', 'session', 'you'] as StepKind[]) {
      const o = withStep(AT[kind], { [key]: c.good })
      if (c.kinds.includes(kind)) assert.deepEqual((program(o).steps[AT[kind]] as Record<string, unknown>)[key], c.good, `${key} on a ${kind}`)
      else assert.deepEqual(codes(o), ['field-for-kind'], `${key} on a ${kind}`)
    }
    assert.deepEqual(codes(withStep(AT[c.kinds[0] as StepKind], { [key]: c.bad })), ['type'], `${key}: ${JSON.stringify(c.bad)}`)
  }
  assert.deepEqual(codes(withStep(3, { timeoutMin: -5 })), ['type'])
  assert.deepEqual(codes(withStep(3, { timeoutMin: 'ninety' })), ['type'])
  assert.equal(program(withStep(3, { timeoutMin: 7.5 })).steps[3]?.timeoutMin, 7.5, 'minutes need not be whole: the engine takes 7.5')
})

test('the options are the same for either vendor: a session on claude and on codex take the same fields', () => {
  const all = { model: 'm', effort: 'high', readOnly: true, web: true, name: 'n', fallback: true, wait: true, timeoutMin: 90 }
  const on = (vendor: string) => { const { on: _, ...rest } = program(withStep(3, { on: vendor, ...all })).steps[3] as Record<string, unknown>; return rest }
  assert.deepEqual(on('claude'), on('codex'))
})

test('task names follow the kit\'s rule: whole numbers or names that start and end with a letter or digit', () => {
  for (const ok of ['1', '12', 'SW1', 'a.b_c-d', 'T1,T2', 'a', 'A' + 'b'.repeat(38) + 'c']) assert.equal(program(withStep(0, { tasks: ok })).steps[0]?.tasks, ok, ok)
  for (const bad of ['', ',', 'T1,', ',T1', 'T1,,T2', '0', '01', '-a', 'a-', '.a', 'a b', 'T1, T2', 'a'.repeat(41), 'T/1']) {
    assert.deepEqual(codes(withStep(0, { tasks: bad })), ['tasks'], JSON.stringify(bad))
  }
  assert.deepEqual(codes(withStep(0, { tasks: 7 })), ['type'])
})

test('a task named twice, in any case, is refused', () => {
  const p = problems(withStep(0, { tasks: 'T1,t1' }))
  assert.deepEqual(p.map((x) => x.code), ['tasks'])
  assert.match(p[0]?.message ?? '', /twice/)
})

test('a need must be merged:, done: or ruled: and name something', () => {
  for (const bad of ['SW-A', 'merge:SW-A', 'merged:', 'done:', 'ruled:', ':x', 'merged: SW-A', 'merged:SW-A ']) {
    assert.deepEqual(codes(withStep(2, { needs: [bad] })), ['need'], JSON.stringify(bad))
  }
})

test('a need on a step that does not exist is refused, naming it', () => {
  const p = problems(withStep(2, { needs: ['done:ghost'] }))
  assert.deepEqual(p.map((x) => x.code), ['unknown-step'])
  assert.match(p[0]?.message ?? '', /ghost/)
  assert.deepEqual(codes(withStep(2, { needs: ['merged:ghost'] })), ['unknown-step'])
})

test('a ruling need names no step, so it is never refused for not being one', () => {
  const p = program(withStep(2, { needs: ['ruled:nothing-like-a-step'] }))
  assert.deepEqual(p.steps[2]?.needs, [{ kind: 'ruled', name: 'nothing-like-a-step' }])
})

test('merged: may name a wave or a session, and not a you step; done: may name any', () => {
  assert.deepEqual(codes(withStep(2, { needs: ['merged:drill'] })), ['merged-kind'])
  program(withStep(2, { needs: ['merged:admin-key', 'merged:SW-A', 'done:admin-key', 'done:drill'] }))
})

test('a step that needs itself is a cycle of one', () => {
  const p = problems(withStep(3, { needs: ['done:admin-key'] }))
  assert.deepEqual(p.map((x) => x.code), ['cycle'])
  assert.deepEqual(p[0]?.steps, ['admin-key'])
})

test('a cycle is refused naming exactly its steps, in program order', () => {
  // SW-A needs SW-B, SW-B needs drill, drill needs SW-A. admin-key is clear of it.
  const o = withStep(0, { needs: ['merged:SW-B'] })
  steps(o)[2] = { ...steps(o)[2], needs: ['done:drill'] }
  steps(o)[1] = { ...steps(o)[1], needs: ['merged:SW-A'] }
  const p = problems(o)
  assert.deepEqual(p.map((x) => x.code), ['cycle'])
  assert.deepEqual(p[0]?.steps, ['SW-A', 'drill', 'SW-B'])
  assert.match(p[0]?.message ?? '', /SW-A/)
})

test('a program with twenty steps and a cycle of three names exactly those three', () => {
  // s1 -> s2 -> ... -> s20 in a line, except: s5 needs s13, s13 needs s9, s9 needs s5. The cycle is
  // s5, s9, s13. s6, s10 and s14 lean on it from outside and are not in it.
  const override: Record<number, string> = { 5: 's13', 13: 's9', 9: 's5' }
  const rows: [string, string[]][] = Array.from({ length: 20 }, (_, i) => {
    const n = i + 1
    const dep = override[n] ?? (n > 1 ? `s${n - 1}` : undefined)
    return [`s${n}`, dep === undefined ? [] : [`done:${dep}`]]
  })
  const p = problems(youSteps(...rows))
  assert.deepEqual(p.map((x) => x.code), ['cycle'])
  assert.deepEqual(p[0]?.steps, ['s5', 's9', 's13'])
  // The same twenty with the cycle cut parses.
  rows[4] = ['s5', ['done:s4']]
  assert.equal(parse(youSteps(...rows)).ok, true)
})

test('two cycles are two problems, and a step downstream of a cycle is not named in one', () => {
  const p = problems(youSteps(['a', ['done:b']], ['b', ['done:a']], ['c', ['done:d']], ['d', ['done:c', 'done:a']], ['e', ['done:a']]))
  assert.deepEqual(p.map((x) => x.code), ['cycle', 'cycle'])
  assert.deepEqual(p.map((x) => x.steps), [['a', 'b'], ['c', 'd']])
})

test('every problem is found at once, not just the first', () => {
  const o = {
    ...good(),
    colour: 'red',
    steps: [
      { id: 'a', kind: 'wave', branch: 'x', needs: ['done:nope'] },
      { id: 'a', kind: 'you', branch: 'x', needs: [] },
      { kind: 'session', branch: 'y' },
      { id: 'd', kind: 'robot' },
    ],
  }
  const c = codes(o)
  for (const want of ['unknown-key', 'missing', 'duplicate-id', 'duplicate-branch', 'field-for-kind', 'kind']) assert.ok(c.includes(want), `${want} in ${c.join(',')}`)
})

test('a step that is wrong in its own shape does not hide a problem in another', () => {
  const o = good()
  o.steps = ['nope', ...steps(o).slice(1, 3), { ...steps(o)[3], kind: 'robot' }]
  assert.deepEqual(codes(o).sort(), ['kind', 'type'])
})

test('order keeps the program\'s order where nothing forces another, and holds a step after what it needs', () => {
  assert.deepEqual(order(program(good())).steps.map((s) => s.id), ['SW-A', 'drill', 'SW-B', 'admin-key'])
  // A step listed first that needs a later one moves after it; the rest stay put.
  const o = youSteps(['late', ['done:early']], ['free', []], ['early', []])
  assert.deepEqual(order(program(o)).steps.map((s) => s.id), ['free', 'early', 'late'])
})

test('order returns the longest chain, first in program order on a tie, roots first', () => {
  // SW-A -> drill -> SW-B is three long; admin-key stands alone.
  assert.deepEqual(order(program(good())).chain, ['SW-A', 'drill', 'SW-B'])
  const tie = youSteps(['a', []], ['b', ['done:a']], ['c', ['done:a']], ['d', ['done:b', 'done:c']])
  assert.deepEqual(order(program(tie)).chain, ['a', 'b', 'd'])
  assert.deepEqual(order(program(youSteps(['solo', []]))).chain, ['solo'])
})

test('a ruling does not lengthen a chain, and the same need twice changes nothing', () => {
  const r = order(program(youSteps(['a', ['ruled:x']], ['b', ['done:a', 'done:a', 'ruled:y']])))
  assert.deepEqual(r.steps.map((s) => s.id), ['a', 'b'])
  assert.deepEqual(r.chain, ['a', 'b'])
})
