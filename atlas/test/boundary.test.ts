// The boundary, by reading the source. The atlas shows what others know, so it may import the readers
// of conductor/ and records/, and never engine/, server/ or wire/. The names and the navigation are
// for a page too, so they import nothing of node's and nothing outside themselves.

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
const forPage = (file: string): boolean => place(file) === 'atlas/src/ids.ts' || place(file).startsWith('atlas/src/nav/')

function allowed(file: string, spec: string): boolean {
  if (spec.startsWith('node:')) return isBuiltin(spec) && !forPage(file)
  if (!spec.startsWith('.')) return false
  const to = place(path.resolve(path.dirname(file), spec))
  if (forPage(file)) return to === 'atlas/src/ids.ts' || to.startsWith('atlas/src/nav/')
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

test('and the check would catch one', () => {
  const caught = (file: string, source: string): boolean => {
    const [spec] = specs(source)
    return spec !== undefined && !allowed(path.join(SRC, file), spec)
  }
  for (const source of ["import { a } from '../../engine/src/paths.ts'", "export * from '../../server/src/http.ts'", "import '../../wire/src/wire.ts'", "await import('left-pad')"]) assert.ok(caught('x.ts', source), source)
  for (const source of ["import fs from 'node:fs'", "import { stateOf } from '../../../conductor/src/state.ts'", "import { x } from '../work/x.ts'"]) assert.ok(caught('nav/x.ts', source), source)
})
