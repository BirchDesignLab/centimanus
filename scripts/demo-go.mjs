// The engine's place in the demo: what the page's controls start there. It is run as the engine is, with the
// engine's arguments, by the server's own code (server/src/child.ts), and it answers in the engine's shapes.
// It starts no program, asks no git, no vendor and no network, and pays for nothing: a "run" is a journal
// of made-up lines under the demo's own data folder, which the demo's inbox then reads as it reads any.
//
//   folder ...            says that the folder was made. None is.
//   brief|wave|review|continue ... --show    a look. One with `sync-2` in its command has a problem, to look at that. A
//                         review with no `--on` cannot tell who built the branch, and asks who reviews it.
//   brief|wave ... --show --seats-only    who would be paid, for a step that may not start yet.
//   brief|wave|review|continue ... --expect <digest> --run-id-file <file>    a run of 25 seconds, ended by a stop.
//                         With `--then pr` it leaves word of a pull request, which scripts/demo-work.mjs reads.
//   stop <run id>         asks it to end
//   clear <run id> [--release]    what a run that died left, and its folder given back
//
// The demo also has a run for each way that one can stop, written by `writeStoppedRuns`: one asks a question.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SEC = 1000
export const ASKING = { id: 'en_demotax01', folder: 'C:/work/harbor-site-checkout-tax', question: 'The tax table has no rate for Norway. Charge no tax there, or block the order?' }
export const HEAD = 'a1b2c3d4e5'.repeat(4)

// A run on disk: where it is registered, and its journal, a line at a time. scripts/demo-work.mjs reads it as the
// conductor does, by the folder it worked in.
function book(data, runId, folder) {
  const runDir = path.join(data, 'engine-run-folders', runId)
  const reg = path.join(data, 'engine-runs')
  fs.mkdirSync(runDir, { recursive: true })
  fs.mkdirSync(reg, { recursive: true })
  let seq = 0
  return {
    runDir,
    put: (t, type, more = {}) => fs.appendFileSync(path.join(runDir, 'journal.jsonl'), `${JSON.stringify({ seq: ++seq, t: new Date(t).toISOString(), type, ...more })}\n`),
    register: () => fs.writeFileSync(path.join(reg, `${runId}.json`), JSON.stringify({ runId, runDir, repo: folder, lock: null }, null, 2)),
    stop: path.join(reg, `${runId}.stop`),
  }
}

export const DIED = { id: 'en_demodied00000001', folder: 'C:/work/harbor-site-checkout-labels' }
const FOUND = [
  { item: 'spec:S1', text: 'src/totals.ts:41 the discount is taken off before the tax', reason: 'the plan says both, in two places', severity: 'important' },
  { item: 'quality:Q2', text: 'src/totals.ts:88 the rounding is done twice', reason: 'whether a cent may be lost is yours to say', severity: 'critical' },
]
const PARKED = [{ id: 'spec:S3', severity: 'important', file: 'src/rates.ts', line: 12, summary: 'the old table is still read', fix: 'read the new one' }]
const stopped = (stopPoint, more = {}) => ({ status: 'stopped', stopped: stopPoint, questions: [], escalated: [], parked: [], ...more })

