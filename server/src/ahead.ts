// "Run until it needs me": one yes to several steps of a build, at most so many paid calls in all, until a time.
// Each step is started when it becomes clear, and at the first thing that is the person's to decide nothing more
// is started. It spends money without a click for each start, so it is held to these:
//
// ONE WAY IN. A start is a look and then the go of go.ts (`GoWay`), the very code a click goes through: the
// atlas asked anew, clear, the folder, `--show`, `--expect`. Here is only what may refuse beside them, asked of
// the same answer of the atlas right before each. The engine is given nothing else from here than `--show
// --seats-only`, which makes nothing.
//
// THE YES IS TO WHAT WAS SHOWN: the program's version, the files the arguments name by their digest, and each
// step's seats and cap. Any other, right before a start, stops it.
//
// THE CAP is over what was really paid. A run that is out counts with the most it can take, and so does one of
// which it is not known that all it paid was read, as where the review that must be there is not. How many small
// calls may come beside a step's own cap is the engine's word, and as many count as come before the runs there were.
//
// IT STOPS, FOR GOOD, at whatever a named step has that is not one of the three that others settle by
// themselves: a merge, a step of the person's own, a ruling (`THEIRS`). They are named, and not what it stops at, so
// that a new kind stops it. A merge beside which the step's runs left something open (`unsettled`: a review that did
// not approve, a run that asks) stops it too. While it is one of those, a run that is out or somebody who holds the
// step, it waits, and so for two minutes for a pull request that a launch was to open and that does not show yet.
// What is not known starts nothing and is asked again, as what a review beside a merge came to (`unsure`). A vendor
// with no room stops it, also where the step says to wait. It never merges, answers, decides, clears a run, starts a
// step again or changes a limit.
//
// IT IS IN MEMORY, one at a time, and written to `<data>/go/ahead.json` for what the yes was and what came of
// it. A server started anew never goes on from that file: it says that the go-ahead ended with it. No key and no
// ticket is in the file, a log line or an error. Only the hash of the key of the yes is held, in memory, to end it by
// while the wire does not answer.
//
// ONE FOR ALL SERVERS OVER A DATA FOLDER. The file names the server that has it and when that was last at work, at
// least once a minute. While its process is there and that is under three minutes ago, any other server shows it as
// that one's, and neither looks, begins nor writes. The look at the file and the write after it are one act for all of
// them (`alone`). Reading the file writes nothing: a server may read it and then find its port taken.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Engine, Started } from './child.ts'
import { ROOT } from './config.ts'
import { ENGINE_RUN_ID, readEngineJournal, readRegistration } from './engine.ts'
import { TICKET_MS, fields, hashOf, isCap, lives, NAMES, refused, SHOW_MS, word } from './go.ts'
import type { GoWay } from './go.ts'
import { parsed, wordsOf } from './said.ts'
import type { Ahead, AheadCovers, AheadLook, AheadLookAnswer, AheadStarted, AheadStep, AheadWhat, GoActAnswer, WorkLaunch, WorkProgramAnswer, WorkStep, WorkView } from './types.ts'
import { workName } from './work.ts'

export const LOOK_MS = 60_000
// How long a pull request may take to show once the launch that was to open it has ended well, and how soon it
// looks again meanwhile: the last of these over and over.
export const GRACE_MS = 2 * 60_000
// How long a go tries to be alone with the file, and how a later write that could not be made is made again.
const ALONE_MS = 2000
const AGAIN_MS = 100
const AGAIN = 50
const SQLITE_BUSY = 5
const SOON_MS = [10_000, 20_000, 30_000]
// How long a server that says nothing is still taken to be at work.
export const GONE_MS = 3 * LOOK_MS
const HOUR = 3_600_000
const MOST_STEPS = 50
const LONGEST_WHY = 600

// ---------- what a page may post ----------

type Input<T> = { input: T } | { error: string }

export const aheadInput = {
  look(body: unknown): Input<{ key: string; what: AheadWhat }> {
    const b = fields(body, ['key', 'what'])
    const w = b && fields(b.what, ['project', 'program', 'steps', 'cap', 'hours'])
    if (!b || !word(b.key) || !w) return { error: 'the body is { "key", "what": { "project", "program", "steps", "cap", "hours" } }' }
    if (workName(w.project) === null || workName(w.program) === null) return { error: `"project" and "program": ${NAMES}` }
    if (w.cap === undefined || !isCap(w.cap)) return { error: '"cap" is a whole number of 1 or more' }
    if (!Number.isInteger(w.hours) || (w.hours as number) < 1 || (w.hours as number) > 24) return { error: '"hours" is a whole number from 1 to 24' }
    const steps = Array.isArray(w.steps) ? w.steps.map((s) => fields(s, ['id'], ['on', 'cap', 'push'])) : []
    const ok = steps.every((s) => s && workName(s.id) !== null && (s.on === undefined || s.on === 'claude' || s.on === 'codex') && isCap(s.cap) && (s.push === undefined || typeof s.push === 'boolean'))
    if (!ok || steps.length < 1 || steps.length > MOST_STEPS || new Set(steps.map((s) => s?.id)).size !== steps.length) return { error: `"steps" is 1 to ${MOST_STEPS} of { "id", "on"?, "cap"?, "push"? }, each step once: ${NAMES}` }
    return { input: { key: b.key, what: w as unknown as AheadWhat } }
  },
  stop(body: unknown): Input<{ key: string }> {
    const b = fields(body, ['key'])
    return b && word(b.key) ? { input: { key: b.key } } : { error: 'the body is { "key" }' }
  },
}

