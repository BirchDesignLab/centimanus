// Starting a step of a build and going on from a run that ended, from the page: a look first, then one go. It
// is the only thing in the page that spends money, and it is held to that.
//
// THE KEY is asked of the wire before anything else, on every one of these acts. With a wrong one, or no
// browser paired, nothing is run and nothing is said of the program. One act takes a key without the wire's word: the
// end of a go-ahead, where the wire does not answer and the key is the one that its yes was given with (ahead.ts).
//
// A LOOK pays for nothing. For a step the atlas is asked anew, and its start must be clear; the command is
// the step's own list of arguments, never text from the page, and the page fills in only what the step
// leaves out. The step's folder is made (`engine folder`), then the engine says what the launch would be
// (`--show`). A step whose newest run died is started again in the same way, with the launch the atlas has for
// it then: the page names that run, and it must still be the newest and still dead. A run is gone on from
// only in the way it ended for (`runWaits`): as it is, with an answer to its question, or with a decision on
// each finding it left. With no problem the page gets a ticket.
//
// TWO MORE LOOKS are of a step that began: its red pull request mended, and its branch reviewed. Whether there is
// that to do is the atlas's word, as a start's is, and the engine's look must be of the very commit that word is
// of. To mend, the conductor makes the brief and the arguments (mend.ts). Each is for the step, as a start is, so
// one of them is out at a time. Who reviews is the step's to say, else the engine's, which goes by who built; where it
// cannot tell, the answer says that the person is to (`asks`), and nobody is chosen for them.
//
// WHERE IT GOES is in the look: the step's own pull request that is open, or that none is, by the reading the look itself
// made (`dest`), and it is held to that at the go. A run that is gone on from with a push has it too, where the page names
// its step and the atlas has the run there.
//
// A GO takes the ticket and nothing else. The arguments and the engine's digest that belong to it stay
// here, in memory: it is good once, for ten minutes, and gone when the server is. The step or the run is
// asked about once more, and the engine is started with that digest (`--expect`), so that it starts what was
// looked at or refuses. So a pull request that is red for another reason, or a branch with a new commit, is
// looked at anew. Whatever comes of it, nothing here starts it again. A ticket posted a second time,
// its engine's output under its name, is answered with that run, or that the inbox is the place to look.
//
// A START WITHOUT A CLICK is ahead.ts, by one yes for several steps. It has no way of its own to the engine: it is
// given `GoWay`, the very look and go above, and what it asks beside them can only refuse. It waits for a look or
// a go of a person's, and they are told to wait for one of it.
//
// A START THAT IS OUT is also written down, in `<data>/go/<hash>.on`: what it is for and the engine's process
// id. A server started anew has nothing in memory, and the engine may still be checking, with no run yet. A
// look and a go for that target refuse while such a file names a live process, has no `<hash>.id` beside it
// (with one the run is registered, and the checks of the step or the run see it) and is under an hour old. A
// process id that somebody else has by now can only make a look or a go wait, never start one, and for an
// hour at most.
//
// WHAT A DEAD RUN LEFT is the engine's `clear`, which is free. Its checkout is given back (`--release`) only
// after what it left was shown here, once for each showing, and only a look at which the engine said that no
// process holds the folder is one. A run whose owner lives is the engine's to refuse.
//
// What the engine says goes to files under `<data>/go`, named by the ticket's hash and kept 14 days. The page
// is given the engine's own words only for a refusal, as plain text. Nothing here throws, and no key, ticket,
// answer, decision or reason is in a log line or an error.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Engine, Ran, Started } from './child.ts'
import { ENGINE_RUN_ID } from './engine.ts'
import type { EngineRun, Go, GoActAnswer, GoDecision, GoDest, GoLook, GoLookAnswer, GoRefused, GoRun, GoStartAnswer, GoStep, GoWhat, KeyCheck, SessionState, WorkLaunch, WorkProgramAnswer, WorkReason, WorkStep, WorkView } from './types.ts'
import { followedBy } from './view.ts'
import { clean, parsed, plain, tabbed, wordsOf } from './said.ts'
import type { Json } from './said.ts'
import { briefFor, isSame, redOf } from './mend.ts'
import type { Brief, Clear } from './mend.ts'
import { workName } from './work.ts'

export const TICKET_MS = 10 * 60_000
export const GO_KEPT_MS = 14 * 24 * 60 * 60_000
export const GO_WAIT_MS = 60_000
// How long a written down start can hold back another one.
export const ON_MS = 60 * 60_000
// `engine folder` gives a fetch and a question to origin a minute each, the checkout five, and each question
// about what goes along half a minute; ended sooner, it would leave half a folder.
const FOLDER_MS = 15 * 60_000
export const SHOW_MS = 3 * 60_000
// It may first keep the dead run's folder.
const CLEAR_MS = 3 * 60_000
const STOP_MS = 30_000
const MAX_TICKETS = 50
const LONGEST_TEXT = 8000
const MOST_DECISIONS = 50
// What a dead run left is shown whole. This is for something gone wrong.
const LONGEST_LEFT = 64_000
const WHO = 'you, on the inbox page'
// The line in which `clear` says that no process holds the run's folder: `liveness` in engine/src/checkout.ts,
// to which a test holds it.
const NOT_RUNNING = /^it is not running: no process holds its checkout /m
// How the engine says that it cannot tell who built a branch, and so who is to review it: `builderTold` in
// engine/src/review.ts, to which a test holds it.
const WHO_BUILT = /^who built this branch cannot be told /m