// Each: its id, script and folder, minutes ago, its end (none for the one that died), what it returned, and what
// its launch was to do once it is complete.
const STOPPED = [
  { ...ASKING, script: 'sdd-wave.js', ago: 52, end: { how: 'returned', next: 'answer', outcome: { what: 'stopped', stopPoint: 'implementer', task: 4, questions: 1, problem: ASKING.question } } },
  { ...DIED, script: 'brief.js', ago: 34, end: null },
  { id: 'en_democap1', script: 'sdd-wave.js', ago: 61, end: { how: 'capped' } },
  { id: 'en_demothen00000001', folder: 'C:/work/tide-log-export', script: 'sdd-wave.js', ago: 62, end: { how: 'capped' }, launch: { goesOn: true, review: 'npm run engine -- review --repo C:/work/tide-log-export --plan docs/plans/first-release.md --cap 8 --then pr' } },
  { id: 'en_demobroke1', script: 'brief.js', ago: 73, end: { how: 'broke', error: 'the engine broke: the journal could not be written (no space left on the disk)' }, lastEnd: { ok: false, unended: true } },
  { id: 'en_demoended1', script: 'sdd-task.js', ago: 63, end: { how: 'threw', error: 'the script could not read the brief' } },
  { id: 'en_demoparked1', script: 'sdd-wave.js', ago: 65, end: { how: 'returned', next: 'new-wave', outcome: { what: 'parked', task: 2, parked: 1 } }, result: { status: 'parked', stop: { task: 2, status: 'parked', parked: PARKED } } },
  { id: 'en_demoruler1', script: 'sdd-task.js', ago: 67, end: { how: 'returned', next: 'answer', outcome: { what: 'stopped', stopPoint: 'ruler-review', escalated: 2, parked: 1 } }, result: stopped('ruler-review', { escalated: FOUND, parked: PARKED }) },
  { id: 'en_demofixer1', script: 'sdd-task.js', ago: 69, end: { how: 'returned', next: 'answer', outcome: { what: 'stopped', stopPoint: 'fixer-r1', parked: 1 } }, result: stopped('fixer-r1', { parked: PARKED }) },
  { id: 'en_demominors1', script: 'branch-review.js', ago: 71, end: { how: 'returned', next: 'fresh-review', outcome: { what: 'stopped', stopPoint: 'minorsOnly', head: HEAD, residual: 1 } }, result: { verdict: 'fixes', stopped: 'minorsOnly', reviewedSha: HEAD, residual: [{ id: 'B1', severity: 'minor', summary: 'a name that says too little' }] }, args: { head: HEAD } },
]

/** A run for each way that one can stop. */
export function writeStoppedRuns(data, now) {
  for (const { id, script, folder = `C:/work/field-notes-${id.slice(7, -1)}`, ago, end, result, args, launch, lastEnd } of STOPPED) {
    const b = book(data, id, folder)
    const trail = script.slice(0, -3)
    const t0 = now - ago * 60 * SEC
    b.put(t0, 'run_start', { runId: id, script, scriptHash: 'demo', cwd: folder, argsFile: null, seatMap: {}, cap: 10, pid: 999999996, ...(launch ? { launch } : {}) })
    b.put(t0, 'preflight_ok', { repo: folder, head: HEAD, branch: path.basename(folder), seatMap: {}, codex: null, fallback: null, sameVendor: false })
    b.put(t0, 'workflow_start', { trail, script, scriptHash: 'demo' })
    for (const [n, label] of ['verify-head-pre', 'implementer'].entries()) {
      b.put(t0 + n * 60 * SEC, 'agent_reserved', { key: `k${n}`, trail, label, phase: 'Implement', seat: 'claude', model: 'sonnet', effort: 'medium', attempt: 1, outDir: path.join(data, 'none') })
      if (end || n === 0) b.put(t0 + (n * 8 + 1) * 60 * SEC, 'agent_end', { key: `k${n}`, attempt: 1, ok: true, usageKnown: false, usage: null, costUsd: null, ms: 60 * SEC, denials: 0, output: {}, ...(n === 1 && lastEnd ? lastEnd : {}) })
    }
    if (end) b.put(t0 + 9 * 60 * SEC, 'run_end', end)
    for (const [name, value] of [['result', result], ['args', args]]) if (value) fs.writeFileSync(path.join(b.runDir, `${name}.json`), JSON.stringify(value))
    b.register()
  }
}

const valueOf = (args, flag) => (args.includes(flag) ? args[args.lastIndexOf(flag) + 1] : null)
// The run that is gone on from, and whether it is a wave's.
const regOf = (data, run) => JSON.parse(fs.readFileSync(path.join(data, 'engine-runs', `${path.basename(run)}.json`), 'utf8'))
const isWave = (args, data) => args[0] === 'wave' || (args[0] === 'continue' && JSON.parse(fs.readFileSync(path.join(regOf(data, args[1]).runDir, 'journal.jsonl'), 'utf8').split('\n')[0]).script === 'sdd-wave.js')
// The cap of the review that comes before a wave's pull request.
const REVIEW = 8
const digestOf = (args) => crypto.createHash('sha256').update(JSON.stringify(args)).digest('hex')

// What the command would start, from its arguments alone.
function launchOf(args, data) {
  const going = args[0] === 'continue'
  const repo = going ? regOf(data, args[1]).repo : valueOf(args, '--repo')
  const on = going || args[0] === 'wave' ? 'claude' : valueOf(args, '--on')
  const cap = Number(valueOf(args, '--cap') ?? 8)
  const model = valueOf(args, '--model') ?? (on === 'codex' ? 'gpt-6.3-astra' : 'sonnet')
  return { going, repo, on, cap, model, then: valueOf(args, '--then'), effort: valueOf(args, '--effort') ?? 'high', title: going ? `go on: ${path.basename(repo)}` : args[0] === 'wave' ? `wave: task ${valueOf(args, '--task')}` : args[0] === 'review' ? `review: ${path.basename(repo)}` : path.basename(args[1] ?? '', '.md').replaceAll('-', ' ') }
}

