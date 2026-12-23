// The journal, read: one JSON object a line, and what the lines say of each registration and each id.
// Pure: bytes in, a picture out. A line that cannot be read, or that cannot stand where it stands, is
// damage: of its id where it names one, of the whole journal where it does not. Nothing is guessed.

import { sha256 } from '../../compare/src/digest.ts'

export type Sha = { path: string; sha256: string }
export type Policy = { exclude: string[]; leave: string[] }
export type Limits = { captureMs: number; totalMs: number; checkMs: number }
/** What is approved. An approval is known by the digest of it. */
export type Approval = { root: string; name: string; recipe: Sha; judge: Sha[]; policy: Policy; limits: Limits; argv: string[]; env: string[] }
export type Left = { path: string; why: string }
export type PinnedSeen = { beforeCheck: 'same' | 'changed'; afterCheck: 'same' | 'changed' | null; first: string | null }
export type Launcher = { commit: string; merged: boolean | null }
export type Caller = { source: 'terminal'; verified: false }

type Of<K extends string, T> = { v: 1; kind: K } & T
type Mine = { id: string }
export type Registered = Of<'registered', Approval & { revision: number; digest: string; at: string }>
export type Admit = Of<'admit', Mine & { name: string; root: string; revision: number; at: string; deadline: string; launcher: Launcher; caller: Caller }>
export type Request = Of<'request', Mine & { commit: string; tree: string; left: Left[]; captureMs: number; at: string }>
export type StageStart = Of<'stage-start', Mine & { stage: 'check'; argv: string[]; cell: string; at: string }>
export type StageChild = Of<'stage-child', Mine & { pid: number; at: string }>
/** `above`: what was above the cell once the check had ended. `printed`: the digests of `stdout` and `stderr`. `note`: why there is no verdict. `atWork`: there only when something it had started was not gone. */
export type StageEnd = Of<
  'stage-end',
  Mine & {
    exit: number | null
    timedOut: boolean
    ms: number
    verdict: 'pass' | 'fail' | null
    outcome: string
    pinnedSeen: PinnedSeen
    above: string[]
    trace: { file: string; sha256: string } | null
    stdout: string
    stderr: string
    printed: { stdout: string; stderr: string }
    toolchain: { node: string; platform: string; arch: string }
    note: string | null
    atWork?: true
    at: string
  }
>
export type Observed = Of<'observed', Mine & { commit: string; tree: string; left: Left[]; began: string; at: string }>
export type Unobserved = Of<'observation-unavailable', Mine & { reason: string; at: string }>
export type Done = Of<'done', Mine & { at: string }>
export type Turned = Of<'refused', Mine & { code: string; why: string; at: string }>
export type Expired = Of<'expired', Mine & { code: string; why: string; at: string }>
export type Interrupted = Of<'interrupted', Mine & { during: 'before-start' | 'stage' | 'after'; child: 'none' | 'gone' | 'unknown'; at: string }>
export type Resolved = Of<'resolved', Mine & { at: string }>
export type Torn = Of<'torn', { bytes: number; sha256: string; at: string }>
export type OfId = Admit | Request | StageStart | StageChild | StageEnd | Observed | Unobserved | Done | Turned | Expired | Interrupted | Resolved
export type Line = Registered | Torn | OfId

/** What the lines say of one id. */
export type Entry = {
  id: string
  key: string
  registration: Registered | null
  admit: Admit | null
  request: Request | null
  start: StageStart | null
  child: StageChild | null
  end: StageEnd | null
  // The place in the journal of its stage's end.
  endedAt: number
  seen: Observed | Unobserved | null
  over: Done | Turned | Expired | Interrupted | null
  resolved: Resolved | null
  // A line was lost while it had no end: it may have been a launch.
  lost: boolean
  damage: string | null
}
/** A line that says something of the folder, in its place: a complete look, or one that could not be had. `sound`: its id was not damaged up to there. null: a line of the id that cannot be read, which may have been one. */
export type Look = { n: number; entry: Entry; sound: boolean; line: Request | Observed | Unobserved | Turned | null }
/** `ids`: by the id in lower case, in the order they came. `half`: bytes at the end that no newline ended, which never count. */
export type Journal = { registrations: Registered[]; ids: Map<string, Entry>; looks: Look[]; half: { bytes: number; sha256: string } | null; damage: string | null }

