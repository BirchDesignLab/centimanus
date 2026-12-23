// What ran, written down, held to values the test works out by itself: the lines, the artifacts kept by
// their digest, and what is said of a run that was killed.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { npmOf } from '../src/command.ts'
import { show } from '../src/compare.ts'
import { openStore } from '../src/git.ts'
import { main } from '../src/main.ts'
import { interrupted, openLog } from '../src/record.ts'
import type { Attempt, AttemptStart } from '../src/record.ts'
import { git, PASS, picture, recipe, says, storeDir, tmp } from './helpers.ts'
import { BUILT, CHECK, compared, INSTALL, installsOf, layerDir, linesOf, MANIFESTS, outcomes, project } from './packages.ts'
import type { Project } from './packages.ts'

const sha = (bytes: Buffer | string): string => crypto.createHash('sha256').update(bytes).digest('hex')

// The digest of a folder by the README's words, written apart from the code under test.
function folderSha(root: string): { sha256: string; files: number; bytes: number } {
  const rows: string[][] = []
  let bytes = 0
  const names = fs.readdirSync(root, { recursive: true }).map((n) => String(n).split(path.sep).join('/'))
  for (const name of names) {
    const at = path.join(root, name)
    if (fs.statSync(at).isDirectory()) {
      if (!names.some((n) => n.startsWith(`${name}/`))) rows.push([name, 'dir'])
      continue
    }
    const body = fs.readFileSync(at)
    bytes += body.length
    rows.push([name, 'file', sha(body)])
  }
  rows.sort((a, b) => Buffer.compare(Buffer.from(a[0] as string), Buffer.from(b[0] as string)))
  return { sha256: sha(JSON.stringify(rows)), files: rows.filter((r) => r[1] === 'file').length, bytes }
}

const attemptsOf = (p: Project): Attempt[] => linesOf(p).filter((l): l is Attempt => l.kind === 'attempt')
const isTime = (text: string): boolean => new Date(text).toISOString() === text

