// The program: the steps of one build and what each needs, a JSON document a session writes and
// the conductor reads on every tick with no model. parseProgram holds it to the shape and returns
// the program or every problem found, as values; it never throws. order puts the steps in an order
// that respects their needs. Pure: no files, no clock, no process. Imports nothing from engine/ or
// server/ (the task-name rule is copied below, not imported).

export type StepKind = 'wave' | 'session' | 'you'
export type NeedKind = 'merged' | 'done' | 'ruled'

// merged:<step> and done:<step> name a step; ruled:<name> names a ruling record, not a step.
export type Need = { kind: NeedKind; name: string }

export type Step = {
  id: string
  kind: StepKind
  needs: Need[]
  what?: string
  // wave and session: the branch whose merged pull request makes the step done.
  branch?: string
  // wave only: the plan's task names joined by commas, as `engine wave --task` takes them.
  tasks?: string
  // wave and session: the paid call's cap.
  cap?: number
  // session only, all optional: the brief file the session is started on, and the vendor that runs
  // it. Provisional with the session command (see sessionCommand in main.ts).
  brief?: string
  on?: 'claude' | 'codex'
  // The engine's own options, as ENGINE_OPTIONS below names them: which kinds take each, and its flag.
  builds?: string
  commit?: string
  model?: string
  effort?: string
  readOnly?: boolean
  web?: boolean
  name?: string
  fallback?: boolean
  wait?: boolean
  timeoutMin?: number
  then?: 'push' | 'pr'
  review?: 'claude' | 'codex' | 'none'
  reviewCap?: number
}

// What a value of an engine option must look like: a non-empty string, true or false (printed as a
// bare flag when true, left out when false), minutes above 0, a whole number of 1 or more, or one of a list.
export type OptionShape = 'text' | 'flag' | 'minutes' | 'count' | readonly string[]
export type EngineOption = { key: keyof Step; flag: string; kinds: readonly ('wave' | 'session')[]; shape: OptionShape }

// The engine's own options a step may name, one row each: the step's field, the flag it is printed
// as, the kinds of step that take it, and the shape of its value. The command builders (main.ts)
// print them in this order, after the command's own parts; parseStep holds each to its shape.
// Shape only: which options go together (--then with --read-only, --fallback with a vendor) is the
// engine's to rule at launch, so that rule lives in one place and cannot drift from this copy.
// Every name says what it does, never which vendor: `on` alone names the vendor, and a step on
// Claude and the same step on Codex take the same options (the engine maps each to its seat).
// A new engine option is one row here, its field on Step, a case in program.test.ts and a line in
// the README. Mirrors parseBrief (engine/src/brief.ts), parseWave (engine/src/wave.ts) and parseRun
// (engine/src/launch.ts), read 12-18-26, the review's two 12-31-26; copied, not imported.
export const ENGINE_OPTIONS: readonly EngineOption[] = [
  { key: 'builds', flag: '--builds', kinds: ['wave'], shape: 'text' },
  { key: 'commit', flag: '--commit', kinds: ['wave'], shape: 'text' },
  { key: 'model', flag: '--model', kinds: ['session'], shape: 'text' },
  { key: 'effort', flag: '--effort', kinds: ['session'], shape: 'text' },
  { key: 'readOnly', flag: '--read-only', kinds: ['session'], shape: 'flag' },
  { key: 'web', flag: '--web', kinds: ['session'], shape: 'flag' },
  { key: 'name', flag: '--name', kinds: ['wave', 'session'], shape: 'text' },
  { key: 'fallback', flag: '--fallback', kinds: ['wave', 'session'], shape: 'flag' },
  { key: 'wait', flag: '--wait', kinds: ['wave', 'session'], shape: 'flag' },
  { key: 'timeoutMin', flag: '--timeout-min', kinds: ['wave', 'session'], shape: 'minutes' },
  { key: 'then', flag: '--then', kinds: ['wave', 'session'], shape: ['push', 'pr'] },
  // The review of a wave's branch before its pull request (then: pr): who makes it, and its own cap.
  { key: 'review', flag: '--review', kinds: ['wave'], shape: ['claude', 'codex', 'none'] },
  { key: 'reviewCap', flag: '--review-cap', kinds: ['wave'], shape: 'count' },
]

export const fits = (shape: OptionShape, v: unknown): boolean =>
  shape === 'text' ? typeof v === 'string' && v.trim() !== ''
    : shape === 'flag' ? typeof v === 'boolean'
      : shape === 'minutes' ? typeof v === 'number' && Number.isFinite(v) && v > 0
        : shape === 'count' ? Number.isInteger(v) && (v as number) > 0
          : typeof v === 'string' && shape.includes(v)