// ---------- what a page may post ----------

type Input<T> = { input: T } | { error: string }

// The object with these fields and no other, else null.
export function fields(v: unknown, must: string[], may: string[] = []): Json | null {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return null
  const keys = Object.keys(v)
  return must.every((k) => keys.includes(k)) && keys.every((k) => must.includes(k) || may.includes(k)) ? (v as Json) : null
}
export const word = (v: unknown, longest = 200): v is string => typeof v === 'string' && v !== '' && v.length <= longest
const words = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= LONGEST_TEXT && !v.includes('\0')
export const isCap = (v: unknown): boolean => v === undefined || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 1)
const isRun = (v: unknown): v is string => typeof v === 'string' && ENGINE_RUN_ID.test(v)

export const NAMES = 'names are 1 to 200 characters, with no control characters, and do not start with "-"'
const TEXT = `the words are 1 to ${LONGEST_TEXT.toLocaleString('en-US')} characters`

const isStep = (v: unknown): v is GoStep => {
  const s = fields(v, ['project', 'program', 'id'])
  return s !== null && [s.project, s.program, s.id].every((n) => workName(n) !== null)
}

// One length for all of them together: they go on one command line.
function isDecisions(v: unknown): v is GoDecision[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > MOST_DECISIONS) return false
  const each = v.map((d) => fields(d, ['item', 'decision', 'reason']))
  if (!each.every((d) => d && word(d.item) && !/[=\0]/.test(d.item) && ['fix', 'stands', 'verified'].includes(d.decision as string) && words(d.reason))) return false
  const all = v as GoDecision[]
  return new Set(all.map((d) => d.item)).size === all.length && all.reduce((n, d) => n + d.item.length + d.reason.length, 0) <= LONGEST_TEXT
}

export function lookInput(body: unknown): Input<{ key: string; what: GoWhat }> {
  const b = fields(body, ['key', 'what'])
  if (!b || !word(b.key)) return { error: 'the body is { "key", "what" }' }
  const own = { key: b.key }
  const s = fields(b.what, ['step'], ['on', 'cap', 'push', 'after', 'mend', 'review'])
  const r = fields(b.what, ['run'], ['cap', 'answer', 'decisions', 'push', 'of'])
  if ((!s && !r) || (r && 'answer' in r && 'decisions' in r)) return { error: '"what" is { "step", "on"?, "cap"?, "push"?, "after"? }, { "step", "mend", "on"? }, { "step", "review", "on"? } or { "run", "cap"?, "push"?, "of"? } with "answer", "decisions" or neither' }
  if (!isCap((s ?? r)?.cap)) return { error: '"cap" is a whole number of 1 or more' }
  if (r) {
    if (!isRun(r.run)) return { error: '"run" is the id of an engine run' }
    if ('answer' in r && !words(r.answer)) return { error: `"answer": ${TEXT}` }
    if ('decisions' in r && !isDecisions(r.decisions)) return { error: `"decisions" is 1 to ${MOST_DECISIONS} of { "item", "decision", "reason" }, each item once and each decision fix, stands or verified, of at most ${LONGEST_TEXT.toLocaleString('en-US')} characters together` }
    if ('push' in r && r.push !== true) return { error: '"push" is true, or is left out' }
    if ('of' in r && !isStep(r.of)) return { error: `"of" is { "project", "program", "id" }: ${NAMES}` }
    return { input: { ...own, what: r as GoWhat } }
  }
  if (!isStep(s?.step)) return { error: `"step" is { "project", "program", "id" }: ${NAMES}` }
  if (s?.on !== undefined && s.on !== 'claude' && s.on !== 'codex') return { error: '"on" is claude or codex' }
  if (s?.push !== undefined && typeof s.push !== 'boolean') return { error: '"push" is true or false' }
  if (s?.after !== undefined && !isRun(s.after)) return { error: '"after" is the id of an engine run' }
  const other = (may: string[]): boolean => Object.keys(s as Json).some((k) => k !== 'step' && !may.includes(k))
  if (s && 'mend' in s && (s.mend !== true || other(['mend', 'on']))) return { error: '"mend" is true, with nothing but "step" and "on"' }
  if (s && 'review' in s && (s.review !== true || other(['review', 'on']))) return { error: '"review" is true, with nothing but "step" and "on"' }
  return { input: { ...own, what: s as GoWhat } }
}

export function startInput(body: unknown): Input<{ key: string; ticket: string }> {
  const b = fields(body, ['key', 'ticket'])
  return b && word(b.key) && word(b.ticket) ? { input: { key: b.key, ticket: b.ticket } } : { error: 'the body is { "key", "ticket" }' }
}