test('9: each field of each line is what the test works out by itself', async () => {
  // A file name that sorts one way as bytes and another as text.
  const p = project({ 'vendor/glue/\u{ffee}.txt': '1\n', 'vendor/glue/\u{1f600}.txt': '2\n' })
  const manifests = [...MANIFESTS, 'vendor/glue/\u{ffee}.txt', 'vendor/glue/\u{1f600}.txt', 'none.json']
  const file = recipe(CHECK, { ...BUILT, manifests, pinned: ['tools/build.mjs', 'gone.mjs'] })
  const r = await compared(p, BUILT, { recipe: file })
  const store = storeDir(p.data)

  const lines = linesOf(p)
  assert.deepEqual(
    lines.map((l) => [l.kind, l.id]),
    [
      ['install-start', `${r.id}/install-1`],
      ['install', `${r.id}/install-1`],
      ...['neither', 'a', 'b', 'both'].flatMap((cell) => [['attempt-start', `${r.id}/${cell}-1`], ['attempt', `${r.id}/${cell}-1`]]),
    ],
  )

  const [installStart, install] = [lines[0], installsOf(p)[0]]
  const keyInputs = [
    'centimanus-layer',
    2,
    ['node', 'tools/install.mjs'],
    ['node', process.version],
    manifests.map((name) => [name, name === 'none.json' ? null : git(p.root, 'hash-object', name).trim()]),
    ['node_modules'],
    [],
    process.version,
    process.platform,
    process.arch,
    null,
    null,
  ]
  const key = sha(JSON.stringify(keyInputs))
  const tree = path.join(layerDir(p, key), 'tree')
  const packages = [{ path: 'node_modules', ...folderSha(path.join(tree, 'node_modules')) }]
  assert.deepEqual(installStart, { kind: 'install-start', id: `${r.id}/install-1`, run: r.id, layer: key, at: install?.start })
  assert.deepEqual(install, {
    kind: 'install',
    id: `${r.id}/install-1`,
    run: r.id,
    layer: key,
    start: install?.start,
    end: install?.end,
    ms: install?.ms,
    argv: [process.execPath, 'tools/install.mjs'],
    exit: 0,
    timedOut: false,
    keyInputs,
    packages,
    out: `runs/${r.id}/install-1.out`,
    err: `runs/${r.id}/install-1.err`,
  })
  assert.ok(isTime(install.start) && isTime(install.end) && Number.isInteger(install.ms) && install.start <= install.end)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(layerDir(p, key), 'layer.json'), 'utf8')), { format: 2, key, install: `${r.id}/install-1`, packages })

  const bytes = fs.readFileSync(file)
  assert.deepEqual(fs.readFileSync(path.join(store, 'recipes', `${sha(bytes)}.json`)), bytes)
  const check = (JSON.parse(bytes.toString()) as { check: string[] }).check
  for (const [i, cell] of r.cells.entries()) {
    const name = ['neither', 'a', 'b', 'both'][i]
    const line = attemptsOf(p)[i] as Attempt
    const start = lines.find((l): l is AttemptStart => l.kind === 'attempt-start' && l.id === line.id)
    assert.deepEqual(start, { kind: 'attempt-start', id: `${r.id}/${name}-1`, run: r.id, cell: name, attempt: 1, tree: cell.tree, at: line.start })
    const kept = line.artifacts[0]?.kept ?? ''
    const dist = folderSha(path.join(store, kept))
    assert.deepEqual(line, {
      kind: 'attempt',
      id: `${r.id}/${name}-1`,
      run: r.id,
      cell: name,
      attempt: 1,
      start: line.start,
      end: line.end,
      tree: cell.tree,
      recipe: { sha256: sha(bytes), kept: `recipes/${sha(bytes)}.json` },
      pinned: [{ path: 'gone.mjs', sha256: null }, { path: 'tools/build.mjs', sha256: sha(fs.readFileSync(path.join(p.root, 'tools/build.mjs'))) }],
      pinnedSeen: { beforeCheck: 'same', afterCheck: 'same', first: null },
      toolchain: { node: process.version, platform: process.platform, arch: process.arch, npm: null },
      layer: { key, install: `${r.id}/install-1`, packages: packages.map(({ path, sha256 }) => ({ path, sha256 })), copyMs: line.layer?.copyMs, after: { new: 0, changed: 0, gone: 0, first: null } },
      build: { argv: [process.execPath, 'tools/build.mjs'], exit: 0, ms: line.build?.ms, timedOut: false },
      artifacts: [{ path: 'dist', kind: 'folder', ...dist, kept: `artifacts/folder/${dist.sha256}/content`, afterCheck: 'same' }],
      check: { argv: [process.execPath, check[1]], exit: name === 'both' ? 1 : 0, ms: line.check?.ms, timedOut: false, verdict: name === 'both' ? 'fail' : 'pass' },
      outcome: cell.outcome,
      trace: `runs/${r.id}/${cell.name}.trace.json`,
    })
    assert.ok(isTime(line.start) && isTime(line.end) && line.start <= line.end)
    for (const ms of [line.layer?.copyMs, line.build?.ms, line.check?.ms]) assert.ok(Number.isInteger(ms))
    assert.ok(fs.existsSync(path.join(store, line.trace ?? '')))
    assert.deepEqual(cell.attempts, [line])
  }
  // The outer names are as they were.
  const run = JSON.parse(fs.readFileSync(path.join(r.dir, 'run.json'), 'utf8')) as typeof r
  assert.deepEqual(run.cells.map((c) => c.name), ['neither', 'A', 'B', 'both'])
  assert.deepEqual(run.cells.flatMap((c) => c.attempts), attemptsOf(p))
})