// ---------- whose turn it is ----------

export type Turn =
  | { is: 'start'; step: string }
  | { is: 'stop'; step: string | null; why: string }
  | { is: 'wait'; for: string[] }
  | { is: 'not known'; why: string }
  | { is: 'done' }
  | { is: 'time' }

// What waits on the person and is settled without this: they merge, do or rule, and the steps after go on.
const THEIRS = new Set(['merge', 'you', 'ruling'])
const WAITS = new Set(['waits', 'running', 'in review', 'ready'])

/**
 * What is to be done now for these steps of a program, by the atlas alone. `out`: those with an engine of ours at
 * work: between two runs of one launch, and before its pull request, a step reads as stopped or left. `unseen`:
 * those whose engine ended well and whose pull request may only not show yet.
 */
export function turnOf(v: WorkView, steps: string[], out: ReadonlySet<string>, unseen: ReadonlySet<string> = new Set()): Turn {
  const waits: string[] = []
  let unknown: string | null = null
  let next: string | null = null
  const all = steps.map((id) => v.steps.find((s) => s.step === id) ?? id)
  for (const s of all) {
    if (typeof s === 'string') return { is: 'stop', step: s, why: `the program has no step ${s}` }
    const { step, eligibility: e, dispatch: d } = s
    if (e.kind === 'done') continue
    if (out.has(step)) {
      waits.push(`${step}: its run is at work`)
      continue
    }
    const item = v.waiting.items.find((i) => i.step === step && !THEIRS.has(i.kind) && !(i.kind === 'pull-request' && unseen.has(step)))
    if (item) return { is: 'stop', step, why: item.text }
    if (e.kind === 'in review' && s.unsettled !== null) return { is: 'stop', step, why: `${step}: pull request #${e.pr.number} is open, and ${s.unsettled}` }
    if (e.kind === 'in review' && s.unsure !== null) unknown ??= `${step}: pull request #${e.pr.number} is open, and ${s.unsure}`
    else if (e.kind === 'not known' || !s.ownership.known) {
      unknown ??= `${step}: ${s.ownership.known ? e.reason : `who holds it is not known: ${s.ownership.why}`}`
    } else if (!WAITS.has(e.kind)) return { is: 'stop', step, why: `${step}: ${e.reason}` }
    else if (noPull(v, step)) waits.push(`${step}: its pull request is not seen yet`)
    else if (e.kind !== 'ready') waits.push(`${step}: ${e.reason}`)
    else if (d.answer === 'clear') next ??= step
    else {
      const why = `${step}: ${d.reasons.map((r) => r.text).join('; ')}`
      // Held by somebody, with no place free, or with a run of theirs at work in a folder named for it.
      const held = v.problems.length === 0 && s.ownership.value.trouble.length === 0 && d.reasons.every((r) => r.source === 'conductor' || r.source === 'assignments' || (r.source === 'engine runs' && s.process.seen === 'live'))
      if (held) waits.push(why)
      else if (s.process.seen === 'not known') unknown ??= why
      else return { is: 'stop', step, why }
    }
  }
  if (all.every((s) => typeof s !== 'string' && s.eligibility.kind === 'done')) return { is: 'done' }
  if (unknown !== null) return { is: 'not known', why: unknown }
  if (next === null) return { is: 'wait', for: waits }
  // The atlas sees no run of ours in between two of them, and counts its place as free.
  const hidden = v.steps.filter((s) => out.has(s.step) && !takesPlace(s)).length
  return v.free > hidden ? { is: 'start', step: next } : { is: 'wait', for: [...waits, `${next}: the program runs ${v.atOnce} at once`] }
}
// Whether its finished run has no pull request that shows.
const noPull = (v: WorkView, step: string): boolean => v.waiting.items.some((i) => i.step === step && i.kind === 'pull-request')
const takesPlace = ({ eligibility: e, ownership: o }: WorkStep): boolean => e.kind === 'running' || (e.kind === 'not known' && e.holdsSlot) || (e.kind !== 'done' && o.known && o.value.holders.length > 0)

