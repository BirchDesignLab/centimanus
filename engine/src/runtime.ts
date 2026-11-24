// Runs a workflow script outside any vendor's app. The script is handed the functions Claude
// Code's Workflow tool gives it (agent, parallel, pipeline, phase, log, workflow) and `args`, and
// each agent() call is one headless run of a seat. Everything that happens goes into the run's
// journal; nothing is added to a script's prompts.

import fs from 'node:fs'
import path from 'node:path'
import { Journal, hashOf, keyOf } from './journal.ts'
import { loadWorkflow } from './load.ts'
import type { Seat, SeatResult } from './seats/types.ts'

// Which seat runs an agent, chosen by the label the script gives it: an exact label first, then
// the longest `prefix*` that fits, then the default. A rule may also replace the model or effort
// the script asked for; a seat that is not Claude ignores the script's Claude model.
export type SeatRule = { seat: string; model?: string; effort?: string }
export type SeatMap = { default?: SeatRule; rules?: Record<string, SeatRule> }

export type AgentOpts = { label?: string; model?: string; effort?: string; schema?: unknown; phase?: string; [k: string]: unknown }

export type RunSpec = {
  runId: string
  script: string
  args: unknown
  argsFile: string | null
  seats: Record<string, Seat>
  seatMap: SeatMap
  // The most paid attempts this run may make. Reached, the run ends; the script is told nothing.
  cap: number
  runDir: string
  cwd: string
  extraDirs: string[]
  timeoutMs: number
  say: (line: string) => void
}

export type RunEnd =
  | { how: 'returned'; result: unknown }
  | { how: 'threw'; error: string }
  | { how: 'precondition'; reasons: string[] }
  | { how: 'capped' }

export function ruleFor(map: SeatMap, label: string): SeatRule {
  const rules = map.rules ?? {}
  const exact = rules[label]
  if (exact) return exact
  const prefix = Object.keys(rules)
    .filter((k) => k.endsWith('*') && label.startsWith(k.slice(0, -1)))
    .sort((a, b) => b.length - a.length)[0]
  return (prefix ? rules[prefix] : undefined) ?? map.default ?? { seat: 'claude' }
}

// What is wrong with a launch before anything is paid for. Slice 1's task 2 widens this.
export function launchReasons(o: Pick<RunSpec, 'seats' | 'seatMap' | 'cap' | 'script'>): string[] {
  const reasons: string[] = []
  if (!fs.existsSync(o.script)) reasons.push(`the script does not exist: ${o.script}`)
  if (!Number.isInteger(o.cap) || o.cap < 1) reasons.push('the cap on paid attempts must be a whole number of 1 or more')
  const rules: Array<[string, SeatRule]> = [['default', o.seatMap.default ?? { seat: 'claude' }], ...Object.entries(o.seatMap.rules ?? {})]
  for (const [name, rule] of rules) if (!o.seats[rule.seat]) reasons.push(`the seat map's rule "${name}" names a seat that does not exist: "${rule.seat}"`)
  return reasons
}

const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 40)
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
// A call the engine will not make is never answered: the script is not handed a null it would
// read as an agent's failure.
const hang = () => new Promise<never>(() => {})

type State = {
  o: RunSpec
  journal: Journal
  reserved: number // paid attempts written down, against the cap
  calls: number // agent calls, for folder names and default labels
  capped: boolean
  running: Set<Promise<unknown>>
  ended: () => void
}

export async function run(o: RunSpec): Promise<RunEnd> {
  const journal = new Journal(o.runDir)
  const scriptHash = fs.existsSync(o.script) ? hashOf(fs.readFileSync(o.script)) : null
  journal.write('run_start', { runId: o.runId, script: o.script, scriptHash, cwd: o.cwd, argsFile: o.argsFile, seatMap: o.seatMap, cap: o.cap, pid: process.pid })

  const reasons = launchReasons(o)
  if (reasons.length) {
    journal.write('preflight_failed', { reasons })
    journal.write('run_end', { how: 'precondition' })
    for (const r of reasons) o.say(`stopped at precondition: ${r}`)
    return { how: 'precondition', reasons }
  }

  let ended!: () => void
  const cappedEnd = new Promise<void>((done) => (ended = done))
  const st: State = { o, journal, reserved: 0, calls: 0, capped: false, running: new Set(), ended }

  const script: Promise<RunEnd> = runWorkflow(st, o.script, o.args, 0, '', 0).then(
    (result) => ({ how: 'returned', result }),
    (e: unknown) => ({ how: 'threw', error: e instanceof Error ? (e.stack ?? e.message) : String(e) }),
  )
  let end = await Promise.race([script, cappedEnd.then((): RunEnd => ({ how: 'capped' }))])
  // Calls the script did not wait for are still paid for: their ends go in before the run's.
  while (st.running.size) await Promise.allSettled([...st.running])
  if (st.capped) end = { how: 'capped' }

  // The result is kept whole, and before the run's last line.
  if (end.how === 'returned') fs.writeFileSync(path.join(o.runDir, 'result.json'), JSON.stringify(end.result ?? null, null, 2))
  if (end.how === 'threw') fs.writeFileSync(path.join(o.runDir, 'result.json'), JSON.stringify({ error: end.error }, null, 2))
  journal.write('run_end', end.how === 'threw' ? { how: end.how, error: end.error } : { how: end.how })
  return end
}