test('9: what did not run is null: no install, a cell that does not install, one that does not build', async () => {
  const p = project()
  await compared(p, { check: ['node', '-e', PASS] })
  await compared(p, { build: ['node', '-e', 'process.exit(4)'], artifacts: ['dist'] })
  await compared(p, { ...BUILT, packages: ['modules'] })
  const of = (n: number): unknown[] => {
    const { layer, build, artifacts, check, outcome, trace, toolchain, pinnedSeen } = attemptsOf(p)[n * 4] as Attempt
    return [layer, build && build.exit, artifacts, check && [check.exit, check.verdict], outcome, trace === null, toolchain.npm, pinnedSeen]
  }
  const failed = installsOf(p)[0]
  assert.deepEqual([of(0), of(1), of(2)], [
    [null, null, [], [0, 'pass'], 'pass', false, null, { beforeCheck: 'same', afterCheck: 'same', first: null }],
    [null, 4, [], null, 'does not build', true, null, null],
    [{ key: failed?.layer, install: failed?.id, packages: null, copyMs: null, after: null }, null, [], null, 'does not install', true, null, null],
  ])
  assert.equal(installsOf(p)[0]?.packages, null)
})

test('9: the npm of a recipe that names it is on record, by its version', async () => {
  const p = project()
  const { version } = npmOf()
  // It is named and never started: the build before it ends the cell.
  const r = await compared(p, { build: ['node', '-e', 'process.exit(1)'], check: ['npm', 'test'] })
  assert.deepEqual(outcomes(r), Array(4).fill('does not build'))
  assert.equal(attemptsOf(p)[0]?.toolchain.npm, version)
})

test('no value of an environment variable is in any file, only its name', async () => {
  const p = project()
  const value = 'zq-only-the-developer-knows-this'
  await compared(p, { ...BUILT, env: ['MY_SETTING'] }, { env: { ...process.env, MY_SETTING: value } })
  for (const d of fs.readdirSync(storeDir(p.data), { recursive: true, withFileTypes: true })) {
    if (d.isFile()) assert.ok(!fs.readFileSync(path.join(d.parentPath, d.name)).includes(value), d.name)
  }
  assert.deepEqual(installsOf(p)[0]?.keyInputs[6], ['MY_SETTING'])
})

test('10: a second run adds lines, and those of the first are byte for byte as they were', async () => {
  const p = project()
  await compared(p)
  const file = path.join(storeDir(p.data), 'executions.jsonl')
  const first = fs.readFileSync(file)
  const r = await compared(p)
  const both = fs.readFileSync(file)
  assert.ok(both.length > first.length && both.subarray(0, first.length).equals(first))
  assert.ok(both.subarray(first.length).toString().split('\n').filter(Boolean).every((l) => (JSON.parse(l) as { run: string }).run === r.id))
  // It used the layer of the first, and names the install that made it.
  assert.equal(installsOf(p).length, 1)
  assert.deepEqual(r.cells.map((c) => c.attempts[0]?.layer?.install), Array(4).fill(installsOf(p)[0]?.id))
})

test('10: a run killed between a start and its end leaves the start alone, and show calls it interrupted', async () => {
  const p = project()
  const pid = path.join(tmp('compare-seen'), 'pid')
  const file = recipe("import fs from 'node:fs'\nfs.writeFileSync(process.env.SEEN, String(process.pid))\nsetTimeout(() => {}, 60000)\n", { ...INSTALL, env: ['SEEN'], timeoutMs: 60_000 })
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.resolve(import.meta.dirname, '..', 'src', 'main.ts'), 'run', '--root', p.root, '--a', '1', '--b', '2', '--recipe', file], {
    env: { ...process.env, CENTIMANUS_DATA: p.data, SEEN: pid },
    stdio: 'ignore',
    windowsHide: true,
  })
  const ended = new Promise((resolve) => child.on('exit', resolve))
  while (!(fs.existsSync(pid) && fs.readFileSync(pid, 'utf8')) && child.exitCode === null) await new Promise((resolve) => setTimeout(resolve, 50))
  child.kill('SIGKILL')
  await ended
  try {
    process.kill(Number(fs.readFileSync(pid, 'utf8')))
  } catch {
    // Windows ended the check with the run that started it
  }

  const last = linesOf(p).at(-1) as AttemptStart
  assert.deepEqual([last.kind, last.cell], ['attempt-start', 'neither'])
  // No run has come to its end yet.
  assert.throws(() => show(p), new RegExp(`no run of this worktree came to its end\\. interrupted: ${last.id}, started ${last.at}, has no end`))

  await compared(p, INSTALL, {}, PASS)
  assert.deepEqual(show(p).interrupted, [{ id: last.id, at: last.at }])
  let out = ''
  await main(['show', '--root', p.root], { cwd: p.root, env: { CENTIMANUS_DATA: p.data }, out: (t) => void (out += t), err: () => {} })
  assert.ok(out.includes(`\ninterrupted: ${last.id}, started ${last.at}, has no end\n`), out)
})