// ---------- what a start paid for ----------

// When a run's id was made: `en_`, then the time in base 36, then what is random.
const madeAt = (id: string): number => Number.parseInt(id.slice(3, 11), 36)

// The runs that a start's account must have to be whole. `wave`: it is of a wave. `review`: a review follows that once
// it is complete. `well`: its engine ended with 0, so the wave and the review were complete.
export type Must = { wave: boolean; review: boolean; well: boolean }

/**
 * The paid calls that one start made, once its engine has ended: of each run that the process began, by its
 * journal. That is the run it named, those that went on from it by themselves and its review. Null where that is
 * not known to be all: one of them, or one begun meanwhile that may be of them, has no end or does not say what it
 * is and whose, or one that must be there is not.
 */
export async function paidBy(data: string, s: { pid: number; at: number; run: string }, must: Must): Promise<{ calls: number; runs: number } | null> {
  const dir = path.join(data, 'engine-runs')
  const read = (...at: string[]): Promise<string> => fs.promises.readFile(path.join(...at), 'utf8')
  const its = new Map<string, { calls: number; review: boolean; complete: boolean; follows: unknown }>()
  try {
    for (const file of await fs.promises.readdir(dir)) {
      const id = file.slice(0, -'.json'.length)
      if (!file.endsWith('.json') || !ENGINE_RUN_ID.test(id) || madeAt(id) < s.at) continue
      const reg = readRegistration(await read(dir, file))
      if (reg?.runId !== id) return null
      const lines = readEngineJournal(await read(reg.runDir, 'journal.jsonl').catch(() => read(dir, id, 'journal.jsonl')))
      const began = lines.find((l) => l.type === 'run_start')
      if (began?.runId !== id || !Number.isSafeInteger(began.pid) || typeof began.script !== 'string') return null
      if (began.pid !== s.pid) continue
      const end = lines.at(-1)
      if (end?.type !== 'run_end') return null
      its.set(id, { calls: lines.filter((l) => l.type === 'agent_reserved').length, review: path.win32.basename(began.script) === 'branch-review.js', complete: (end.outcome as { what?: unknown } | null | undefined)?.what === 'complete', follows: began.follows })
    }
  } catch {
    return null
  }
  const all = [...its.values()]
  const wave = all.some((r) => !r.review && r.complete)
  const reviewed = all.some((r) => r.review && (r.complete || !must.well))
  const whole = its.has(s.run) && all.every((r) => r.follows === undefined || its.has(r.follows as string)) && (!must.wave || !must.well || wave) && (!must.review || !wave || reviewed)
  return whole ? { calls: all.reduce((n, r) => n + r.calls, 0), runs: all.length } : null
}

// ---------- the go-ahead ----------

export interface AheadOptions {
  // The data folder: what the yes was is kept under it, and the engine's runs are read there.
  data: string
  // Where this server listens, for another one to say.
  port: number
  engine: Pick<Engine, 'ask'>
  work: { anew(project: string, name: string): Promise<WorkProgramAnswer> }
  way: GoWay
  onChange?: () => void
  now?: () => number
  // Calls this once after so long, and gives what takes that back.
  later?: (ms: number, fn: () => void) => () => void
}

export interface AheadGo {
  look(input: { key: string; what: AheadWhat }): Promise<AheadLookAnswer>
  start(input: { key: string; ticket: string }): Promise<GoActAnswer>
  stop(input: { key: string }): Promise<GoActAnswer>
  // The one that is live, else the last one there was.
  read(): Ahead | null
}

// What the yes was to beside what the page is given: the program's version, and of each step its file by its digest
// and the runs that its start comes to.
type Yes = { version: number; files: Map<string, { digest: string; must: Omit<Must, 'well'> }> }
type Ticket = Yes & { at: number; what: AheadWhat; look: AheadLook }
type Launched = { step: string | null; run: string | null; out: boolean; opens: number | null }
// A go-ahead at work. `again`: something happened while it looked, so it looks once more. `late`: a pull request is not
// seen yet, by when the last engine that was to open one ended, and how often it has looked again for it.
type Live = { s: Ahead; yes: Yes; looking: boolean; again: boolean; late: { end: number; tries: number } | null }

// The value after an option, or null.
const after = (args: string[], option: string): string | null => {
  const at = args.indexOf(option)
  return at === -1 ? null : (args[at + 1] ?? null)
}
// The file a launch reads for what is to be done: a wave's plan, a brief. From where the engine is started.
const fileOf = (args: string[]): string => path.resolve(ROOT, (args[0] === 'wave' ? after(args, '--plan') : args[1]) ?? '')
const digestOf = (file: string): string | null => {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  } catch {
    return null
  }
}
const lines = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')