function look(args, data) {
  const l = launchOf(args, data)
  const seatOf = (on) => on === 'codex' ? `sandbox workspace-write, no web search` : `permission mode auto, tools Bash,Read,Edit,Write,Glob,Grep`
  const reviewed = l.then === 'pr' && isWave(args, data)
  return {
    digest: digestOf(args), title: l.title, name: args[0] === 'wave' ? (valueOf(args, '--name') ?? `w${Date.now().toString(36)}`) : null, repo: l.repo, branch: path.basename(l.repo).replace(/^harbor-site-|^field-kit-|^tide-log-/, ''), head: HEAD, cap: l.cap + (reviewed ? REVIEW : 0),
    follows: l.going ? { run: args[1], answered: 1 } : null, then: l.then, wait: args.includes('--wait'),
    // As the engine says it: a wave's review is a second run, and one yes covers both.
    seats: [
      ...(reviewed ? [`cap: at most ${l.cap + REVIEW} paid attempts in all, ${l.cap} of the wave and ${REVIEW} of the review after it`] : []),
      `every label: ${l.on} ${l.model}/${l.effort}, ${seatOf(l.on)}, lean context`, 'limits in force: five-hour 90 (default), weekly 90 (default)',
      ...(reviewed ? [`then the review of the whole branch, before its pull request into main: Codex reviews, since Claude builds here; cap: ${REVIEW} paid attempts of its own`, `reviewer: codex gpt-6.3-astra/high, ${seatOf('codex')}, lean context`] : []),
    ],
    problems: args.some((a) => a.includes('sync-2')) ? ['the tree is not clean: 2 files are changed in it. Commit or put them away first'] : [],
    notes: ['A demo: nothing real is started, and nothing is paid for'],
    notChecked: l.on === 'claude' ? ["Claude's figures are 71 min old: the start first makes one small paid Haiku call for newer ones, not counted in the cap, and goes by what they show"] : [],
    room: [...new Set([l.on, ...(reviewed ? ['codex'] : [])])].map((vendor) => ({ vendor, ok: true, why: null, until: null })),
  }
}

