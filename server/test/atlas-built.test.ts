// What the page's bundler makes of the atlas's ids. A call that is only made to see whether it throws is
// nothing to a bundler that knows the call as pure: it takes it away, and only the built page is wrong.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { build } from 'vite'
import { ROOT } from '../src/config.ts'

test('half a character is no id in the built page either', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-built-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 }))
  const entry = path.join(dir, 'in.ts'), from = path.join(ROOT, 'atlas', 'src', 'ids.ts').replaceAll('\\', '/')
  fs.writeFileSync(entry, `import { isId, keyOf } from ${JSON.stringify(from)}
const said = (project: string) => { try { return keyOf({ kind: 'project', project }) } catch (e) { return (e as Error).name } }
console.log(JSON.stringify(['a', 'a\\ud83d\\ude00', 'a\\ud800', '\\udc00a', '', '.', '..'].map((s) => [isId(s), said(s)])))\n`)
  await build({
    configFile: false, root: dir, logLevel: 'silent',
    build: { outDir: 'out', target: 'es2022', rollupOptions: { input: entry, output: { entryFileNames: 'out.mjs' } } },
  })
  const no = [false, 'TypeError']
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, [path.join(dir, 'out', 'out.mjs')], { encoding: 'utf8' })), [[true, 'p/a'], [true, 'p/a%F0%9F%98%80'], no, no, no, no, no])
})
