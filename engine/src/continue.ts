// What a run that goes on from another is started with, worked out from what that run left in
// its own folder: its journal, its kept args and seats, and its result. Reads only; main.ts
// starts the run.
//
// Four ways on, by what the run before came to:
// - It stopped, was capped, was ended, or its script threw: the same args, with any answers
//   added, and its calls answered from its journal until the first one that differs (runtime.ts).
//   This is the kit's own way of answering a stop: every arg the same, the answer appended, and
//   earlier calls replayed (sdd-task.js and sdd-wave.js, their header comments, read 12-14-26).
// - A wave left a task parked, or a child threw: a new wave of the tasks not done, from the
//   checkout's HEAD, with the carried lines the wave returned. Nothing is replayed.
// - A branch review wants a fresh one: the same args without the answers, and nothing replayed. Its
//   calls answered again from the journal would be the same approval with a new date on it.
// - Other args, given whole with --args: calls made the same way before are still not made again,
//   except after a review that is over, where they would be that same approval again.

import fs from 'node:fs'
import path from 'node:path'
import { JOURNAL_FILE, readJournal } from './journal.ts'
import { runFolderNow } from './keep.ts'
import { endedForGood, isPairScript } from './pair.ts'
import { runsDir } from './paths.ts'
import { KEPT_ARGS, KEPT_SEATS } from './preflight.ts'
import { ACCOUNT_FILE, PAIR, REVIEW, pairEnd, readPair, readResult } from './reader.ts'
import type { SeatMap } from './runtime.ts'
import type { Finish } from './seatcommit.ts'

export type Prior = {
  runId: string
  runDir: string
  script: string
  scriptHash: string | null
  cwd: string
  cap: number
  paid: number // attempts it wrote down as reserved
  how: string // how it ended
  reason?: string // why the engine ended it, which says when to go on where that was a window
  next: string | null // what its reader said to do next, when one knew the result
  outcome: Record<string, unknown> | null
  args: unknown
  seatMap: SeatMap | null
  launch: Record<string, unknown> | null // null for a run made before launches were kept
  result: unknown
  results: Map<string, unknown> // what each call that came back well returned, by key
  failed: number // calls whose last attempt failed: a run with the same args makes those again
  finish?: Finish | undefined // what a brief's calls came to in the tree, when it said (seatcommit.ts)
  root?: string // the script's own name, by which its reader is chosen
  pair?: true // the engine's own pair, by its script
  never?: string // a pair's: why nothing goes on from it (pair.ts, endedForGood)
  unread?: boolean // a review that returned what its reader cannot read: no approval, whatever it says
}

const obj = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)
const json = (file: string): unknown => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

// What each call of a run returned, by key, and the keys whose last call failed. A seat_commit that
// carries an output (the engine committed for a kit seat, or failed to commit for a committer, and
// the reply says so, seatcommit.ts reportCommit) replaces the agent_end's output it follows, so a
// continue replays what the script was given.
export function resultsOf(lines: Record<string, unknown>[]): { results: Map<string, unknown>; bad: Set<string> } {
  const results = new Map<string, unknown>()
  const bad = new Set<string>()
  for (const l of lines) {
    if (typeof l.key !== 'string') continue
    // A step of the engine's own (runtime.ts, Own) is kept as a call is. One to be done anew is neither answered nor failed.
    if (l.type === 'step_end' && l.known === true && l.anew === true) continue
    if ((l.type === 'agent_end' && l.ok === true) || l.type === 'agent_replayed' || (l.type === 'step_end' && l.known === true) || l.type === 'step_replayed') {
      results.set(l.key, l.output)
      bad.delete(l.key)
    } else if (l.type === 'agent_end' || l.type === 'step_end') bad.add(l.key)
    else if (l.type === 'seat_commit' && 'output' in l && results.has(l.key)) results.set(l.key, l.output)
  }
  return { results, bad }
}

type Was = { next: string | null; outcome: Record<string, unknown> | null }
const readingOf = (end: Record<string, unknown>): Was => ({ next: typeof end.next === 'string' ? end.next : null, outcome: obj(end.outcome) })

