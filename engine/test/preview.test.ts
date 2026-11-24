// The free preview of a launch (`npm run engine -- seats`): which script is one of the kit's, and
// every seat the kit will dispatch with what it would cost, for both maps a run may settle on. It
// runs nothing of the script.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { kitDispatch, kitName } from '../src/kit.ts'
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
function installKit(profile: unknown, body = ''): string {
  const dir = path.join(tmp('engine-kit-'), 'sdd-kit')
  fs.mkdirSync(dir)
  const fwd = dir.replace(/\\/g, '/')
  const scriptPaths: Record<string, string> = {}
  for (const name of ['sdd-task', 'sdd-wave', 'branch-review']) {
    scriptPaths[name] = `${fwd}/${name}.js`
    fs.writeFileSync(path.join(dir, `${name}.js`), `export const meta = {\n  name: '${name}',\n}\n${body}\nconst STAMPED_PROFILE = ${JSON.stringify(profile)} // sdd-kit:profile\nconst KIT = ${JSON.stringify({ version: '0.2.1', profile: 'test', dir: fwd })} // sdd-kit:kit\n`)
  }
  fs.writeFileSync(path.join(dir, 'sdd-kit.json'), JSON.stringify({ version: '0.2.1', profile: 'test', scriptPaths }))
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
  assert.match(String(withCodex), /implementer \(implementer, implementer-retry, implementer-continue\): claude sonnet\/high, permission mode auto/)
  assert.match(String(withCodex), /reviewer \(review\): codex gpt-6\.2-astra\/high, sandbox workspace-write/)
  assert.match(String(withCodex), /reReviewer \(re-review-r1, re-review-r2, re-review-r3\): codex gpt-6\.2-astra\/high/)
  // The kit's own seats, each with its cost: the profile's ruler, the args' gate, the Haiku head check.
  assert.match(String(withCodex), /ruler \(ruler-concerns, .*ruler-r3-retry\): claude opus\/medium/)
  assert.match(String(withCodex), /gate \(gate-0, gate-0-retry, .*\): claude opus\/high/)
  assert.match(String(withCodex), /verifyHead \(verify-head-impl, .*\): claude haiku, no effort/)
  // The third fix round: the ordinary fixer on the kit's own model, or the escalated one a step up.
  assert.match(String(withCodex), /fixer \(fixer-pre, fixer-r1, fixer-r2\): claude sonnet\/high/)
  assert.match(String(withCodex), /fixer \(fixer-r3\): claude sonnet\/medium/)
  assert.match(String(withCodex), /escalatedFixer \(fixer-r3\): claude sonnet\/high/)
  // Lean folds the checker into the ruler and the progress checks into the gate: neither is called.
  assert.doesNotMatch(r.out, /checker \(|progressChecker \(/)
  assert.doesNotMatch(r.out, /every other label/)
  // The fallback: Codex's seats on Claude Opus high, the rest as before.
  assert.match(String(withFallback), /reviewer \(review\): claude opus\/high/)
  assert.match(String(withFallback), /gate \(gate-0, .*\): claude opus\/high/)
  assert.match(String(withFallback), /ruler \(.*\): claude opus\/medium/)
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
  assert.deepEqual(wave[0]?.roles, [{ role: 'verifyHead', labels: ['verify-head-t1', 'verify-head-t2'], model: 'haiku' }])
  const implementer = (i: number) => wave[i]?.roles.find((d) => d.role === 'implementer')
  assert.deepEqual([implementer(1)?.model, implementer(1)?.effort], ['opus', 'medium'], 'strict, from the wave')
  assert.deepEqual([implementer(2)?.model, implementer(2)?.effort], ['sonnet', 'medium'], "lean, the task's own")
  assert.equal(kitDispatch(null, path.join(kit, 'sdd-task.js'), {}), null)
})
