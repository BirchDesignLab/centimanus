// The operations: register, run, status, resolve. A run is one process from its admission to its receipt.
// What it says at the end is read back from the journal like any other's: nothing it remembers counts.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { checkout } from '../../compare/src/cell.ts'
import { command, lastLine } from '../../compare/src/command.ts'
import type { Exit } from '../../compare/src/command.ts'
import { removed } from '../../compare/src/folder.ts'
import { makeStore, Refused, storeIn } from '../../compare/src/git.ts'
import { keepRecipe } from '../../compare/src/kept.ts'
import { pinnedChange, pinnedIn } from '../../compare/src/pinned.ts'
import { readRecipe } from '../../compare/src/recipe.ts'
import { argument } from '../../compare/src/shell.ts'
import { inside } from '../../compare/src/where.ts'
import type { Env } from '../../compare/src/where.ts'
import { approvalOf, blocks, digestOf, keyOf, lower, newest, parse } from './journal.ts'
import type { Approval, Entry, Journal, Launcher, Limits, Line, Registered } from './journal.ts'
import { keptIn } from './kept.ts'
import { COPY, still } from './launcher.ts'
import { late, missed } from './look.ts'
import type { Ask as LookAsk } from './look.ts'
import { isOf, receiptOf, recipeFile } from './receipt.ts'
import type { Kept, Receipt } from './receipt.ts'
import { approvalFor } from './register.ts'
import { blocker, ended, moved, newCell, placesOf, start, sweep, workPlace } from './stage.ts'
import type { Facts, Places } from './stage.ts'
import { awaitHold, Ended, holdId, interruption, isAlive, now, readJournal, recover, Refusal, underLock } from './store.ts'
import type { Book, Place, Say } from './store.ts'

export type Moment = 'admitted' | 'bound' | 'ready' | 'stage-start' | 'stage-child' | 'stage-end' | 'observed'
/** For a test, which calls this code with them: no flag and no variable sets one. `limits` go into a registration. `look` is another program for a look. `at` is waited for at each moment of a run. */
export type Seams = { limits?: Partial<Limits>; places?: Places; look?: string; at?: (moment: Moment) => void | Promise<void> }
export type Where = { at: Place; env: Env; say: Say; stop: AbortSignal; seams: Seams }

// How much longer than a capture may take the end of an id waits for the store.
const MORE_MS = 5000
const POLL_MS = 100

const newestOf = (j: Journal): Registered[] => j.registrations.filter((r) => newest(j, r.name) === r)
const entryOf = (j: Journal, id: string): Entry | undefined => j.ids.get(lower(id))
const damaged = (j: Journal): Refusal | null => (j.damage === null ? null : new Refusal('journal-damaged', `${j.damage}: nothing new is started in this store. Move it away and register again, or set CENTIMANUS_DATA to another folder`))
const thereIs = (at: Place): boolean => fs.existsSync(at.dir)
const journalAt = (at: Place): Journal => (thereIs(at) ? readJournal(at.dir) : parse(Buffer.alloc(0)))

/** The command that says an id left nothing at work. */
const resolving = (at: Place, id: string): string => `node ${argument(path.join(COPY, 'check', 'src', 'main.ts'))} resolve ${id} --gone --root ${argument(at.root)}`
const unknownChild = (at: Place, e: Entry): Refusal => new Refusal('child-unknown', `${e.id} ${e.end?.atWork ? 'has ended, and something of it was still at work' : 'was interrupted, and whether a process of it is left is not known'}${e.child ? ` (its check was process ${e.child.pid})` : ''}. Look for one, end it, then say so: ${resolving(at, e.id)}`)

// The store, or why there can be none that this code writes.
function storeAt(at: Place): void {
  try {
    makeStore(at.dir)
  } catch (e) {
    throw e instanceof Refused ? new Refusal('journal-damaged', e.message) : e
  }
}