// A review's end, read again from its kept result when its journal calls it complete or says nothing. An
// engine before 12-23-26 called an approval complete with its artifact reported unwritten, and read
// nothing in an ordinary `fixes`: its journal cannot tell, and the result can. Reading it again only ever
// takes an approval away: a run its journal does not call complete is not made so here, and one whose
// result is there and cannot be read is not left so. With no result kept, the journal's word stands.
function againOf(end: Record<string, unknown>, result: unknown, kept: boolean): Was {
  const was = readingOf(end)
  if (!kept || (was.outcome && was.outcome.what !== 'complete')) return was
  const again = readResult(REVIEW, result)
  if (!again || (again.outcome.what === 'complete' && !was.outcome)) return { next: null, outcome: null }
  // The two files are one run's, so an approval is of the commit both name. When they do not name the
  // same one, one of them is not this run's, and which one cannot be told.
  const [a, b] = [was.outcome?.head, again.outcome.head]
  if (again.outcome.what === 'complete' && !(typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase())) {
    const said = (sha: unknown): string => (typeof sha === 'string' ? sha.slice(0, 12) : 'no commit')
    return { next: 'fresh-review', outcome: { ...was.outcome, what: 'stopped', problem: `the run's journal says the review approved ${said(a)}, and its kept result says ${said(b)}: neither is taken as approved` } }
  }
  return { next: again.next, outcome: again.outcome as unknown as Record<string, unknown> }
}

// A pair's end, held to its account once more, and to what the journal said of it.
function pairAgain(end: Record<string, unknown>, result: unknown, runDir: string): Was {
  const was = readingOf(end)
  let account: string | null = null
  try {
    account = fs.readFileSync(path.join(runDir, ACCOUNT_FILE), 'utf8')
  } catch {
    // None, as after a stop.
  }
  const read = readPair(result)
  const again = pairEnd(read?.outcome.what === was.outcome?.what ? read : null, result, account)
  return { next: again.next, outcome: again.outcome as unknown as Record<string, unknown> }
}

// The run as it left itself, or why it cannot be gone on from.
export function readPrior(data: string, runId: string): Prior | { refused: string } {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(runId)) return { refused: `"${runId}" is not a run id` }
  const reg = obj(json(path.join(runsDir(data), `${runId}.json`)))
  if (!reg || typeof reg.runDir !== 'string') return { refused: `no run ${runId} is registered under ${runsDir(data)}` }
  // Its own folder, or the copy kept in the data folder once that folder is gone (keep.ts).
  const runDir = runFolderNow(data, runId, reg.runDir)
  let text: string
  try {
    text = fs.readFileSync(path.join(runDir, JOURNAL_FILE), 'utf8')
  } catch {
    return { refused: `run ${runId} has no journal in ${runDir}` }
  }
  const lines = readJournal(text)
  const start = lines.find((l) => l.type === 'run_start')
  const end = lines.find((l) => l.type === 'run_end')
  if (!start || typeof start.script !== 'string' || typeof start.cwd !== 'string') return { refused: `run ${runId}'s journal has no start that can be read` }
  if (!end) return { refused: `run ${runId} has no end: it is running, or it died. See it with "npm run engine -- clear ${runId}"` }
  if (end.how === 'precondition' || !lines.some((l) => l.type === 'preflight_ok')) return { refused: `run ${runId} stopped at precondition and never began: mend what it named and start it again with run` }
  const { results, bad } = resultsOf(lines)
  const seatMap = obj(json(path.join(runDir, KEPT_SEATS)))
  const result = json(path.join(runDir, 'result.json'))
  // The name in the script's own meta, as the run wrote it, or its file's name when it wrote none.
  const trail = lines.find((l) => l.type === 'workflow_start')?.trail
  const root = typeof trail === 'string' ? trail : path.basename(start.script.replaceAll('\\', '/')).replace(/\.js$/, '')
  const review = root === REVIEW && end.how === 'returned'
  const pair = isPairScript(start.script)
  const { next, outcome } = review ? againOf(end, result, fs.existsSync(path.join(runDir, 'result.json'))) : pair && end.how === 'returned' ? pairAgain(end, result, runDir) : readingOf(end)
  const never = pair ? endedForGood(lines) : null
  return {
    runId, runDir, script: start.script, scriptHash: typeof start.scriptHash === 'string' ? start.scriptHash : null, cwd: start.cwd,
    cap: typeof start.cap === 'number' ? start.cap : 0,
    paid: lines.filter((l) => l.type === 'agent_reserved').length,
    how: String(end.how), ...(typeof end.reason === 'string' && end.reason ? { reason: end.reason } : {}), next, outcome,
    args: json(path.join(runDir, KEPT_ARGS)), seatMap: seatMap as SeatMap | null, launch: obj(start.launch),
    result, results, failed: bad.size, root, ...(review && !outcome ? { unread: true } : {}), ...(pair ? { pair } : {}), ...(never ? { never } : {}),
    finish: obj(end.finish) ? (end.finish as unknown as Finish) : undefined,
  }
}

