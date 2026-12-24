// What `whatif` is given beside the program: a facts file and a change file, read as text and held to
// their shape. Each comes back as a value or as every problem found; nothing here throws, and nothing
// reads a file, a clock or a process.
//
// THE FACTS FILE says what the conductor's readers would have read (Facts, state.ts), and who holds a
// step outside the engine. Each of `pullRequests`, `rulings`, `done`, `runs` and `holds` is a list, or
// { "notKnown": "<why>" }. One that is left out is not known, never none: an empty list says none. The
// same goes for the runs of one step, and for each field of a run.
//
// THE CHANGE FILE lists what is supposed. A change that cannot be is refused. One that is so already is
// not refused, since it does no harm: the comparison says that it alters nothing.
//
// Each reader takes the program (and the change reader the facts) as null when that one did not pass its
// own check: it then checks what it can without it, so one call reports the problems of all three.

import { PR_LIMIT, byBranchOf, mergedInto } from './facts.ts'
import type { PullRequest, PullRequests } from './facts.ts'
import { known, message, notKnown } from './known.ts'
import type { Known } from './known.ts'
import type { Program, Step } from './program.ts'
import { madeAt, notApproved } from './runs.ts'
import type { Run } from './runs.ts'
import type { Facts } from './state.ts'

// Somebody who holds a step outside the engine, by their word; from says where that word is from.
export type Holder = { step: string; who: string; from?: string }

export type Given = { facts: Facts; holds: Known<Holder[]> }

export type Change =
  | { kind: 'ruled'; ruling: string }
  | { kind: 'done'; step: string }
  | { kind: 'merged'; step: string }
  | { kind: 'order'; steps: string[] }
  | { kind: 'atOnce'; atOnce: number }
  | ({ kind: 'held' } & Holder)
  | { kind: 'released'; step: string }

export type Fault = { where: string; message: string }
export type Checked<T> = { ok: true; value: T } | { ok: false; faults: Fault[] }

type Obj = Record<string, unknown>
type Add = (where: string, message: string) => void
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''
const has = (o: Obj, k: string): boolean => Object.hasOwn(o, k)
const LEFT_OUT = 'the facts file does not say'

// Characters that break a line, move the cursor or turn the reading direction: in a name they could print
// a line that nothing here says.
const CONTROL = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u
/** The text on one line. */
export const flat = (s: string): string => s.replace(new RegExp(`${CONTROL.source}+`, 'gu'), ' ')

/**
 * What a JSON text says that its value does not show: a key given twice in one object, where the last would
 * win unseen, and a control character in a name. `free` names the fields that hold free text and may have
 * line breaks. A text that is not JSON has none of these: its reader says so.
 */