type InProgram = { key: string; project: string; program: string }
const inProgram = (body: unknown, more: string[]): Json | null => {
  const b = fields(body, ['key', 'project', 'program', ...more])
  return b && word(b.key) && workName(b.project) !== null && workName(b.program) !== null && workName(b[more[0] as string]) !== null ? b : null
}
export const actInput = {
  stop(body: unknown): Input<{ key: string; run: string }> {
    const b = fields(body, ['key', 'run'])
    return b && word(b.key) && isRun(b.run) ? { input: { key: b.key, run: b.run } } : { error: 'the body is { "key", "run" }' }
  },
  clear(body: unknown): Input<{ key: string; run: string; release: boolean }> {
    const b = fields(body, ['key', 'run', 'release'])
    return b && word(b.key) && isRun(b.run) && typeof b.release === 'boolean' ? { input: { key: b.key, run: b.run, release: b.release } } : { error: 'the body is { "key", "run", "release" }' }
  },
  done(body: unknown): Input<InProgram & { step: string }> {
    const b = inProgram(body, ['step'])
    return b ? { input: b as InProgram & { step: string } } : { error: `the body is { "key", "project", "program", "step" }: ${NAMES}` }
  },
  rule(body: unknown): Input<InProgram & { ruling: string; text: string }> {
    const b = inProgram(body, ['ruling', 'text'])
    if (!b) return { error: `the body is { "key", "project", "program", "ruling", "text" }: ${NAMES}` }
    return words(b.text) ? { input: b as InProgram & { ruling: string; text: string } } : { error: `"text": ${TEXT}` }
  },
}

// ---------- how a run is gone on from ----------

const WAYS = { 'as it is': 'is gone on with as it is', answer: 'waits for an answer', decisions: 'waits for a decision on each finding it left' }

// The one way a run that ended is gone on from, or why there is none here.
function wayOf(e: EngineRun): { way: keyof typeof WAYS } | { none: string } {
  if (e.how === 'precondition') return { none: 'never began' }
  if (e.how !== 'returned' || e.next === 'new-wave' || e.next === 'fresh-review') return { way: 'as it is' }
  if (e.next !== 'answer') return { none: 'is not gone on with from here' }
  if (e.script === 'branch-review.js' || e.stopPoint === null) return { none: 'takes its answer in a file' }
  if (e.stopPoint === 'ruler-concerns' || e.stopPoint === 'ruler-review') return { way: 'decisions' }
  return e.stopPoint.startsWith('fixer-r') ? { none: 'takes its answer in a file' } : { way: 'answer' }
}

// The scripts of a run whose `continue` takes `--then` (aheadOf, engine/src/main.ts).
const TAKES_THEN = ['sdd-wave.js', 'branch-review.js']

/** Null when this run may be gone on from in this way, else why not. */
export function runWaits(states: Iterable<SessionState>, what: GoRun): string | null {
  const { run } = what
  const all = [...states]
  const s = all.find((x) => x.id === run && x.engine)
  if (!s?.engine) return `no engine run ${run} is known here`
  if (!s.ended) return `run ${run} has not ended`
  const own = wayOf(s.engine)
  if ('none' in own) return `run ${run} ${own.none}`
  if (own.way !== ('answer' in what ? 'answer' : 'decisions' in what ? 'decisions' : 'as it is')) return `run ${run} ${WAYS[own.way]}, and in no other way`
  if (s.engine.how === 'capped' && what.cap === undefined) return `run ${run} used its whole cap: say how many paid calls it may make now`
  if (what.push && !TAKES_THEN.includes(s.engine.script ?? '')) return `run ${run} is no wave and no review of a branch, so nothing is pushed after it from here: its branch is pushed by hand`
  if (followedBy(all).has(run)) return `a later run has gone on in the checkout of run ${run}`
  return null
}

// Where what is pushed for this step goes, by this reading. The engine updates a pull request that is open from this very
// repository and looks past a fork's (`openOf`, engine/src/review.ts).
function destOf({ base, into }: WorkView, s: WorkStep): GoDest {
  const { pulls } = s.evidence
  const all = pulls.known ? pulls.value.filter((p) => p.branch === s.branch && p.state === 'OPEN' && p.fork !== true) : null
  const openInto = (branch: string): GoDest['pull'] => {
    const open = all?.filter((p) => p.base === branch)
    const own = open?.find((p) => p.fork === false)
    return own ? { number: own.number, head: own.head } : open?.length === 0 ? null : undefined
  }
  const [pull, other] = [openInto(base), into === null || into === base ? undefined : openInto(into)]
  return { base, into, ...(pull === undefined ? {} : { pull }), ...(other === undefined ? {} : { other }) }
}

// ---------- the engine's words ----------