// Turns a wait that ended into its refusal, where there is no id to write it on.
async function orRefused<T>(job: Promise<T>, stop: AbortSignal): Promise<T> {
  try {
    return await job
  } catch (e) {
    if (!(e instanceof Ended)) throw e
    throw stop.aborted ? new Refusal('stopped', 'stopped before anything was written') : new Refusal('out-of-time', e.message)
  }
}

export type RegisterAsk = { name: string; recipe: string; leave: string[]; approve?: string }
export type Registering = { approve: string; would: Approval } | { registered: Approval; revision: number }

export async function register(w: Where, ask: RegisterAsk): Promise<Registering> {
  const { at } = w
  // A name keeps the spelling it was first given.
  const name = newest(journalAt(at), ask.name)?.name ?? ask.name
  const look = (): ReturnType<typeof approvalFor> & { digest: string } => {
    const found = approvalFor({ root: at.root, name, recipe: ask.recipe, leave: ask.leave, limits: w.seams.limits ?? {} })
    return { ...found, digest: digestOf(found.would) }
  }
  const first = look()
  if (ask.approve === undefined) return { approve: first.digest, would: first.would }
  const held = (digest: string): void => {
    if (digest !== ask.approve) throw new Refusal('approval-changed', `what would be approved now has the digest ${digest}, not the one given: look at it again`)
  }
  held(first.digest)
  storeAt(at)
  const { captureMs } = first.would.limits
  return await orRefused(
    underLock(at.dir, 'register', Date.now() + captureMs + MORE_MS, w.say, (book) => {
      const wrong = damaged(book.journal)
      if (wrong) throw wrong
      const { would, recipe, digest } = look()
      held(digest)
      try {
        keepRecipe(storeIn(at.dir), recipe)
      } catch (e) {
        throw e instanceof Refused ? new Refusal('journal-damaged', e.message) : e
      }
      const last = newest(book.journal, name)
      // The same approved again changes nothing.
      if (last?.digest === digest) return { registered: approvalOf(last), revision: last.revision }
      const revision = (last?.revision ?? 0) + 1
      book.add({ v: 1, kind: 'registered', ...would, revision, digest, at: now() })
      return { registered: would, revision }
    }, w.stop),
    w.stop,
  )
}

// Why a registration can no longer be run on, or null.
function outdated(at: Place, j: Journal, reg: Registered, kept: Kept): string | null {
  const last = newest(j, reg.name)
  if (reg.root !== at.root) return `it was approved for ${reg.root}, and the folder is ${at.root} now: approve it again`
  if (reg.argv[0] !== process.execPath) return `it was approved to run on ${reg.argv[0]}, and this is ${process.execPath}: approve it again`
  if (last && last.digest !== reg.digest) return `another registration of ${reg.name} was approved since: revision ${last.revision}`
  return kept.file(recipeFile(reg.recipe.sha256), reg.recipe.sha256) ? null : `the kept recipe ${path.join(at.dir, recipeFile(reg.recipe.sha256))} is gone or is not what was approved: take away what is there and approve it again`
}

type Owned = { id: string; key: string; reg: Registered; deadline: number }