export const lower = (name: string): string => name.toLowerCase()
export const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
/** An id as the disk has it. */
export const keyOf = (id: string): string => sha256(lower(id)).slice(0, 16)
/** Where what a check printed is kept, from the store's folder. */
export const filesOf = (key: string): { stdout: string; stderr: string; trace: string } => ({ stdout: `runs/${key}/check.stdout`, stderr: `runs/${key}/check.stderr`, trace: `runs/${key}/trace.json` })

/** What is approved and nothing beside it, with its keys in one order. */
export function approvalOf(a: Approval): Approval {
  const sha = (s: Sha): Sha => ({ path: s.path, sha256: s.sha256 })
  return {
    root: a.root,
    name: a.name,
    recipe: sha(a.recipe),
    judge: a.judge.map(sha),
    policy: { exclude: a.policy.exclude, leave: a.policy.leave },
    limits: { captureMs: a.limits.captureMs, totalMs: a.limits.totalMs, checkMs: a.limits.checkMs },
    argv: a.argv,
    env: a.env,
  }
}
export const digestOf = (a: Approval): string => sha256(JSON.stringify(approvalOf(a)))

const asSet = (list: string[]): string => JSON.stringify([...new Set(list)].sort())
/** Whether two policies leave out the same, in whatever order they name it. */
export const samePolicy = (a: Policy, b: Policy): boolean => asSet(a.exclude) === asSet(b.exclude) && asSet(a.leave) === asSet(b.leave)

/** The newest registration of a name. */
export const newest = (j: Journal, name: string): Registered | null => j.registrations.findLast((r) => lower(r.name) === lower(name)) ?? null

/** What came of a stage by compare's rules, worked out from what is written of it. */
export function outcomeOf(e: Pick<StageEnd, 'exit' | 'timedOut' | 'verdict' | 'pinnedSeen' | 'above'>): string {
  if (e.pinnedSeen.beforeCheck !== 'same' || e.pinnedSeen.afterCheck !== 'same' || e.above.length) return 'indeterminate'
  if (e.timedOut) return 'timed out'
  if (e.exit === 0 && e.verdict === 'pass') return 'pass'
  if (e.exit === 1 && e.verdict === 'fail') return 'fail'
  return 'crashed'
}

/** What is known of the child of an id whose own process is gone. */
export const childOf = (e: Entry): Interrupted['child'] => (e.lost && e.request ? 'unknown' : e.end ? (e.end.atWork ? 'unknown' : 'gone') : e.start ? 'unknown' : 'none')
export const duringOf = (e: Entry): Interrupted['during'] => (e.end ? 'after' : e.start ? 'stage' : 'before-start')

/** Whether something an id started may still be there, with no word that it is not. `alive`: its own process is. */
export function blocks(e: Entry, alive: boolean): boolean {
  if (e.resolved) return false
  if (e.end?.atWork) return true
  if (e.over) return e.over.kind === 'interrupted' && e.over.child === 'unknown'
  return !alive && childOf(e) === 'unknown'
}

