// Runs a workflow script outside any vendor's app. The script is handed the functions Claude
// Code's Workflow tool gives it (agent, parallel, pipeline, phase, log, workflow) and `args`, and
// each agent() call is one headless run of a seat. Everything that happens goes into the run's
// journal; nothing is added to a script's prompts.

import fs from 'node:fs'
import path from 'node:path'
import { TOUCH_MS, lockFile, release, take, touch } from './checkout.ts'
import type { Lock } from './checkout.ts'
import { Journal, hashOf, keyOf } from './journal.ts'
import { loadWorkflow } from './load.ts'
import { runsDir } from './paths.ts'
import { spaced } from './post.ts'
import { addedFiles, preflight } from './preflight.ts'
import type { Checked, Guard } from './preflight.ts'
import { readResult } from './reader.ts'
import type { RoomSettings } from './seats/room.ts'
import type { Seat, SeatResult } from './seats/types.ts'

// Which seat runs an agent, chosen by the label the script gives it: an exact label first, then
// the longest `prefix*` that fits, then the default. A rule may also replace the model or effort
// the script asked for; a seat that is not Claude ignores the script's Claude model.
export type SeatRule = { seat: string; model?: string; effort?: string }
// `codex`: what counts as room for Codex, and the rule its seats fall back to, for the whole run,
// when it has none.
export type SeatMap = { default?: SeatRule; rules?: Record<string, SeatRule>; codex?: Partial<RoomSettings> & { fallback?: SeatRule } }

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
  // The most agents at once. Four, until a real wave says otherwise.
  maxAtOnce?: number
  // Ends the run in the ordinary way: the seats it started are ended and their calls come back failed.
  signal?: AbortSignal
  // With a guard the run is checked before anything is paid for, owns its checkout while it runs,
  // and is made known to the inbox. Without one (tests of the runtime alone) only the launch
  // itself is checked.
  guard?: Guard
}

export const MAX_AT_ONCE = 4

export type RunEnd =
  | { how: 'returned'; result: unknown }
  | { how: 'threw'; error: string }
  | { how: 'precondition'; reasons: string[] }
  | { how: 'capped' }
  | { how: 'interrupted' }

export function ruleFor(map: SeatMap, label: string): SeatRule {
  const rules = map.rules ?? {}
  const exact = rules[label]
  if (exact) return exact
  const prefix = Object.keys(rules)
    .filter((k) => k.endsWith('*') && label.startsWith(k.slice(0, -1)))
    .sort((a, b) => b.length - a.length)[0]
  return (prefix ? rules[prefix] : undefined) ?? map.default ?? { seat: 'claude' }
}

// What is wrong with a launch itself, when no guard checks the rest.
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
// A call the engine will not make, or whose run is being ended, is never answered: the script is
// not handed a null it would read as an agent's failure.
const hang = () => new Promise<never>(() => {})

type State = {
  o: RunSpec
  seatMap: SeatMap // as settled at the start
  journal: Journal
  reserved: number // paid attempts written down, against the cap
  calls: number // agent calls, for folder names and default labels
  ending: 'capped' | 'interrupted' | null // the engine is ending the run; no new call is made
  pending: number // calls the script made that have not come back, waiting for a slot included
  flying: number // calls reserved and not yet ended
  active: number // slots in use
  waiting: Array<() => void>
  idle: Array<() => void>
  ended: () => void
  root: string // the top script's own name
}

