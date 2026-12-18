// The free preview of a launch (`npm run engine -- seats`): which script is one of the kit's, and
// every seat the kit will dispatch with what it would cost, for both maps a run may settle on. It
// runs nothing of the script.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { kitDispatch, kitName } from '../src/kit.ts'
import { CODEX_MODEL } from '../src/seats/tiers.ts'
import { tmp } from './helpers.ts'

const MAIN = path.join(import.meta.dirname, '..', 'src', 'main.ts')

function seats(script: string, args: unknown, ...more: string[]): { out: string; err: string; status: number | null } {
  const file = path.join(tmp('engine-args-'), 'args.json')
  fs.writeFileSync(file, JSON.stringify(args))
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN, 'seats', script, '--cap', '7', '--args', file, ...more], { encoding: 'utf8', windowsHide: true, timeout: 30_000 })
  if (r.error) throw r.error
  return { out: r.stdout, err: r.stderr, status: r.status }
}

// A kit installed in a folder of its own: its manifest, and each script stamped with a profile and
// the kit's folder. The scripts' bodies are not needed: nothing runs them.
function installKit(profile: unknown, body = '', version = '0.2.1'): string {
  const dir = path.join(tmp('engine-kit-'), 'sdd-kit')
  fs.mkdirSync(dir)
  const fwd = dir.replace(/\\/g, '/')
  const scriptPaths: Record<string, string> = {}
  for (const name of ['sdd-task', 'sdd-wave', 'branch-review']) {
    scriptPaths[name] = `${fwd}/${name}.js`
    fs.writeFileSync(path.join(dir, `${name}.js`), `export const meta = {\n  name: '${name}',\n}\n${body}\nconst STAMPED_PROFILE = ${JSON.stringify(profile)} // sdd-kit:profile\nconst KIT = ${JSON.stringify({ version, profile: 'test', dir: fwd })} // sdd-kit:kit\n`)
  }
  fs.writeFileSync(path.join(dir, 'sdd-kit.json'), JSON.stringify({ version, profile: 'test', scriptPaths }))
  return dir
}

// ---------- which script is the kit's ----------
test("a script is the kit's by where it is installed, never by its meta, and the preview imports nothing", () => {
  // A script that is not the kit's, whose meta says branch-review and has a side effect when evaluated.
  const dir = tmp('engine-notkit-')
  const script = path.join(dir, 'branch-review.js')
  fs.writeFileSync(script, "export const meta = {\n  name: (process.stdout.write('META RAN\\n'), 'branch-review'),\n}\n")
  const r = seats(script, {})
  assert.equal(r.status, 0, r.err)
  assert.doesNotMatch(r.out, /META RAN/, 'the preview ran nothing of the script')
  assert.match(r.out, /no seat map: every seat is Claude/, "a script named branch-review outside the kit gets no default")
  assert.equal(kitName(script), null)
  // Installed: by the manifest, and only for the file it names.
  const kit = installKit({ budget: 'lean' })
  assert.equal(kitName(path.join(kit, 'sdd-task.js')), 'sdd-task')
  assert.equal(kitName(path.join(kit, 'branch-review.js')), 'branch-review')
  const copy = path.join(tmp('engine-copy-'), 'sdd-task.js')
  fs.copyFileSync(path.join(kit, 'sdd-task.js'), copy)
  assert.equal(kitName(copy), null, 'a copy elsewhere is not the installed kit, though it carries the stamp')
  // With no manifest, by the stamp naming the script's own folder.
  fs.rmSync(path.join(kit, 'sdd-kit.json'))
  assert.equal(kitName(path.join(kit, 'sdd-wave.js')), 'sdd-wave')
})