export const shapeText = (shape: OptionShape): string =>
  shape === 'text' ? 'a non-empty string' : shape === 'flag' ? 'true or false' : shape === 'minutes' ? 'a number of minutes above 0' : shape === 'count' ? 'a positive whole number' : shape.map((v) => `"${v}"`).join(' or ')

// The flags a step's options print as, in the table's order. A flag set false prints nothing.
export function optionArgs(step: Step): string[] {
  const out: string[] = []
  for (const o of ENGINE_OPTIONS) {
    if (step.kind === 'you' || !o.kinds.includes(step.kind)) continue
    const v = step[o.key]
    if (v === undefined || v === false) continue
    if (v === true) out.push(o.flag)
    else out.push(o.flag, String(v))
  }
  return out
}

export type Program = {
  version: 1
  name: string
  repo: string
  base: string
  plan?: string
  // How many steps may be running at once. One when the program does not say.
  atOnce: number
  steps: Step[]
}

export type ProblemCode =
  | 'json'
  | 'shape'
  | 'version'
  | 'unknown-key'
  | 'missing'
  | 'type'
  | 'kind'
  | 'field-for-kind'
  | 'tasks'
  | 'need'
  | 'unknown-step'
  | 'merged-kind'
  | 'duplicate-id'
  | 'duplicate-branch'
  | 'duplicate-folder'
  | 'cycle'

// where is a path into the document ("steps[2]", "repo"); steps names the steps a problem is about
// (the ones on a branch twice, the ones in a cycle, in program order).
export type Problem = { code: ProblemCode; where: string; message: string; steps?: string[] }

export type Parsed = { ok: true; program: Program } | { ok: false; problems: Problem[] }

// Mirrors TASK_NAME in engine/src/wave.ts (the kit's builder, sdd-args.mjs, takes the same): a
// positive whole number, or letters, digits, dots, dashes and underscores that start and end with a
// letter or digit, at most 40 characters, with no leading zero. Copied, not imported: the conductor
// never imports the engine. If the engine's rule changes, change this one.
export const TASK_NAME = /^(?!0)[A-Za-z0-9](?:[A-Za-z0-9._-]{0,38}[A-Za-z0-9])?$/

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const NEED = /^(merged|done|ruled):(\S+)$/
const KINDS: readonly StepKind[] = ['wave', 'session', 'you']
const TOP_KEYS = ['version', 'name', 'repo', 'base', 'plan', 'atOnce', 'steps']
const STEP_KEYS: string[] = ['id', 'kind', 'tasks', 'branch', 'cap', 'needs', 'what', 'brief', 'on', ...ENGINE_OPTIONS.map((o) => o.key)]
// The step's own fields by kind (the engine's options say their kinds in ENGINE_OPTIONS): a wave takes
// WAVE_ONLY and BOTH; a session takes SESSION_ONLY and BOTH; a you step none.
const WAVE_ONLY = ['tasks']
const SESSION_ONLY = ['brief', 'on']
const BOTH = ['cap']

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''
const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0
const has = (o: Obj, k: string): boolean => Object.hasOwn(o, k)