export async function run(o: RunSpec): Promise<RunEnd> {
  const journal = new Journal(o.runDir)
  const g = o.guard
  const now = g?.now ?? Date.now
  const scriptHash = fs.existsSync(o.script) ? hashOf(fs.readFileSync(o.script)) : null
  journal.write('run_start', { runId: o.runId, script: o.script, scriptHash, cwd: o.cwd, argsFile: o.argsFile, seatMap: o.seatMap, cap: o.cap, pid: process.pid })

  const stop = (reasons: string[]): RunEnd => {
    journal.write('preflight_failed', { reasons })
    journal.write('run_end', { how: 'precondition' })
    for (const r of reasons) o.say(`stopped at precondition: ${r}`)
    return { how: 'precondition', reasons }
  }

  let checked: Checked | null = null
  let lock: Lock | null = null
  if (g) {
    checked = preflight({ script: o.script, args: o.args, seatMap: o.seatMap, cap: o.cap, cwd: o.cwd, runDir: o.runDir, seatNames: Object.keys(o.seats) }, g)
    if (checked.reasons.length) return stop(checked.reasons)
    const top = checked.top as string
    lock = { runId: o.runId, repo: top, runDir: o.runDir, pid: process.pid, startedAt: new Date(now() - process.uptime() * 1000).toISOString(), touchedAt: new Date(now()).toISOString() }
    // Another run can have taken the checkout since it was looked at. Creating the lock settles it.
    if (!take(g.data, lock)) return stop(['the checkout was taken by another run while this one was being checked'])
    register(g.data, o.runId, o.runDir, top, lockFile(g.data, top))
    // From here the inbox can find the run. Each line after this asks it to look, a burst as one.
    const post = g.post
    if (post) {
      const say = spaced(() => post(o.runId))
      journal.onWrite = (line) => (line.type === 'run_end' ? say.now() : say.soon())
    }
    journal.write('preflight_ok', {
      repo: top, head: checked.head, branch: checked.branch, seatMap: checked.seatMap,
      codex: checked.codex, fallback: checked.fallback, sameVendor: checked.sameVendor,
    })
    if (checked.fallback) o.say(`Codex has no room (${checked.codex?.why}): its seats go to the fallback for the whole run${checked.sameVendor ? ', so the checks are same-vendor' : ''}`)
  } else {
    const reasons = launchReasons(o)
    if (reasons.length) return stop(reasons)
  }
  const held = lock
  const beat = held && g ? setInterval(() => touch(g.data, held, now()), TOUCH_MS) : null

  let ended!: () => void
  const engineEnd = new Promise<void>((done) => (ended = done))
  const st: State = { o, seatMap: checked?.seatMap ?? o.seatMap, journal, reserved: 0, calls: 0, ending: null, pending: 0, flying: 0, active: 0, waiting: [], idle: [], ended, root: '' }

  const interrupt = (): void => {
    if (st.ending) return
    st.ending = 'interrupted'
    o.say('the run is being ended: the seats it started are ended first')
    if (st.flying === 0) setImmediate(st.ended)
  }
  if (o.signal?.aborted) interrupt()
  else o.signal?.addEventListener('abort', interrupt, { once: true })

  const script: Promise<RunEnd> = runWorkflow(st, o.script, o.args, 0, '', 0).then(
    (result) => ({ how: 'returned', result }),
    (e: unknown) => ({ how: 'threw', error: e instanceof Error ? (e.stack ?? e.message) : String(e) }),
  )
  let end = await Promise.race([script, engineEnd.then((): RunEnd => ({ how: 'capped' }))])
  // Calls the script did not wait for are still paid for: their ends go in before the run's.
  if (!st.ending && st.pending > 0) await Promise.race([new Promise<void>((done) => st.idle.push(done)), engineEnd])
  if (st.ending) {
    // The seats still out are back, or said they could not be ended, before the run's last line.
    if (st.flying > 0) await engineEnd
    end = { how: st.ending }
  }
  o.signal?.removeEventListener('abort', interrupt)

  // The result is kept whole, and before the run's last line. Then it is read, if a reader knows it.
  if (end.how === 'returned') fs.writeFileSync(path.join(o.runDir, 'result.json'), JSON.stringify(end.result ?? null, null, 2))
  if (end.how === 'threw') fs.writeFileSync(path.join(o.runDir, 'result.json'), JSON.stringify({ error: end.error }, null, 2))
  const reading = end.how === 'returned' ? readResult(st.root, end.result) : null

  // Every file the run's commits added. Reported, not ruled on.
  if (checked?.top && checked.head) {
    const added = addedFiles(checked.top, checked.head, checked.marks)
    journal.write('files_added', added ? { from: checked.head, to: added.to, files: added.files } : { from: checked.head, to: null, files: null })
    for (const f of added?.files.filter((x) => x.mark) ?? []) o.say(`added by a commit, to look at: ${f.path} (${f.mark === 'work' ? 'under a work folder' : 'under scripts/'})`)
  }

  journal.write('run_end', {
    how: end.how,
    ...(end.how === 'threw' ? { error: end.error } : {}),
    ...(reading ? { outcome: reading.outcome, next: reading.next } : {}),
  })
  if (beat) clearInterval(beat)
  if (held && g) release(g.data, held.repo, o.runId)
  return end
}