// An id of this process, admitted, with its hold; or one that is there already.
async function admitted(w: Where, ask: { name: string; id?: string; launcher: Launcher }): Promise<Owned | { known: string }> {
  const { at } = w
  const known = (j: Journal): { known: string } | null => {
    const e = ask.id === undefined ? undefined : entryOf(j, ask.id)
    if (!e) return null
    if (!isOf(e, ask.name)) throw new Refusal('id-taken', `the id ${e.id} is one of ${e.admit?.name}, not of ${ask.name}`)
    return { known: e.id }
  }
  const allowed = (j: Journal): Registered => {
    const wrong = damaged(j)
    if (wrong) throw wrong
    const reg = newest(j, ask.name)
    if (reg) return reg
    throw new Refusal('not-registered', `no check ${ask.name} is registered for ${at.root}`)
  }
  const before = journalAt(at)
  const there = known(before)
  if (there) return there
  const { totalMs } = allowed(before).limits
  storeAt(at)
  return await orRefused(
    underLock(at.dir, 'run', Date.now() + totalMs, w.say, (book) => {
      const since = known(book.journal)
      if (since) return since
      allowed(book.journal)
      recover(book)
      const block = blocker(book.journal)
      if (block) throw unknownChild(at, block)
      const reg = allowed(book.journal)
      const why = outdated(at, book.journal, reg, keptIn(at.dir))
      if (why !== null) throw new Refusal('approval-changed', why)
      const id = ask.id ?? `${now().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}-${crypto.randomBytes(4).toString('hex')}`
      const key = keyOf(id)
      // Kept until this process ends. No one else asks for the hold of an id that is not admitted.
      if (!holdId(at.dir, key, `run ${id}`)) throw new Error(`the hold of ${id} is taken, and ${id} is not in the journal`)
      const from = Date.now()
      const deadline = from + reg.limits.totalMs
      book.add({ v: 1, kind: 'admit', id, name: reg.name, root: at.root, revision: reg.revision, at: new Date(from).toISOString(), deadline: new Date(deadline).toISOString(), launcher: ask.launcher, caller: { source: 'terminal', verified: false } })
      return { id, key, reg, deadline }
    }, w.stop),
    w.stop,
  )
}

/** One run of an id this process owns. Each step either goes on or writes the end of the id. */
class Run {
  readonly w: Where
  readonly mine: Owned

  constructor(w: Where, mine: Owned) {
    this.w = w
    this.mine = mine
  }

  get entry(): Entry {
    return entryOf(readJournal(this.w.at.dir), this.mine.id) as Entry
  }

  // Writes lines, once the store is let go. Where it cannot be had the id is left with no end, and the
  // next command finds it. Gives whether they were written: a lost line can have ended the id.
  async write(lines: (e: Entry) => Line[]): Promise<boolean> {
    const { at, say } = this.w
    const { id, reg } = this.mine
    try {
      return await underLock(at.dir, `run ${id}`, Date.now() + reg.limits.captureMs + MORE_MS, say, (book) => {
        const e = entryOf(book.journal, id) as Entry
        if (e.over) return false
        book.add(...lines(e))
        return true
      })
    } catch (e) {
      say(`${id} is left with no end: ${(e as Error).message}`)
      return false
    }
  }

  async turn(kind: 'refused' | 'expired', code: string, why: string): Promise<void> {
    await this.write(({ id }) => [{ v: 1, kind, id, code, why, at: now() }])
  }

  async expire(why = ''): Promise<void> {
    if (this.w.stop.aborted) await this.turn('expired', 'stopped', 'the developer stopped it before its check started')
    else await this.turn('expired', 'out-of-time', why)
  }

  // A look at the folder. Its own process writes its line; one that was ended before it could is written here.
  async look(what: LookAsk['what'], until: number): Promise<void> {
    const { at, env, seams, stop } = this.w
    const from = Date.now()
    try {
      still(this.entry.admit?.launcher.commit as string, env, until)
    } catch (e) {
      if (!(e instanceof Refusal)) throw e
      const why = Date.now() >= until ? late(until - from) : e.message
      return void (await this.write(({ id }) => [what === 'request' && Date.now() < until ? { v: 1, kind: 'refused', id, code: e.code, why, at: now() } : missed({ id, what }, why)]))
    }
    const ms = Math.max(1, until - Date.now())
    const ask: LookAsk = { dir: at.dir, root: at.root, id: this.mine.id, what, until, ms }
    const ran = await command([process.execPath, '--disable-warning=ExperimentalWarning', seams.look ?? path.join(import.meta.dirname, 'look.ts'), JSON.stringify(ask)], at.dir, env, ms, { stop })
    const { request, seen, over } = this.entry
    if (stop.aborted || over || (what === 'request' ? request : seen)) return
    const why = ran.timedOut ? late(ms) : `the look at the folder failed: ${lastLine(ran.stderr) ?? ran.error ?? `it ended with ${ran.code}`}`
    await this.write((e) => (e.request && what === 'request' ? [] : [missed(ask, why)]))
  }