test('10: half a line a killed run left stays as it is, and the next line is one of its own', () => {
  const store = openStore(path.join(tmp('compare-store'), 'store'))
  const start = (id: string) => ({ kind: 'install-start', id, run: 'r', layer: 'k', at: '2026-01-01T00:00:00.000Z' }) as const
  openLog(store)(start('r/install-1'))
  const file = path.join(store.dir, 'executions.jsonl')
  fs.appendFileSync(file, '{"kind":"inst')
  const before = fs.readFileSync(file)
  const log = openLog(store)
  log(start('r/install-2'))
  log(start('r/install-3'))
  const after = fs.readFileSync(file)
  assert.ok(after.subarray(0, before.length).equals(before))
  assert.equal(after.toString().split('\n').length, 5)
  assert.deepEqual(interrupted(store).map((i) => i.id), ['r/install-1', 'r/install-2', 'r/install-3'])
})

test('11: an artifact is kept by its digest and is what the build made, and one a check changes or removes is said to be', async () => {
  const p = project()
  const r = await compared(p)
  const [neither, a] = attemptsOf(p)
  const kept = path.join(storeDir(p.data), neither?.artifacts[0]?.kept ?? '')
  assert.deepEqual(fs.readdirSync(kept, { recursive: true }).sort(), ['bundle.mjs', 'parts', path.join('parts', 'names.txt')])
  assert.equal(fs.readFileSync(path.join(kept, 'bundle.mjs'), 'utf8'), 'export const left = 1\nexport const right = 1\n')
  assert.notEqual(neither?.artifacts[0]?.kept, a?.artifacts[0]?.kept)
  assert.deepEqual(r.cells.map((c) => c.note), [null, null, null, null])

  const before = picture(path.join(storeDir(p.data), 'artifacts'))
  for (const [code, after, said] of [["fs.appendFileSync('dist/bundle.mjs', '//')", 'changed', 'the check changed dist, which the build had made'], ["fs.rmSync('dist', { recursive: true })", 'gone', 'the check removed dist, which the build had made']] as const) {
    const again = await compared(p, BUILT, {}, `import fs from 'node:fs'\n${CHECK}${code}\n`)
    assert.deepEqual(again.cells.map((c) => [c.outcome, c.note, c.attempts[0]?.artifacts[0]?.afterCheck]), ['pass', 'pass', 'pass', 'fail'].map((o) => [o, said, after]))
  }
  assert.deepEqual(picture(path.join(storeDir(p.data), 'artifacts')), before, 'each is written once, and nothing is left beside them')
})

