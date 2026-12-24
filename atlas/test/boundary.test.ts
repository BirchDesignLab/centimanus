// The boundary, by reading the source. The atlas shows what others know, so it may import the readers
// of conductor/ and records/, and never engine/, server/ or wire/. The names and the navigation are
// for a page too, and so is the canvas, so they import nothing of node's and nothing outside themselves.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import { isBuiltin } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SRC = path.join(ROOT, 'atlas', 'src')
const SPEC = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"`])([^'"`\n]+)\1/g

// Comments are prose, and prose says `from` too.
const code = (source: string): string => source.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
const specs = (source: string): string[] => [...code(source).matchAll(SPEC)].map((m) => m[2] as string)
const place = (file: string): string => path.relative(ROOT, file).split(path.sep).join('/')
const PAGE = ['atlas/src/ids.ts', 'atlas/src/nav/', 'atlas/src/canvas/']
const onPage = (name: string): boolean => PAGE.some((p) => (p.endsWith('/') ? name.startsWith(p) : name === p))
const forPage = (file: string): boolean => onPage(place(file))

function allowed(file: string, spec: string): boolean {
  if (spec.startsWith('node:')) return isBuiltin(spec) && !forPage(file)
  if (!spec.startsWith('.')) return false
  const to = place(path.resolve(path.dirname(file), spec))
  if (forPage(file)) return onPage(to)
  return ['atlas/src/', 'conductor/src/', 'records/src/'].some((p) => to.startsWith(p))
}

test('atlas/src imports only what it may', () => {
  const files = fs
    .readdirSync(SRC, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.ts'))
    .map((d) => path.join(d.parentPath, d.name))
  assert.ok(files.length >= 1)
  for (const file of files) for (const spec of specs(fs.readFileSync(file, 'utf8'))) assert.ok(allowed(file, spec), `${place(file)} imports ${spec}`)
})

// The comparison of two observations gives an answer of what it was given and of nothing else. What it
// loads is followed to the end: a type is gone when it runs, so `import type` loads nothing.
const TYPES = /\b(?:import|export)\s+type\s[^'"`]*?\bfrom\s*(['"`])[^'"`\n]+\1/g
const AMBIENT = /\bDate\.now\b|\bnew Date\(\s*\)|(?<!new )\bDate\(|(?<![.\w])(?:performance|process|globalThis|setTimeout|setInterval|setImmediate|fetch|crypto)\b(?!\s*:)|\bMath\.random\b|\btoLocale\w*/
function impure(source: string): string[] {
  const runs = code(source).replace(TYPES, '')
  return [...specs(runs).filter((s) => !s.startsWith('.')), ...(AMBIENT.exec(runs) ?? [])]
}

test('the comparison of two observations loads nothing of node\'s and has no clock, down to the last file it loads', () => {
  const since = path.join(SRC, 'since')
  const todo = fs.readdirSync(since).filter((f) => f !== 'command.ts').map((f) => path.join(since, f))
  assert.ok(todo.length >= 1)
  const seen = new Set<string>()
  for (let file = todo.pop(); file !== undefined; file = todo.pop()) {
    if (seen.has(file)) continue
    seen.add(file)
    const source = fs.readFileSync(file, 'utf8')
    assert.deepEqual(impure(source), [], place(file))
    assert.notEqual(path.basename(file), 'command.ts', 'the comparison loads the command')
    for (const spec of specs(code(source).replace(TYPES, ''))) todo.push(path.resolve(path.dirname(file), spec))
  }
  assert.ok([...seen].some((f) => place(f) === 'atlas/src/ids.ts'), 'the files were followed')
})

test('and that check would catch a clock, a module of node\'s and a file that loads one', () => {
  for (const source of ["import fs from 'node:fs'", "import { type A } from 'node:fs'", 'const t = Date.now()', 'const t = new Date()', 'const t = Date()', 'const t = process.env', 'const n = Math.random()']) assert.equal(impure(source).length, 1, source)
  for (const source of ["import type { A } from 'node:fs'", 'const t = new Date(at)', 'const t = Date.parse(s)', '// Date.now()']) assert.deepEqual(impure(source), [], source)
  assert.notDeepEqual(impure(fs.readFileSync(path.join(SRC, 'work', 'view.ts'), 'utf8')), [], 'the work view loads node:path')
})

test('and the check would catch one', () => {
  const caught = (file: string, source: string): boolean => {
    const [spec] = specs(source)
    return spec !== undefined && !allowed(path.join(SRC, file), spec)
  }
  for (const source of ["import { a } from '../../engine/src/paths.ts'", "export * from '../../server/src/http.ts'", "import '../../wire/src/wire.ts'", "await import('left-pad')"]) assert.ok(caught('x.ts', source), source)
  for (const source of ["import fs from 'node:fs'", "import { stateOf } from '../../../conductor/src/state.ts'", "import { x } from '../work/x.ts'"]) assert.ok(caught('nav/x.ts', source), source)
})