// Makes a run known to the inbox: one small file, written whole and then moved into place.
function register(data: string, runId: string, runDir: string, repo: string, lock: string): void {
  const dir = runsDir(data)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${runId}.json`)
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ runId, runDir, repo, lock }, null, 2))
  fs.renameSync(`${file}.tmp`, file)
}

// Runs one workflow script. The functions it is handed are the whole runtime.
async function runWorkflow(st: State, scriptPath: string, args: unknown, depth: number, parent: string, ordinal: number): Promise<unknown> {
  const { o, journal } = st
  const wf = await loadWorkflow(scriptPath)
  const name = wf.meta?.name ?? path.basename(scriptPath)
  const here = parent ? `${parent}/${name}#${ordinal}` : name
  if (!parent) st.root = name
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

  const max = o.maxAtOnce ?? MAX_AT_ONCE
  const free = (): void => {
    const next = st.waiting.shift()
    if (next) next()
    else st.active -= 1
  }
  // The call is over as far as the script's count goes.
  const settle = (): void => {
    st.pending -= 1
    if (st.pending === 0) for (const done of st.idle.splice(0)) done()
  }
  const cap = (): void => {
    if (!st.ending) {
      st.ending = 'capped'
      journal.write('capped', { cap: o.cap })
      o.say(`the cap of ${o.cap} paid attempt(s) is reached: the run ends once the calls already started are back`)
    }
    // Let whatever a returning call wakes in the script run before the run is ended.
    if (st.flying === 0) setImmediate(st.ended)
  }

  const agent = async (prompt: string, opts: AgentOpts = {}): Promise<unknown> => {
    st.pending += 1
    // A slot first, so a call that is only waiting its turn has no reservation that "may have run".
    if (st.active < max) st.active += 1
    else await new Promise<void>((go) => st.waiting.push(go))
    // No await between the check and the count: two branches cannot both take the last attempt.
    if (st.ending || st.reserved >= o.cap) {
      cap()
      free()
      settle()
      return hang()
    }
    st.reserved += 1
    st.flying += 1
    const n = ++st.calls
    const label = String(opts.label ?? `agent-${n}`)
    const same = `${label}\u0000${prompt}`
    const nth = seen.get(same) ?? 0
    seen.set(same, nth + 1)
    const key = keyOf(here, label, String(prompt), nth)
    const rule = ruleFor(st.seatMap, label)
    const seat = o.seats[rule.seat] as Seat // the launch check saw every rule's seat
    const model = rule.model ?? (seat.name === 'claude' ? opts.model : undefined)
    const effort = rule.effort ?? opts.effort
    const outDir = path.join(o.runDir, 'agents', `${String(n).padStart(2, '0')}-${safe(label)}`)
    o.say(`${pad}> ${label}  [${seat.name}${model ? ` ${model}` : ''}${effort ? `/${effort}` : ''}]`)

    let res: SeatResult
    for (let attempt = 1; ; attempt++) {
      // A paid call is written down before it is started.
      journal.write('agent_reserved', { key, trail: here, label, phase: opts.phase, seat: seat.name, model, effort, attempt, outDir })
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
          signal: o.signal,
          onStart: (pid) => journal.write('agent_start', { key, attempt, pid, startedAt: new Date().toISOString() }),
          onSession: (session) => journal.write('agent_session', { key, session }),
        })
      } catch (e) {
        // A seat that breaks is a failed call. The engine does not throw into the script.
        res = { ok: false, output: null, session: null, usage: null, costUsd: null, ms: 0, denials: 0, started: true, error: `the seat broke: ${message(e)}` }
      }
      journal.write('agent_end', {
        key, attempt, ok: res.ok, usageKnown: res.usage !== null, usage: res.usage, costUsd: res.costUsd, ms: res.ms, denials: res.denials,
        error: res.error, output: res.ok ? res.output : null,
      })
      // One more try, and only for a process that could not be started at all: nothing ran, so
      // nothing is repeated. Anything else is a failed call, and the script decides.
      if (res.started || attempt > 1 || st.ending || st.reserved >= o.cap) break
      st.reserved += 1
      o.say(`${pad}  ${label} could not be started; trying once more`)
    }
    const u = res.usage
    const used = u ? `in ${u.input} / cache write ${u.cacheWrite} / out ${u.output} (cache read ${u.cacheRead})` : 'usage not reported'
    o.say(`${pad}< ${label}  ${res.ok ? 'ok' : `FAILED: ${res.error}`}  ${Math.round(res.ms / 1000)}s  ${used}${res.denials ? `  ${res.denials} refused` : ''}`)
    st.flying -= 1
    free()
    settle()
    if (st.ending) {
      // The run is ending: the call is in the books.
      if (st.flying === 0) setImmediate(st.ended)
      // A call the engine itself ended tells the script nothing.
      if (st.ending === 'interrupted') return hang()
    }
    // A failed agent returns nothing; the script decides what that means.
    return res.ok ? res.output : null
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