export function parseProgram(source: string): Parsed {
  let raw: unknown
  try {
    raw = JSON.parse(source)
  } catch (e) {
    return fail([{ code: 'json', where: 'program', message: `not JSON: ${e instanceof Error ? e.message : String(e)}` }])
  }
  if (!isObj(raw)) return fail([{ code: 'shape', where: 'program', message: 'a program is a JSON object' }])

  const problems: Problem[] = []
  const add = (code: ProblemCode, where: string, message: string, steps?: string[]): void => {
    problems.push(steps === undefined ? { code, where, message } : { code, where, message, steps })
  }

  for (const k of Object.keys(raw)) if (!TOP_KEYS.includes(k)) add('unknown-key', k, `unknown key "${k}"; a program has ${TOP_KEYS.join(', ')}`)

  if (!has(raw, 'version')) add('missing', 'version', 'version is missing; it is 1')
  else if (raw.version !== 1) add('version', 'version', `version ${JSON.stringify(raw.version)} is not one this reader knows; it reads 1`)
  for (const k of ['name', 'repo', 'base']) {
    if (!has(raw, k)) add('missing', k, `${k} is missing`)
    else if (!text(raw[k])) add('type', k, `${k} must be a non-empty string`)
  }
  if (has(raw, 'plan') && !text(raw.plan)) add('type', 'plan', 'plan must be a non-empty string')
  if (has(raw, 'atOnce') && !count(raw.atOnce)) add('type', 'atOnce', 'atOnce must be a positive whole number')

  const steps: Step[] = []
  const whereOf: string[] = []
  if (!has(raw, 'steps')) add('missing', 'steps', 'steps is missing')
  else if (!Array.isArray(raw.steps) || raw.steps.length === 0) add('type', 'steps', 'steps must be a list with at least one step')
  else {
    raw.steps.forEach((s: unknown, i: number) => {
      const step = parseStep(s, `steps[${i}]`, add)
      if (step !== undefined) {
        steps.push(step)
        whereOf.push(`steps[${i}]`)
      }
    })
    // A step that could not be read may be the one a need names; do not blame the needs for it.
    checkSet(steps, whereOf, steps.length === raw.steps.length, add)
  }

  if (problems.length > 0) return fail(problems)
  const program: Program = { version: 1, name: raw.name as string, repo: raw.repo as string, base: raw.base as string, atOnce: has(raw, 'atOnce') ? (raw.atOnce as number) : 1, steps }
  if (has(raw, 'plan')) program.plan = raw.plan as string
  return { ok: true, program }
}

const fail = (problems: Problem[]): Parsed => ({ ok: false, problems })

type Add = (code: ProblemCode, where: string, message: string, steps?: string[]) => void

// One step, held to its own shape. Returns the step when it has an id and a kind that can be
// checked against the rest, even if other fields are wrong (the problems are already recorded), and
// nothing when it cannot stand as a step at all.
function parseStep(s: unknown, where: string, add: Add): Step | undefined {
  if (!isObj(s)) {
    add('type', where, 'a step is a JSON object')
    return undefined
  }
  const note = add
  for (const k of Object.keys(s)) if (!STEP_KEYS.includes(k)) note('unknown-key', where, `unknown key "${k}" in a step; a step has ${STEP_KEYS.join(', ')}`)

  let id: string | undefined
  if (!has(s, 'id')) note('missing', where, 'a step has no id')
  else if (typeof s.id !== 'string' || !ID.test(s.id)) note('type', where, 'id must be letters, digits, dots, dashes and underscores, starting with a letter or digit')
  else id = s.id
  const label = id === undefined ? where : `${where} (${id})`

  let kind: StepKind | undefined
  if (!has(s, 'kind')) note('missing', label, `step ${id ?? where} has no kind; it is one of ${KINDS.join(', ')}`)
  else if (!KINDS.includes(s.kind as StepKind)) note('kind', label, `kind ${JSON.stringify(s.kind)} is not one of ${KINDS.join(', ')}`)
  else kind = s.kind as StepKind

  if (has(s, 'what') && !text(s.what)) note('type', label, 'what must be a non-empty string')
  if (has(s, 'cap') && !count(s.cap)) note('type', label, 'cap must be a positive whole number')
  for (const o of ENGINE_OPTIONS) if (has(s, o.key) && !fits(o.shape, s[o.key])) note('type', label, `${o.key} must be ${shapeText(o.shape)}`)
  if (has(s, 'brief') && !text(s.brief)) note('type', label, 'brief must be a non-empty string: the brief file')
  if (has(s, 'on') && s.on !== 'claude' && s.on !== 'codex') note('type', label, 'on must be "claude" or "codex"')
  if (has(s, 'branch') && !(typeof s.branch === 'string' && /^\S+$/.test(s.branch))) note('type', label, 'branch must be a non-empty string with no spaces')
  if (has(s, 'tasks')) {
    if (typeof s.tasks !== 'string') note('type', label, 'tasks must be a string of task names joined by commas')
    else checkTasks(s.tasks, label, note)
  }

  const needs: Need[] = []
  if (has(s, 'needs')) {
    if (!Array.isArray(s.needs)) note('type', label, 'needs must be a list of strings')
    else {
      for (const n of s.needs) {
        if (typeof n !== 'string') {
          note('type', label, 'a need must be a string such as "merged:SW-A"')
          continue
        }
        const m = NEED.exec(n)
        if (m === null) note('need', label, `need ${JSON.stringify(n)} is not merged:<step>, done:<step> or ruled:<name>`)
        else needs.push({ kind: m[1] as NeedKind, name: m[2] as string })
      }
    }
  }

  if (kind === 'wave') {
    if (!has(s, 'tasks')) note('missing', label, 'a wave has no tasks')
    if (!has(s, 'cap')) note('missing', label, 'a wave has no cap')
  }
  if (kind === 'wave' || kind === 'session') {
    if (!has(s, 'branch')) note('missing', label, `a ${kind} has no branch; its merge could not be found`)
  }
  if (kind === 'you' && has(s, 'branch')) note('field-for-kind', label, 'a you step has no branch: it is done when the developer says so')
  if (kind !== undefined && kind !== 'wave') {
    for (const k of WAVE_ONLY) if (has(s, k)) note('field-for-kind', label, `${k} belongs to a wave, not a ${kind}`)
  }
  if (kind !== undefined && kind !== 'session') {
    for (const k of SESSION_ONLY) if (has(s, k)) note('field-for-kind', label, `${k} belongs to a session, not a ${kind}`)
  }
  if (kind === 'you') {
    for (const k of BOTH) if (has(s, k)) note('field-for-kind', label, `${k} belongs to a wave or a session, not a you step`)
  }
  if (kind !== undefined) {
    for (const o of ENGINE_OPTIONS) {
      if (!has(s, o.key) || (kind !== 'you' && o.kinds.includes(kind))) continue
      note('field-for-kind', label, `${o.key} belongs to ${o.kinds.map((k) => `a ${k}`).join(' or ')}, not a ${kind}${kind === 'you' ? ' step' : ''}`)
    }
  }

  if (id === undefined || kind === undefined) return undefined
  const step: Step = { id, kind, needs }
  if (typeof s.what === 'string') step.what = s.what
  if (typeof s.branch === 'string') step.branch = s.branch
  if (typeof s.tasks === 'string') step.tasks = s.tasks
  if (typeof s.cap === 'number') step.cap = s.cap
  if (typeof s.brief === 'string') step.brief = s.brief
  if (s.on === 'claude' || s.on === 'codex') step.on = s.on
  for (const o of ENGINE_OPTIONS) if (has(s, o.key) && fits(o.shape, s[o.key])) (step as Record<string, unknown>)[o.key] = s[o.key]
  return step
}

