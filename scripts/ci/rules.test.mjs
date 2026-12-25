import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { test } from 'node:test'
import { addedLines, conflictBreaks, dependencyBreaks, emDashBreaks, IMPORT_DIRS, importBreaks, lockBreaks, sensitiveBreaks, stackBreaks, tokenize } from './rules.mjs'
import { root } from './lib.mjs'

const DASH = String.fromCodePoint(0x2014)
// Built here, so that this file holds no line that is a marker.
const [OPEN, MIDDLE, CLOSE, BASE] = ['<', '=', '>', '|'].map((c) => c.repeat(7))

test('added lines come out of a -U0 diff with their new line numbers', () => {
  const diff = ['diff --git a/x.md b/x.md', '--- a/x.md', '+++ b/x.md', '@@ -3,0 +4,2 @@', '+one', '+two', '@@ -9 +11 @@', '-old', '+new', 'diff --git a/gone.md b/gone.md', '--- a/gone.md', '+++ /dev/null', '@@ -1 +0,0 @@', '-bye'].join('\n')
  assert.deepEqual(addedLines(diff), [
    { file: 'x.md', line: 4, text: 'one' },
    { file: 'x.md', line: 5, text: 'two' },
    { file: 'x.md', line: 11, text: 'new' },
  ])
})

test('an em dash in an added line is a break, with its place', () => {
  const found = emDashBreaks([
    { file: 'README.md', line: 7, text: `fine, and ${DASH} not fine` },
    { file: 'README.md', line: 8, text: 'a hyphen - and an en dash – are not it' },
  ])
  assert.equal(found.length, 1)
  assert.deepEqual([found[0]?.file, found[0]?.line, found[0]?.rule], ['README.md', 7, 'no-em-dash'])
})

test('captured fixtures and the lockfile are not prose', () => {
  assert.deepEqual(emDashBreaks([{ file: 'server/test/fixtures/p.json', line: 1, text: DASH }, { file: 'package-lock.json', line: 1, text: DASH }]), [])
})

test('a merge conflict marker in an added line is a break, with its place', () => {
  const found = conflictBreaks([
    { file: 'CLAUDE.md', line: 31, text: `${OPEN} HEAD` },
    { file: 'CLAUDE.md', line: 32, text: 'ours' },
    { file: 'CLAUDE.md', line: 33, text: `${BASE} base` },
    { file: 'CLAUDE.md', line: 34, text: MIDDLE },
    { file: 'CLAUDE.md', line: 35, text: 'theirs' },
    { file: 'CLAUDE.md', line: 36, text: `${CLOSE} origin/main\r` },
  ])
  assert.deepEqual(found.map((b) => [b.file, b.line, b.rule]), [31, 33, 34, 36].map((line) => ['CLAUDE.md', line, 'no-conflict-marker']))
})

// A merge of main once left its markers in CLAUDE.md, staged by hand and committed: nothing failed.
test('the markers a merge left in a file are found in what a pull request adds', () => {
  const diff = ['diff --git a/CLAUDE.md b/CLAUDE.md', '--- a/CLAUDE.md', '+++ b/CLAUDE.md', '@@ -31 +31,5 @@', '-old', `+${OPEN} HEAD`, '+ours', `+${MIDDLE}`, '+theirs', `+${CLOSE} origin/main`].join('\n')
  assert.deepEqual(conflictBreaks(addedLines(diff)).map((b) => b.line), [31, 33, 35])
})

test('seven equals signs alone are a heading, not a marker; nor is a longer run, or one inside a line', () => {
  assert.deepEqual(conflictBreaks([
    { file: 'notes.md', line: 2, text: MIDDLE },
    { file: 'notes.md', line: 5, text: `${OPEN}<` },
    { file: 'notes.md', line: 6, text: `a ${OPEN} HEAD` },
    { file: 'notes.md', line: 7, text: `${CLOSE}>> shifted` },
  ]), [])
})

test('a captured fixture may hold markers', () => {
  assert.deepEqual(conflictBreaks([{ file: 'server/test/fixtures/p.json', line: 1, text: `${OPEN} HEAD` }]), [])
})

