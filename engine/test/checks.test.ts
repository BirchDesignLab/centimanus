// What preflight checks of a launch beyond the run folder: the seat map's fallback, every input
// the kit reads (a wave's task script and its requirements, a review-only task's report, a branch
// review's files and its artifact), the expected HEAD for each workflow, and what the run's
// commits added.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { addedFiles, preflight } from '../src/preflight.ts'
import type { Launch } from '../src/preflight.ts'
import type { Guard } from '../src/preflight.ts'
import { fixture, guard, kitArgs, limits, repo, sh, tmp } from './helpers.ts'
import type { Repo } from './helpers.ts'

const NOW = Date.parse('2026-11-24T12:00:00Z')
function check(r: Repo, over: Partial<Launch> = {}, g: Partial<Guard> = {}) {
  return preflight({ script: fixture('labels.js'), args: r.args, seatMap: {}, cap: 5, cwd: r.dir, runDir: r.runDir, seatNames: ['claude', 'codex'], ...over }, guard(r.data, { now: () => NOW, ...g }))
}
const said = (c: { reasons: string[] }): string => c.reasons.join('\n')

// A kit installed in a folder of its own, each script stamped with `profile` and the kit's folder.
// `without`: scripts left out of the folder.
function installKit(profile: unknown, without: string[] = []): string {
  const dir = path.join(tmp('engine-kit-'), 'sdd-kit')
  fs.mkdirSync(dir)
  const fwd = dir.replace(/\\/g, '/')
  for (const name of ['sdd-task', 'sdd-wave', 'branch-review'].filter((n) => !without.includes(n))) {
    fs.writeFileSync(path.join(dir, `${name}.js`), `export const meta = {\n  name: '${name}',\n}\nconst STAMPED_PROFILE = ${JSON.stringify(profile)} // sdd-kit:profile\nconst KIT = ${JSON.stringify({ version: '0.2.1', profile: 'test', dir: fwd })} // sdd-kit:kit\n`)
  }
  return dir
}
const commit = (r: Repo, file: string, text = 'x'): string => {
  fs.mkdirSync(path.dirname(path.join(r.dir, file)), { recursive: true })
  fs.writeFileSync(path.join(r.dir, file), text)
  sh(r.dir, 'add', '.')
  sh(r.dir, 'commit', '-q', '-m', file)
  return sh(r.dir, 'rev-parse', 'HEAD')
}