  async moment(at: Moment): Promise<void> {
    await this.w.seams.at?.(at)
  }

  async all(): Promise<void> {
    const { at, stop } = this.w
    const { reg, deadline } = this.mine
    await this.moment('admitted')
    if (!stop.aborted) await this.look('request', Math.min(Date.now() + reg.limits.captureMs, deadline))
    const { request, over } = this.entry
    if (over) return
    if (stop.aborted) return await this.expire()
    // Not even that it could not be bound could be written.
    if (!request) return
    await this.moment('bound')

    // What was approved is what is bound, the recipe among it, or nothing runs.
    const j = readJournal(at.dir)
    const why = outdated(at, j, reg, keptIn(at.dir))
    if (why !== null) return await this.turn('refused', 'approval-changed', why)
    const kept = readRecipe(path.join(at.dir, recipeFile(reg.recipe.sha256)))
    const pins = [...kept.pinned, reg.recipe.path]
    const held = pinnedIn(storeIn(at.dir), request.tree, pins)
    const approved = new Map([...reg.judge, reg.recipe].map((f) => [f.path, f.sha256]))
    const other = [...approved].find(([file, sha]) => held.get(file) !== sha)?.[0] ?? [...held.keys()].find((file) => !approved.has(file))
    if (other !== undefined) return await this.turn('refused', 'approval-changed', `${other} is ${held.has(other) ? 'not as it was approved' : 'approved, and not in the version this is bound to'}: register again to approve it as it is now`)

    let running: () => void
    try {
      running = await awaitHold(at.dir, 'running', `run ${this.mine.id}`, deadline, this.w.say, stop)
    } catch (e) {
      if (e instanceof Ended) return await this.expire(`its time was over before its check could start: ${e.message}`)
      throw e
    }
    try {
      if (!(await this.stage(request.tree, pins, held))) return
    } finally {
      running()
    }
    await this.moment('stage-end')
    if (stop.aborted) return void (await this.write((e) => [interruption(e)]))
    if (Date.now() >= deadline) await this.write(({ id }) => [missed({ id, what: 'observed' }, 'the time for this check was over before the folder could be looked at again')])
    else await this.look('observed', Date.now() + reg.limits.captureMs)
    await this.moment('observed')
    if (!stop.aborted && !this.entry.seen) return
    await this.write((e) => [stop.aborted ? interruption(e) : { v: 1, kind: 'done', id: e.id, at: now() }])
  }