function checkTasks(list: string, where: string, add: Add): void {
  const names = list.split(',')
  const bad = names.find((n) => !TASK_NAME.test(n))
  if (bad !== undefined) {
    add('tasks', where, `tasks must be task names joined by commas; ${JSON.stringify(bad)} is not one: a name is a positive whole number, or letters, digits, dots, dashes and underscores that start and end with a letter or digit, at most 40 characters, with no leading zero`)
    return
  }
  if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) add('tasks', where, `tasks names a task twice: ${JSON.stringify(list)}`)
}

// A branch as the end of its step's folder's name (stepFolder in main.ts): a slash is a dash.
export const folderPart = (branch: string): string => branch.replace(/[\\/]+/g, '-')

// What only the whole set of steps can show: ids, branches and folders used twice, needs on steps that
// are not there or not the right kind, and circles.
function checkSet(steps: Step[], whereOf: string[], allRead: boolean, add: Add): void {
  const byId = new Map<string, Step>()
  steps.forEach((s, i) => {
    if (byId.has(s.id)) add('duplicate-id', whereOf[i] ?? 'steps', `id "${s.id}" is used by more than one step`, [s.id])
    else byId.set(s.id, s)
  })

  const onBranch = new Map<string, string[]>()
  for (const s of steps) if (s.branch !== undefined) onBranch.set(s.branch, [...(onBranch.get(s.branch) ?? []), s.id])
  for (const [branch, ids] of onBranch) {
    if (ids.length > 1) add('duplicate-branch', 'steps', `steps ${ids.join(', ')} are on one branch, "${branch}"`, ids)
  }

  // Two branches can come to one folder, and runs are found by their folder. Compared with no heed to
  // case or dots at the end, as Windows names a folder and as runs.ts compares one.
  const inFolder = new Map<string, Step[]>()
  for (const s of steps) {
    if (s.kind === 'you' || s.branch === undefined) continue
    const folder = folderPart(s.branch).toLowerCase().replace(/\.+$/, '')
    inFolder.set(folder, [...(inFolder.get(folder) ?? []), s])
  }
  for (const same of inFolder.values()) {
    const branches = [...new Set(same.map((s) => s.branch))]
    if (branches.length < 2) continue
    const ids = same.map((s) => s.id)
    add('duplicate-folder', 'steps', `steps ${ids.join(', ')} would be worked in one folder: a folder's name does not tell the branches ${branches.map((b) => `"${b}"`).join(' and ')} apart`, ids)
  }

  steps.forEach((s, i) => {
    for (const n of s.needs) {
      if (n.kind === 'ruled') continue
      const target = byId.get(n.name)
      if (target === undefined) {
        if (allRead) add('unknown-step', whereOf[i] ?? 'steps', `step ${s.id} needs ${n.kind}:${n.name}, and there is no step "${n.name}"`)
      } else if (n.kind === 'merged' && target.kind === 'you') add('merged-kind', whereOf[i] ?? 'steps', `step ${s.id} needs merged:${n.name}, but "${n.name}" is a you step with no pull request; use done:${n.name}`)
    }
  })

  for (const ring of cycles(steps, byId)) add('cycle', 'steps', `steps ${ring.join(', ')} need each other in a circle`, ring)
}