// Is this commit the one the args name? Not when either is not said.
const named = (args: unknown, sha: unknown): boolean => {
  const head = obj(args)?.head
  return typeof head === 'string' && head.trim() !== '' && typeof sha === 'string' && sha.toLowerCase().startsWith(head.trim().toLowerCase())
}

// Where a review's branch went past the head its args name: the commit its fix pass left, or the one
// that was checked out as it ended. Null when nothing says it did. `fixed`: a fix pass left a commit.
export function branchMoved(p: Pick<Prior, 'args' | 'outcome' | 'result'>): { to: string | null; fixed: boolean } | null {
  const commits = obj(p.result)?.fixCommits
  const of = p.outcome?.head
  // Only a whole sha names a commit.
  const past = typeof of === 'string' && /^([0-9a-f]{40}|[0-9a-f]{64})$/i.test(of) && !named(p.args, of)
  const fixed = past || (Array.isArray(commits) && commits.length > 0)
  const out = p.outcome?.checkedOut
  if (typeof out === 'string') return { to: out, fixed }
  return fixed ? { to: past ? of : null, fixed } : null
}

// `fresh`: the run is a new review, so it is checked as a first launch is: on the head its args name,
// in a clean tree.
export type Plan = { args: unknown; replay: boolean; says: string[]; fresh?: boolean }

// ---------- decisions ----------

export type Decision = { item: string; decision: string; reason: string }
const DECISIONS = ['fix', 'stands', 'verified']

// `--decide <item>=<fix|stands|verified>:<reason>`. What is wrong is said without the reason: it is a
// person's own words.
export function decisionIn(text: string): Decision {
  const m = /^([^=]*)=([^:]*):([\s\S]*)$/.exec(text)
  if (!m) throw new Error('--decide needs "<item>=<fix|stands|verified>:<reason>"')
  return { item: (m[1] as string).trim(), decision: (m[2] as string).trim(), reason: (m[3] as string).trim() }
}

// The items a stop of the kit's task takes a decision on, or null when it takes none: what a ruler escalated,
// and nothing else. At a fixer's round none (tare 1.7.26, the fix loop of sdd-task.js): the kit puts what is
// open in that round into the same `parked` as what was parked before it, with nothing to tell them apart, so
// what a ruling there would close cannot be named. That answer is written into the args.
// A copy is in server/src/left.ts, and a test holds the two to each other.
export function decidable(name: string | null, p: Pick<Prior, 'how' | 'next' | 'outcome' | 'result'>): string[] | null {
  if ((name !== 'sdd-task' && name !== 'sdd-wave') || p.how !== 'returned' || p.next !== 'answer') return null
  if (p.outcome?.stopPoint !== 'ruler-concerns' && p.outcome?.stopPoint !== 'ruler-review') return null
  const all = [...new Set(escalatedIn(name, p).map((f) => f.id))].filter((id) => id !== '')
  return all.length ? all : null
}

function escalatedIn(name: string | null, p: Pick<Prior, 'result'>): Array<{ id: string; whole: string }> {
  const stop = name === 'sdd-wave' ? obj(obj(p.result)?.stop) : obj(p.result)
  return (Array.isArray(stop?.escalated) ? stop.escalated : []).map((x) => ({ id: String(obj(x)?.item ?? '').replace(/^\[|\]$/g, '').trim(), whole: JSON.stringify(x) }))
}