async function start(args, data) {
  const at = args.indexOf('--expect')
  // A wave's look gives a name, and the start says it: it is no part of what is compared here.
  const own = args.slice(0, at)
  if (![own, own.slice(0, -2)].some((a) => digestOf(a) === args[at + 1])) {
    console.error('stopped at precondition:\n- this is not the launch that was looked at. Nothing was started. Look again with --show')
    return 1
  }
  const l = launchOf(own, data)
  const pause = (ms) => new Promise((r) => setTimeout(r, ms))
  // The checks before a run take a moment.
  await pause(1500)
  // An id of the engine's own shape, which has the time in it.
  const runId = `en_${Date.now().toString(36).padStart(8, '0')}${crypto.randomBytes(4).toString('hex')}`
  const b = book(data, runId, l.repo)
  const t = () => Date.now()
  b.put(t(), 'run_start', { runId, script: own[0] === 'brief' ? 'brief.js' : own[0] === 'review' ? 'branch-review.js' : 'sdd-wave.js', scriptHash: 'demo', cwd: l.repo, argsFile: null, seatMap: {}, cap: l.cap, pid: process.pid })
  b.put(t(), 'preflight_ok', { repo: l.repo, head: HEAD, branch: 'demo', seatMap: {}, codex: null, fallback: null, sameVendor: false })
  b.register()
  fs.writeFileSync(args.at(-1), `${runId}\n`, { flag: 'wx' })
  const trail = own[0] === 'brief' ? 'brief' : own[0] === 'review' ? 'branch-review' : 'sdd-wave'
  b.put(t(), 'workflow_start', { trail, script: `${trail}.js`, scriptHash: 'demo' })
  b.put(t(), 'agent_reserved', { key: 'k1', trail, label: trail === 'brief' ? 'brief' : trail === 'sdd-wave' ? 'implementer' : 'reviewer', phase: 'Work', seat: l.on, model: l.model, effort: l.effort, attempt: 1, outDir: path.join(data, 'none') })
  b.put(t(), 'agent_start', { key: 'k1', attempt: 1, pid: process.pid, startedAt: new Date().toISOString() })
  let stopped = false
  for (let i = 0; i < 100 && !stopped; i++) {
    await pause(250)
    stopped = fs.existsSync(b.stop)
  }
  b.put(t(), 'agent_end', { key: 'k1', attempt: 1, ok: !stopped, usageKnown: false, usage: null, costUsd: null, ms: 1000, denials: 0, output: {} })
  b.put(t(), 'run_end', stopped ? { how: 'interrupted' } : { how: 'returned', next: 'nothing', outcome: { what: 'complete', ...(own[0] === 'review' ? { head: HEAD, residual: 0 } : {}) } })
  if (stopped) fs.rmSync(b.stop, { force: true })
  else if (l.then === 'pr') {
    // A wave's branch is reviewed first, by a run of its own.
    if (own[0] === 'wave') {
      const id = `en_${Date.now().toString(36).padStart(8, '0')}${crypto.randomBytes(4).toString('hex')}`
      const v = book(data, id, l.repo)
      v.put(t(), 'run_start', { runId: id, script: 'branch-review.js', scriptHash: 'demo', cwd: l.repo, argsFile: null, seatMap: {}, cap: 8, pid: process.pid })
      v.put(t(), 'preflight_ok', { repo: l.repo, head: HEAD, branch: 'demo', seatMap: {}, codex: null, fallback: null, sameVendor: false })
      v.put(t(), 'agent_reserved', { key: 'k1', trail: 'branch-review', label: 'reviewer', phase: 'Review', seat: 'codex', model: 'gpt-6.3-astra', effort: 'high', attempt: 1, outDir: path.join(data, 'none') })
      v.put(t(), 'agent_end', { key: 'k1', attempt: 1, ok: true, usageKnown: false, usage: null, costUsd: null, ms: 1000, denials: 0, output: {} })
      v.put(t(), 'run_end', { how: 'returned', next: 'nothing', outcome: { what: 'complete', head: HEAD } })
      v.register()
    }
    fs.mkdirSync(path.join(data, 'pulls'), { recursive: true })
    fs.writeFileSync(path.join(data, 'pulls', `${path.basename(l.repo)}.json`), JSON.stringify({ at: t() }))
  }
  return stopped ? 1 : 0
}

async function stop(runId, data) {
  const file = path.join(data, 'engine-runs', `${path.basename(runId)}.stop`)
  fs.writeFileSync(file, '')
  for (let i = 0; i < 24; i++) {
    await new Promise((r) => setTimeout(r, 250))
    if (!fs.existsSync(file)) {
      console.log(`run ${runId} has taken the request: the calls that are out are ended first`)
      return 0
    }
  }
  fs.rmSync(file, { force: true })
  console.log(`run ${runId} is over. Nothing was changed`)
  return 1
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  const args = process.argv.slice(2)
  const data = process.env.CENTIMANUS_DATA
  if (args[0] === 'folder') console.log(JSON.stringify({ folder: valueOf(args, '--at'), made: true, branch: valueOf(args, '--branch'), head: HEAD, from: `origin/${valueOf(args, '--base')}` }))
  else if (args[0] === 'clear') console.log(args.includes('--release') ? `the folder that run ${args[1]} held is given back` : `run ${args[1]} holds ${DIED.folder}\nit is not running: no process holds its checkout (last touch not known)\nits call implementer was started: process 4242 may still be at work\n2 files are changed and not committed`)
  else if (args[0] === 'stop') process.exitCode = await stop(args[1], data)
  else if (args.at(-1) === '--seats-only') {
    const { seats, cap } = look(args.slice(0, -2), data)
    const l = launchOf(args, data)
    console.log(JSON.stringify({ seats, cap, small: l.on !== 'claude' ? 0 : args[0] === 'wave' && l.then === 'pr' ? 3 : 1, problems: [] }))
  } else if (args[0] === 'review' && valueOf(args, '--on') === null) {
    console.error('who built this branch cannot be told (not every commit of it is of a run kept here): say who reviews it with --on claude|codex. The other one fixes')
    process.exitCode = 1
  } else if (args.at(-1) === '--show') console.log(JSON.stringify(look(args.slice(0, -1), data)))
  else if (args.includes('--expect')) process.exitCode = await start(args, data)
  else {
    console.error('the demo has nothing for that')
    process.exitCode = 2
  }
}