test('dependencies in a package that takes none are breaks, with the line', () => {
  const text = '{\n  "name": "x",\n  "dependencies": {\n    "left-pad": "1"\n  }\n}\n'
  const found = dependencyBreaks('server/package.json', text, 'server/')
  assert.equal(found.length, 1)
  assert.equal(found[0]?.line, 3)
  assert.match(found[0]?.message ?? '', /left-pad/)
  assert.deepEqual(dependencyBreaks('package.json', '{"devDependencies":{"typescript":"1"},"dependencies":{}}', 'root'), [])
})

test('peer and optional dependencies are breaks too, in the root package as in the others; dev tools are not', () => {
  for (const key of ['peerDependencies', 'optionalDependencies']) {
    for (const [file, who] of [['package.json', 'root'], ['server/package.json', 'server/'], ['engine/package.json', 'engine/']]) {
      const found = dependencyBreaks(file, `{"${key}":{"left-pad":"1"}}`, who)
      assert.equal(found.length, 1, `${key} in ${file}`)
      assert.match(found[0]?.message ?? '', new RegExp(key))
    }
  }
  assert.deepEqual(dependencyBreaks('package.json', '{"devDependencies":{"typescript":"1"}}', 'root'), [])
})

test('server/ and engine/ may not become workspaces, nor appear in the lockfile', () => {
  assert.equal(dependencyBreaks('package.json', '{"workspaces":["web","engine"]}', 'root').length, 1)
  assert.deepEqual(dependencyBreaks('package.json', '{"workspaces":["web"]}', 'root'), [])
  assert.equal(lockBreaks('package-lock.json', '{"packages":{"":{},"web":{},"server/node_modules/x":{}}}').length, 1)
  assert.deepEqual(lockBreaks('package-lock.json', '{"packages":{"":{},"web":{},"node_modules/x":{}}}'), [])
})

test('a relative import without .ts is a break, in every form', () => {
  const src = [
    "import a from './a.ts'",
    "import b from './b'",
    "import type { C } from '../c'",
    "import {",
    '  d,',
    "} from './d'",
    "export * from './e'",
    "export { f } from './f.ts'",
    "import './g'",
    "const h = await import('./h')",
    "import fs from 'node:fs'",
    "import x from 'pkg/sub'",
  ].join('\n')
  const found = importBreaks('server/src/x.ts', src)
  assert.deepEqual(found.map((b) => b.line), [2, 3, 6, 7, 9, 10])
  assert.match(found[0]?.message ?? '', /'\.\/b' must end in \.ts/)
})

test('a comment or a url that looks like an import is not one', () => {
  const src = ["// import x from './nope'", "/* import y from './nope' */", "const u = 'http://example.test/a'", "import ok from './ok.ts'"].join('\n')
  assert.deepEqual(importBreaks('server/src/x.ts', src), [])
  assert.deepEqual(tokenize('a\n// b\n/* c\n d */ e').map((t) => t.value), ['a', 'e'])
})

test('an import written inside a string or a template is text, not code', () => {
  const src = [
    `const a = "import './sample'"`,
    String.raw`const b = 'import x from \'./nope\''`,
    'const c = `import("./nope")`',
    'const d = `line one',
    "import './nope'",
    'line three`',
    String.raw`const e = /import '.\/nope'/.test(s)`,
    `const f = ["export * from './nope'"]`,
  ].join('\n')
  assert.deepEqual(importBreaks('server/test/x.ts', src), [])
})

test('a dynamic import is caught with any literal kind: single, double, backtick, and a template with a substitution', () => {
  const src = [
    "const a = await import('./a')",
    'const b = await import("./b")',
    'const c = await import(`./c`)',
    'const d = await import(`./d/${name}`)',
    'const ok1 = await import(`./ok1.ts`)',
    'const ok2 = await import(`./${name}.ts`)',
    "const ok3 = await import('./ok3.ts', { with: {} })",
    "const bad = await import('./e', { with: {} })",
    'const prop = obj.import("./nope")',
  ].join('\n')
  assert.deepEqual(importBreaks('server/src/x.ts', src).map((b) => b.line), [1, 2, 3, 4, 8])
})

test('code after a string, a template or a regex is still read as code', () => {
  const src = ['const s = "a" + `b${1 + 2}c`; const r = /\'|"/g', "import x from './after'", 'const t = `${await import("./inside")}`'].join('\n')
  assert.deepEqual(importBreaks('server/src/x.ts', src).map((b) => b.line), [2, 3])
})