type Is = (v: unknown) => boolean
type Shape = Record<string, Is>
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown): v is string => typeof v === 'string'
const count: Is = (v) => Number.isInteger(v) && (v as number) >= 0
const oneOf = (...these: unknown[]): Is => (v) => these.includes(v)
const orNull = (is: Is): Is => (v) => v === null || is(v)
const listOf = (is: Is): Is => (v) => Array.isArray(v) && v.every(is)
const has = (shape: Shape): Is => (v) => isObject(v) && Object.entries(shape).every(([key, is]) => is(v[key]))
const like = (pattern: RegExp): Is => (v) => text(v) && pattern.test(v)
const object = like(/^([0-9a-f]{40}|[0-9a-f]{64})$/)
const digest = like(/^[0-9a-f]{64}$/)
const time = like(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
const named = like(NAME)
const sha = has({ path: text, sha256: digest })
const left = listOf(has({ path: text, why: text }))

// What each kind must have. More is passed over.
const SHAPES: Record<Line['kind'], Shape> = {
  registered: {
    revision: count,
    digest,
    root: text,
    name: named,
    recipe: sha,
    judge: listOf(sha),
    policy: has({ exclude: listOf(text), leave: listOf(text) }),
    limits: has({ captureMs: count, totalMs: count, checkMs: count }),
    argv: listOf(text),
    env: listOf(text),
  },
  torn: { bytes: count, sha256: digest },
  admit: { name: named, root: text, revision: count, at: time, deadline: time, launcher: has({ commit: object, merged: oneOf(true, false, null) }), caller: has({ source: oneOf('terminal'), verified: oneOf(false) }) },
  request: { commit: object, tree: object, left, captureMs: count, at: time },
  'stage-start': { stage: oneOf('check'), argv: listOf(text), cell: text, at: time },
  'stage-child': { pid: count, at: time },
  'stage-end': {
    exit: orNull(Number.isInteger),
    timedOut: oneOf(true, false),
    ms: count,
    verdict: oneOf('pass', 'fail', null),
    outcome: text,
    pinnedSeen: has({ beforeCheck: oneOf('same', 'changed'), afterCheck: oneOf('same', 'changed', null), first: orNull(text) }),
    above: listOf(text),
    trace: orNull(has({ file: text, sha256: digest })),
    stdout: text,
    stderr: text,
    printed: has({ stdout: digest, stderr: digest }),
    toolchain: has({ node: text, platform: text, arch: text }),
    note: orNull(text),
    atWork: oneOf(true, undefined),
    at: time,
  },
  observed: { commit: object, tree: object, left, began: time, at: time },
  'observation-unavailable': { reason: text, at: time },
  done: { at: time },
  refused: { code: text, why: text, at: time },
  expired: { code: text, why: text, at: time },
  interrupted: { during: oneOf('before-start', 'stage', 'after'), child: oneOf('none', 'gone', 'unknown'), at: time },
  resolved: { at: time },
}
const isKind = (kind: unknown): kind is Line['kind'] => text(kind) && Object.hasOwn(SHAPES, kind)

const registrationOf = (j: Journal, a: Admit): Registered | null => j.registrations.find((r) => lower(r.name) === lower(a.name) && r.revision === a.revision) ?? null

// Why a line cannot follow the ones its id has, or null.
function against(e: Entry, line: OfId, j: Journal): string | null {
  const { kind } = line
  if (kind === 'admit') {
    if (e.admit) return 'it is admitted twice'
    const r = registrationOf(j, line)
    if (!r) return `there is no registration ${line.revision} of ${line.name}`
    if (r.root !== line.root) return 'it is of another folder than its registration'
    return line.deadline > line.at ? null : 'its deadline is not after its start'
  }
  if (!e.admit) return `${kind} with no admit`
  if (kind === 'resolved') return e.over && blocks(e, false) ? null : 'there was nothing to resolve'
  if (e.over) return `${kind} after its end`
  if (kind === 'interrupted') {
    // Stopped by the developer in its stage: that all was ended was seen, and is the line before.
    const stopped = line.during === 'stage' && line.child === 'gone' && e.end !== null && !e.end.atWork && e.seen === null && !e.lost
    return stopped || (line.during === duringOf(e) && line.child === childOf(e)) ? null : `interrupted ${line.during} with child ${line.child} is not what its lines say`
  }
  if (e.lost) return `${kind} after a line was lost`
  if (kind === 'request' || kind === 'observed') {
    const extra = line.left.find((l) => !e.registration?.policy.leave.includes(l.path))
    if (extra) return `its look left out ${extra.path}, which its policy does not name`
  }
  switch (kind) {
    case 'request':
      return e.request ? 'it is bound twice' : null
    case 'stage-start':
      if (!e.request) return 'a stage began with nothing bound'
      if (e.start) return 'its stage began twice'
      return JSON.stringify(line.argv) === JSON.stringify(e.registration?.argv) ? null : 'its stage ran another command than was approved'
    case 'stage-child':
      return !e.start || e.child || e.end || line.pid === 0 ? 'a child with no stage of its own' : null
    case 'stage-end': {
      if (!e.start) return 'a stage ended that never began'
      if (e.end) return 'its stage ended twice'
      const files = filesOf(e.key)
      if (line.stdout !== files.stdout || line.stderr !== files.stderr || (line.trace !== null && line.trace.file !== files.trace)) return 'what it printed is not where it belongs'
      if (line.outcome !== outcomeOf(line)) return `its outcome is "${line.outcome}", and the rest of its line says "${outcomeOf(line)}"`
      if ((line.trace === null) !== (line.verdict === null)) return 'its verdict and its trace do not go together'
      return line.exit !== null && !e.child ? 'its stage has an exit and no child' : null
    }
    case 'observed':
    case 'observation-unavailable':
      return !e.end ? 'a second look with no stage ended' : e.seen ? 'it looked again twice' : null
    case 'done':
      return e.seen ? null : 'it is done with no second look'
    default:
      return e.start ? `${kind} after its stage began` : null
  }
}

// Of two the first stands. Where there are two the id is damaged anyway.
function take(e: Entry, line: OfId, n: number, j: Journal): void {
  if (line.kind === 'admit') {
    e.admit ??= line
    e.registration ??= registrationOf(j, line)
  } else if (line.kind === 'request') e.request ??= line
  else if (line.kind === 'stage-start') e.start ??= line
  else if (line.kind === 'stage-child') e.child ??= line
  else if (line.kind === 'stage-end') {
    if (!e.end) e.endedAt = n
    e.end ??= line
  } else if (line.kind === 'observed' || line.kind === 'observation-unavailable') e.seen ??= line
  else if (line.kind === 'resolved') e.resolved ??= line
  else e.over ??= line
}

const isLook = (line: OfId): line is NonNullable<Look['line']> => ['request', 'observed', 'observation-unavailable'].includes(line.kind) || (line.kind === 'refused' && line.code === 'capture-incomplete')

const blank = (id: string): Entry => ({ id, key: keyOf(id), registration: null, admit: null, request: null, start: null, child: null, end: null, endedAt: 0, seen: null, over: null, resolved: null, lost: false, damage: null })

function valueOf(raw: Buffer): unknown {
  try {
    return JSON.parse(raw.toString('utf8'))
  } catch {
    return undefined
  }
}

export function parse(bytes: Buffer): Journal {
  const j: Journal = { registrations: [], ids: new Map(), looks: [], half: null, damage: null }
  const raws: Buffer[] = []
  let from = 0
  for (let lf = bytes.indexOf(10); lf >= 0; lf = bytes.indexOf(10, from)) {
    raws.push(bytes.subarray(from, lf))
    from = lf + 1
  }
  if (from < bytes.length) j.half = { bytes: bytes.length - from, sha256: sha256(bytes.subarray(from)) }
  const values = raws.map(valueOf)
  const speaksOf = (torn: unknown, raw: Buffer | undefined): boolean => raw !== undefined && has(SHAPES.torn)(torn) && (torn as Torn).bytes === raw.length && (torn as Torn).sha256 === sha256(raw)
  const isTorn = (v: unknown): boolean => isObject(v) && v.v === 1 && v.kind === 'torn'

  for (const [n, value] of values.entries()) {
    const damaged = (why: string): void => void (j.damage ??= `line ${n + 1} of the journal ${why}`)
    // A half line stays, and never counts, whatever it reads as: the line after it says which it was.
    if (isTorn(values[n + 1]) && speaksOf(values[n + 1], raws[n])) continue
    if (!isObject(value)) {
      damaged('cannot be read')
      continue
    }
    if (isTorn(value)) {
      if (!speaksOf(value, raws[n - 1])) damaged('speaks of a half line that is not there')
      for (const e of j.ids.values()) if (!e.over) e.lost = true
      continue
    }
    if (value.v === 1 && value.kind === 'registered') {
      const r = value as unknown as Registered
      if (!has(SHAPES.registered)(r)) damaged('is a registration that cannot be read')
      else if (r.digest !== digestOf(r)) damaged('is a registration that is not what its digest says')
      else if (r.revision !== (newest(j, r.name)?.revision ?? 0) + 1) damaged(`is registration ${r.revision} of ${r.name}, which is not the next one`)
      else j.registrations.push(r)
      continue
    }
    if (!named(value.id)) {
      damaged('is of no kind this code knows and names no id')
      continue
    }
    const id = value.id as string
    const e = j.ids.get(lower(id)) ?? blank(id)
    j.ids.set(lower(id), e)
    if (value.v !== 1 || !isKind(value.kind) || !has(SHAPES[value.kind])(value)) {
      // It may have been anything, a launch among it.
      if (!e.over) e.lost = true
      e.damage ??= `line ${n + 1} of the journal is of a kind, a version or a form this code does not know`
      j.looks.push({ n, entry: e, sound: false, line: null })
      continue
    }
    const line = value as unknown as OfId
    const why = against(e, line, j)
    if (why !== null) e.damage ??= `line ${n + 1} of the journal does not go with the ones before it: ${why}`
    take(e, line, n, j)
    if (isLook(line)) j.looks.push({ n, entry: e, sound: e.damage === null, line })
  }
  return j
}
