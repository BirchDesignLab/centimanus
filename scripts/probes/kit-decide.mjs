// Free: runs the installed kit's own task and wave scripts with made-up agents, and prints which calls are made.
// Asked: do decisions on what a ruler escalated settle the stop, for a task and for a wave's task, with the
// answer before them kept? They are what `planOf` makes of --decide, and it ends with an error when the kit did
// not take them. And what does a fixer's round that stopped leave in `parked`?
//
//   node --disable-warning=ExperimentalWarning scripts/probes/kit-decide.mjs <the kit's sdd/workflows folder>
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { planOf } from '../../engine/src/continue.ts'
import { readResult } from '../../engine/src/reader.ts'

const [HEAD, BASE] = ['b'.repeat(40), 'a'.repeat(40)]
const script = (name) => fs.readFileSync(path.join(process.argv[2], `${name}.js`), 'utf8').replace(/^export /gm, '')
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const logs = []
const run = (name, args, agent, workflow) => new AsyncFunction('args', 'agent', 'log', 'phase', 'parallel', 'workflow', script(name))(args, agent, (line) => logs.push(line), () => {}, (xs) => Promise.all(xs.map((f) => f())), workflow)

const finding = (id, over = {}) => ({ id, kind: 'spec', severity: 'important', file: 'a', line: '1', summary: `s ${id}`, fix: 'f', planMandated: false, contestsRuling: '', ...over })
const agents = (findings, calls) => async (prompt, { label }) => {
  calls.push(label)
  if (label.startsWith('fixer')) return { status: 'BLOCKED', commits: [], head: HEAD, testSummary: '', concerns: [], questions: ['q?'] }
  if (label.startsWith('implementer')) return { status: 'DONE', commits: [{ sha: HEAD, subject: 's' }], head: HEAD, testSummary: 't', concerns: [], questions: [] }
  if (label.startsWith('verify')) return { revParse: HEAD, catFile: `EXISTS ${HEAD}`, range: `${HEAD}@${BASE}@s` }
  if (label.startsWith('review')) return { verdict: 'fail', findings, cannotVerify: [], head: HEAD, clean: true }
  if (label.startsWith('gate')) return { pass: true, ok: true, passed: true, problems: [], guardHits: [], head: HEAD, clean: true, treeClean: true, status: '' }
  if (label.startsWith('ruler')) return { rulings: findings.filter((f) => f.planMandated).map((f) => ({ item: `spec:${f.id}`, decision: 'escalate', reason: 'the plan does not say', fixInstruction: '' })), head: HEAD, treeClean: true, dirtyFiles: [] }
  return null
}
const shared = { repoDir: '/r', branch: 'b', base: BASE, scratchRoot: 's', runLabel: 'l', globalConstraints: 'g', profile: { verify: { all: 'x' } } }
const own = { task: 1, title: 't', briefPath: 'p', reportPath: 'p' }
const tell = (name, r, calls) => console.log(name, JSON.stringify({ status: r.status, at: r.stopped ?? r.stop?.stopped, problem: r.problem ?? r.stop?.problem, escalated: (r.escalated ?? r.stop?.escalated)?.map((x) => x.item ?? x.id), parked: Array.isArray(r.parked) ? r.parked.map((x) => [x.id, x.origin]) : undefined, rulings: (r.rulings ?? r.tasks?.[0]?.rulings)?.map((x) => [x.item, x.decision]), calls }))

async function task(name, findings, args = { ...shared, ...own, workDir: 'w' }) {
  const calls = []
  const r = await run('sdd-task', args, agents(findings, calls), null)
  tell(name, r, calls)
  return { args, result: r }
}
async function wave(name, findings, args = { ...shared, wave: 'w', workDir: 'w', sddTaskPath: '/kit/sdd-task.js', tasks: [own] }) {
  const calls = []
  const agent = agents(findings, calls)
  const r = await run('sdd-wave', args, agent, (_, of) => run('sdd-task', of, agent, null))
  tell(name, r, calls)
  return { args, result: r }
}
const mandated = [finding('S1', { planMandated: true }), finding('S2', { planMandated: true })]
const decisions = [{ item: 'spec:S1', decision: 'stands', reason: 'why one' }, { item: 'spec:S2', decision: 'verified', reason: 'why two' }]
// One answer given before, alone and in no list, as the kit lets it be.
const before = { at: 'implementer', text: 'before' }
for (const [kit, go, answers] of [['sdd-task', task, before], ['sdd-wave', wave, { 1: before }]]) {
  const { args, result } = await go(`${kit}, no decision:`, mandated)
  const { outcome, next } = readResult(kit, result)
  const plan = planOf(kit, { runId: 'en_probe', runDir: '.', how: 'returned', next, outcome, failed: 0, args: { ...args, answers }, result }, { answers: [], decisions, head: null })
  assert.ok(!('refused' in plan), plan.refused)
  logs.length = 0
  const { result: r } = await go(`${kit}, decided:`, mandated, plan.args)
  assert.equal(r.status, 'complete')
  assert.deepEqual((r.tasks?.[0] ?? r).rulings.map(({ item, decision, reason, source }) => ({ item, decision, reason, source })), decisions.map((d) => ({ ...d, source: 'controller' })))
  assert.ok(logs.some((l) => l.startsWith('answers: 2 entries (implementer, ruler-review), 2 controller decision(s)')), 'the answer before them is kept')
}
await task('a fixer stopped, one finding older than the wave:', [finding('S1', { origin: 'older' }), finding('S2')])
