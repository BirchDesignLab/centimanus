// What a run that goes on from another is started with, worked out from what that run left in
// its own folder: its journal, its kept args and seats, and its result. Reads only; main.ts
// starts the run.
//
// Three ways on, by what the run before came to:
// - It stopped, was capped, was ended, or its script threw: the same args, with any answers
//   added, and its calls answered from its journal until the first one that differs (runtime.ts).
//   This is the kit's own way of answering a stop: every arg the same, the answer appended, and
//   earlier calls replayed (sdd-task.js and sdd-wave.js, their header comments, read 12-14-26).
// - A wave left a task parked, or a child threw: a new wave of the tasks not done, from the
//   checkout's HEAD, with the carried lines the wave returned. Nothing is replayed.
// - Other args, given whole with --args: calls made the same way before are still not made again.

import fs from 'node:fs'
import path from 'node:path'
import { JOURNAL_FILE, readJournal } from './journal.ts'
import { runFolderNow } from './keep.ts'
import { runsDir } from './paths.ts'
import { KEPT_ARGS, KEPT_SEATS } from './preflight.ts'
import type { SeatMap } from './runtime.ts'
import { COMMITTER_LABEL, reportCommit } from './seatcommit.ts'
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
  next: string | null // what its reader said to do next, when one knew the result
  outcome: Record<string, unknown> | null
  args: unknown
  seatMap: SeatMap | null
  launch: Record<string, unknown> | null // null for a run made before launches were kept
  result: unknown
  results: Map<string, unknown> // what each call that came back well returned, by key
  failed: number // calls whose last attempt failed: a run with the same args makes those again
  finish?: Finish | undefined // what a brief's calls came to in the tree, when it said (seatcommit.ts)
}

const obj = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)
const json = (file: string): unknown => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

// Replay the reply the script got. A successful seat_commit carries that reply. A failed one
// carries only the reason, so apply it to the committer's original reply again.
export function resultsOf(lines: Record<string, unknown>[]): { results: Map<string, unknown>; bad: Set<string> } {
  const results = new Map<string, unknown>()
  const bad = new Set<string>()
  for (const l of lines) {
    if (typeof l.key !== 'string') continue
    if ((l.type === 'agent_end' && l.ok === true) || l.type === 'agent_replayed') {
      results.set(l.key, l.output)
      bad.delete(l.key)
    } else if (l.type === 'agent_end') bad.add(l.key)
    else if (l.type === 'seat_commit' && results.has(l.key)) {
      if (l.ok === true && 'output' in l) results.set(l.key, l.output)
      else if (l.ok === false && typeof l.why === 'string' && typeof l.label === 'string' && COMMITTER_LABEL.test(l.label)) {
        results.set(l.key, reportCommit(results.get(l.key), { committed: false, why: l.why }))
      }
    }
  }
  return { results, bad }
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
  return {
    runId, runDir, script: start.script, scriptHash: typeof start.scriptHash === 'string' ? start.scriptHash : null, cwd: start.cwd,
    cap: typeof start.cap === 'number' ? start.cap : 0,
    paid: lines.filter((l) => l.type === 'agent_reserved').length,
    how: String(end.how), next: typeof end.next === 'string' ? end.next : null, outcome: obj(end.outcome),
    args: json(path.join(runDir, KEPT_ARGS)), seatMap: seatMap as SeatMap | null, launch: obj(start.launch),
    result: json(path.join(runDir, 'result.json')), results, failed: bad.size,
    finish: obj(end.finish) ? (end.finish as unknown as Finish) : undefined,
  }
}

export type Plan = { args: unknown; replay: boolean; says: string[] }

// The args the next run is given. `name`: which of the kit's scripts the script is, 'brief' for the
// engine's own brief workflow, or null.
// `head`: the checkout's HEAD now. Pure.
export function planOf(name: string | null, p: Prior, o: { answers: string[]; args?: unknown; head: string | null }): Plan | { refused: string } {
  if (o.args !== undefined) {
    if (o.answers.length) return { refused: '--answer adds to the kept args; with --args the answers go in that file' }
    return { args: o.args, replay: true, says: ['the args are the ones given with --args'] }
  }
  const a = obj(p.args)
  if (p.how === 'returned' && p.next === 'nothing') return { refused: `run ${p.runId} is complete: nothing is left to go on with` }

  if (p.next === 'new-wave') {
    const r = obj(p.result)
    const tasks = a && Array.isArray(a.tasks) ? a.tasks.map(obj) : null
    if (name !== 'sdd-wave' || !a || !r || !tasks) return { refused: `run ${p.runId} wants a new wave, and its args or result cannot be read as a wave's: write the new args and pass --args` }
    if (o.answers.length) return { refused: `run ${p.runId} left a task parked or a child that threw: that is ruled on, not answered. Go on without --answer for the tasks not done` }
    const status = new Map((Array.isArray(r.tasks) ? r.tasks : []).map(obj).map((t) => [String(t?.task), t?.status]))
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

  const at = p.outcome?.what === 'stopped' && typeof p.outcome.stopPoint === 'string' ? p.outcome.stopPoint : null
  if (!o.answers.length) {
    // Every call would be answered from the run before, and the script would stop where it did.
    // Not so when a call failed there: that one is made again, and the script may get past it.
    if (p.how === 'returned' && p.next === 'answer' && p.failed === 0) return { refused: `run ${p.runId} stopped${at ? ` at ${at}` : ''} and waits for an answer: with the same args it would stop there again. Pass --answer "<text>", or the args with the answer in them as --args` }
    return { args: p.args, replay: true, says: ['the same args as the run before'] }
  }
  if (!a || !at) return { refused: `run ${p.runId} did not stop at a point an answer goes to` }
  // The kit takes text at a fixer round only as a no-code ruling, with decisions for each item.
  if (/^fixer-r/.test(at)) return { refused: `run ${p.runId} stopped at ${at}: its answer is a ruling with a decision for each item. Write it into the args and pass --args` }
  const entries = o.answers.map((text) => ({ at, text }))
  if (name === 'sdd-task') {
    const before = a.answers === undefined || a.answers === null ? [] : Array.isArray(a.answers) ? a.answers : [a.answers]
    return { args: { ...a, answers: [...before, ...entries] }, replay: true, says: [`${entries.length} answer(s) added at ${at}`] }
  }
  if (name === 'sdd-wave') {
    const task = p.outcome?.task
    if (typeof task !== 'number' && typeof task !== 'string') return { refused: `run ${p.runId} does not say which task stopped` }
    const all = obj(a.answers) ?? {}
    const before = Array.isArray(all[String(task)]) ? (all[String(task)] as unknown[]) : []
    return { args: { ...a, answers: { ...all, [String(task)]: [...before, ...entries] } }, replay: true, says: [`${entries.length} answer(s) added for task ${task} at ${at}`] }
  }
  if (name === 'brief') {
    // One answer is one more call: answers given together go to the seat as one.
    const before = Array.isArray(a.answers) ? a.answers : []
    return { args: { ...a, answers: [...before, { at, text: o.answers.join('\n\n') }] }, replay: true, says: [`the answer goes to the seat that stopped at ${at}, with the brief and what it said; its call${before.length ? 's' : ''} before ${before.length ? 'are' : 'is'} answered from the run before`] }
  }
  return { refused: 'an answer can be added for the kit\'s task and wave scripts and a brief only: for any other script write the args and pass --args' }
}