function readLook(stdout: string): { look: Omit<GoLook, 'folder' | 'dest'>; digest: string; name: string | null } | null {
  const j = parsed(stdout)
  if (!j) return null
  const text = (v: unknown): v is string => typeof v === 'string'
  const orNull = (v: unknown): v is string | null => v === null || text(v)
  const lines = (v: unknown): v is string[] => Array.isArray(v) && v.every(text)
  const follows = j.follows === null ? null : fields(j.follows, ['run', 'answered'])
  if (!word(j.digest) || !text(j.title) || !orNull(j.name) || !text(j.repo) || !orNull(j.branch) || !orNull(j.head) || typeof j.cap !== 'number' || !orNull(j.then) || typeof j.wait !== 'boolean') return null
  if (!lines(j.seats) || !lines(j.problems) || !lines(j.notes) || !lines(j.notChecked) || (j.follows !== null && !(follows && text(follows.run) && typeof follows.answered === 'number'))) return null
  const room = Array.isArray(j.room) ? j.room.map((v) => fields(v, ['vendor', 'ok', 'why', 'until'])) : [null]
  if (!room.every((v) => v && (v.vendor === 'claude' || v.vendor === 'codex') && typeof v.ok === 'boolean' && orNull(v.why) && (v.until === null || typeof v.until === 'number'))) return null
  const { title, repo, branch, head, cap, then, wait, seats, problems, notes, notChecked } = j as unknown as GoLook
  return { look: { title, repo, branch, head, cap, follows: follows as GoLook['follows'], then, wait, seats, problems, notes, notChecked, room: room as unknown as GoLook['room'] }, digest: j.digest, name: j.name }
}

// What the engine brought into the step's folder besides what git tracks, as notes of the look: a copied
// `.env` is seen before the yes, also when an earlier look brought it. No name of a file is cut, here or in
// the engine; a line that stands for a folder says how many files it is. A list of links holds fifty at
// most, and the engine's own note has the number then. An engine from before says nothing of it.
const LISTED = 50
function broughtNotes(v: unknown): string[] {
  if (v === undefined) return []
  const b = fields(v, ['copied', 'linked', 'left', 'leftLinks', 'notes'])
  if (!b || !Object.values(b).every((l) => Array.isArray(l) && l.every((s) => typeof s === 'string'))) return ['what was brought into the folder could not be read']
  const { copied, linked, left, leftLinks, notes } = b as Record<string, string[]> as { copied: string[]; linked: string[]; left: string[]; leftLinks: string[]; notes: string[] }
  const files = (all: string[]): string => {
    const n = all.reduce((sum, line) => sum + Number(/\/ \((\d+) files\)$/.exec(line)?.[1] ?? 1), 0)
    return `${n} ${n === 1 ? 'file' : 'files'}: ${all.join(', ')}`
  }
  const own = [
    ...(copied.length ? [`copied into the folder: ${files(copied)}`] : []),
    ...(linked.length ? [`linked into the folder: ${linked.join(', ')}`] : []),
    ...(left.length ? [`named to go along and in the folder already: ${files(left)}`] : []),
    ...(leftLinks.length ? [`named to be linked and in the folder already: ${leftLinks.length}${leftLinks.length >= LISTED ? ' or more' : ''}: ${leftLinks.join(', ')}`] : []),
  ]
  return [...own.map(clean), ...notes.map(plain)].map((n) => n.replace(/\n/g, ' '))
}