export function textFaults(source: string, free: readonly string[]): Fault[] {
  try {
    JSON.parse(source)
  } catch {
    return []
  }
  const faults: Fault[] = []
  type Frame = { where: string; keys: Set<string> | null; key: string; n: number }
  const stack: Frame[] = []
  const at = (f: Frame | undefined): string => (f === undefined ? '' : f.keys === null ? `${f.where}[${f.n}]` : f.where === '' ? f.key : `${f.where}.${f.key}`)
  for (const m of source.matchAll(/"[^"\\]*(?:\\.[^"\\]*)*"(\s*:)?|[[\]{},]/g)) {
    const top = stack.at(-1)
    const token = m[0]
    if (token === '{' || token === '[') stack.push({ where: at(top), keys: token === '{' ? new Set() : null, key: '', n: 0 })
    else if (token === '}' || token === ']') stack.pop()
    else if (token === ',') {
      if (top !== undefined) top.n++
    } else {
      const isKey = m[1] !== undefined
      const text = JSON.parse(isKey ? token.slice(0, -(m[1] as string).length) : token) as string
      if (isKey && top !== undefined) {
        top.key = text
        if (top.keys?.has(text)) faults.push({ where: at(top), message: `the key "${text}" is there twice in one object, and only the last would count` })
        top.keys?.add(text)
      }
      const within = stack.some((f) => f.keys !== null && free.includes(f.key))
      if (CONTROL.test(text) && (isKey || !within)) faults.push({ where: at(top), message: 'it holds a control character, such as a line break' })
    }
  }
  return faults
}

function unknownKeys(o: Obj, allowed: readonly string[], where: string, add: Add): void {
  for (const k of Object.keys(o).sort()) if (!allowed.includes(k)) add(where, `unknown key "${k}"; it takes ${allowed.join(', ')}`)
}

function readObject(source: string, what: string, keys: readonly string[], free: readonly string[], add: Add): Obj | null {
  for (const f of textFaults(source, free)) add(f.where, f.message)
  let raw: unknown
  try {
    raw = JSON.parse(source)
  } catch (e) {
    add(what, `not JSON: ${message(e)}`)
    return null
  }
  if (!isObj(raw)) {
    add(what, `${what} is a JSON object`)
    return null
  }
  unknownKeys(raw, keys, what, add)
  if (!has(raw, 'version')) add('version', 'version is missing; it is 1')
  else if (raw.version !== 1) add('version', `version ${JSON.stringify(raw.version)} is not one this reader knows; it reads 1`)
  return raw
}

// One field that may be left out or said not known. read gets the value when there is one; what it
// makes of a wrong one does not matter, since the problem it adds refuses the file.
function fact<T>(o: Obj, key: string, where: string, add: Add, read: (v: unknown, where: string) => T): Known<T> {
  if (!has(o, key)) return notKnown(LEFT_OUT)
  const v = o[key]
  if (isObj(v) && has(v, 'notKnown')) {
    unknownKeys(v, ['notKnown'], where, add)
    if (text(v.notKnown)) return notKnown(v.notKnown)
    add(where, 'notKnown says why, as a non-empty string')
    return notKnown(LEFT_OUT)
  }
  return known(read(v, where))
}

// The items of a list, each read by itself; read gives null for one whose problem it has said.
function listOf<T>(v: unknown, where: string, add: Add, what: string, read: (x: unknown, where: string) => T | null): T[] {
  if (!Array.isArray(v)) {
    add(where, `it must be ${what}, or { "notKnown": "<why>" }`)
    return []
  }
  const out: T[] = []
  v.forEach((x: unknown, i) => {
    const got = read(x, `${where}[${i}]`)
    if (got !== null) out.push(got)
  })
  return out
}

function twice(names: string[], where: string, add: Add): void {
  for (const n of new Set(names.filter((x, i) => names.indexOf(x) !== i))) add(where, `${n} is there twice`)
}

// ---------- the facts ----------

const FACT_KEYS = ['version', 'pullRequests', 'rulings', 'done', 'runs', 'holds'] as const
const PR_KEYS = ['number', 'state', 'headRefName', 'baseRefName', 'mergedAt', 'url', 'headRefOid'] as const
const RUN_KEYS = ['runId', 'ended', 'how', 'what', 'asks', 'ownerAlive', 'next', 'stopPoint', 'why'] as const

export function parseFacts(source: string, program: Program | null): Checked<Given> {
  const faults: Fault[] = []
  const add: Add = (where, message) => void faults.push({ where, message })
  const raw = readObject(source, 'facts', FACT_KEYS, ['asks', 'notKnown'], add)
  if (raw === null) return { ok: false, faults }
  const none = (where: string, message: string): null => (add(where, message), null)

  // The step a fact names, or null with the problem said. Any name passes when there is no program.
  const stepOf = (v: unknown, where: string, wrongFor: (s: Step) => string | null): string | null => {
    if (!text(v)) return none(where, 'a step is named by its id')
    if (program === null) return v
    const s = program.steps.find((x) => x.id === v)
    const wrong = s === undefined ? `the program has no step "${v}"` : wrongFor(s)
    return wrong === null ? v : none(where, wrong)
  }

  const prs = fact(raw, 'pullRequests', 'pullRequests', add, (v, where) => pullRequestsOf(v, where, program, add))
  const rulings = fact(raw, 'rulings', 'rulings', add, (v, where) => listOf(v, where, add, 'a list of ruling names', (x, at) => (text(x) ? x : none(at, 'a ruling is named by a non-empty string'))))
  if (rulings.known) twice(rulings.value, 'rulings', add)
  const done = fact(raw, 'done', 'done', add, (v, where) => listOf(v, where, add, 'a list of step ids', (x, at) => stepOf(x, at, (s) => (s.kind === 'you' ? null : `${s.id} is a ${s.kind} step: it is done by its merge, not by being said done`))))
  if (done.known) twice(done.value, 'done', add)

  const holds = fact(raw, 'holds', 'holds', add, (v, where) =>
    listOf(v, where, add, 'a list of { step, who }', (x, at) => {
      if (!isObj(x)) return none(at, 'a hold is { step, who }, with from when it is known where that was said')
      unknownKeys(x, ['step', 'who', 'from'], at, add)
      return holderOf(x, stepOf(x.step, `${at}.step`, unholdable), at, add)
    }),
  )
  if (holds.known) twice(holds.value.map((h) => `${h.step} held by ${h.who}`), 'holds', add)

  // An empty list says that no step has a run. An object says it step by step; a step it leaves out is
  // not known, and so is every step when the whole is left out.
  const runs = new Map<string, Known<Run[]>>()
  const worked = (program?.steps ?? []).filter((s) => s.kind !== 'you')
  const all = fact(raw, 'runs', 'runs', add, (v, where) => {
    if (Array.isArray(v) && v.length === 0) for (const s of worked) runs.set(s.id, known([]))
    else if (!isObj(v)) add(where, 'it must be an object with a list per step, or an empty list for none at all, or { "notKnown": "<why>" }')
    else {
      for (const id of Object.keys(v).sort()) {
        stepOf(id, `runs.${id}`, (s) => (s.kind === 'you' ? `${s.id} is a you step: it has no runs` : null))
        runs.set(id, fact(v, id, `runs.${id}`, add, (list, at) => runsOf(list, at, add)))
      }
    }
  })
  for (const s of worked) if (!runs.has(s.id)) runs.set(s.id, notKnown(all.known ? LEFT_OUT : all.why))

  return faults.length > 0 ? { ok: false, faults } : { ok: true, value: { facts: { prs, rulings, done, runs }, holds } }
}

const unholdable = (s: Step): string | null => (s.kind === 'you' ? `${s.id} is a you step: it is the developer's own, and takes no place` : null)

function holderOf(x: Obj, step: string | null, at: string, add: Add): Holder | null {
  if (!text(x.who)) add(`${at}.who`, 'who holds it is a non-empty string')
  if (has(x, 'from') && !text(x.from)) add(`${at}.from`, 'from must be a non-empty string')
  return step !== null && text(x.who) ? { step, who: x.who, ...(text(x.from) ? { from: x.from } : {}) } : null
}

// A list, taken as whole unless it is as long as the conductor's own limit; or { list, truncated,
// complete } as PullRequests (facts.ts) has them.
function pullRequestsOf(v: unknown, where: string, program: Program | null, add: Add): PullRequests {
  const cut = isObj(v) ? v : null
  if (cut !== null) {
    unknownKeys(cut, ['list', 'truncated', 'complete'], where, add)
    if (typeof cut.truncated !== 'boolean') add(`${where}.truncated`, 'truncated is true when the list was cut at its limit, else false')
  }
  const at = cut === null ? where : `${where}.list`
  const list = listOf(cut === null ? v : cut.list, at, add, 'a list of pull requests', (x, here) => pullRequestOf(x, here, add))
  twice(list.map((p) => `#${p.number}`), at, add)
  const complete: string[] = []
  if (cut !== null && has(cut, 'complete')) {
    if (!Array.isArray(cut.complete) || !cut.complete.every(text)) add(`${where}.complete`, 'complete must be a list of branches')
    else {
      complete.push(...cut.complete)
      for (const b of complete) if (program !== null && !program.steps.some((s) => s.branch === b)) add(`${where}.complete`, `no step of the program is on branch "${b}"`)
    }
  }
  return { byBranch: byBranchOf(list), truncated: cut === null ? list.length >= PR_LIMIT : cut.truncated === true, complete: new Set(complete) }
}

function pullRequestOf(v: unknown, at: string, add: Add): PullRequest | null {
  if (!isObj(v)) {
    add(at, `a pull request is an object with ${PR_KEYS.join(', ')}`)
    return null
  }
  let ok = true
  const bad = (key: string, what: string): void => {
    ok = false
    add(`${at}.${key}`, what)
  }
  unknownKeys(v, PR_KEYS, at, add)
  if (!Number.isSafeInteger(v.number) || (v.number as number) < 1) bad('number', 'number must be a positive whole number')
  for (const k of ['headRefName', 'baseRefName', 'url']) if (!text(v[k])) bad(k, `${k} must be a non-empty string`)
  if (has(v, 'headRefOid') && !text(v.headRefOid)) bad('headRefOid', 'headRefOid must be a non-empty string')
  if (v.state !== 'OPEN' && v.state !== 'CLOSED' && v.state !== 'MERGED') bad('state', 'state must be OPEN, CLOSED or MERGED')
  // The conductor takes a merged one with no time for not merged, and its step would look free to go.
  else if (v.state === 'MERGED' && !text(v.mergedAt)) bad('mergedAt', 'a merged pull request has the time of its merge in mergedAt')
  else if (v.state !== 'MERGED' && v.mergedAt !== null) bad('mergedAt', `mergedAt is null for one that is ${v.state}`)
  if (!ok) return null
  return { number: v.number as number, state: v.state as PullRequest['state'], headRefName: v.headRefName as string, baseRefName: v.baseRefName as string, mergedAt: v.mergedAt as string | null, url: v.url as string, ...(text(v.headRefOid) ? { headRefOid: v.headRefOid } : {}) }
}

function runsOf(v: unknown, where: string, add: Add): Run[] {
  const list = listOf(v, where, add, 'a list of runs, newest first', (x, at) => runOf(x, at, add))
  twice(list.map((r) => r.runId), where, add)
  // Only the newest run counts, so a list the wrong way round would hide a live one. An id of the
  // engine's shape says when its run was made.
  const times = list.map((r) => madeAt(r.runId)).filter((t) => t !== null)
  if (times.some((t, i) => i > 0 && t > (times[i - 1] as number))) add(where, 'runs are listed newest first, and by their ids these are not')
  return list
}

function runOf(v: unknown, at: string, add: Add): Run | null {
  if (!isObj(v)) {
    add(at, `a run is an object with ${RUN_KEYS.join(', ')}`)
    return null
  }
  unknownKeys(v, RUN_KEYS, at, add)
  if (!text(v.runId)) add(`${at}.runId`, 'runId must be a non-empty string')
  const field = <T>(key: string, what: string, is: (x: unknown) => x is T): Known<T> =>
    fact(v, key, `${at}.${key}`, add, (x, where) => {
      if (!is(x)) add(where, `${key} must be ${what}, or { "notKnown": "<why>" }`)
      return x as T
    })
  const bool = (x: unknown): x is boolean => typeof x === 'boolean'
  const word = (x: unknown): x is string | null => x === null || text(x)
  const words = (x: unknown): x is string[] => Array.isArray(x) && x.every((q) => typeof q === 'string')
  const run: Run = {
    runId: String(v.runId),
    ended: field('ended', 'true or false', bool),
    how: field('how', 'a non-empty string or null', word),
    what: field('what', 'a non-empty string or null', word),
    asks: field('asks', 'a list of strings', words),
    ownerAlive: field('ownerAlive', 'true or false', bool),
    next: field('next', 'a non-empty string or null', word),
    stopPoint: field('stopPoint', 'a non-empty string or null', word),
  }
  // Why a review is not approved. Where the branch stands is not in the file, so either command is said.
  if (has(v, 'why')) {
    if (!text(v.why)) add(`${at}.why`, 'why must be a non-empty string')
    else if (!run.next.known || !notApproved(run.next.value)) add(`${at}.why`, 'why goes with next fresh-review or adjudicate')
    else run.review = { why: v.why, args: 'either', head: null }
  }
  // Two things that cannot both be: taking either would hide the other.
  if (run.ended.known && run.ended.value === true && run.ownerAlive.known && run.ownerAlive.value === true) add(at, 'a run that ended has no owner alive')
  if (run.ended.known && run.ended.value === false) {
    for (const k of ['how', 'what'] as const) {
      const said = run[k]
      if (said.known && said.value !== null) add(`${at}.${k}`, `${k} is null while a run has not ended`)
    }
  }
  return run
}

// ---------- the change ----------

const CHANGE_KINDS = ['ruled', 'done', 'merged', 'order', 'atOnce', 'held', 'released'] as const

// What a change is about: two about one thing cannot both be supposed. held and released are two words
// on one thing.
function about(c: Change): string {
  if (c.kind === 'ruled') return `the ruling "${c.ruling}"`
  if (c.kind === 'order' || c.kind === 'atOnce') return c.kind
  if (c.kind === 'held' || c.kind === 'released') return `who holds ${c.step}`
  return `${c.step} ${c.kind}`
}

export function parseChange(source: string, program: Program | null, given: Given | null): Checked<Change[]> {
  const faults: Fault[] = []
  const add: Add = (where, message) => void faults.push({ where, message })
  const raw = readObject(source, 'change', ['version', 'changes'], [], add)
  if (raw === null) return { ok: false, faults }
  const changes: Change[] = []
  if (!has(raw, 'changes')) add('changes', 'changes is missing; an empty list supposes nothing')
  else if (!Array.isArray(raw.changes)) add('changes', 'changes must be a list')
  else {
    const seen = new Map<string, string>()
    raw.changes.forEach((v: unknown, i: number) => {
      const where = `changes[${i}]`
      const c = changeOf(v, where, program, given, add)
      if (c === null) return
      const first = seen.get(about(c))
      if (first !== undefined) add(where, `${about(c)} is there twice; the first is ${first}`)
      else seen.set(about(c), where)
      changes.push(c)
    })
  }
  return faults.length > 0 ? { ok: false, faults } : { ok: true, value: changes }
}

function changeOf(v: unknown, where: string, program: Program | null, given: Given | null, add: Add): Change | null {
  const no = (message: string): null => (add(where, message), null)
  if (!isObj(v)) return no(`a change is an object with one of ${CHANGE_KINDS.join(', ')}`)
  const kinds = CHANGE_KINDS.filter((k) => has(v, k))
  const kind = kinds[0]
  unknownKeys(v, kinds.includes('held') ? [...CHANGE_KINDS, 'who', 'from'] : CHANGE_KINDS, where, add)
  if (kind === undefined || kinds.length > 1) return no(`a change has exactly one of ${CHANGE_KINDS.join(', ')}`)

  if (kind === 'atOnce') {
    const n = v.atOnce
    return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? { kind, atOnce: n } : no('atOnce must be a positive whole number')
  }
  if (kind === 'order') {
    const list: unknown = v.order
    if (!Array.isArray(list) || !list.every(text)) return no('order must be a list of step ids')
    const ids = program === null ? [...new Set(list)] : program.steps.map((s) => s.id)
    const missing = ids.filter((id) => !list.includes(id))
    const extra = [...new Set(list.filter((id) => !ids.includes(id)))]
    const again = [...new Set(list.filter((id, i) => list.indexOf(id) !== i))]
    const wrong: string[] = []
    if (missing.length > 0) wrong.push(`it leaves out ${missing.join(', ')}`)
    if (extra.length > 0) wrong.push(`the program has no step ${extra.join(', ')}`)
    if (again.length > 0) wrong.push(`it names ${again.join(', ')} twice`)
    return wrong.length === 0 ? { kind, steps: list } : no(`order names every step of the program once: ${wrong.join('; ')}`)
  }

  const name = v[kind]
  if (!text(name)) return no(`${kind} names ${kind === 'ruled' ? 'a ruling' : 'a step'}, as a non-empty string`)
  if (kind === 'ruled') {
    if (program !== null && !program.steps.some((s) => s.needs.some((n) => n.kind === 'ruled' && n.name === name))) return no(`no step of the program needs a ruling "${name}"`)
    return { kind, ruling: name }
  }
  const step = program?.steps.find((s) => s.id === name)
  if (program !== null && step === undefined) return no(`the program has no step "${name}"`)

  if (kind === 'done') {
    if (step !== undefined && step.kind !== 'you') return no(`${name} is a ${step.kind} step: it is done when its pull request is merged; suppose it merged`)
    return { kind, step: name }
  }
  if (kind === 'merged') {
    if (step?.kind === 'you') return no(`${name} is a you step and has no pull request; suppose it done`)
    const prs = given?.facts.prs
    const already = program !== null && step?.branch !== undefined && prs?.known === true ? mergedInto(prs.value.byBranch.get(step.branch), program.base) : undefined
    return already === undefined ? { kind, step: name } : no(`${name} is merged already, by pull request #${already.number}`)
  }
  const wrong = step === undefined ? null : unholdable(step)
  if (wrong !== null) return no(wrong)
  if (kind === 'released') {
    if (given?.holds.known === true && !given.holds.value.some((h) => h.step === name)) return no(`nobody holds ${name}, so it cannot be released`)
    return { kind, step: name }
  }
  const h = holderOf(v, name, where, add)
  return h === null ? null : { kind, ...h }
}