// Runs one workflow script. The functions it is handed are the whole runtime.
async function runWorkflow(st: State, scriptPath: string, args: unknown, depth: number, parent: string, ordinal: number): Promise<unknown> {
  const { o, journal } = st
  const wf = await loadWorkflow(scriptPath)
  const name = wf.meta?.name ?? path.basename(scriptPath)
  const here = parent ? `${parent}/${name}#${ordinal}` : name
  const pad = '  '.repeat(depth)
  const seen = new Map<string, number>()
  let children = 0
  const task = args !== null && typeof args === 'object' ? (args as { task?: unknown }).task : undefined
  const named = typeof task === 'number' || typeof task === 'string' ? { task } : {}
  journal.write('workflow_start', { trail: here, script: scriptPath, scriptHash: wf.hash, ...named })

  const log = (m: unknown): void => {
    journal.write('log', { trail: here, message: String(m) })
    o.say(`${pad}  ${String(m)}`)
  }
  const phase = (title: unknown): void => {
    journal.write('phase', { trail: here, title: String(title) })
    o.say(`${pad}# ${String(title)}`)
  }

  const cap = (): void => {
    if (!st.capped) {
      st.capped = true
      journal.write('capped', { cap: o.cap })
      o.say(`the cap of ${o.cap} paid attempt(s) is reached: the run ends once the calls already started are back`)
    }
    // Let whatever a returning call wakes in the script run before the run is ended.
    if (st.running.size === 0) setImmediate(st.ended)
  }

  const agent = (prompt: string, opts: AgentOpts = {}): Promise<unknown> => {
    // No await between the check and the count: two branches cannot both take the last attempt.
    if (st.capped || st.reserved >= o.cap) {
      cap()
      return hang()
    }
    st.reserved += 1
    const n = ++st.calls
    const label = String(opts.label ?? `agent-${n}`)
    const same = `${label}\u0000${prompt}`
    const nth = seen.get(same) ?? 0
    seen.set(same, nth + 1)
    const key = keyOf(here, label, String(prompt), nth)
    const rule = ruleFor(o.seatMap, label)
    const seat = o.seats[rule.seat] as Seat // launchReasons saw every rule's seat
    const model = rule.model ?? (seat.name === 'claude' ? opts.model : undefined)
    const effort = rule.effort ?? opts.effort
    const attempt = 1
    const outDir = path.join(o.runDir, 'agents', `${String(n).padStart(2, '0')}-${safe(label)}`)
    // A paid call is written down before it is started.
    journal.write('agent_reserved', { key, trail: here, label, phase: opts.phase, seat: seat.name, model, effort, attempt, outDir })
    o.say(`${pad}> ${label}  [${seat.name}${model ? ` ${model}` : ''}${effort ? `/${effort}` : ''}]`)

    const call = (async (): Promise<unknown> => {
      let res: SeatResult
      try {
        res = await seat.run({
          label,
          prompt: String(prompt),
          schema: opts.schema,
          cwd: o.cwd,
          model,
          effort,
          writable: true,
          extraDirs: o.extraDirs,
          outDir,
          timeoutMs: o.timeoutMs,
          onStart: (pid) => journal.write('agent_start', { key, attempt, pid, startedAt: new Date().toISOString() }),
          onSession: (session) => journal.write('agent_session', { key, session }),
        })
      } catch (e) {
        // A seat that breaks is a failed call. The engine does not throw into the script.
        res = { ok: false, output: null, session: null, usage: null, costUsd: null, ms: 0, denials: 0, started: false, error: `the seat broke: ${message(e)}` }
      }
      journal.write('agent_end', {
        key, attempt, ok: res.ok, usageKnown: res.usage !== null, usage: res.usage, costUsd: res.costUsd, ms: res.ms, denials: res.denials,
        error: res.error, output: res.ok ? res.output : null,
      })
      const u = res.usage
      const used = u ? `in ${u.input} / cache write ${u.cacheWrite} / out ${u.output} (cache read ${u.cacheRead})` : 'usage not reported'
      o.say(`${pad}< ${label}  ${res.ok ? 'ok' : `FAILED: ${res.error}`}  ${Math.round(res.ms / 1000)}s  ${used}${res.denials ? `  ${res.denials} refused` : ''}`)
      // A failed agent returns nothing; the script decides what that means.
      return res.ok ? res.output : null
    })()
    st.running.add(call)
    return call.finally(() => {
      st.running.delete(call)
      if (st.capped && st.running.size === 0) setImmediate(st.ended)
    })
  }

  // A branch the script itself makes throw becomes a null and does not take the others down.
  const parallel = (thunks: Array<() => Promise<unknown>>): Promise<unknown[]> =>
    Promise.all(thunks.map((t) => Promise.resolve().then(t).catch((e: unknown) => {
      log(`a parallel branch threw: ${message(e)}`)
      return null
    })))

  // Each item goes through the stages in order; items run side by side.
  const pipeline = (items: unknown[], ...stages: Array<(x: unknown, item: unknown, i: number) => Promise<unknown>>): Promise<unknown[]> =>
    Promise.all(items.map(async (item, i) => {
      let x: unknown = item
      try {
        for (const stage of stages) x = await stage(x, item, i)
        return x
      } catch (e) {
        log(`pipeline item ${i} threw: ${message(e)}`)
        return null
      }
    }))

  const workflow = (ref: { scriptPath?: string }, a: unknown): Promise<unknown> => {
    if (!ref?.scriptPath) throw new Error('workflow(): only { scriptPath } is supported')
    return runWorkflow(st, ref.scriptPath, a, depth + 1, here, ++children)
  }

  try {
    const result = await wf.run(agent, parallel, phase, log, args, workflow, pipeline)
    journal.write('workflow_end', { trail: here, script: scriptPath, scriptHash: wf.hash, ...named, how: 'returned' })
    return result
  } catch (e) {
    journal.write('workflow_end', { trail: here, script: scriptPath, scriptHash: wf.hash, ...named, how: 'threw', error: message(e) })
    throw e
  }
}