// Why its kept result is not gone by: it says another end than the run's journal. Null when it does not. What
// the journal of an older run does not say is not compared, and a result that is gone says nothing. A wave's
// task is held to it where it is used.
const END = ['what', 'stopPoint', 'questions', 'escalated', 'parked'] as const
function otherEnd(name: string | null, p: Prior): string | null {
  if ((name !== 'sdd-task' && name !== 'sdd-wave') || p.how !== 'returned' || !p.outcome || !obj(p.result)) return null
  const [said, kept] = [p.outcome, readResult(name, p.result)?.outcome]
  const off = END.find((k) => said[k] !== undefined && String(said[k]) !== String(kept?.[k]))
  return off ? `run ${p.runId}'s result does not say the end that its journal says (${off}): see ${path.join(p.runDir, 'result.json')}, write the new args and pass --args` : null
}

// Why these decisions are not the ones the stop asks for, or null.
function undecided(name: string | null, p: Prior, given: Decision[]): string | null {
  const items = decidable(name, p)
  if (!items) return `run ${p.runId} left nothing that --decide settles`
  const other = otherEnd(name, p)
  if (other !== null) return other
  const twice = escalatedIn(name, p).find((f, _, all) => f.id !== '' && all.some((g) => g.id === f.id && g.whole !== f.whole))
  if (twice) return `${twice.id} comes twice, with other words: what is decided is not clear. Rule on it in the args, from ${path.join(p.runDir, 'result.json')}, and pass --args`
  for (const [i, d] of given.entries()) {
    if (!items.includes(d.item)) return `run ${p.runId} left no item "${d.item}": it left ${items.join(', ')}`
    if (given.findIndex((x) => x.item === d.item) !== i) return `${d.item} is decided twice`
    if (!DECISIONS.includes(d.decision)) return `${d.item}: a decision is one of ${DECISIONS.join(', ')}`
    if (!d.reason) return `${d.item}: a decision needs its reason`
  }
  const out = items.filter((id) => !given.some((d) => d.item === id))
  return out.length ? `every item is decided at once, and ${out.join(', ')} ${out.length === 1 ? 'is' : 'are'} left out` : null
}

// The kit takes one answer alone as well as a list of them.
const answersIn = (v: unknown): unknown[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v])