// Whether a process of this id is there now. One that is not ours to signal is there too.
export function lives(pid: unknown): boolean {
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

// ---------- the rules ----------

export interface GoOptions {
  // The data folder: the files of each start are kept under it, and the engine is told it.
  data: string
  db: string
  engine: Engine
  // The conductor's `done`, `rule` and `fix`.
  conduct: (args: string[], timeoutMs?: number) => Promise<Ran>
  key: KeyCheck
  work: { anew(project: string, name: string): Promise<WorkProgramAnswer>; forget(): void }
  // `waits`: null when the run may be gone on from in this way, else why not. `over`: it said that it ended.
  // `left`: that what it left goes with what is asked, and what that was read from, else why not (left.ts).
  // `look`: a run was started, read it now.
  runs: { waits(what: GoRun): string | null; known(run: string): boolean; over(run: string): boolean; left(what: GoRun): Promise<{ left: string } | { why: string }>; look(run: string): void }
  now?: () => number
  // How long a go waits for the run's id.
  waitMs?: number
}

// What a ticket stands for. `own`: the step's launch as the atlas gave it, or what is to be mended or reviewed, and where
// it goes, to be the same at the go; `brief` too. `dest`: where a run that is gone on from goes, as far as that was known.
type Ticket = { at: number; target: string; what: GoWhat; own: string | null; args: string[]; digest: string; brief: Brief | null; dest: GoDest | null }
// What the atlas says may be done for a step. `head`: the commit it says that of, null where it names none.
type Now = { launch: WorkLaunch; own: string; head: string | null; mend: Clear | null; dest: GoDest }

const runTarget = (run: string): string => JSON.stringify(['run', run])
const targetOf = (w: GoWhat): string => ('run' in w ? runTarget(w.run) : JSON.stringify(['step', w.step.project, w.step.program, w.step.id]))
export const hashOf = (ticket: string): string => crypto.createHash('sha256').update(ticket, 'utf8').digest('hex').slice(0, 32)
export const refused = (error: string): GoRefused => ({ ok: false, error, key: false })
const WAIT = 'another one is on its way: wait until it is over, then try again'
const ON_ITS_WAY = 'a start of this is still on its way or at work: look at the inbox'

// What ahead.ts asks of the atlas's answer that a look or a go is about to go by: null, or why not. And who it
// tells of the engine it started. `noWait`: a step that says to wait for room is looked at, and so started, as one
// that does not, and the engine refuses it where there is none.
type Beside = { ask?: (a: WorkProgramAnswer) => string | null; out?: (s: Extract<Started, { ok: true }>) => void; noWait?: true }
// The last start from here for a step, or for a run that was gone on from: what it was to do once complete, and how its
// engine ended, null while that is out. Of those that this server began, and of no other.
export type Begun = { step: Extract<GoWhat, { step: unknown }>['step'] | null; run: string | null; then: string | null; ended: { at: number; code: number | null } | null }
export interface GoWay {
  // The key first, then one of its kind at a time. `known`: the hash of a key that was right before, which is let
  // through where the wire does not answer. Only for an act that keeps from paying.
  held<T>(kind: string, key: string, act: () => Promise<T>, known?: string | null): Promise<T | GoRefused>
  // Once no look and no go is on its way, and with both kept away meanwhile.
  turn<T>(act: () => Promise<T>): Promise<T>
  filled(launch: WorkLaunch, w: Pick<Extract<GoWhat, { step: unknown }>, 'on' | 'cap' | 'push'>): { args: string[] } | { error: string }
  lookAt(what: GoWhat, beside?: Beside): Promise<GoLookAnswer>
  startOf(ticket: string, beside?: Beside): Promise<GoStartAnswer>
  begun(): Begun[]
}

export function createGo(o: GoOptions): Go & { way: GoWay } {
  const now = o.now ?? (() => Date.now())
  const dir = path.join(o.data, 'go')
  const tickets = new Map<string, Ticket>()
  // The engines started from here, by what they were started for.
  const begun = new Map<string, Begun>()
  const isOut = (target: string): boolean => begun.get(target)?.ended === null
  // What is on its way: a look, a start, an act, and each stop by its run, so that nothing keeps a live run from being stopped.
  const busy = new Set<string>()
  // Whoever waits for its turn, told each time one of those is over.
  const waiting: (() => void)[] = []
  const over = (...kinds: string[]): void => {
    for (const k of kinds) busy.delete(k)
    for (const go of waiting.splice(0)) go()
  }
  // The dead runs whose leavings were shown, and when: each is good for one release.
  const shown = new Map<string, number>()

  // Only files of this one's own making, by their names.
  const prune = (): void => {
    try {
      for (const name of fs.readdirSync(dir)) {
        if (!/^[0-9a-f]{32}\.(?:out|err|id|on)$/.test(name)) continue
        const file = path.join(dir, name)
        if (now() - fs.statSync(file).mtimeMs > GO_KEPT_MS) fs.rmSync(file, { force: true })
      }
    } catch {
      // No folder yet, or a file that is held: the next start looks again.
    }
  }
  prune()

  // Whether a start of this target is written down and still out.
  const onItsWay = (target: string): boolean => {
    let names: string[]
    try {
      names = fs.readdirSync(dir)
    } catch {
      return false
    }
    return names.some((name) => {
      const hash = /^([0-9a-f]{32})\.on$/.exec(name)?.[1]
      if (!hash || fs.existsSync(path.join(dir, `${hash}.id`))) return false
      try {
        const on = parsed(fs.readFileSync(path.join(dir, name), 'utf8'))
        return on?.target === target && typeof on.at === 'number' && now() - on.at < ON_MS && lives(on.pid)
      } catch {
        return false
      }
    })
  }

  // The key, then one of its kind at a time. Another one is told to wait, and nothing is queued.
  // `already`: what is answered whatever else is out, since it does nothing. `known`: see GoWay.
  async function held<T>(kind: string, key: string, act: () => Promise<T>, already?: () => T | null, known: string | null = null): Promise<T | GoRefused> {
    const checked = await o.key(key).catch(() => refused('the key could not be checked: nothing was started'))
    if (!checked.ok && (checked.key || known !== hashOf(key))) return { ok: false, error: checked.error, key: checked.key }
    const had = already?.() ?? null
    if (had !== null) return had
    if (busy.has(kind)) return refused(WAIT)
    busy.add(kind)
    try {
      return await act()
    } catch {
      // Never the error's own words: they could hold what was posted.
      return refused('the inbox failed at this. Look at the inbox before you try again')
    } finally {
      over(kind)
    }
  }
  async function turn<T>(act: () => Promise<T>): Promise<T> {
    while (busy.has('look') || busy.has('start')) await new Promise<void>((resolve) => waiting.push(resolve))
    busy.add('look').add('start')
    try {
      return await act()
    } finally {
      over('look', 'start')
    }
  }

  // The step's launch, when its start is clear now, or when nothing but `after`, its dead newest run, is against it;
  // or what is to be mended or reviewed, when that is.
  async function clearNow({ step, on, after, mend, review }: Extract<GoWhat, { step: unknown }>, ask?: Beside['ask']): Promise<Now | { error: string }> {
    const a = await o.work.anew(step.project, step.program)
    const no = ask?.(a) ?? null
    if (no !== null) return { error: no }
    if (!a.known) return { error: `where this step stands is not known: ${a.reason}` }
    if (a.failed) return { error: `where this step stands could not be read just now: ${a.failed.reason}` }
    const s = a.view.steps.find((x) => x.step === step.id)
    if (!s) return { error: `the program has no step ${step.id}` }
    const { dispatch: d } = s
    const said = (all: WorkReason[]): string => all.map((r) => `${r.source}: ${r.text}`).join('; ')
    const dest = destOf(a.view, s)
    const clear = (launch: WorkLaunch, own: unknown, more: Partial<Now> = {}): Now => ({ launch, own: JSON.stringify([own, dest]), head: null, mend: null, dest, ...more })
    // One that is gone on from here may have no run yet that the atlas sees.
    if (s.evidence.runs.known && s.evidence.runs.value.some((r) => isOut(runTarget(r.run)) || onItsWay(runTarget(r.run)))) return { error: ON_ITS_WAY }
    if (mend) {
      const m = s.mend
      if (m?.answer !== 'clear') return { error: `this step is not one to mend now: ${m ? said(m.reasons) : s.eligibility.reason}` }
      return clear({ args: [], missing: m.on === null ? [{ what: '--on', hole: '' }] : [], then: 'push', place: m.place }, [m.on, m.run, m.place, redOf(m.pull, m.standing)], { head: m.standing.head, mend: m })
    }
    if (review) {
      const r = s.review
      if (r?.answer !== 'clear') return { error: `this step's branch is not one to review now: ${r ? said(r.reasons) : s.eligibility.reason}` }
      // Who reviews is the engine's to work out, and the person's only where the step leaves it open.
      const missing = on !== undefined && r.on === null ? [...r.launch.missing, { what: '--on', hole: '' }] : r.launch.missing
      return clear({ ...r.launch, missing }, r, { head: r.head })
    }
    const why = said(d.reasons)
    const start = (launch: WorkLaunch): Now => clear(launch, launch)
    if (after !== undefined) return d.answer === 'withheld' && d.again?.run === after ? start(d.again.launch) : { error: `this step is not one to start again after run ${after}: ${why || 'it is clear to start as it is'}` }
    return d.answer === 'clear' ? start(d.launch) : { error: `this step is not clear to start: ${why}` }
  }

  // Where a run that is gone on from with a push goes, read now; null where its step was not named or is not known to have it.
  async function destNow(what: GoRun): Promise<GoDest | null> {
    if (!what.push || !what.of) return null
    const { project, program, id } = what.of
    const a = await o.work.anew(project, program)
    const s = a.known && !a.failed ? a.view.steps.find((x) => x.step === id) : undefined
    return a.known && s?.evidence.runs.known && s.evidence.runs.value.some((r) => r.run === what.run) ? destOf(a.view, s) : null
  }

  // The step's own arguments with what the page fills in, or why they do not make a start.
  function filled(launch: WorkLaunch, w: Pick<Extract<GoWhat, { step: unknown }>, 'on' | 'cap' | 'push'>): { args: string[] } | { error: string } {
    const left = new Set(launch.missing.map((m) => m.what))
    const args = [...launch.args]
    for (const [flag, value, name] of [['--on', w.on, 'vendor'], ['--cap', w.cap === undefined ? undefined : String(w.cap), 'cap']] as const) {
      if (left.delete(flag)) {
        if (value === undefined) return { error: `the step names no ${name}: say which` }
        args.push(flag, value)
      } else if (value !== undefined) return { error: `the step names its own ${name}` }
    }
    if (left.size > 0) return { error: `the step leaves out ${[...left].join(' and ')}: write it into the program first` }
    if (w.push) {
      if (launch.then !== null) return { error: 'the step names its own --then' }
      args.push('--then', 'pr')
    }
    return { args }
  }

  async function lookAt(what: GoWhat, { ask, noWait }: Beside = {}): Promise<GoLookAnswer> {
    const target = targetOf(what)
    if (isOut(target) || onItsWay(target)) return refused(ON_ITS_WAY)
    let args: string[]
    let folder: GoLook['folder'] = null
    let own: string | null = null
    let brought: string[] = []
    let brief: Brief | null = null
    let dest: GoDest | null = null
    let of: { head: string; branch: string } | null = null
    if ('run' in what) {
      const why = o.runs.waits(what)
      if (why !== null) return refused(why)
      const l = await o.runs.left(what)
      if ('why' in l) return refused(l.why)
      own = l.left
      dest = await destNow(what)
      const said = 'answer' in what ? ['--answer', what.answer] : 'decisions' in what ? what.decisions.flatMap((d) => ['--decide', `${d.item}=${d.decision}:${d.reason}`]) : []
      args = ['continue', what.run, ...said, ...(what.cap === undefined ? [] : ['--cap', String(what.cap)]), ...(what.push ? ['--then', 'pr'] : [])]
    } else {
      const clear = await clearNow(what, ask)
      if ('error' in clear) return refused(clear.error)
      const got = filled(clear.launch, what)
      if ('error' in got) return refused(got.error)
      args = noWait ? got.args.filter((a) => a !== '--wait') : got.args
      own = clear.own
      dest = clear.dest
      const { repo, branch, base, at } = clear.launch.place
      const made = await o.engine.ask(['folder', '--repo', repo, '--branch', branch, '--base', base, '--at', at], FOLDER_MS)
      if (made.code !== 0) return refused(wordsOf(made, 'making the folder'))
      const f = parsed(made.stdout)
      if (!f || typeof f.made !== 'boolean') return refused("the engine's answer about the folder could not be read")
      brought = [...(what.after === undefined ? [] : [`run ${what.after} died: this starts its step again from the beginning. A command it started may still work in the folder, and what it writes there would be committed as the new run's: look for it first`]), ...broughtNotes(f.brought)]
      folder = { made: f.made, from: typeof f.from === 'string' ? f.from : null }
      if (clear.head !== null) of = { head: clear.head, branch }
      if (clear.mend) {
        const made = await briefFor(o.conduct, { program: what.step.program, id: what.step.id }, inIt({ project: what.step.project }), clear.mend, clear.mend.on ?? (what.on as string))
        if ('error' in made) return refused(made.error)
        brief = made
        args = made.args
        brought.push(...made.notes)
      }
    }
    const shown = await o.engine.ask([...args, '--show'], SHOW_MS)
    if (shown.code !== 0) return { ...refused(wordsOf(shown, 'the look')), ...('review' in what && WHO_BUILT.test(shown.stderr) ? { asks: 'on' } : {}) }
    const got = readLook(shown.stdout)
    if (!got) return refused("the engine's look could not be read")
    const look: GoLook = { ...got.look, notes: [...brought, ...got.look.notes], folder, ...(brief ? { brief: tabbed(brief.text) } : {}), ...(dest ? { dest } : {}) }
    if (look.problems.length > 0) return { ok: true, look, ticket: null }
    if (of && (look.head !== of.head || look.branch !== of.branch)) return refused(`the folder is at ${look.head?.slice(0, 12) ?? 'no commit'} on ${look.branch ?? 'no branch'}, and this is of ${of.head.slice(0, 12)} on ${of.branch}: look once more`)
    // A wave has the time in the name it is given when the step names none: under another it is another launch.
    if (args[0] === 'wave' && got.name !== null) args = [...args, '--name', got.name]
    const ticket = crypto.randomBytes(24).toString('base64url')
    tickets.set(hashOf(ticket), { at: now(), target, what, own, args, digest: got.digest, brief, dest })
    for (const k of tickets.keys()) {
      if (tickets.size <= MAX_TICKETS) break
      tickets.delete(k)
    }
    return { ok: true, look, ticket }
  }

  const idIn = (file: string): string | null => {
    try {
      const m = /^(\S+)\r?\n/.exec(fs.readFileSync(file, 'utf8'))
      return m && ENGINE_RUN_ID.test(m[1] as string) ? (m[1] as string) : null
    } catch {
      return null
    }
  }
  const textIn = (file: string): string => {
    try {
      return plain(fs.readFileSync(file, 'utf8'))
    } catch {
      return ''
    }
  }

  // A ticket whose start left an engine's output under its name was used, by this server or one before it.
  // It starts nothing again, and it is not told that nothing was started.
  function usedBefore(given: string): GoStartAnswer | null {
    const hash = hashOf(given)
    if (!fs.existsSync(path.join(dir, `${hash}.out`))) return null
    const run = idIn(path.join(dir, `${hash}.id`))
    return run !== null ? { ok: true, run } : { ...refused('this was started once already: look at the inbox'), began: 'not known' }
  }

  async function startOf(given: string, beside: Beside = {}): Promise<GoStartAnswer> {
    const not = (error: string): GoStartAnswer => ({ ...refused(error), began: 'no' })
    const hash = hashOf(given)
    const t = tickets.get(hash)
    // Used from here on, whatever comes of it.
    tickets.delete(hash)
    if (!t || now() - t.at >= TICKET_MS) return not('this look is no longer good: it was used, it is over ten minutes old, or the inbox was started again. Look once more')
    if (isOut(t.target) || onItsWay(t.target)) return not(ON_ITS_WAY)
    if ('run' in t.what) {
      // The slow one first. Where it was not known, the look said no more than what the engine does either way.
      if ((t.dest?.pull !== undefined || t.dest?.other !== undefined) && JSON.stringify(await destNow(t.what)) !== JSON.stringify(t.dest)) return not('where its branch goes is not as it was looked at, or is not known now. Look once more')
      const l = await o.runs.left(t.what)
      if ('why' in l) return not(l.why)
      if (l.left !== t.own) return not('what the run left was changed since it was looked at. Look once more')
      const why = o.runs.waits(t.what)
      if (why !== null) return not(why)
    } else {
      const clear = await clearNow(t.what, beside.ask)
      if ('error' in clear) return not(clear.error)
      if (clear.own !== t.own) return not('the step was changed since it was looked at. Look once more')
      if (t.brief && !isSame(t.brief)) return not('the brief was changed since it was looked at. Look once more')
    }
    prune()
    fs.mkdirSync(dir, { recursive: true })
    const file = (kind: string): string => path.join(dir, `${hash}.${kind}`)
    const s = await o.engine.start([...t.args, '--expect', t.digest, '--run-id-file', file('id')], { out: file('out'), err: file('err') })
    if (!s.ok) return not(`the engine could not be started: ${plain(s.error)}`)
    beside.out?.(s)
    try {
      fs.writeFileSync(file('on'), JSON.stringify({ target: t.target, pid: s.pid, at: now() }))
    } catch {
      // The engine is out either way, and what is in memory holds it while this server is there.
    }
    try {
      return await waitFor(s, t, file)
    } catch {
      return { ...refused('not known: the inbox failed after it started the engine. Look at the inbox before you try again'), began: 'not known' }
    }
  }

  // The engine was started. Its run, or what is known.
  async function waitFor(s: Extract<Started, { ok: true }>, t: Ticket, file: (kind: string) => string): Promise<GoStartAnswer> {
    // Any other look at the same thing was of how it stood before this.
    for (const [k, other] of tickets) if (other.target === t.target) tickets.delete(k)
    const then = t.args.indexOf('--then')
    const b: Begun = { step: 'step' in t.what ? t.what.step : null, run: 'run' in t.what ? t.what.run : null, then: then === -1 ? null : (t.args[then + 1] ?? null), ended: null }
    begun.set(t.target, b)
    let ended: { code: number | null } | null = null
    void s.exited.then((code) => {
      ended = { code }
      b.ended = { at: now(), code }
      try {
        fs.rmSync(file('on'), { force: true })
      } catch {
        // Held by something: with its process gone it says nothing, and prune takes it.
      }
      o.work.forget()
    })
    const until = performance.now() + (o.waitMs ?? GO_WAIT_MS)
    for (;;) {
      // Asked before the file is read, so that an id written right before the end is seen.
      const over = ended as { code: number | null } | null
      const run = idIn(file('id'))
      if (run !== null) {
        o.runs.look(run)
        return { ok: true, run }
      }
      if (over) return { ...refused(textIn(file('err')) || `the engine ended with ${over.code === null ? 'no code' : `code ${over.code}`} before it named a run, and said nothing`), began: 'ended' }
      if (performance.now() >= until) return { ...refused('not known yet: look at the inbox'), began: 'not known' }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }

  const said = (r: Ran, what: string): GoActAnswer => (r.code === 0 ? { ok: true, line: plain(r.stdout) } : refused(wordsOf(r, what)))
  const conduct = async (args: string[]): Promise<GoActAnswer> => said(await o.conduct(args), 'the conductor')
  const act = async (key: string, fn: () => Promise<GoActAnswer>, kind = 'act'): Promise<GoActAnswer> => {
    try {
      return await held(kind, key, fn)
    } finally {
      o.work.forget()
    }
  }
  const inIt = (i: Pick<InProgram, 'project'>): string[] => ['--project', i.project, '--db', o.db, '--who', WHO]

  return {
    way: { held: (kind, key, act, known) => held(kind, key, act, undefined, known), turn, filled, lookAt, startOf, begun: () => [...begun.values()] },
    look: ({ key, what }) => held('look', key, () => lookAt(what)),
    async start({ key, ticket }) {
      const got = await held('start', key, () => startOf(ticket), () => usedBefore(ticket))
      o.work.forget()
      return got.ok || 'began' in got ? got : { ...got, began: 'no' }
    },
    stop: ({ key, run }) => act(key, async () => (o.runs.known(run) ? said(await o.engine.ask(['stop', run], STOP_MS), 'the stop') : refused(`no engine run ${run} is known here`)), `stop ${run}`),
    clear: ({ key, run, release }) =>
      act(key, async () => {
        if (!o.runs.known(run)) return refused(`no engine run ${run} is known here`)
        if (o.runs.over(run)) return refused(`run ${run} did not die: it ended`)
        const at = shown.get(run)
        shown.delete(run)
        if (release && (at === undefined || now() - at >= TICKET_MS)) return refused('see what it left first: that was not shown in the last ten minutes')
        const r = await o.engine.ask(['clear', run, ...(release ? ['--release'] : [])], CLEAR_MS)
        const all = clean(r.stdout)
        const whole = all.slice(0, LONGEST_LEFT)
        // Seen while it may be at work, it can leave more than was shown: that is no showing.
        if (r.code === 0 && !release && !NOT_RUNNING.test(whole)) return refused(`run ${run} may be at work, so its folder is not given back. What the engine says of it:\n${whole}`)
        // Nor is one that is cut short.
        if (r.code === 0 && !release && all.length > LONGEST_LEFT) return refused(`what run ${run} left is longer than can be shown here, so its folder is not given back from here. See it whole in a terminal: npm run engine -- clear ${run}. To give the folder back then: the same with --release. The first of it:\n${whole}`)
        if (r.code === 0 && !release) shown.set(run, now())
        return r.code === 0 ? { ok: true, line: whole } : refused((!r.timedOut && whole) || wordsOf(r, 'the look at what it left'))
      }),
    done: (i) => act(i.key, () => conduct(['done', i.program, i.step, ...inIt(i)])),
    rule: (i) => act(i.key, () => conduct(['rule', i.program, i.ruling, ...inIt(i), '--text', i.text])),
  }
}