// The sensitive paths. sensitiveBreaks(text, input) is pure: the JSON as text, the file lists and
// the pull request body in, breaks out.
const AREAS = JSON.stringify({
  areas: [
    { id: 'S1', title: 'Money', files: ['engine/src/kit.ts', 'engine/src/seats/*.ts'], proofs: ['engine/test/kit.test.ts'] },
    { id: 'S2', title: 'Where runs write', files: ['engine/src/paths.ts'], proofs: ['engine/test/runfolder.test.ts'] },
  ],
  watched: ['engine/src/**'],
  notSensitive: ['engine/src/load.ts'],
})
const TRACKED = ['engine/src/kit.ts', 'engine/src/paths.ts', 'engine/src/load.ts', 'engine/src/seats/room.ts', 'engine/test/kit.test.ts', 'engine/test/runfolder.test.ts']
const input = (over = {}) => ({ all: false, tracked: TRACKED, added: [], changed: [], body: '', ...over })
const sens = (over, text = AREAS) => sensitiveBreaks(text, input(over))

test('a new watched file in no area is a break; placed in an area or notSensitive it passes', () => {
  const found = sens({ added: ['engine/src/new.ts'], tracked: [...TRACKED, 'engine/src/new.ts'] })
  assert.equal(found.length, 1)
  assert.equal(found[0]?.rule, 'sensitive-paths')
  assert.equal(found[0]?.message, 'engine/src/new.ts is in no area of scripts/ci/sensitive.json: add it to an area or to notSensitive')
  assert.deepEqual(sens({ added: ['engine/src/seats/room.ts'] }).filter((b) => /no area/.test(b.message)), [])
  assert.deepEqual(sens({ added: ['engine/src/load.ts'] }), [])
  assert.deepEqual(sens({ added: ['README.md'] }), [])
})

test('in base mode only an added file is placed; an old unplaced file is left alone, and --all checks every file', () => {
  const tracked = [...TRACKED, 'engine/src/old.ts']
  assert.deepEqual(sens({ tracked }), [])
  const found = sens({ all: true, tracked })
  assert.equal(found.length, 1)
  assert.match(found[0]?.message ?? '', /^engine\/src\/old\.ts is in no area/)
})

test('a glob that matches no tracked file is a break, in every list and in both modes', () => {
  for (const all of [false, true]) {
    const text = JSON.stringify({ ...JSON.parse(AREAS), notSensitive: ['engine/src/load.ts', 'engine/src/gone.ts'] })
    const found = sens({ all }, text)
    assert.equal(found.length, 1)
    assert.match(found[0]?.message ?? '', /engine\/src\/gone\.ts/)
  }
  const area = JSON.parse(AREAS)
  area.areas[0].proofs.push('engine/test/nope.test.ts')
  area.areas[1].files.push('engine/src/missing/**')
  const found = sens({}, JSON.stringify(area))
  assert.equal(found.length, 2)
  assert.ok(found.some((b) => /nope\.test\.ts/.test(b.message)) && found.some((b) => /missing/.test(b.message)))
})

test('an area file changed with no proof test is a break naming the area, its files, the proofs and the exemption line', () => {
  const found = sens({ changed: ['engine/src/paths.ts'] })
  assert.equal(found.length, 1)
  const m = found[0]?.message ?? ''
  assert.match(m, /S2/)
  assert.match(m, /Where runs write/)
  assert.match(m, /engine\/src\/paths\.ts/)
  assert.match(m, /engine\/test\/runfolder\.test\.ts/)
  assert.match(m, /No proof test for S2: <reason>/)
})

test('a changed proof test, or the body line for that area, lets the change pass', () => {
  assert.deepEqual(sens({ changed: ['engine/src/paths.ts', 'engine/test/runfolder.test.ts'] }), [])
  assert.deepEqual(sens({ changed: ['engine/src/paths.ts'], body: 'Why\n\nNo proof test for S2: a rename, nothing moves\n' }), [])
  assert.deepEqual(sens({ changed: ['engine/src/paths.ts'], body: 'x\r\n  no proof test for s2 :why not\r\n' }), [])
})