// What the file is: the go-ahead, and the server that has it.
type Kept = Ahead & { server: { pid: number; port: number | null; at: number } }

// Each field of it by its type, since the page draws what is in the file as it is: one that is not so, and all of it
// is nothing.
type Is = (v: unknown) => boolean
const text: Is = (v) => typeof v === 'string'
// A count, or a moment: up to the last one a date can be.
const count: Is = (v) => typeof v === 'number' && v >= 0 && v <= 8.64e15
const isBool: Is = (v) => typeof v === 'boolean'
const maybe = (is: Is): Is => (v) => v === null || is(v)
const absent = (is: Is): Is => (v) => v === undefined || is(v)
const all = (is: Is): Is => (v) => Array.isArray(v) && v.every(is)
const one = (...of: string[]): Is => (v) => of.includes(v as string)
const like = (shape: Record<string, Is>): Is => (v) => v !== null && typeof v === 'object' && Object.entries(shape).every(([k, is]) => is((v as Record<string, unknown>)[k]))
const VENDOR = one('claude', 'codex')
const KEPT = like({
  project: text, program: text, at: count, live: isBool, waits: all(text), left: all(text),
  asked: all(like({ id: text, on: absent(VENDOR), cap: isCap, push: absent(isBool) })),
  look: like({
    cap: count, hours: count, until: count, sure: count, all: count, left: all(like({ step: text, why: text })),
    steps: all(like({ step: text, on: maybe(VENDOR), cap: count, small: count, most: count, then: maybe(one('push', 'pr')), seats: all(text), file: text })),
  }),
  started: all(like({ step: text, run: maybe((v) => text(v) && ENGINE_RUN_ID.test(v as string)), at: count, most: count, spent: maybe(count), out: isBool, ended: maybe(count) })),
  unknown: maybe(like({ since: count, why: text })),
  ended: maybe(like({ at: count, how: one('done', 'time', 'stop', 'you', 'restart'), step: maybe(text), why: text })),
  server: like({ pid: count, port: maybe(count), at: count }),
})

// A moment as the page says one that is not today.
const when = (at: number): string => new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

// What it has used of its cap: what was paid, and the most of each that is out or that nobody can read.
const used = (all: AheadStarted[]): number => all.reduce((n, r) => n + (r.spent ?? r.most), 0)