test('11: a declared artifact the build did not make, or one that holds a link, is "no artifact", and the check does not run', async () => {
  const p = project()
  const ran = path.join(tmp('compare-seen'), 'ran')
  const check = `import fs from 'node:fs'\nfs.writeFileSync(${JSON.stringify(ran)}, '')\n${PASS}`
  const r = await compared(p, { ...BUILT, artifacts: ['dist', 'none/at/all'] }, {}, check)
  assert.deepEqual(r.cells.map((c) => [c.outcome, c.note]), Array(4).fill(['no artifact', 'none/at/all is not there after the build']))
  const line = attemptsOf(p)[0]
  assert.deepEqual(line?.artifacts.map((a) => [a.path, a.kind, a.sha256 === null, a.kept === null, a.afterCheck]), [['dist', 'folder', false, false, null], ['none/at/all', 'missing', true, true, null]])
  assert.deepEqual([line?.check, line?.build?.exit], [null, 0])

  const linked = await compared(p, { ...BUILT, build: ['node', '-e', "fs.mkdirSync('dist'); fs.symlinkSync(path.resolve('src'), 'dist/src', 'junction')"] }, {}, check)
  assert.deepEqual(outcomes(linked), Array(4).fill('no artifact'))
  assert.match(linked.cells[0]?.note ?? '', /unsupported link dist\/src/)
  assert.equal(fs.existsSync(ran), false)
})

test('11: an artifact that holds a link, or is one, is said to be what it is, with what was refused', async () => {
  const p = project()
  const ran = path.join(tmp('compare-seen'), 'ran')
  const check = `import fs from 'node:fs'\nfs.writeFileSync(${JSON.stringify(ran)}, '')\n${PASS}`
  const made = (code: string): string[] => ['node', '-e', `const fs = require('node:fs'); const link = (to, at) => fs.symlinkSync(require('node:path').resolve(to), at, 'junction'); ${code}`]
  const nothing = { sha256: null, kept: null, afterCheck: null }
  const linesFor = async (build: string[], artifacts: string[]): Promise<Attempt> => {
    const r = await compared(p, { build, artifacts }, {}, check)
    assert.deepEqual(outcomes(r), Array(4).fill('no artifact'))
    // The first cell of the four this run wrote down.
    const line = attemptsOf(p).at(-4) as Attempt
    assert.deepEqual(r.cells[0]?.attempts, [line])
    return line
  }

  // Two links, and the first by its bytes is named. The files beside them are counted.
  const held = await linesFor(made("fs.mkdirSync('dist/sub', { recursive: true }); fs.writeFileSync('dist/a', 'abc'); fs.writeFileSync('dist/sub/b', 'de'); link('src', 'dist/sub/z'); link('src', 'dist/src'); fs.writeFileSync('fine.txt', 'x')"), ['dist', 'fine.txt'])
  assert.deepEqual(held.artifacts[0], { path: 'dist', kind: 'folder', ...nothing, files: 2, bytes: 5, refused: 'unsupported link dist/src' })
  assert.deepEqual([held.artifacts[1]?.kind, Object.keys(held.artifacts[1] ?? {}).includes('refused'), held.check], ['file', false, null])
  assert.deepEqual(fs.readdirSync(path.join(storeDir(p.data), 'artifacts')), ['file'], 'nothing of the folder is kept')

  // The path itself is a link, to a folder of the same cell: its files are not told as the artifact's.
  const is = await linesFor(made("fs.mkdirSync('real'); fs.writeFileSync('real/x', 'x'); link('real', 'dist')"), ['dist', 'dist/x'])
  assert.deepEqual(is.artifacts, ['dist', 'dist/x'].map((name) => ({ path: name, kind: 'link', ...nothing, files: 0, bytes: 0, refused: 'unsupported link dist' })))
  assert.match((await compared(p, { build: made("fs.mkdirSync('real'); link('real', 'dist')"), artifacts: ['dist'] }, {}, check)).cells[0]?.note ?? '', /^unsupported link dist: a link is not followed$/)
  assert.equal(fs.existsSync(ran), false)
})

test('11: a file that holds exactly [] and an empty folder have one digest, and each is kept at a place of its own', async () => {
  const p = project()
  await compared(p, { build: ['node', '-e', "fs.mkdirSync('empty'); fs.writeFileSync('list.json', '[]')"], artifacts: ['empty', 'list.json'] }, {}, PASS)
  const digest = sha('[]')
  assert.deepEqual(attemptsOf(p)[0]?.artifacts.map((a) => [a.kind, a.sha256, a.kept]), [['folder', digest, `artifacts/folder/${digest}/content`], ['file', digest, `artifacts/file/${digest}/content`]])
  const at = (kind: string): fs.Stats => fs.statSync(path.join(storeDir(p.data), 'artifacts', kind, digest, 'content'))
  assert.deepEqual([at('folder').isDirectory(), at('file').isFile()], [true, true])
})

