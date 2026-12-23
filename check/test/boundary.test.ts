// The boundary, by reading the source: check/src imports node's own modules, compare/src and itself,
// and no other part imports the check.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import { isBuiltin } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SPEC = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"`])([^'"`\n]+)\1/g

// Comments are prose, and prose says `from` too.
const code = (source: string): string => source.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
const specs = (source: string): string[] => [...code(source).matchAll(SPEC)].map((m) => m[2] as string)
const target = (file: string, spec: string): string => path.relative(ROOT, path.resolve(path.dirname(file), spec)).split(path.sep).join('/')
const sources = (dir: string): string[] =>
  fs
    .readdirSync(path.join(ROOT, dir), { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && /\.(ts|tsx|mjs)$/.test(d.name))
    .map((d) => path.join(d.parentPath, d.name))

const allowed = (file: string, spec: string): boolean => (spec.startsWith('node:') ? isBuiltin(spec) : spec.startsWith('.') && /^(compare|check)\/src\//.test(target(file, spec)))

test('check/src imports only node, compare/src and itself', () => {
  let seen = 0
  for (const file of sources('check/src')) {
    for (const spec of specs(fs.readFileSync(file, 'utf8'))) {
      seen++
      assert.ok(allowed(file, spec), `${path.relative(ROOT, file)} imports ${spec}`)
    }
  }
  assert.ok(seen >= 30, 'the imports were found')
  const file = path.join(ROOT, 'check', 'src', 'x.ts')
  for (const spec of ['../../records/src/where.ts', '../../compare/test/helpers.ts', 'left-pad', '../../wire/src/log.ts']) assert.ok(!allowed(file, spec), spec)
})

test('nothing imports the check', () => {
  const parts = ['server/src', 'engine/src', 'records/src', 'conductor/src', 'wire/src', 'compare/src', 'web/src', 'scripts']
  const files = parts.flatMap(sources)
  assert.ok(files.length > 100)
  for (const file of files) for (const spec of specs(fs.readFileSync(file, 'utf8'))) assert.ok(!spec.startsWith('.') || !target(file, spec).startsWith('check/'), `${path.relative(ROOT, file)} imports ${spec}`)
})
