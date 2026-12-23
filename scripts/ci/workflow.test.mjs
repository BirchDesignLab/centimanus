// The workflow file, read with a small YAML reader of its own (the repo takes no dependency, and
// Node has no YAML parser). The reader handles the subset ci.yml uses and refuses what it does not
// know, as YAML itself refuses a plain value holding ": " or " #". Then the rules the gate and the
// triggers must keep are asserted on what it read.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { root } from './lib.mjs'
import { CHECKS } from './check.mjs'

const KEY = /^("[^"]*"|'[^']*'|[^\s:#'"[{-][^:]*?):(?:\s+(.*))?$/

/** Block maps and sequences, `|` block scalars, flow `[a, b]` and `{}`, quoted and plain scalars. */
export function parseYaml(text) {
  const lines = text.split(/\r?\n/)
  let at = 0
  const fail = (msg) => {
    throw new Error(`line ${at + 1}: ${msg}`)
  }
  const indentOf = (l) => /^ */.exec(l)[0].length
  const skipBlank = () => {
    while (at < lines.length && (/^\s*$/.test(lines[at]) || /^\s*#/.test(lines[at]))) at += 1
  }
  const scalar = (raw) => {
    const v = raw.trim()
    if (v === '{}') return {}
    if (v === '[]') return []
    if (v.startsWith('[') && v.endsWith(']')) return v.slice(1, -1).split(',').map((s) => scalar(s))
    if (v.length > 1 && ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"')))) return v.slice(1, -1)
    if (/^['"[{]/.test(v)) fail(`cannot read the value ${v}`)
    if (/: |:$| #/.test(v)) fail(`a plain value may not hold ": " or " #": ${v}`)
    return v === 'true' ? true : v === 'false' ? false : v
  }
  const blockScalar = (parentIndent) => {
    const out = []
    let inner = -1
    while (at < lines.length) {
      const l = lines[at]
      if (/^\s*$/.test(l)) {
        out.push('')
        at += 1
        continue
      }
      const ind = indentOf(l)
      if (ind <= parentIndent) break
      if (inner < 0) inner = ind
      if (ind < inner) fail('block scalar indented less than its first line')
      out.push(l.slice(inner))
      at += 1
    }
    while (out.length && out[out.length - 1] === '') out.pop()
    return out.join('\n') + '\n'
  }
  function value(rest, parentIndent) {
    if (rest === undefined || rest === '') {
      skipBlank()
      if (at < lines.length && indentOf(lines[at]) > parentIndent) return block(indentOf(lines[at]))
      return null
    }
    if (/^[|>][+-]?$/.test(rest.trim())) return blockScalar(parentIndent)
    return scalar(rest)
  }
  function block(indent) {
    skipBlank()
    const first = lines[at] ?? ''
    if (indentOf(first) !== indent) fail(`expected indent ${indent}`)
    return first.slice(indent).startsWith('- ') ? sequence(indent) : mapping(indent)
  }
  function sequence(indent) {
    const out = []
    for (;;) {
      skipBlank()
      if (at >= lines.length || indentOf(lines[at]) !== indent || !lines[at].slice(indent).startsWith('- ')) break
      const after = lines[at].slice(indent + 2)
      const inner = indent + 2 + /^ */.exec(after)[0].length
      const rest = after.trim()
      if (KEY.test(rest)) {
        // A mapping that starts on the dash's own line: read the dash as a space.
        lines[at] = ' '.repeat(inner) + rest
        out.push(mapping(inner))
      } else {
        at += 1
        out.push(scalar(rest))
      }
    }
    return out
  }
  function mapping(indent) {
    const out = {}
    for (;;) {
      skipBlank()
      if (at >= lines.length) break
      const l = lines[at]
      const ind = indentOf(l)
      if (ind < indent) break
      if (ind > indent) fail(`unexpected indent ${ind}, expected ${indent}`)
      const m = KEY.exec(l.slice(indent))
      if (!m) fail(`not a "key: value" line: ${l.trim()}`)
      const key = m[1].replace(/^(['"])(.*)\1$/, '$2')
      if (key in out) fail(`duplicate key ${key}`)
      at += 1
      out[key] = value(m[2], indent)
    }
    return out
  }
  skipBlank()
  const doc = block(indentOf(lines[at] ?? ''))
  skipBlank()
  if (at < lines.length) fail('text after the document')
  return doc
}

const doc = parseYaml(fs.readFileSync(path.join(root, '.github', 'workflows', 'ci.yml'), 'utf8'))

test('the reader refuses what YAML refuses', () => {
  assert.throws(() => parseYaml('a:\n  b: c: d\n'), /may not hold/)
  assert.throws(() => parseYaml('a: 1\na: 2\n'), /duplicate/)
  assert.throws(() => parseYaml('a:\n  b: 1\n    c: 2\n'), /unexpected indent/)
  assert.deepEqual(parseYaml('a:\n  - b: 1\n    c: [x, y]\n  - z\nd: |\n  one\n  two\n'), { a: [{ b: '1', c: ['x', 'y'] }, 'z'], d: 'one\ntwo\n' })
})

test('the workflow parses: the six checks and the gate', () => {
  assert.deepEqual(Object.keys(doc.jobs), ['typecheck', 'test', 'test-short-temp', 'build', 'rules', 'mutants', 'gate'])
  for (const [name, job] of Object.entries(doc.jobs)) {
    assert.ok(job['runs-on'] && Array.isArray(job.steps) && job.steps.length, name)
    assert.ok(job['timeout-minutes'], name)
  }
})

test('the gate needs every job and takes only success; it holds no permissions', () => {
  const gate = doc.jobs.gate
  assert.deepEqual([...gate.needs].sort(), ['build', 'mutants', 'rules', 'test', 'test-short-temp', 'typecheck'])
  assert.equal(gate.if, 'always()')
  assert.deepEqual(gate.permissions, {})
  const script = gate.steps.map((s) => s.run ?? '').join('\n')
  assert.match(script, /^\s*success\) ;;$/m)
  assert.ok(!/skipped/.test(script), 'a skipped job must not pass the gate')
  assert.equal(gate.name, 'Gate (Windows, Node 24)')
})

test('no job is skipped by a condition: the gate can then ask for success from all', () => {
  for (const [name, job] of Object.entries(doc.jobs)) if (name !== 'gate') assert.equal(job.if, undefined, name)
})

test('a pull request run is replaced by a newer one; every other run has a group of its own and finishes', () => {
  assert.match(doc.concurrency.group, /github\.event\.pull_request\.number \|\| github\.run_id/)
  assert.ok(!/github\.ref/.test(doc.concurrency.group))
  assert.match(doc.concurrency['cancel-in-progress'], /github\.event_name == 'pull_request'/)
})

test('a pull request is judged again when its base changes', () => {
  const types = doc.on.pull_request.types
  for (const t of ['opened', 'synchronize', 'reopened', 'edited']) assert.ok(types.includes(t), t)
})

test('mutants compares a push with the commit before it, and runs the check when that commit is not to be had', () => {
  const steps = doc.jobs.mutants.steps
  const decide = steps.find((s) => s.id === 'base')
  assert.ok(decide, 'a step that decides what to compare with')
  assert.equal(decide.env.BEFORE, '${{ github.event.before }}')
  assert.match(decide.run, /git fetch --no-tags --depth=1 origin "\$BEFORE"/)
  assert.match(decide.run, /0{40}/)
  assert.match(decide.run, /args='--always'/)
  const run = steps.find((s) => /check\.mjs mutants/.test(s.run ?? ''))
  assert.match(run.run, /\$\{\{ steps\.base\.outputs\.args \}\}/)
  assert.ok(steps.indexOf(decide) < steps.indexOf(run))
})

test('the rules job reads the pull request body from an env var, never from the script text', () => {
  const rules = doc.jobs.rules
  assert.equal(rules.env.PR_BODY, '${{ github.event.pull_request.body }}')
  for (const s of rules.steps) assert.ok(!/github\.event\.pull_request\.body/.test(s.run ?? ''), 'the body must not be interpolated into a script')
})

// A check's own watchdog must end it before the job's timeout does, with room for checkout and
// npm ci, or the job dies without the check saying why.
test('each check ends by its own watchdog before its job times out', () => {
  for (const [name, check] of Object.entries(CHECKS)) {
    const job = doc.jobs[name]
    assert.ok(job, name)
    assert.ok(check.minutes + 3 <= Number(job['timeout-minutes']), `${name}: watchdog ${check.minutes} min, job ${job['timeout-minutes']} min`)
  }
})

// On the runner the suite took 7 min 6 s (the plain run) and ran past 8 min with TEMP on a short
// name, every test so far passing, once compare built and checked real cells. The two runs are the
// same suite, so they get the same time, and that time is well over what a healthy run takes.
test('the two test runs have the same watchdog, with room over a seven-minute suite', () => {
  assert.equal(CHECKS['test-short-temp'].minutes, CHECKS.test.minutes)
  assert.ok(CHECKS.test.minutes >= 12, `the test watchdog is ${CHECKS.test.minutes} min`)
})