  // Runs the judge on a cell of the bound tree, with `running` held. Gives whether the run goes on.
  async stage(tree: string, pins: string[], held: Map<string, string>): Promise<boolean> {
    const { at, env, say, stop, seams } = this.w
    const { id, key, reg, deadline } = this.mine
    const places = seams.places ?? placesOf()
    sweep(at, places, readJournal(at.dir))
    const unclean = (above: string[]): string => `no place to make the version in is clean: a cell would have these above it, and Node would look there: ${above.join(', ') || 'the folders for it are links, or inside what is only read'}`
    const place = workPlace(at, places)
    if ('above' in place) return (await this.turn('refused', 'unclean-work', unclean(place.above)), false)
    let cell = newCell(place.cells, key)
    // Whether the cell may go: not while something may be at work in it.
    let done = true
    try {
      checkout(storeIn(at.dir), tree, cell)
      await this.moment('ready')
      let began: Awaited<ReturnType<typeof start>> | null
      try {
        began = await underLock(at.dir, `run ${id}`, deadline, say, async (book) => {
          recover(book, key)
          const no = this.barred(book, places.above(place.cells), unclean)
          if (no) {
            if (!entryOf(book.journal, id)?.over) book.add({ v: 1, id, at: now(), ...no })
            return null
          }
          done = false
          return await start(book, { id, cell, reg, pins, held, env, deadline, stop, at: (m) => this.moment(m) })
        }, stop)
      } catch (e) {
        if (!(e instanceof Ended)) throw e
        return (await this.expire('its time was over before its check could start'), false)
      }
      if (!began) return false
      const exit = await began.seen
      // What it came to is worked out before its cell is moved.
      const facts = exit && this.facts(exit, cell, pins, held, began.before, places)
      const to = facts && !facts.atWork ? await moved(cell, key) : null
      if (!facts || (to === null && facts.exit.killed)) {
        say(`the check of ${id} was ended, and not all it had started was seen to end`)
        return (await this.write((e) => [interruption(e)]), false)
      }
      if (to === null) say(`something the check of ${id} had started is still at work`)
      else cell = to
      const wrote = await this.write((e) => {
        const end = ended(at.dir, e, reg.argv, { ...facts, atWork: to === null })
        const child = to === null ? 'unknown' : 'gone'
        return stop.aborted ? [end, { v: 1, kind: 'interrupted', id, during: facts.stopped ? 'stage' : 'after', child, at: now() }] : [end]
      })
      done = wrote && to !== null
      return wrote && !stop.aborted
    } finally {
      if (done && !removed(cell)) say(`the version could not be removed, and ${inside(at.dir, cell) ? 'the next check here removes it' : 'it stays'}: ${cell}`)
    }
  }

  // The last look before the launch: what keeps it from starting now, or null. A stop is asked for as
  // `lock` is taken, and none can come between.
  barred(book: Book, above: string[], unclean: (above: string[]) => string): { kind: 'refused' | 'expired'; code: string; why: string } | null {
    const { at } = this.w
    const { reg, deadline } = this.mine
    const block = blocker(book.journal)
    if (block) return { kind: 'refused', code: 'child-unknown', why: unknownChild(at, block).message }
    const why = outdated(at, book.journal, reg, keptIn(at.dir))
    if (why !== null) return { kind: 'refused', code: 'approval-changed', why }
    if (above.length) return { kind: 'refused', code: 'unclean-work', why: unclean(above) }
    return Date.now() < deadline ? null : { kind: 'expired', code: 'out-of-time', why: 'its time was over before its check could start' }
  }

  facts(exit: Exit, cell: string, pins: string[], held: Map<string, string>, before: string | null, places: Places): Facts {
    const after = before === null ? pinnedChange(cell, pins, held) : null
    const pinnedSeen = { beforeCheck: before === null ? 'same' : 'changed', afterCheck: before !== null ? null : after === null ? 'same' : 'changed', first: before ?? after } as const
    return { exit, pinnedSeen, above: places.above(path.dirname(cell)), stopped: this.w.stop.aborted && exit.killed !== undefined && !exit.timedOut, atWork: exit.held === true }
  }
}

// Waits for the end of an id another process is at work on. Gives whether that is still there.
async function follow(w: Where, id: string): Promise<boolean> {
  const { at, stop, say } = w
  for (let said = false; ; ) {
    const j = readJournal(at.dir)
    const e = entryOf(j, id) as Entry
    if (j.damage !== null || e.damage !== null || e.over) return false
    if (stop.aborted) return true
    if (!isAlive(at.dir, e.key) || e.lost) {
      // Only its hold says that it is dead, and that is asked with `lock` held: another that looks for the
      // dead at that moment would take this for its owner.
      try {
        await underLock(at.dir, 'run', Date.now() + (e.registration?.limits.captureMs ?? 0) + MORE_MS, say, (book) => recover(book), stop)
      } catch (error) {
        if (error instanceof Ended) return stop.aborted
        throw error
      }
      if (entryOf(readJournal(at.dir), id)?.over) continue
    }
    if (!said) say(`${e.id} is at work in another process: waiting for its end. Ctrl+C ends only the waiting`)
    said = true
    await sleep(POLL_MS)
  }
}

