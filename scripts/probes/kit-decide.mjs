// Free: runs the installed kit's own task and wave scripts with made-up agents, and prints which calls are made.
// Asked: do decisions on what a ruler escalated settle the stop, for a task and for a wave's task, with the
// answers before them kept? And what does a fixer's round that stopped leave in `parked`?
//
//   node scripts/probes/kit-decide.mjs <the kit's sdd/workflows folder>
import fs from 'node:fs'
import path from 'node:path'

const [HEAD, BASE] = ['b'.repeat(40), 'a'.repeat(40)]
const script = (name) => fs.readFileSync(path.join(process.argv[2], `${name}.js`), 'utf8').replace(/^export /gm, '')
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const run = (name, args, agent, workflow) => new AsyncFunction('args', 'agent', 'log', 'phase', 'parallel', 'workflow', script(name))(args, agent, () => {}, () => {}, (xs) => Promise.all(xs.map((f) => f())), workflow)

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

async function task(name, findings, answers) {
  const calls = []
  tell(name, await run('sdd-task', { ...shared, ...own, workDir: 'w', ...(answers ? { answers } : {}) }, agents(findings, calls), null), calls)
}
async function wave(name, findings, answers) {
  const calls = []
  const agent = agents(findings, calls)
  tell(name, await run('sdd-wave', { ...shared, wave: 'w', workDir: 'w', sddTaskPath: '/kit/sdd-task.js', tasks: [own], ...(answers ? { answers } : {}) }, agent, (_, args) => run('sdd-task', args, agent, null)), calls)
}
const mandated = [finding('S1', { planMandated: true }), finding('S2', { planMandated: true })]
const decided = [{ at: 'implementer', text: 'before' }, { at: 'ruler-review', decisions: [{ item: 'spec:S1', decision: 'stands', reason: 'why' }, { item: 'spec:S2', decision: 'verified', reason: 'why' }] }]
await task('task, no answer:', mandated)
await task('task, decided:', mandated, decided)
await wave('wave, no answer:', mandated)
await wave('wave, decided:', mandated, { 1: decided })
await task('a fixer stopped, one finding older than the wave:', [finding('S1', { origin: 'older' }), finding('S2')])