// ---------- the fallback ----------
test("refused: a seat map naming Codex as Codex's own fallback, with room or without", async () => {
  const r = repo()
  const codex = { seat: 'codex', model: 'gpt-x', effort: 'high' }
  const seatMap = { rules: { review: codex }, codex: { fallback: codex } }
  for (const room of [limits(NOW, 95, 50), limits(NOW, 10, 10)]) {
    const c = await check(r, { seatMap }, { codexLimits: () => room })
    assert.match(said(c), /names Codex as Codex's own fallback/)
    assert.equal(c.fallback, false, 'nothing was swapped to it')
  }
})

// ---------- a wave's task script ----------
test("a wave's own task script is an input: the one in its kit when no sddTaskPath is given, and an sddTaskPath must be absolute", async () => {
  const r = repo()
  const args = kitArgs(r.dir, path.join(r.runDir, 'kit'), 'w1')
  // A kit whose folder has no sdd-task.js: the wave would find no task script.
  const kit = installKit({ name: 'test' }, ['sdd-task'])
  assert.match(said(await check(r, { script: path.join(kit, 'sdd-wave.js'), args })), /an input does not exist: .*sdd-task\.js/)
  // Given relative, the kit refuses it before anything runs; so does preflight.
  assert.match(said(await check(r, { script: path.join(kit, 'sdd-wave.js'), args: { ...args, sddTaskPath: 'sdd-task.js' } })), /sddTaskPath is relative/)
  // A folder where the script should be is not a script.
  fs.mkdirSync(path.join(kit, 'sdd-task.js'))
  assert.match(said(await check(r, { script: path.join(kit, 'sdd-wave.js'), args })), /an input is not a file: .*sdd-task\.js/)
})

test("a wave's tasks read the requirements their task script's profile names, not the wave's", async () => {
  const r = repo()
  const args = kitArgs(r.dir, path.join(r.runDir, 'kit'), 'w1')
  const kit = installKit({ name: 'test' })
  // The task script the wave runs is stamped with a requirements doc of its own.
  fs.writeFileSync(path.join(kit, 'sdd-task.js'), `export const meta = {\n  name: 'sdd-task',\n}\nconst STAMPED_PROFILE = {"requirements":{"doc":"docs/task-req.md"}} // sdd-kit:profile\n`)
  assert.match(said(await check(r, { script: path.join(kit, 'sdd-wave.js'), args })), /an input does not exist: .*docs[\\/]task-req\.md/)
})

// ---------- the report a review-only task hands its reviewers ----------
test('a task already built hands its reviewers its report: the report is an input, in a task and in each wave entry', async () => {
  const r = repo()
  const head = commit(r, 'built.txt')
  const c = await check(r, { args: { ...r.args, implemented: { head } } })
  assert.match(said(c), /an input does not exist: .*task-1-report\.md/)
  // A wave entry built by hand: its report, given or the wave's default, must be there too.
  const wave = kitArgs(r.dir, path.join(r.runDir, 'kit'), 'w1')
  const tasks = (wave.tasks as Array<Record<string, unknown>>).map((t, i) => (i === 0 ? { ...t, implemented: { head }, reportPath: undefined } : t))
  const w = await check(r, { args: { ...wave, base: head, tasks } })
  assert.match(said(w), /an input does not exist: .*task-1-report\.md/)
})

// ---------- a branch review's files and artifact ----------
test("a branch review's focus and slice files must be there and be files, and its artifact must land in the worked repo", async () => {
  const r = repo()
  const head = commit(r, 'src/a.ts')
  const review = { base: r.head, head, repoDir: r.args.repoDir, branch: 'main', workDir: r.args.workDir, scratchRoot: r.args.scratchRoot, runLabel: 'br', planPath: r.args.briefPath }
  assert.deepEqual((await check(r, { args: { ...review, focusFiles: ['src/a.ts'] } })).reasons, [])
  assert.match(said(await check(r, { args: { ...review, focusFiles: ['src/a.ts', 'src/gone.ts'] } })), /an input does not exist: .*src[\\/]gone\.ts/)
  assert.match(said(await check(r, { args: { ...review, focusFiles: ['src'] } })), /an input is not a file: .*src/)
  assert.match(said(await check(r, { args: { ...review, slices: [{ tier: 'gate', files: ['src/a.ts', 'src/none.ts'] }] } })), /an input does not exist: .*src[\\/]none\.ts/)
  // Its artifact: the args' own, or the profile's folder, inside the worked repo.
  assert.match(said(await check(r, { args: { ...review, artifactPath: '../outside.md' } })), /an output the run writes in the worked repo lands outside it/)
  const kit = installKit({ name: 'test', review: { artifactDir: '../reviews' } })
  assert.match(said(await check(r, { script: path.join(kit, 'branch-review.js'), args: review })), /lands outside it: .*reviews[\\/]main\.md/)
  const inRepo = installKit({ name: 'test', review: { artifactDir: 'docs/reviews' } })
  assert.deepEqual((await check(r, { script: path.join(inRepo, 'branch-review.js'), args: review })).reasons, [])
})

test('a folder where a file is expected is refused: a brief that is a folder is not a brief', async () => {
  const r = repo()
  const brief = String(r.args.briefPath)
  fs.rmSync(brief)
  fs.mkdirSync(brief)
  assert.match(said(await check(r)), /an input is not a file: .*task-1-brief/)
})

// ---------- a requirements doc the profile removed ----------
test('a requirements doc the args\' profile removes (null) is not checked, as the kit merges it', async () => {
  const r = repo()
  const kit = installKit({ name: 'test', requirements: { doc: 'docs/stamped.md' } })
  const script = path.join(kit, 'sdd-task.js')
  assert.match(said(await check(r, { script })), /an input does not exist: .*docs[\\/]stamped\.md/)
  assert.deepEqual((await check(r, { script, args: { ...r.args, profile: { requirements: { doc: null } } } })).reasons, [])
  assert.deepEqual((await check(r, { script, args: { ...r.args, profile: { requirements: null } } })).reasons, [])
})

// ---------- the HEAD a wave starts at ----------
test("a wave whose first task was built by hand is checked at that task's head, as the wave hands it on", async () => {
  const r = repo()
  const wave = kitArgs(r.dir, path.join(r.runDir, 'kit'), 'w1')
  const head = commit(r, 'built.txt')
  const tasks = (wave.tasks as Array<Record<string, unknown>>).map((t, i) => (i === 0 ? { ...t, implemented: { head } } : t))
  fs.writeFileSync(String(tasks[0]?.reportPath), 'the report')
  // The wave's base is the commit before; the checkout is at the built head.
  assert.deepEqual((await check(r, { args: { ...wave, tasks } })).reasons, [])
  // Without it, the wave starts at its base, and a checkout past it is refused.
  assert.match(said(await check(r, { args: wave })), /the args expect HEAD/)
})

// ---------- what the run's commits added ----------
test('a file first made while resolving a merge is listed, and paths are read as they are, leading spaces included', () => {
  const r = repo()
  sh(r.dir, 'checkout', '-q', '-b', 'side')
  commit(r, 'c.txt', 'side')
  sh(r.dir, 'checkout', '-q', 'main')
  commit(r, ' lead.txt', 'a name that starts with a space')
  commit(r, 'c.txt', 'main')
  try {
    sh(r.dir, 'merge', '-q', 'side')
  } catch {
    // The conflict on c.txt: resolved by hand, with a file neither side had.
  }
  fs.writeFileSync(path.join(r.dir, 'c.txt'), 'both')
  fs.writeFileSync(path.join(r.dir, 'made-in-merge.txt'), 'new')
  sh(r.dir, 'add', '.')
  sh(r.dir, 'commit', '-q', '-m', 'merge side')
  const got = addedFiles(r.dir, r.head, [])
  assert.deepEqual(got?.files.map((f) => f.path).sort(), [' lead.txt', 'c.txt', 'made-in-merge.txt'])
})