// The step ids a step leans on, in program order, once each: its merged: and done: needs.
function leansOn(step: Step, byId: Map<string, Step>): Step[] {
  const seen = new Set<Step>()
  for (const n of step.needs) {
    if (n.kind === 'ruled') continue
    const t = byId.get(n.name)
    if (t !== undefined) seen.add(t)
  }
  return [...seen]
}

// The strongly connected components with more than one step, or one step that needs itself: exactly
// the steps that are in a circle, and not the ones that only lean on it. Tarjan's. Each ring is in
// program order, and the rings are ordered by their first step.
function cycles(steps: Step[], byId: Map<string, Step>): string[][] {
  const index = new Map<Step, number>()
  const low = new Map<Step, number>()
  const onStack = new Set<Step>()
  const stack: Step[] = []
  const position = new Map<Step, number>(steps.map((s, i) => [s, i]))
  const rings: Step[][] = []
  let next = 0

  const visit = (v: Step): void => {
    index.set(v, next)
    low.set(v, next)
    next++
    stack.push(v)
    onStack.add(v)
    for (const w of leansOn(v, byId)) {
      if (!index.has(w)) {
        visit(w)
        low.set(v, Math.min(low.get(v) as number, low.get(w) as number))
      } else if (onStack.has(w)) low.set(v, Math.min(low.get(v) as number, index.get(w) as number))
    }
    if (low.get(v) === index.get(v)) {
      const ring: Step[] = []
      let w: Step | undefined
      do {
        w = stack.pop() as Step
        onStack.delete(w)
        ring.push(w)
      } while (w !== v)
      if (ring.length > 1 || leansOn(v, byId).includes(v)) rings.push(ring.sort((a, b) => (position.get(a) as number) - (position.get(b) as number)))
    }
  }
  for (const s of steps) if (!index.has(s)) visit(s)

  return rings.sort((a, b) => (position.get(a[0] as Step) as number) - (position.get(b[0] as Step) as number)).map((r) => r.map((s) => s.id))
}

// The steps in an order that respects their needs, and the longest chain of steps that wait on one
// another (ids, the first of the chain first). Stable: of the steps that are free to go, the one
// earliest in the program goes first; a longest chain that ties is the one earliest in the program.
// Takes a program from parseProgram, which has no cycle; a step in a circle would be left out.
export function order(program: Program): { steps: Step[]; chain: string[] } {
  const byId = new Map<string, Step>()
  for (const s of program.steps) if (!byId.has(s.id)) byId.set(s.id, s)
  const position = new Map<Step, number>(program.steps.map((s, i) => [s, i]))

  const placed: Step[] = []
  const done = new Set<Step>()
  const depth = new Map<Step, number>()
  for (;;) {
    const free = program.steps.find((s) => !done.has(s) && leansOn(s, byId).every((d) => done.has(d)))
    if (free === undefined) break
    done.add(free)
    placed.push(free)
    depth.set(free, 1 + Math.max(0, ...leansOn(free, byId).map((d) => depth.get(d) as number)))
  }

  let end: Step | undefined
  for (const s of placed) if (end === undefined || (depth.get(s) as number) > (depth.get(end) as number)) end = s
  const chain: string[] = []
  for (let at = end; at !== undefined; ) {
    chain.push(at.id)
    const deps = leansOn(at, byId)
    let best: Step | undefined
    for (const d of deps) {
      if (best === undefined || (depth.get(d) as number) > (depth.get(best) as number) || ((depth.get(d) as number) === (depth.get(best) as number) && (position.get(d) as number) < (position.get(best) as number))) best = d
    }
    at = best
  }
  return { steps: placed, chain: chain.reverse() }
}
