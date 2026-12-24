// The boundary, by reading the source: nothing under server/src imports anything but node's own
// modules and server/src itself. Never engine/, records/, conductor/, wire/ or talk/: the server
// reads the engine's and the wire's files, or starts their commands.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import { isBuiltin } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SRC = path.join(ROOT, 'server', 'src')
const SPEC = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"`])([^'"`\n]+)\1/g

// Comments are prose, and prose says `from` too.
const code = (source: string): string => source.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
const specs = (source: string): string[] => [...code(source).matchAll(SPEC)].map((m) => m[2] as string)

function allowed(file: string, spec: string): boolean {
  if (spec.startsWith('node:')) return isBuiltin(spec)
  if (!spec.startsWith('.')) return false
  return path.relative(ROOT, path.resolve(path.dirname(file), spec)).split(path.sep).join('/').startsWith('server/src/')
}

test('server/src imports only node and itself', () => {
  const files = fs
    .readdirSync(SRC, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.ts'))
    .map((d) => path.join(d.parentPath, d.name))
  assert.ok(files.length >= 20)
  let seen = 0
  for (const file of files) {
    for (const spec of specs(fs.readFileSync(file, 'utf8'))) {
      seen++
      assert.ok(allowed(file, spec), `${path.relative(ROOT, file)} imports ${spec}`)
    }
  }
  assert.ok(seen >= 40, 'the imports were found')
})

test('and the check would catch one', () => {
  const file = path.join(SRC, 'x.ts')
  for (const source of ["import { a } from '../../wire/src/wire.ts'", "import type { R } from '../../records/src/records.ts'", "export * from '../../engine/src/paths.ts'", "await import('../../conductor/src/state.ts')", "import type { Line } from '../../talk/src/lines.ts'", "import 'left-pad'"]) {
    const [spec] = specs(source)
    assert.ok(spec !== undefined && !allowed(file, spec), source)
  }
})