export function createAhead(o: AheadOptions): AheadGo {
  const now = o.now ?? (() => Date.now())
  const later = o.later ?? ((ms, fn) => {
    const t = setTimeout(fn, ms).unref()
    return () => clearTimeout(t)
  })
  const file = path.join(o.data, 'go', 'ahead.json')
  const tickets = new Map<string, Ticket>()

  // What is in the file, or null for none, and for one of another form. It throws where one is there and cannot be
  // read, as while another program holds it: that one may be live.
  function kept(): Kept | null {
    let is: string
    try {
      is = fs.readFileSync(file, 'utf8')
    } catch (e) {
      if (['ENOENT', 'ENOTDIR'].includes(String((e as NodeJS.ErrnoException).code))) return null
      throw e
    }
    const s = parsed(is) as Kept | null
    return s && KEPT(s) && s.live === (s.ended === null) ? s : null
  }
  const isOther = (k: Kept): boolean => k.live && k.server.pid !== process.pid && lives(k.server.pid) && now() - k.server.at < GONE_MS
  // Whether the file is another server's by now: one is live there, or was given after this one.
  const isTheirs = (k: Kept | null, s: Ahead): boolean => k !== null && k.server.pid !== process.pid && (isOther(k) || k.at > s.at)
  // Does this while no other server is between its look at the file and its write of it. Null: another one is. The hold
  // is an open transaction of SQLite on a file of its own, so the system lets go of it when its process dies, and
  // none is ever judged dead. That file stays empty, and nothing removes it or opens it another way.
  function alone<T>(act: () => T): { did: T } | null {
    let db: DatabaseSync | null = null
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      db = new DatabaseSync(`${file}.hold`, { timeout: 0 })
      db.exec('pragma journal_mode = memory')
      db.exec('begin immediate')
    } catch (e) {
      db?.close()
      if (((e as { errcode?: number }).errcode ?? 0) % 256 === SQLITE_BUSY) return null
      throw e
    }
    try {
      return { did: act() }
    } finally {
      db.close()
    }
  }
  const put = (s: Ahead): void => {
    const k: Kept = { ...s, server: { pid: process.pid, port: o.port, at: now() } }
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(k, null, 2), { mode: 0o600 })
    fs.renameSync(`${file}.tmp`, file)
  }
  // Every write but the first. One that cannot be made just now is made a moment later, as it is by then.
  let again: NodeJS.Timeout | undefined
  const write = (s: Ahead, tries = AGAIN): void => {
    clearTimeout(again)
    try {
      if (alone(() => isTheirs(kept(), s) || put(s))) return
    } catch {
      // Held by another program, or there is no room on the disk.
    }
    if (tries > 0) again = setTimeout(() => s === state && write(s, tries - 1), AGAIN_MS).unref()
  }
  const keptOrNull = (): Kept | null => {
    try {
      return kept()
    } catch {
      return null
    }
  }

  // The last one that this server began.
  let state: Ahead | null = null
  // The one that is live, else the last one, whichever server's. One whose server is gone is over, and is never gone
  // on with.
  function read(): Ahead | null {
    if (state?.live) return state
    const k = keptOrNull()
    if (!k || (state && state.at >= k.at && !isOther(k))) return state
    const { server, ...s } = k
    if (!s.live) return s
    if (isOther(k)) return { ...s, other: { port: server.port } }
    return { ...s, live: false, waits: [], unknown: null, started: s.started.map((r) => ({ ...r, out: false })), ended: { at: server.at, how: 'restart', step: null, why: 'the inbox it was given in was ended or started again, and a go-ahead ends with it' } }
  }
  // Why none can be looked at or begun now, or null.
  const taken = (): string | null => {
    try {
      kept()
    } catch {
      return 'whether another inbox on this machine has a go-ahead cannot be read just now: try again'
    }
    const a = read()
    if (!a?.live) return null
    return a.other ? `a go-ahead is live in another inbox on this machine${a.other.port === null ? '' : `, on port ${a.other.port}`}, and there is one at a time: end it there first` : 'a go-ahead is live already, and there is one at a time: end it first'
  }
  // The hash of the key that the live one was given with: to end it is the safe way, and must not hang on the wire.
  let yesKey: string | null = null
  // What says each minute that this server is at work, whatever a look or a start waits for meanwhile.
  let beat: NodeJS.Timeout | undefined
  // Takes back the look that is to come.
  let cancel = (): void => {}

  const changed = (s: Ahead): void => {
    if (s !== state) return
    write(s)
    o.onChange?.()
  }
  function end(s: Ahead, how: NonNullable<Ahead['ended']>['how'], why: string, step: string | null = null): void {
    if (!s.live) return
    Object.assign(s, { live: false, waits: [], unknown: null, ended: { at: now(), how, step, why: why.length > LONGEST_WHY ? `${why.slice(0, LONGEST_WHY)}...` : why } })
    cancel()
    clearInterval(beat)
    yesKey = null
    changed(s)
  }

  // ---------- what may start ----------

  // The launches for a step of this build: its own, and for any other step those the person began here by hand. `opens`: since when its
  // engine has ended well, where it was to open a pull request. A run gone on from is a step's by the atlas alone.
  const launches = (s: Ahead): Launched[] => [
    ...s.started.map((r) => ({ step: r.step, run: r.run, out: r.ended === null, opens: coversIn(s, r.step).then === 'pr' ? r.ended : null })),
    ...o.way.begun().flatMap((b) => (b.step && (b.step.project !== s.project || b.step.program !== s.program || s.started.some((r) => r.step === b.step?.id)) ? [] : [{ step: b.step?.id ?? null, run: b.run, out: b.ended === null, opens: b.then === 'pr' && b.ended?.code === 0 ? b.ended.at : null }])),
  ]
  // `before`: the launches as this read of the atlas began. Where one has ended since, well or not, what it came to
  // may not be in it, or only in part: the runs are read first and GitHub is asked after. So it is read once more.
  function judge(g: Live, a: WorkProgramAnswer, before: Launched[]): Turn {
    const { s, yes, late: was } = g
    g.late = null
    const late = now() >= s.look.until
    if (!a.known || a.failed) return late ? { is: 'time' } : { is: 'not known', why: a.known ? (a.failed?.reason ?? '') : a.reason }
    if (isTheirs(keptOrNull(), s)) return { is: 'stop', step: null, why: 'another inbox on this machine has begun a go-ahead since' }
    if (a.view.version !== yes.version) return { is: 'stop', step: null, why: 'the program was written anew since your yes' }
    const steps = s.look.steps.map((x) => x.step)
    s.left = steps.filter((id) => a.view.steps.find((x) => x.step === id)?.eligibility.kind !== 'done')
    const stepOf = (l: Launched): string | undefined => l.step ?? a.view.steps.find(({ evidence: { runs } }) => runs.known && runs.value.some((r) => r.run === l.run))?.step
    // One of which the atlas does not know the step yet may be of these.
    const mayBeOurs = (step: string | undefined): boolean => step === undefined || steps.includes(step)
    const ended = launches(s).find((l) => !l.out && mayBeOurs(stepOf(l)) && !before.some((b) => !b.out && b.step === l.step && b.run === l.run))
    if (ended) return (g.again = true), late ? { is: 'time' } : { is: 'not known', why: `${stepOf(ended) ?? `run ${ended.run}`}: its run ended as this was read` }
    const all = [...before, ...launches(s)].flatMap((l) => {
      const step = stepOf(l)
      return step === undefined ? [] : [{ ...l, step }]
    })
    const young = all.filter((l) => steps.includes(l.step) && l.opens !== null && now() >= l.opens && now() < l.opens + GRACE_MS && noPull(a.view, l.step))
    if (young.length > 0) {
      const end = Math.max(...young.map((l) => l.opens as number))
      g.late = was?.end === end ? was : { end, tries: 0 }
    }
    const t = turnOf(a.view, steps, new Set(all.filter((l) => l.out).map((l) => l.step)), new Set(young.map((l) => l.step)))
    if (late && t.is !== 'stop' && t.is !== 'done') return { is: 'time' }
    if (t.is !== 'start') return t
    if (s.started.some((r) => r.step === t.step)) return { is: 'stop', step: t.step, why: `${t.step}: it was started once by this go-ahead, and now reads as never started` }
    // A run that has just ended counts whole until what it paid is read, and that is no reason to stop.
    const reads = s.started.find((r) => r.out && r.ended !== null)
    if (reads) return { is: 'not known', why: `${reads.step}: what its run paid is being read` }
    const { most } = coversIn(s, t.step)
    const has = Math.max(0, s.look.cap - used(s.started))
    return most <= has ? t : { is: 'stop', step: t.step, why: `${t.step} is next and can take ${most} paid calls, and ${has} of the ${s.look.cap} are left` }
  }

  function apply(s: Ahead, t: Turn): void {
    if (!s.live) return
    if (t.is === 'stop') return end(s, 'stop', t.why, t.step)
    if (t.is === 'done') return end(s, 'done', 'every step of it is done')
    if (t.is === 'time') return end(s, 'time', 'its time is over')
    s.waits = t.is === 'wait' ? t.for : []
    s.unknown = t.is === 'not known' ? { since: s.unknown?.since ?? now(), why: t.why } : null
    changed(s)
  }

  // The one place that starts anything. True when a run was started.
  async function startOne(g: Live, step: string): Promise<boolean> {
    const { s, yes } = g
    const covers = coversIn(s, step)
    const { id: _id, ...given } = s.asked.find((x) => x.id === step) as AheadStep
    const seen: { turn: Turn } = { turn: { is: 'start', step } }
    const its = (): boolean => seen.turn.is === 'start' && seen.turn.step === step
    const stop = (why: string): false => (end(s, 'stop', `${step}: ${why}`, step), false)
    // Asked of the answer that the look, and then the go, is about to go by. Each begins with that read.
    let before = launches(s)
    let waits = false
    const ask = (a: WorkProgramAnswer): string | null => {
      if (!s.live) return 'the go-ahead is over'
      waits = a.known && a.view.steps.find((x) => x.step === step)?.launch?.args.includes('--wait') === true
      seen.turn = judge(g, a, before)
      return its() ? null : 'it is not its turn any more'
    }

    const l = await o.way.lookAt({ step: { project: s.project, program: s.program, id: step }, ...given }, { ask, noWait: true })
    if (!its()) return apply(s, seen.turn), false
    if (!l.ok) return stop(l.error)
    const full = l.look.room.filter((v) => !v.ok)
    if (full.length > 0) return stop(`there is no room now: ${full.map((v) => `${v.why ?? `${v.vendor} has none`}${v.until === null ? '' : `. It opens ${when(v.until)}`}`).join('; ')}${waits ? '. The step says to wait for it, and that holds for a start by hand' : ''}`)
    if (l.look.problems.length > 0 || l.ticket === null) return stop(`it cannot start now: ${l.look.problems.join('; ')}`)
    if (l.look.cap !== covers.cap) return stop(`it would now take up to ${l.look.cap} paid calls, and your yes was to ${covers.cap}`)
    if (covers.small === 0 && l.look.notChecked.length > 0) return stop(`a small paid call may come beside its cap, and your yes was to none: ${l.look.notChecked.join('; ')}`)
    const { seats } = l.look
    const at = seats.findIndex((x, i) => x !== covers.seats[i])
    if (at !== -1 || seats.length !== covers.seats.length) return stop(`who would be paid is not what your yes was to: ${at === -1 ? 'a line of it is gone' : (seats[at] as string).trim()}`)
    // Asked after the look, since what that read is what is started.
    if (yes.files.get(step)?.digest !== digestOf(covers.file)) return stop(`the file ${covers.file} was changed since your yes`)

    const r: AheadStarted = { step, run: null, at: now(), most: covers.most, spent: null, out: true, ended: null }
    before = launches(s)
    const began: Extract<Started, { ok: true }>[] = []
    const got = await o.way.startOf(l.ticket, {
      ask,
      out: (e) => {
        began.push(e)
        s.started.push(r)
        changed(s)
      },
    })
    if (got.ok) r.run = got.run
    if (began[0]) void over(g, r, began[0])
    if (got.ok) return changed(s), true
    if (!its()) return apply(s, seen.turn), false
    return stop(got.began === 'ended' ? `the engine ended before it named a run: ${got.error}` : got.began === 'not known' ? 'the engine was started, and which run it is at is not known' : got.error)
  }

  // Once the engine of a start has ended. A bad end is the end of all of it, before what was paid is even read: a
  // start whose last look is out is not to go on meanwhile. A small call before a run is in no journal, and no look can say that none
  // came: the setting for it may have changed since. So the most that the yes had counts, one for each run.
  async function over(g: Live, r: AheadStarted, e: { pid: number; exited: Promise<number | null> }): Promise<void> {
    const { s, yes } = g
    const code = await e.exited
    r.ended = now()
    if (code !== 0) end(s, 'stop', `${r.step}: ${r.run === null ? 'its engine' : `run ${r.run}`} did not come to complete`, r.step)
    const paid = r.run === null ? null : await paidBy(o.data, { pid: e.pid, at: r.at, run: r.run }, { ...(yes.files.get(r.step) as { must: Omit<Must, 'well'> }).must, well: code === 0 })
    r.out = false
    if (paid) r.spent = paid.calls + Math.min(coversIn(s, r.step).small, paid.runs)
    changed(s)
    if (code === 0) void tick(g)
  }

  // A look at where it stands, and what may start. One at a time: one asked for meanwhile comes right after.
  async function tick(g: Live): Promise<void> {
    const { s } = g
    if (!s.live) return
    g.again = true
    if (g.looking) return
    g.looking = true
    cancel()
    try {
      while (g.again && s.live) {
        g.again = false
        const before = launches(s)
        const t = judge(g, await o.work.anew(s.project, s.program), before)
        if (t.is !== 'start') apply(s, t)
        // A person's own look or go under way is waited for.
        else if (await o.way.turn(async () => s.live && (await startOne(g, t.step)))) g.again = true
      }
    } catch {
      // Never the error's own words.
      end(s, 'stop', 'the inbox failed at this. Look at what was started before you go on')
    } finally {
      g.looking = false
    }
    if (s.live) cancel = later(g.late ? (SOON_MS[g.late.tries++] ?? (SOON_MS.at(-1) as number)) : LOOK_MS, () => void tick(g))
  }

  // ---------- the yes ----------

  // Who would be paid for a step, asked of the engine without making anything: from the program's own checkout,
  // since the step's folder may not be there. Or why it is not known.
  async function coversOf(s: WorkStep, given: AheadStep): Promise<{ covers: AheadCovers; digest: string; must: Omit<Must, 'well'> } | { why: string }> {
    const launch = s.launch as WorkLaunch
    const got = o.way.filled(launch, given)
    if ('error' in got) return { why: got.error }
    const args = [...got.args]
    const file = fileOf(args)
    const digest = digestOf(file)
    if (digest === null) return { why: `the file ${file} cannot be read` }
    args[args.indexOf('--repo') + 1] = launch.place.repo
    const r = await o.engine.ask([...args, '--show', '--seats-only'], SHOW_MS)
    if (r.code !== 0) return { why: wordsOf(r, 'the question who would be paid') }
    const j = parsed(r.stdout)
    if (!j || !lines(j.seats) || !lines(j.problems)) return { why: "the engine's answer could not be read" }
    if (j.problems.length > 0 || typeof j.cap !== 'number' || j.seats.length === 0) return { why: j.problems.join('; ') || 'who would be paid is not known' }
    const on = after(args, '--on') as AheadCovers['on']
    const then = after(args, '--then') as AheadCovers['then']
    // How many small calls may come beside the cap is the engine's to know, and is never guessed here.
    const { small } = j
    const wave = args[0] === 'wave'
    if (typeof small !== 'number' || !Number.isSafeInteger(small) || small < 0) return { why: 'the engine does not say how many small calls may come beside its cap' }
    return { covers: { step: s.step, on, cap: j.cap, small, most: j.cap + small, then, seats: j.seats, file }, digest, must: { wave, review: wave && then === 'pr' && after(args, '--review') !== 'none' } }
  }

  // Why a step cannot be covered at all, as it stands.
  function whyNot(v: WorkView, given: AheadStep): string | null {
    const s = v.steps.find((x) => x.step === given.id)
    if (!s) return `the program has no step ${given.id}`
    if (s.launch === null) return `${given.id} is yours to do, and no run does it`
    if (['done', 'running', 'in review'].includes(s.eligibility.kind)) return `${given.id}: ${s.eligibility.reason}`
    const t = turnOf(v, [given.id], new Set())
    if (t.is === 'stop' || t.is === 'not known') return t.why
    const got = o.way.filled(s.launch, given)
    return 'error' in got ? `${given.id}: ${got.error}` : null
  }

  async function lookNow(what: AheadWhat): Promise<AheadLookAnswer> {
    const not = taken()
    if (not !== null) return refused(not)
    const a = await o.work.anew(what.project, what.program)
    if (!a.known || a.failed) return refused(`where this build stands could not be read: ${a.known ? a.failed?.reason : a.reason}`)
    const { view } = a
    const no = what.steps.flatMap((given) => whyNot(view, given) ?? [])
    if (no.length > 0) return refused(no.join('\n'))

    const each: Awaited<ReturnType<typeof coversOf>>[] = []
    // Four at a time, since each is a process.
    for (let i = 0; i < what.steps.length; i += 4) each.push(...(await Promise.all(what.steps.slice(i, i + 4).map((given) => coversOf(view.steps.find((x) => x.step === given.id) as WorkStep, given)))))
    const got = each.flatMap((e) => ('covers' in e ? [e] : []))
    const steps = got.map((e) => e.covers)
    const left = each.flatMap((e, i) => ('why' in e ? [{ step: (what.steps[i] as AheadStep).id, why: e.why }] : []))
    if (steps.length === 0) return refused(left.map((l) => `${l.step}: ${l.why}`).join('\n'))
    const costs = steps.map((s) => s.most).sort((x, y) => y - x)
    const dearest = costs[0] as number
    if (what.cap < dearest) return refused(`${steps.filter((s) => s.most === dearest).map((s) => s.step).join(', ')} can take ${dearest} paid calls, which is more than the ${what.cap} for all of them`)
    // Whichever come first: as many as fit when they are the dearest.
    let [sure, sum] = [0, 0]
    for (const c of costs) if ((sum += c) <= what.cap) sure++
    const look: AheadLook = { steps, left, cap: what.cap, hours: what.hours, until: now() + what.hours * HOUR, sure, all: sum }
    const ticket = crypto.randomBytes(24).toString('base64url')
    for (const [k, t] of tickets) if (now() - t.at >= TICKET_MS) tickets.delete(k)
    tickets.set(hashOf(ticket), { at: now(), what, look, version: view.version, files: new Map(got.map((e) => [e.covers.step, { digest: e.digest, must: e.must }])) })
    return { ok: true, look, ticket }
  }

  async function goNow(key: string, ticket: string): Promise<GoActAnswer> {
    const t = tickets.get(hashOf(ticket))
    tickets.delete(hashOf(ticket))
    if (!t || now() - t.at >= TICKET_MS) return refused('this look is no longer good: it was used, it is over ten minutes old, or the inbox was started again. Look once more')
    const { project, program } = t.what
    const steps = t.look.steps.map((x) => x.step)
    const make = (): Ahead => ({ project, program, asked: t.what.steps.filter((x) => steps.includes(x.id)), look: { ...t.look, until: now() + t.what.hours * HOUR }, at: now(), live: true, started: [], waits: [], unknown: null, ended: null, left: steps, other: null })
    // Whether one is live is looked at, and this one is written, with no other server in between.
    const begin = (): { not: string } | { s: Ahead } => {
      const not = taken()
      if (not !== null) return { not }
      const s = make()
      put(s)
      return { s }
    }
    let got: { did: ReturnType<typeof begin> } | null = null
    try {
      for (const end = performance.now() + ALONE_MS; !(got = alone(begin)) && performance.now() < end; ) await new Promise((r) => setTimeout(r, 20))
    } catch {
      return refused('what your yes is to could not be written down, so nothing was begun')
    }
    if (!got) return refused('another inbox on this machine is at its go-ahead just now, so nothing was begun: look once more')
    if ('not' in got.did) return refused(got.did.not)
    const { s } = got.did
    state = s
    yesKey = hashOf(key)
    beat = setInterval(() => void write(s), LOOK_MS).unref()
    o.onChange?.()
    void tick({ s, yes: t, looking: false, again: false, late: null })
    return { ok: true, line: 'it looks now, then each minute and when a run of it ends' }
  }

  return {
    look: ({ key, what }) => o.way.held('look', key, () => lookNow(what)),
    start: ({ key, ticket }) => o.way.held('start', key, async () => goNow(key, ticket)),
    stop: ({ key }) => o.way.held('ahead', key, async () => {
      if (!state?.live) return refused(taken() ?? 'no go-ahead is live')
      end(state, 'you', 'you ended it')
      return { ok: true, line: 'nothing more is started' }
    }, yesKey),
    read,
  }
}
const coversIn = (s: Ahead, step: string): AheadCovers => s.look.steps.find((x) => x.step === step) as AheadCovers