// ---------- every seat, with what it costs ----------
test("the preview shows every role the kit will dispatch, with the model and effort it resolves from its profile, budget, tier and the args, on both maps", () => {
  const kit = installKit({ budget: 'lean', roles: { ruler: { model: 'opus', effort: 'medium' } } })
  const args = { task: 1, maxRounds: 3, roles: { gate: { model: 'opus', effort: 'high' } } }
  const r = seats(path.join(kit, 'sdd-task.js'), args, '--fallback')
  assert.equal(r.status, 0, r.err)
  const [withCodex, withFallback] = r.out.split('with the fallback')
  // With Codex: what the kit's default map gives each, over what the kit resolves.
  assert.match(String(withCodex), /implementer \(implementer, implementer-retry, implementer-continue\): claude sonnet\/medium, permission mode auto/)
  assert.ok(String(withCodex).includes(`reviewer (review): codex ${CODEX_MODEL}/high, sandbox workspace-write`), String(withCodex))
  assert.ok(String(withCodex).includes(`reReviewer (re-review-r1, re-review-r2, re-review-r3): codex ${CODEX_MODEL}/medium (the kit's effort for the role), sandbox`), String(withCodex))
  // The kit's own seats, each with its cost: the profile's ruler, the args' gate, the Haiku head check.
  assert.match(String(withCodex), /ruler \(ruler-concerns, .*ruler-r3-retry\): claude opus\/medium/)
  assert.match(String(withCodex), /gate \(gate-0, gate-0-retry, .*\): claude opus\/high/)
  assert.match(String(withCodex), /verifyHead \(verify-head-impl, .*\): claude haiku, no effort/)
  // The third fix round: the ordinary fixer on the kit's own effort, or the escalated one a step up.
  assert.match(String(withCodex), /fixer \(fixer-pre, fixer-r1, fixer-r2, fixer-r3\): claude sonnet\/medium/)
  assert.match(String(withCodex), /escalatedFixer \(fixer-r3\): claude sonnet\/high/)
  // Lean folds the checker into the ruler and the progress checks into the gate: neither is called.
  assert.doesNotMatch(r.out, /checker \(|progressChecker \(/)
  assert.doesNotMatch(r.out, /every other label/)
  // The fallback: Codex's seats on Claude Opus high, the rest as before.
  assert.match(String(withFallback), /reviewer \(review\): claude opus\/high/)
  assert.match(String(withFallback), /gate \(gate-0, .*\): claude opus\/high/)
  assert.match(String(withFallback), /ruler \(.*\): claude opus\/medium/)
})

test("--builds codex-only: the preview says each Codex role's effort, the kit's for the implementer, high for review, low for the head checks", () => {
  const kit = installKit({ budget: 'lean' })
  const r = seats(path.join(kit, 'sdd-task.js'), { task: 1, maxRounds: 3 }, '--builds', 'codex-only')
  assert.equal(r.status, 0, r.err)
  assert.match(r.out, /implementer \(implementer, implementer-retry, implementer-continue\): codex gpt-6\.3-astra\/medium \(the kit's effort for the role\), sandbox workspace-write/)
  assert.match(r.out, /reviewer \(review\): codex gpt-6\.3-astra\/high, sandbox/)
  assert.match(r.out, /verifyHead \(verify-head-impl, .*\): codex gpt-6\.3-astra\/low, sandbox/)
  assert.match(r.out, /gate \(gate-0, .*\): codex gpt-6\.3-astra\/low \(the kit's effort for the role\)/)
  assert.doesNotMatch(r.out, /no effort\)/)
  if (process.env.SHOW_BANNER) console.log(r.out)
})

test('--builds codex-only previews engine commits for the Codex committer in linked worktrees', () => {
  const kit = installKit({ budget: 'lean' }, '', '1.7.1')
  const r = seats(path.join(kit, 'sdd-task.js'), { task: 1, commit: 'controller' }, '--builds', 'codex-only', '--fallback')
  assert.equal(r.status, 0, r.err)
  const [primary, fallback] = r.out.split('with the fallback')
  assert.match(String(primary), /committer \(committer, committer-pre, committer-r1\): codex .*engine commits in a linked worktree/)
  assert.match(String(fallback), /committer \(.*\): claude /)
  assert.doesNotMatch(String(fallback), /engine commits/)
})

test("the roles a branch review and a wave will dispatch, as the kit resolves them", () => {
  const kit = installKit({ budget: 'lean', tiers: { gate: { budget: 'strict' } }, review: { roles: { fixer: { model: 'opus', effort: 'low' } } } })
  const review = kitDispatch('branch-review', path.join(kit, 'branch-review.js'), { slices: [{ tier: 'gate', files: ['a.ts'] }, { tier: 'ui', files: ['b.ts'] }], roles: { 'reviewer-ui': { model: 'sonnet', effort: 'high' } } })
  const roles = Object.fromEntries((review?.[0]?.roles ?? []).map((d) => [d.role, [d.model, d.effort]]))
  // The strictest slice sets the budget; each slice reviewer starts from its own slice's budget.
  assert.deepEqual(roles, {
    'reviewer-gate': ['opus', 'high'], 'reviewer-ui': ['sonnet', 'high'],
    ruler: ['opus', 'medium'], fixer: ['opus', 'low'], progressChecker: ['sonnet', 'low'], reReviewer: ['opus', 'high'], verifyHead: ['haiku', undefined],
  })
  // A wave: its own head checks, and each task as sdd-task runs it, with the wave's defaults.
  const wave = kitDispatch('sdd-wave', path.join(kit, 'sdd-wave.js'), { budget: 'strict', tasks: [{ task: 1 }, { task: 2, budget: 'lean' }] }) ?? []
  assert.deepEqual(wave.map((p) => p.who), ['the wave', 'task 1 (sdd-task)', 'task 2 (sdd-task)'])
  // The wave reads git after each task but the last: the last one's head is carried into no later task.
  assert.deepEqual(wave[0]?.roles, [{ role: 'verifyHead', labels: ['verify-head-t1'], model: 'haiku' }])
  const implementer = (i: number) => wave[i]?.roles.find((d) => d.role === 'implementer')
  assert.deepEqual([implementer(1)?.model, implementer(1)?.effort], ['opus', 'medium'], 'strict, from the wave')
  assert.deepEqual([implementer(2)?.model, implementer(2)?.effort], ['sonnet', 'medium'], "lean, the task's own")
  assert.equal(kitDispatch(null, path.join(kit, 'sdd-task.js'), {}), null)
})

// ---------- what the ask may not claim ----------
const other = (): string => {
  const f = path.join(tmp('engine-other-'), 'sdd-task.js')
  fs.writeFileSync(f, "export const meta = { name: 'sdd-task' }" + '\n')
  return f
}

test("a wave whose task script is not the kit's is not described with the kit's roles: its seats and costs are said to be not known", () => {
  const kit = installKit({ budget: 'lean' })
  const wave = path.join(kit, 'sdd-wave.js')
  const tasks = [{ task: 1 }, { task: 2 }]
  const dispatched = kitDispatch('sdd-wave', wave, { tasks, sddTaskPath: other() }) ?? []
  assert.deepEqual(dispatched.map((p) => p.who), ['the wave', 'tasks 1, 2 (task script not known)'])
  const child = dispatched[1]
  assert.deepEqual(child?.roles, [])
  assert.match(String(child?.unknown), /is not the sdd-task of an installed kit/)
  const r = seats(wave, { tasks, sddTaskPath: other() })
  assert.equal(r.status, 0, r.err)
  assert.match(r.out, /tasks 1, 2 \(task script not known\): its seats and costs are not known/)
  assert.doesNotMatch(r.out, /^ +(implementer|reviewer|ruler|checker|fixer|gate|reReviewer) \(/m, 'no stock role is printed for a script that may dispatch others')
  assert.match(r.out, /verifyHead \(verify-head-t1\)/, "the wave's own head check is still known")
  assert.match(r.out, /the map by label, for the calls whose seats are not known/)
  // No path to a task script at all, and a relative one the kit refuses: not known either.
  const bare = path.join(tmp('engine-bare-'), 'sdd-wave.js')
  fs.writeFileSync(bare, "export const meta = { name: 'sdd-wave' }" + '\n')
  assert.equal(kitDispatch(kitName(bare), bare, { tasks }), null, 'not an installed kit script at all')
  assert.match(String(kitDispatch('sdd-wave', wave, { tasks, sddTaskPath: 'rel/sdd-task.js' })?.[1]?.unknown), /relative/)
  // Another installed kit's sdd-task is a stock child: its roles are known, from its own profile.
  const kit2 = installKit({ budget: 'strict' })
  const same = kitDispatch('sdd-wave', wave, { tasks, sddTaskPath: path.join(kit2, 'sdd-task.js').replace(/\\/g, '/') }) ?? []
  assert.deepEqual(same.map((p) => p.who), ['the wave', 'tasks 1, 2 (sdd-task)'])
  assert.deepEqual(same[1]?.roles.find((d) => d.role === 'implementer')?.model, 'opus', "the other kit's strict profile")
})

test("the tare kit's releases whose role text was checked (kit-roles-diff probe) are described, with the roles the kit gives, not as not known", () => {
  for (const version of ['1.0.0', '1.3.2', '1.6.4']) {
    const kit = installKit({ budget: 'lean' }, '', version)
    for (const name of ['sdd-task', 'sdd-wave', 'branch-review']) {
      const d = kitDispatch(name, path.join(kit, `${name}.js`), { tasks: [{ task: 1 }, { task: 2 }] }) ?? []
      assert.ok(d.every((p) => !p.unknown), `${name} ${version}: ${d.map((p) => p.unknown).join('; ')}`)
    }
    const task = kitDispatch('sdd-task', path.join(kit, 'sdd-task.js'), {}) ?? []
    assert.deepEqual(task[0]?.roles.find((r) => r.role === 'implementer'), { role: 'implementer', labels: ['implementer', 'implementer-retry', 'implementer-continue'], model: 'sonnet', effort: 'medium' }, version)
  }
})

test('kit 1.7.0: the committer is dispatched for commit "controller" only, and only by a kit that has the modes', () => {
  const roleOf = (version: string, args: unknown) => {
    const kit = installKit({ budget: 'lean' }, '', version)
    return (kitDispatch('sdd-task', path.join(kit, 'sdd-task.js'), args) ?? [])[0]?.roles.find((r) => r.role === 'committer')
  }
  assert.deepEqual(roleOf('1.7.0', { commit: 'controller' }), { role: 'committer', labels: ['committer'], model: 'sonnet', effort: 'low' })
  assert.equal(roleOf('1.7.0', { commit: 'none' }), undefined)
  assert.equal(roleOf('1.7.0', {}), undefined)
  assert.equal(roleOf('1.7.0', { commit: 'controller', implemented: { head: 'a'.repeat(40) } }), undefined, 'the implementer is skipped, and the kit refuses the mode')
  assert.equal(roleOf('1.6.4', { commit: 'controller' }), undefined, 'an older kit has no such mode')
  // A wave hands each task its own mode, else the wave's.
  const kit = installKit({ budget: 'lean' }, '', '1.7.0')
  const d = kitDispatch('sdd-wave', path.join(kit, 'sdd-wave.js'), { commit: 'controller', tasks: [{ task: 1 }, { task: 2, commit: 'none' }] }) ?? []
  const withCommitter = d.filter((p) => p.roles.some((r) => r.role === 'committer')).map((p) => p.who)
  assert.deepEqual(withCommitter, ['task 1 (sdd-task)'])
})

test('kit 1.7.1: the committer also follows each fixer round; 1.7.0 has the implementer\'s committer only', () => {
  const labels = (version: string) => {
    const kit = installKit({ budget: 'lean' }, '', version)
    return (kitDispatch('sdd-task', path.join(kit, 'sdd-task.js'), { commit: 'controller' }) ?? [])[0]?.roles.find((r) => r.role === 'committer')?.labels
  }
  assert.deepEqual(labels('1.7.1'), ['committer', 'committer-pre', 'committer-r1'])
  assert.deepEqual(labels('1.7.0'), ['committer'])
})

test('a kit newer than the last one checked is said to be newer, with what to do, and its roles are not guessed', () => {
  const kit = installKit({ budget: 'lean' }, '', '9.0.0')
  const d = kitDispatch('sdd-task', path.join(kit, 'sdd-task.js'), {}) ?? []
  assert.deepEqual(d[0]?.roles, [])
  assert.match(String(d[0]?.unknown), /kit 9\.0\.0 is newer than the last one checked \(1\.7\.1\), so its roles may differ; run scripts\/probes\/kit-roles-diff\.mjs/)
})

test("a kit of a version the roles were not written for is described as not known, never guessed", () => {
  const kit = installKit({ budget: 'lean' }, '', '0.3.0')
  for (const name of ['sdd-task', 'sdd-wave', 'branch-review']) {
    const d = kitDispatch(name, path.join(kit, `${name}.js`), { tasks: [{ task: 1 }] }) ?? []
    assert.equal(d.length, 1, name)
    assert.deepEqual(d[0]?.roles, [], name)
    assert.match(String(d[0]?.unknown), /it is kit 0\.3\.0, and the roles known here are those of kit 0\.2\.1, 1\.0\.0, .*1\.6\.3/)
  }
  const r = seats(path.join(kit, 'sdd-task.js'), { task: 1 })
  assert.equal(r.status, 0, r.err)
  assert.match(r.out, /sdd-task: its seats and costs are not known: it is kit 0\.3\.0/)
  assert.doesNotMatch(r.out, /^ +\w+ \(/m, 'no role is listed')
  // A child of another version, under a wave of the known one.
  const old = installKit({ budget: 'lean' }, '', '0.1.0')
  const mixed = kitDispatch('sdd-wave', path.join(installKit({ budget: 'lean' }), 'sdd-wave.js'), { tasks: [{ task: 1 }], sddTaskPath: path.join(old, 'sdd-task.js').replace(/\\/g, '/') }) ?? []
  assert.match(String(mixed[0]?.unknown), /kit 0\.1\.0/)
  // A stamp and a manifest that disagree, or neither, say nothing either.
  const split = installKit({}, '', '0.2.1')
  fs.writeFileSync(path.join(split, 'sdd-kit.json'), JSON.stringify({ version: '0.2.2', scriptPaths: Object.fromEntries(['sdd-task', 'sdd-wave', 'branch-review'].map((n) => [n, path.join(split, `${n}.js`).replace(/\\/g, '/')])) }))
  assert.match(String(kitDispatch('sdd-task', path.join(split, 'sdd-task.js'), {})?.[0]?.unknown), /different kit versions/)
})

test("a wave of one task makes no head check between tasks, and the preview shows none", () => {
  const kit = installKit({ budget: 'lean' })
  const one = kitDispatch('sdd-wave', path.join(kit, 'sdd-wave.js'), { tasks: [{ task: 5 }] }) ?? []
  assert.deepEqual(one.map((p) => p.who), ['task 5 (sdd-task)'])
  const r = seats(path.join(kit, 'sdd-wave.js'), { tasks: [{ task: 5 }] })
  assert.doesNotMatch(r.out, /verify-head-t/)
  const three = kitDispatch('sdd-wave', path.join(kit, 'sdd-wave.js'), { tasks: [{ task: 5 }, { task: 6 }, { task: 8 }] }) ?? []
  assert.deepEqual(three[0]?.roles[0]?.labels, ['verify-head-t5', 'verify-head-t6'])
})