test('11: a kept place whose bytes were changed since is refused with its path, and not written over', async () => {
  const p = project()
  const file = recipe(CHECK, BUILT)
  await compared(p, BUILT, { recipe: file })
  const line = attemptsOf(p)[0]
  const place = path.join(storeDir(p.data), line?.artifacts[0]?.kept ?? '')
  fs.writeFileSync(path.join(place, 'bundle.mjs'), 'changed\n')
  await assert.rejects(compared(p, BUILT, { recipe: file }), (e: Error) => e.message.includes(place) && /not what its name says/.test(e.message))
  assert.equal(fs.readFileSync(path.join(place, 'bundle.mjs'), 'utf8'), 'changed\n')
  assert.deepEqual(show(p).interrupted.length, 1)

  // The recipes are held to their names too.
  const kept = path.join(storeDir(p.data), line?.recipe.kept ?? '')
  fs.writeFileSync(kept, '{}')
  await assert.rejects(compared(p, BUILT, { recipe: file }), (e: Error) => e.message.includes(kept) && /not what its name says/.test(e.message))
  assert.equal(fs.readFileSync(kept, 'utf8'), '{}')
})

test('12: two attempts whose artifacts differ are "differs between runs" though both pass, and the build is said not to be reproducible', async () => {
  const p = project({ 'tools/stamped.mjs': "import fs from 'node:fs'\nawait import('./build.mjs')\nfs.writeFileSync('dist/stamp.txt', String(process.hrtime.bigint()))\n" })
  const stamped = { ...BUILT, build: ['node', 'tools/stamped.mjs'], artifacts: ['dist/bundle.mjs', 'dist'] }
  const r = await compared(p, stamped, { twice: true }, says('pass', "{ summary: 'fine' }"))
  assert.deepEqual(outcomes(r), Array(4).fill('differs between runs'))
  const [first, second] = r.cells[0]?.attempts.map((a) => a.artifacts[1]?.sha256?.slice(0, 12)) ?? []
  assert.equal(r.cells[0]?.note, `pass both times; the build is not reproducible: dist came to ${first}, then ${second}`)
  assert.deepEqual(r.cells[0]?.attempts.map((a) => [a.attempt, a.id, a.outcome]), [[1, `${r.id}/neither-1`, 'pass'], [2, `${r.id}/neither-2`, 'pass']])
  // Once, or with a build that is the same each time, nothing is said.
  assert.deepEqual(outcomes(await compared(p, stamped, {}, PASS)), Array(4).fill('pass'))
  assert.deepEqual(outcomes(await compared(p, BUILT, { twice: true })), ['pass', 'pass', 'pass', 'fail'])
})

test('the table has the layer of each cell and the digest of each artifact, shortened, under its row', async () => {
  const p = project()
  let out = ''
  const io = { cwd: p.root, env: { ...process.env, CENTIMANUS_DATA: p.data }, out: (t: string) => void (out += t), err: (t: string) => void (out += t) }
  assert.equal(await main(['run', '--root', p.root, '--a', '1', '--b', '2', '--recipe', recipe(CHECK, BUILT)], io), 0, out)
  for (const [i, name] of ['neither', 'A', 'B', 'both'].entries()) {
    const line = attemptsOf(p)[i]
    const rows = out.split('\n')
    const at = rows.findIndex((l) => new RegExp(`^${name} +${line?.tree.slice(0, 12)} `).test(l))
    assert.equal(rows[at + 1], `         layer ${line?.layer?.key.slice(0, 12)}, dist ${line?.artifacts[0]?.sha256?.slice(0, 12)}`)
  }
})