test('the body line for another area, or one with no reason, does not excuse', () => {
  assert.equal(sens({ changed: ['engine/src/paths.ts'], body: 'No proof test for S1: wrong area' }).length, 1)
  assert.equal(sens({ changed: ['engine/src/paths.ts'], body: 'No proof test for S2:' }).length, 1)
  assert.equal(sens({ changed: ['engine/src/paths.ts'], body: 'we said No proof test for S2: inside a sentence' }).length, 1)
})

test('a file in two areas needs a proof for each; one proof can answer both', () => {
  const found = sens({ changed: ['engine/src/kit.ts', 'engine/src/paths.ts', 'engine/test/kit.test.ts'] })
  assert.equal(found.length, 1)
  assert.match(found[0]?.message ?? '', /S2/)
})

test('changing sensitive.json alone touches no area; a change to no area file asks for no proof', () => {
  assert.deepEqual(sens({ changed: ['scripts/ci/sensitive.json', 'engine/src/load.ts', 'README.md'] }), [])
})

test('proofs are not asked for with --all', () => {
  assert.deepEqual(sens({ all: true, changed: ['engine/src/paths.ts'] }), [])
})

test('a malformed or misshapen sensitive.json is one break, not a crash', () => {
  for (const text of ['{ not json', '[]', '{"areas":[{"id":"S1"}],"watched":[],"notSensitive":[]}', '{"areas":[],"watched":"engine/src/**","notSensitive":[]}', null]) {
    const found = sens({ added: ['engine/src/new.ts'], changed: ['engine/src/paths.ts'] }, text)
    assert.equal(found.length, 1, String(text))
    assert.equal(found[0]?.file, 'scripts/ci/sensitive.json')
    assert.match(found[0]?.message ?? '', /sensitive\.json/)
  }
})

const PR = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'pull_request', GITHUB_BASE_REF: 'main' }

test('a pull request against the branch of another one is a break that says what to do', () => {
  const [b, ...more] = stackBreaks({ ...PR, GITHUB_BASE_REF: 'talk/room' })
  assert.deepEqual([b.rule, more.length], ['one-pull-request', 0])
  assert.match(b.message, /change the base of this one to main.*CONTRIBUTING\.md/)
  // A name that only looks like it is another branch, and one that is not there is not main either.
  for (const base of ['Main', 'main-2', 'feature/main', 'refs/heads/main', '']) assert.equal(stackBreaks({ ...PR, GITHUB_BASE_REF: base }).length, 1, base)
})

test('a pull request against main holds, and nothing but a pull request is asked', () => {
  assert.deepEqual(stackBreaks(PR), [])
  assert.deepEqual(stackBreaks({}), [])
  for (const event of ['push', 'workflow_dispatch']) assert.deepEqual(stackBreaks({ ...PR, GITHUB_EVENT_NAME: event, GITHUB_BASE_REF: '' }), [], event)
  assert.deepEqual(stackBreaks({ ...PR, GITHUB_ACTIONS: undefined, GITHUB_BASE_REF: 'talk/room' }), [], 'a local run that inherited the names')
})

test('no line in the body lets a stack through, and the run fails with the rule named', () => {
  const run = (env) => spawnSync(process.execPath, [path.join(root, 'scripts', 'ci', 'rules.mjs'), '--base', 'HEAD'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '', ...env },
  })
  const odd = 'x;$(echo gone)`id`'
  const no = run({ ...PR, GITHUB_BASE_REF: odd, GITHUB_HEAD_REF: odd, PR_BODY: 'No proof test for S1: x\nStack allowed: yes\none-pull-request: ok' })
  assert.equal(no.status, 1)
  assert.match(no.stdout, /\[one-pull-request\]/)
  assert.match(no.stdout, /^::error file=CONTRIBUTING\.md,line=1,title=The pull request goes against main::This pull request does not go against main/m)
  assert.ok(!no.stdout.includes('$(echo') && !no.stdout.includes('`id`'), 'no name that somebody else chose is printed')
  assert.match(no.stdout, /BROKEN: The pull request goes against main/)
  assert.match(run(PR).stdout, /held: The pull request goes against main/)
})

test('imports are read in the source and the tests of every back end package', () => {
  for (const name of ['server', 'engine', 'records', 'conductor', 'wire', 'compare', 'check', 'atlas', 'talk']) {
    for (const dir of [`${name}/src`, `${name}/test`]) assert.ok(IMPORT_DIRS.includes(dir), dir)
  }
})