// The args the next run is given. `name`: which of the kit's scripts the script is, 'brief' for the
// engine's own brief workflow, 'pair' for its pair, or null.
// `head`: the checkout's HEAD now. Pure.
export function planOf(name: string | null, p: Prior, o: { answers: string[]; decisions?: Decision[]; args?: unknown; head: string | null }): Plan | { refused: string } {
  const a = obj(p.args)
  const decisions = o.decisions ?? []
  if (o.args !== undefined) {
    if (decisions.length) return { refused: '--decide adds to the kept args; with --args the decisions go in that file' }
    if (o.answers.length) return { refused: '--answer adds to the kept args; with --args the answers go in that file' }
    // A review that is over, approved or not, is never answered from its journal. One that left findings
    // is over too once the args name another head: at the same one, a decision on a finding still counts.
    const moved = p.next === 'adjudicate' && obj(o.args)?.head !== a?.head
    if (p.how === 'returned' && (p.next === 'fresh-review' || p.unread || moved || ((name === REVIEW || p.root === REVIEW) && p.next === 'nothing'))) {
      const answered = obj(o.args)?.answers
      return {
        args: o.args, replay: false, fresh: true,
        says: ['the args are the ones given with --args', 'a fresh review: nothing is answered from the run before', ...(Array.isArray(answered) && answered.length ? ["the args carry answers: a decision in them goes to this review's own findings, by id"] : [])],
      }
    }
    return { args: o.args, replay: true, says: ['the args are the ones given with --args'] }
  }
  if (p.how === 'returned' && p.next === 'nothing') return { refused: `run ${p.runId} is complete: nothing is left to go on with` }
  if (name === PAIR) {
    if (p.never) return { refused: `run ${p.runId}: ${p.never}` }
    // At a stop its result says by itself whether an answer goes anywhere.
    const takes = p.how === 'returned' && p.outcome?.what === 'stopped' && obj(p.result)?.answer === true
    const stop = typeof p.outcome?.stopPoint === 'string' ? p.outcome.stopPoint : null
    if (p.how === 'returned' && p.outcome?.what !== 'stopped') return { refused: `run ${p.runId} is parked, and a pair does not go on from there. What it came to is in ${path.join(p.runDir, ACCOUNT_FILE)}: take the branch as it is, or start a new pair` }
    if (!o.answers.length) {
      if (p.how !== 'returned' || p.failed > 0) return { args: p.args, replay: true, says: ['the same args as the run before'] }
      return { refused: takes ? `run ${p.runId} stopped at ${stop} and waits for an answer: with the same args it would stop there again. Pass --answer "<text>"` : `run ${p.runId} ended where nothing goes on from: start a new pair` }
    }
    if (!takes || !a || stop === null) return { refused: `run ${p.runId} takes no answer where it ended${p.failed > 0 || p.how !== 'returned' ? ': go on without one' : ''}` }
    return { args: { ...a, answers: [...answersIn(a.answers), { at: stop, text: o.answers.join('\n\n') }] }, replay: true, says: [`the answer goes in at ${stop}`] }
  }
  const wrong = decisions.length ? undecided(name, p, decisions) : o.answers.length || p.next === 'new-wave' ? otherEnd(name, p) : null
  if (wrong !== null) return { refused: wrong }

  if (p.next === 'new-wave') {
    const r = obj(p.result)
    const tasks = a && Array.isArray(a.tasks) ? a.tasks.map(obj) : null
    // With no list in the result, a task that is complete would be paid for again.
    if (name !== 'sdd-wave' || !a || !r || !tasks || !Array.isArray(r.tasks)) return { refused: `run ${p.runId} wants a new wave, and its args or result cannot be read as a wave's: write the new args and pass --args` }
    if (o.answers.length) return { refused: `run ${p.runId} left a task parked or a child that threw: that is ruled on, not answered. Go on without --answer for the tasks not done` }
    const status = new Map(r.tasks.map(obj).map((t) => [String(t?.task), t?.status]))
    // A wave lists each task it came to, the last one too. One it leaves out may be complete.
    const lost = tasks.slice(0, tasks.findIndex((t) => String(t?.task) === String(p.outcome?.task)) + 1).find((t) => !status.has(String(t?.task)))
    if (lost) return { refused: `run ${p.runId}'s result leaves out task ${String(lost.task)}, which it had come to: write the new args and pass --args` }
    const closed = (t: Record<string, unknown> | null): boolean => ['complete', 'parked'].includes(String(status.get(String(t?.task))))
    const left = tasks.filter((t) => !closed(t))
    const parked = tasks.filter((t) => status.get(String(t?.task)) === 'parked').map((t) => t?.task)
    const ruleOn = parked.length ? `task ${parked.join(', ')} stays parked: rule on it from ${path.join(p.runDir, 'result.json')}` : null
    if (!left.length) return { refused: `run ${p.runId} has no task left to run${ruleOn ? `; ${ruleOn}` : ''}` }
    const base = o.head ?? (typeof r.head === 'string' ? r.head : null)
    if (!base) return { refused: 'the checkout has no HEAD that can be read, and the wave returned none' }
    const names = new Set(left.map((t) => String(t?.task)))
    const answers = Object.fromEntries(Object.entries(obj(a.answers) ?? {}).filter(([k]) => names.has(k)))
    const carried = Array.isArray(r.carried) ? r.carried : a.carried
    const args: Record<string, unknown> = { ...a, tasks: left, base, ...(carried === undefined ? {} : { carried }) }
    if (Object.keys(answers).length) args.answers = answers
    else delete args.answers
    return {
      args, replay: false,
      says: [`a new wave: task ${left.map((t) => t?.task).join(', ')}, from HEAD ${base.slice(0, 12)}, with ${Array.isArray(carried) ? carried.length : 0} carried line(s)`, ...(ruleOn ? [ruleOn] : [])],
    }
  }

  // One whose result cannot be read is no more to be answered from its journal than one that says so.
  if (p.how === 'returned' && (p.next === 'fresh-review' || p.unread)) {
    if (o.answers.length) return { refused: `run ${p.runId} wants a fresh review, which no answer stands in for: go on without --answer` }
    if (!a) return { refused: `run ${p.runId}'s args cannot be read: write them for a fresh review and pass --args` }
    // The review reads the head its args name, whatever is checked out.
    if (o.head && typeof a.head === 'string' && a.head.trim() && !named(a, o.head)) return { refused: `HEAD is ${o.head.slice(0, 12)} and run ${p.runId}'s args name ${a.head.trim().slice(0, 12)}: a fresh review with them would review the old head. Write the args for the new one and pass --args` }
    // A decision is by a finding's id, and a fresh review gives its own findings the same ids.
    const { answers: _, ...args } = a
    return { args, replay: false, fresh: true, says: ['a fresh review, with the same args and none of the answers: nothing is answered from the run before'] }
  }
  // As at a stop, only a call that failed can bring the same args further, and only while no fix is
  // committed: after one, the calls answered from the journal speak of the commit before it.
  if (p.how === 'returned' && p.next === 'adjudicate' && (o.answers.length || p.failed === 0 || branchMoved(p) || (o.head !== null && !named(a, o.head)))) {
    return { refused: `run ${p.runId} is a review that was not approved: it left ${String(p.outcome?.residual ?? 'its')} finding(s), and the same args cannot settle them. Rule on each: ${path.join(p.runDir, 'result.json')}. To review a new head, pass the args that name it as --args` }
  }

  const at = p.outcome?.what === 'stopped' && typeof p.outcome.stopPoint === 'string' ? p.outcome.stopPoint : null
  const items = decidable(name, p)
  const howTo = items ? `--decide "<item>=<fix|stands|verified>:<reason>" for each of ${items.join(', ')}` : null
  if (!o.answers.length && !decisions.length) {
    // Every call would be answered from the run before, and the script would stop where it did.
    // Not so when a call failed there: that one is made again, and the script may get past it.
    if (p.how === 'returned' && p.next === 'answer' && p.failed === 0) return { refused: `run ${p.runId} stopped${at ? ` at ${at}` : ''} and waits for an answer: with the same args it would stop there again. Pass ${p.root === REVIEW ? '' : `${howTo ?? '--answer "<text>"'}, or `}the args with the answer in them as --args` }
    return { args: p.args, replay: true, says: ['the same args as the run before'] }
  }
  if (!a || !at) return { refused: `run ${p.runId} did not stop at a point an answer goes to` }
  // At a fixer round a ruling is wanted on what is open, and not words alone.
  if (/^fixer-r/.test(at)) return { refused: `run ${p.runId} stopped at ${at}: its answer is a ruling with a decision for each item. Write it into the args and pass --args` }
  const entries = decisions.length ? [{ at, ...(o.answers.length ? { text: o.answers.join('\n\n') } : {}), decisions }] : o.answers.map((text) => ({ at, text }))
  const added = `${decisions.length ? `${decisions.length} decision(s)${o.answers.length ? ' and an answer' : ''}` : `${entries.length} answer(s)`} added`
  if (name === 'sdd-task') {
    return { args: { ...a, answers: [...answersIn(a.answers), ...entries] }, replay: true, says: [`${added} at ${at}`] }
  }
  if (name === 'sdd-wave') {
    const task = p.outcome?.task
    if (typeof task !== 'number' && typeof task !== 'string') return { refused: `run ${p.runId} does not say which task stopped` }
    const stop = obj(obj(p.result)?.stop)
    if (stop && String(stop.task) !== String(task)) return { refused: `run ${p.runId}'s journal says task ${task} stopped, and its result says ${stop.task === undefined ? 'no task' : `task ${String(stop.task)}`}: which one this is for is not clear` }
    const all = obj(a.answers) ?? {}
    return { args: { ...a, answers: { ...all, [String(task)]: [...answersIn(all[String(task)]), ...entries] } }, replay: true, says: [`${added} for task ${task} at ${at}`] }
  }
  if (name === 'brief') {
    // One answer is one more call: answers given together go to the seat as one.
    const before = Array.isArray(a.answers) ? a.answers : []
    return { args: { ...a, answers: [...before, { at, text: o.answers.join('\n\n') }] }, replay: true, says: [`the answer goes to the seat that stopped at ${at}, with the brief and what it said; its call${before.length ? 's' : ''} before ${before.length ? 'are' : 'is'} answered from the run before`] }
  }
  return { refused: 'an answer can be added for the kit\'s task and wave scripts and a brief only: for any other script write the args and pass --args' }
}
