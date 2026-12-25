// The workflow file, read with a small YAML reader of its own (the repo takes no dependency, and
// Node has no YAML parser). The reader handles the subset ci.yml uses and refuses what it does not
// know, as YAML itself refuses a plain value holding ": " or " #". Then the rules the gate and the
// triggers must keep are asserted on what it read.

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { root } from './lib.mjs'
import { CHECKS, shardOf } from './check.mjs'
import { SHARDS, SPLIT, againCommand } from './shards.mjs'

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

test('the workflow parses: the six checks, the look at what the shards ran, and the gate', () => {
  assert.deepEqual(Object.keys(doc.jobs), ['typecheck', 'test', 'test-short-temp', 'test-files', 'build', 'rules', 'mutants', 'gate'])
  for (const [name, job] of Object.entries(doc.jobs)) {
    assert.ok(job['runs-on'] && Array.isArray(job.steps) && job.steps.length, name)
    assert.ok(job['timeout-minutes'], name)
  }
})

test('the gate needs every job and takes only success; it holds no permissions', () => {
  const gate = doc.jobs.gate
  assert.deepEqual([...gate.needs].sort(), Object.keys(doc.jobs).filter((j) => j !== 'gate').sort())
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

// A step with a condition can be skipped, and its job still succeeds.
test('no step is skipped by a condition, but the one that keeps the results of a failure; and none may fail and count as passed', () => {
  for (const [name, job] of Object.entries(doc.jobs)) {
    assert.ok(!('continue-on-error' in job), name)
    for (const step of job.steps) {
      assert.ok(!('continue-on-error' in step), name)
      if (step.name === 'Keep the results of a failure') {
        assert.equal(step.if, 'failure() || cancelled()', name)
        assert.match(step.uses, /^actions\/upload-artifact@/, name)
      } else assert.ok(!('if' in step), `${name}: ${step.name ?? step.run ?? step.uses}`)
    }
  }
})

// The bash that comes with git, which is what the runner's `shell: bash` is. The first bash on a
// Windows path can be WSL's, which cannot see these files.
function bash() {
  if (process.platform !== 'win32') return 'bash'
  const core = execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim()
  return path.resolve(core, '..', '..', '..', 'bin', 'bash.exe')
}

test('the gate, run: it passes when every job succeeded, and fails when any one failed, was cancelled, was skipped or has no result', () => {
  const gate = doc.jobs.gate
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onetool-ci-gate-'))
  const script = path.join(dir, 'gate.sh')
  fs.writeFileSync(script, gate.steps.map((s) => s.run ?? '').join('\n'))
  const shell = bash()
  // The jobs' results reach the script as the workflow says: through the gate's env, from its needs.
  const run = (results) => {
    const env = Object.fromEntries(Object.entries(gate.env).map(([k, v]) => [k, results[/^\$\{\{ needs\.([\w-]+)\.result \}\}$/.exec(v)[1]] ?? '']))
    const r = spawnSync(shell, ['--noprofile', '--norc', '-eo', 'pipefail', script], { env: { ...process.env, ...env, GITHUB_STEP_SUMMARY: path.join(dir, 'summary.md') }, encoding: 'utf8', windowsHide: true, timeout: 30_000 })
    assert.equal(r.error, undefined)
    return r
  }
  try {
    const good = Object.fromEntries(gate.needs.map((n) => [n, 'success']))
    const passed = run(good)
    assert.equal(passed.status, 0, passed.stdout + passed.stderr)
    for (const job of gate.needs) {
      for (const result of ['failure', 'cancelled', 'skipped', '']) {
        const r = run({ ...good, [job]: result })
        assert.equal(r.status, 1, `${job} ${result || 'with no result'}: ${r.stdout}${r.stderr}`)
        assert.equal(r.stdout.match(/^::error /gm)?.length, 1, `${job} ${result}`)
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})

const uploads = (job) => job.steps.filter((s) => /^actions\/upload-artifact@/.test(s.uses ?? ''))
const forShard = (text, n) => text.replaceAll('${{ matrix.shard }}', String(n))

test('each split run has one job a shard, by the number shards.mjs says, and a failed shard does not stop the others', () => {
  const split = Object.entries(doc.jobs).filter(([, job]) => job.strategy).map(([name]) => name)
  assert.deepEqual(split, SPLIT)
  for (const name of split) {
    const { strategy, steps } = doc.jobs[name]
    assert.deepEqual(Object.keys(strategy.matrix), ['shard'], name)
    assert.deepEqual(strategy.matrix.shard, Array.from({ length: SHARDS }, (_, i) => String(i + 1)), name)
    assert.equal(strategy['fail-fast'], false, name)
    const runs = steps.filter((s) => s.run).map((s) => forShard(s.run, 2))
    assert.deepEqual(runs, [againCommand(name, 2)], 'the job runs the very command a failure prints')
  }
})

test('a shard uploads its list when it passed, fails without one, and may upload it again when the run is started again', () => {
  for (const name of SPLIT) {
    const [list, kept, ...more] = uploads(doc.jobs[name])
    assert.equal(more.length, 0)
    assert.equal(list.if, undefined, 'only a shard that passed has a list to give')
    assert.equal(forShard(list.with.path, 2), `ci-results/${shardOf(name, 2).list}`)
    assert.equal(list.with['if-no-files-found'], 'error')
    assert.equal(list.with.overwrite, true)
    assert.equal(kept.if, 'failure() || cancelled()')
    assert.equal(kept.with.path, 'ci-results/')
    assert.equal(kept.with.overwrite, true)
  }
})

test('no two jobs keep an artifact under one name', () => {
  const names = Object.values(doc.jobs).flatMap((job) => uploads(job).flatMap((s) => (job.strategy?.matrix.shard ?? ['']).map((n) => forShard(s.with.name, n))))
  assert.equal(new Set(names).size, names.length, names.join(', '))
  assert.equal(names.filter((n) => n.startsWith('ran-')).length, SHARDS * SPLIT.length)
})

// It needs both split runs and has no condition, so GitHub starts it only when every shard passed
// in this attempt: a list kept from an earlier one never stands for a shard that did not.
test('the look at what ran waits for every shard, reads their lists and holds nothing but read access', () => {
  const job = doc.jobs['test-files']
  assert.deepEqual(job.needs, SPLIT)
  assert.equal(job.permissions, undefined)
  assert.deepEqual(doc.permissions, { contents: 'read' })
  const download = job.steps.find((s) => /^actions\/download-artifact@/.test(s.uses ?? ''))
  // Nothing else: another run's lists say nothing of this one, and merged, two of one name would be one.
  assert.deepEqual(download.with, { pattern: 'ran-*', path: 'ci-results/ran' })
  assert.equal(job.steps.at(-1).run, `node scripts/ci/shards.mjs ${download.with.path}`)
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
    const { minutes } = SPLIT.includes(name) ? shardOf(name, 1) : check
    assert.ok(minutes + 3 <= Number(job['timeout-minutes']), `${name}: watchdog ${minutes} min, job ${job['timeout-minutes']} min`)
  }
})

// On the runner the whole suite took about 11 min (the plain run) and 12 min with TEMP on a short
// name. The two runs are the same suite, so they get the same time, and so do their shards: less
// than the whole suite, and well over the 4 and a half min that the slowest shard of four is reckoned at.
test('the two test runs have the same watchdog, and so have their shards, which get less', () => {
  assert.equal(CHECKS['test-short-temp'].minutes, CHECKS.test.minutes)
  assert.ok(CHECKS.test.minutes >= 12, `the test watchdog is ${CHECKS.test.minutes} min`)
  const shards = SPLIT.flatMap((name) => Array.from({ length: SHARDS }, (_, i) => shardOf(name, i + 1).minutes))
  assert.equal(new Set(shards).size, 1)
  assert.ok(shards[0] >= 8 && shards[0] < CHECKS.test.minutes, `the watchdog of a shard is ${shards[0]} min`)
})
