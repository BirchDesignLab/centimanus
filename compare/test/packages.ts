// A project that needs installed packages and a build, made up for the tests: an installer that is a
// small script and copies a vendored folder, a build that bundles two source files with a module from
// `node_modules`, and two edits that fail the check only together. No network and no package manager.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { now, pin, run } from '../src/compare.ts'
import type { RunAsk, RunRecord } from '../src/compare.ts'
import type { Install, Line } from '../src/record.ts'
import { recipe, storeDir, world, write } from './helpers.ts'

// What it does is told by install.json, which it is given as a manifest.
const INSTALLER = `import fs from 'node:fs'
import path from 'node:path'
const told = JSON.parse(fs.readFileSync('install.json', 'utf8'))
if (told.how === 'fail') {
  process.stderr.write('no such version\\n')
  process.exit(3)
}
if (told.how === 'hang') setInterval(() => {}, 1000)
else {
  process.stdout.write('installing\\n')
  fs.cpSync('vendor', told.how === 'elsewhere' ? 'modules' : 'node_modules', { recursive: true })
  if (told.links) for (const [at, to] of Object.entries(told.links)) fs.symlinkSync(path.resolve(to), path.resolve(at), 'junction')
}
`

const BUILD = `import fs from 'node:fs'
import { glue } from 'glue'
fs.mkdirSync('dist/parts', { recursive: true })
fs.writeFileSync('dist/bundle.mjs', glue([fs.readFileSync('src/left.mjs', 'utf8'), fs.readFileSync('src/right.mjs', 'utf8')]))
fs.writeFileSync('dist/parts/names.txt', 'left right\\n')
`

/** Reads the built bundle alone: over ten is a fail, and takes both edits. */
export const CHECK = `import path from 'node:path'
import { pathToFileURL } from 'node:url'
const { left, right } = await import(pathToFileURL(path.resolve('dist/bundle.mjs')).href)
const sum = left + right
process.stdout.write(JSON.stringify({ verdict: sum > 10 ? 'fail' : 'pass', summary: 'the bundle says ' + sum }) + '\\n')
process.exitCode = sum > 10 ? 1 : 0
`

export const FILES: Record<string, string> = {
  'package.json': '{ "name": "fixture", "type": "module" }\n',
  'install.json': '{ "how": "copy" }\n',
  'tools/install.mjs': INSTALLER,
  'tools/build.mjs': BUILD,
  'vendor/glue/package.json': '{ "name": "glue", "type": "module", "exports": "./index.js" }\n',
  'vendor/glue/index.js': "export const glue = (parts) => parts.join('')\n",
  'vendor/glue/data/one.txt': 'one\n',
  'src/left.mjs': 'export const left = 1\n',
  'src/right.mjs': 'export const right = 1\n',
}

export const MANIFESTS = ['package.json', 'install.json', 'tools/install.mjs', 'vendor/glue/package.json', 'vendor/glue/index.js', 'vendor/glue/data/one.txt']

export const INSTALL = { install: ['node', 'tools/install.mjs'], manifests: MANIFESTS, packages: ['node_modules'] }
export const BUILT = { ...INSTALL, build: ['node', 'tools/build.mjs'], artifacts: ['dist'] }

export type Project = { root: string; data: string; id: (name: string) => number }

/** The project pinned, then edited and captured. A is `src/left.mjs` and B `src/right.mjs` unless the edits say otherwise. */
export function project(files: Record<string, string> = {}, edits: Record<string, string> = { 'src/left.mjs': 'export const left = 6\n', 'src/right.mjs': 'export const right = 6\n' }): Project {
  const w = world({ ...FILES, ...files })
  pin(w)
  for (const [name, body] of Object.entries(edits)) write(w.root, name, body)
  const found = now(w).units
  return {
    ...w,
    id: (name) => {
      const unit = found.find((u) => u.path === name)
      if (!unit) throw new Error(`no unit in ${name}`)
      return unit.id
    },
  }
}

// A machine with nothing above any folder: a layer made below a `node_modules` or a `package.json` is
// its run's alone, and what a test expects to be found again must not hang on what this machine has.
const CLEAN = { temp: os.tmpdir(), above: () => [] }

export const compared = (p: Project, over: Record<string, unknown> = BUILT, ask: Partial<RunAsk> = {}, check: string = CHECK): Promise<RunRecord> =>
  run({ root: p.root, data: p.data, places: CLEAN, ...ask, a: ask.a ?? [p.id('src/left.mjs')], b: ask.b ?? [p.id('src/right.mjs')], recipe: ask.recipe ?? recipe(check, over) })

export const outcomes = (r: RunRecord): string[] => r.cells.map((c) => c.outcome)

export function linesOf(p: { data: string }): Line[] {
  const text = fs.readFileSync(path.join(storeDir(p.data), 'executions.jsonl'), 'utf8')
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Line)
}

export const installsOf = (p: { data: string }): Install[] => linesOf(p).filter((l): l is Install => l.kind === 'install')

/** The layers there are, by their keys. */
export function layersIn(p: { data: string }): string[] {
  const dir = path.join(storeDir(p.data), 'layers')
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []
}

export const layerDir = (p: { data: string }, key: string): string => path.join(storeDir(p.data), 'layers', key)
