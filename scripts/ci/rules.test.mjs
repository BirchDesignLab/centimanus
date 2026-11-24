import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addedLines, dependencyBreaks, emDashBreaks, importBreaks, lockBreaks, tokenize } from './rules.mjs'

const DASH = String.fromCodePoint(0x2014)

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