function receiptIn(at: Place, j: Journal, e: Entry, kept: Kept, alive: boolean): Receipt {
  return receiptOf(e, j, kept, { alive, unresolved: blocks(e, alive) })
}

export async function run(w: Where, ask: { name: string; id?: string; launcher: Launcher }): Promise<Receipt> {
  const { at, say } = w
  const mine = await admitted(w, ask)
  let alive = false
  if ('known' in mine) alive = await follow(w, mine.known)
  else {
    say(`id ${mine.id}`)
    const own = new Run(w, mine)
    try {
      await own.all()
    } catch (e) {
      say(`${mine.id} failed: ${(e as Error).message}`)
      await own.write((entry) => [interruption(entry)])
    }
  }
  const j = readJournal(at.dir)
  return receiptIn(at, j, entryOf(j, 'known' in mine ? mine.known : mine.id) as Entry, keptIn(at.dir), alive)
}

const LAST = 10

export type Overview = {
  registrations: (Approval & { revision: number; digest: string })[]
  unfinished: { id: string; check: string | null; status: string; since: string | null }[]
  blocked: { id: string; check: string | null; resolve: string }[]
  last: Receipt[]
  /** There only when the journal is damaged. */
  damaged?: string
}

const noId = (at: Place, id: string): Refusal => new Refusal('unknown-id', `no check with the id ${id} was ever admitted for ${at.root}`)

/** Reads, and nothing else: no lock is taken, no line written and no store made. */
export function status(w: Where, id?: string): Receipt | Overview {
  const { at, say } = w
  const j = journalAt(at)
  if (j.half) say(`the journal ends in half a line of ${j.half.bytes} bytes: it does not count`)
  const kept = keptIn(at.dir)
  const alive = (e: Entry): boolean => !e.over && isAlive(at.dir, e.key)
  if (id !== undefined) {
    const e = entryOf(j, id)
    if (!e) throw noId(at, id)
    return receiptIn(at, j, e, kept, alive(e))
  }
  const all = [...j.ids.values()]
  const last = all.slice(-LAST).reverse().map((e) => receiptIn(at, j, e, kept, alive(e)))
  return {
    registrations: newestOf(j).map((r) => ({ ...approvalOf(r), revision: r.revision, digest: r.digest })),
    unfinished: all.filter((e) => !e.over).map((e) => ({ id: e.id, check: e.admit?.name ?? null, status: !alive(e) || e.lost ? 'interrupted' : e.start ? 'running' : 'waiting', since: e.admit?.at ?? null })),
    blocked: all.filter((e) => blocks(e, alive(e))).map((e) => ({ id: e.id, check: e.admit?.name ?? null, resolve: resolving(at, e.id) })),
    last,
    ...(j.damage === null ? {} : { damaged: j.damage }),
  }
}

/** Writes the developer's word that no process of an id is left. */
export async function resolve(w: Where, id: string): Promise<{ resolved: string }> {
  const { at } = w
  const found = entryOf(journalAt(at), id)
  if (!found) throw damaged(journalAt(at)) ?? noId(at, id)
  return await orRefused(
    underLock(at.dir, 'resolve', Date.now() + (found.registration?.limits.captureMs ?? 0) + MORE_MS, w.say, (book) => {
      const wrong = damaged(book.journal)
      if (wrong) throw wrong
      const e = entryOf(book.journal, id) as Entry
      const release = holdId(at.dir, e.key, 'resolve')
      if (!release) throw new Refusal('still-running', `${e.id} is at work in a process that is still there: wait for its end, or stop it`)
      try {
        if (!blocks(e, false)) throw new Refusal('nothing-to-resolve', `${e.id} left nothing that is not known`)
        book.add(...(e.over ? [] : [interruption(e)]), { v: 1, kind: 'resolved', id: e.id, at: now() })
        return { resolved: e.id }
      } finally {
        release()
      }
    }, w.stop),
    w.stop,
  )
}
