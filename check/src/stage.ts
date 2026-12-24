// The one stage of a check: where its cell is made, the judge started on it, and what it came to.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { judged } from '../../compare/src/cell.ts'
import { command, environment } from '../../compare/src/command.ts'
import type { Exit } from '../../compare/src/command.ts'
import { sha256 } from '../../compare/src/digest.ts'
import { fromTop, kindAt, removed } from '../../compare/src/folder.ts'
import { pinnedChange } from '../../compare/src/pinned.ts'
import { inside, realPath, writeJson } from '../../compare/src/where.ts'
import type { Env } from '../../compare/src/where.ts'
import { packagesAbove } from '../../compare/src/work.ts'
import { blocks, filesOf, outcomeOf } from './journal.ts'
import type { Entry, Journal, PinnedSeen, Registered, StageEnd } from './journal.ts'
import { now } from './store.ts'
import type { Book, Place } from './store.ts'

/** What a check asks of the machine to find its work place. A test gives its own. */
export type Places = { temp: string; above: (folder: string) => string[] }
export const placesOf = (): Places => ({ temp: os.tmpdir(), above: packagesAbove })

const TEMP = 'centimanus-check-1'

// The two folders cells are made in, the store's first. One behind a link, or inside a folder that is
// only read, is none.
function cellsOf(at: Place, places: Places): string[] {
  const temp = realPath(places.temp)
  const linked = kindAt(temp, `${TEMP}/${at.key}/cells`) === 'link'
  return [...(kindAt(at.dir, 'cells') === 'link' ? [] : [path.join(at.dir, 'cells')]), ...(linked || at.closed.some((folder) => inside(folder, path.join(temp, TEMP))) ? [] : [path.join(temp, TEMP, at.key, 'cells')])]
}

/** The folder cells are made in: the first with no `node_modules` and no `package.json` in it or above it. Else what is above. */
export function workPlace(at: Place, places: Places): { cells: string } | { above: string[] } {
  const above: string[] = []
  for (const cells of cellsOf(at, places)) {
    const found = places.above(cells)
    if (!found.length) return { cells }
    above.push(...found)
  }
  return { above: [...new Set(above)] }
}

export const newCell = (cells: string, key: string): string => path.join(cells, `${key}-${crypto.randomBytes(6).toString('hex')}`)

// Whether nothing of an id can be at work any more.
const isDone = (e: Entry): boolean => e.over !== null && e.damage === null && !blocks(e, false)

/**
 * Removes the cells that were left by ids that have ended and have nothing that could be at work. The
 * caller has `running`. In the store any cell of such an id goes. In the temporary folder only one the
 * journal names: a store elsewhere can be of the same worktree, and share the place.
 */
export function sweep(at: Place, places: Places, j: Journal): void {
  const over = [...j.ids.values()].filter(isDone)
  const own = path.join(at.dir, 'cells')
  for (const cells of cellsOf(at, places)) {
    const names = cells === own ? (fs.existsSync(own) ? fs.readdirSync(own) : []) : over.flatMap((e) => (e.start && path.dirname(e.start.cell) === cells ? [path.basename(e.start.cell)] : []))
    for (const name of names) if (over.some((e) => name.startsWith(`${e.key}-`))) removed(path.join(cells, name))
  }
}

// How long a cell may be in the way of its own move: Windows lets go of an ended process, and a scanner of a file, a moment late.
const MOVE_MS = 5000

/**
 * What a cell waits before it is asked to move. On Windows a process has its folder only a moment after
 * its start, and until then the folder can be moved from under it. Measured with 45 busy processes: once
 * in 12 it still could be 40 ms after the start, and never at 80 ms. What a check started was started
 * before the check ended, so every try to move comes at least this long after it, the later ones too.
 */
export const SETTLE_MS = process.platform === 'win32' ? 250 : 0

/**
 * Moves a cell to a free name beside it and gives that, or null: it cannot be moved. On Windows a process
 * that has it, or a folder or an open file in it, keeps it where it is. No other system says so.
 * `settle`: the wait before the first try. A test gives its own.
 */
export async function moved(cell: string, key: string, settle: () => Promise<unknown> = () => sleep(SETTLE_MS)): Promise<string | null> {
  await settle()
  const to = newCell(path.dirname(cell), key)
  for (const until = Date.now() + MOVE_MS; ; await sleep(50)) {
    try {
      fs.renameSync(cell, to)
      return to
    } catch (e) {
      // The check can have taken it away itself.
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return cell
      if (Date.now() >= until) return null
    }
  }
}

/** An id that keeps new work from starting, or null. Asked once the dead have their ends: any that has none is alive. */
export const blocker = (j: Journal): Entry | null => [...j.ids.values()].find((e) => blocks(e, true)) ?? null

// How long an ended check may take to be seen to end, after its time or a stop.
const GONE_MS = 20_000

/** `seen`: null where what became of the child is not known. `before`: the first pinned path that was not as approved, and then nothing was started. */
export type Started = { seen: Promise<Exit | null>; before: string | null }

/**
 * Starts the judge, with its start on the disk before and its process right after: the caller has
 * `lock`, and gives it back once this returns.
 */
export async function start(book: Book, ask: { id: string; cell: string; reg: Registered; pins: string[]; held: Map<string, string>; env: Env; deadline: number; stop: AbortSignal; at: (moment: 'stage-start' | 'stage-child') => void | Promise<void> }): Promise<Started> {
  const { id, cell, reg, stop } = ask
  // A cell elsewhere has its full path.
  const told = inside(book.dir, cell) ? fromTop(book.dir, cell) : cell
  book.add({ v: 1, kind: 'stage-start', id, stage: 'check', argv: reg.argv, cell: told, at: now() })
  await ask.at('stage-start')
  const before = pinnedChange(cell, ask.pins, ask.held)
  if (before !== null) return { before, seen: Promise.resolve({ code: null, timedOut: false, error: `it was not started: ${before} was not as approved`, stdout: '', stderr: '', cut: [], ms: 0 }) }
  const over = new AbortController()
  const end = AbortSignal.any([stop, over.signal])
  let failed: unknown = null
  const ms = Math.max(1, Math.min(reg.limits.checkMs, ask.deadline - Date.now()))
  const ran = command(reg.argv, cell, environment(reg.env, ask.env, cell), ms, {
    stop: end,
    started: (pid) => {
      try {
        book.add({ v: 1, kind: 'stage-child', id, pid, at: now() })
      } catch (e) {
        // A child nothing speaks of is ended at once.
        failed = e
        over.abort()
      }
    },
  })
  await ask.at('stage-child')
  const stopped = new Promise<void>((resolve) => (end.aborted ? resolve() : end.addEventListener('abort', () => resolve(), { once: true })))
  const late = Promise.race([stopped, sleep(ms, undefined, { ref: false })]).then(() => sleep(GONE_MS, null, { ref: false }))
  const seen = Promise.race([ran, late]).then((exit) => {
    if (failed !== null) throw failed
    // Ended by its time or by the developer: only when all of it was seen to end is it known to be gone.
    return exit?.killed === 'unsure' ? null : exit
  })
  return { before, seen }
}

/** What was seen of a check that has ended. `stopped`: the developer ended it, and then it has no verdict. `atWork`: something it had started is not gone. */
export type Facts = { exit: Exit; pinnedSeen: PinnedSeen; above: string[]; stopped: boolean; atWork: boolean }

/** Keeps what a check printed and gives the line of its end. */
export function ended(dir: string, e: Entry, argv: string[], { exit, pinnedSeen, above, stopped, atWork }: Facts): StageEnd {
  const files = filesOf(e.key)
  const ran = judged(argv, exit)
  const said = stopped ? null : ran.said
  fs.mkdirSync(path.join(dir, 'runs', e.key), { recursive: true })
  const keep = (name: string, text: string): string => {
    fs.writeFileSync(path.join(dir, name), text, { flush: true })
    return sha256(text)
  }
  const printed = { stdout: keep(files.stdout, exit.stdout), stderr: keep(files.stderr, exit.stderr) }
  const trace = said && { file: files.trace, sha256: sha256(writeJson(path.join(dir, files.trace), said)) }
  const facts = { exit: stopped ? null : exit.code, timedOut: exit.timedOut, verdict: said?.verdict ?? null, pinnedSeen, above }
  const outcome = outcomeOf(facts)
  const otherwise = stopped ? 'the developer stopped the check' : ran.outcome === 'timed out' ? `the check was not done after ${exit.ms} ms` : ran.note
  const note =
    outcome !== 'indeterminate'
      ? otherwise
      : pinnedSeen.beforeCheck === 'changed'
        ? `${pinnedSeen.first} was not as approved in the cell, so the check did not run`
        : `${pinnedSeen.afterCheck === 'changed' ? `the check changed what judges it: ${pinnedSeen.first}` : `there was something above the cell once the check had ended: ${above.join(', ')}`}; otherwise ${ran.outcome}`
  return { v: 1, kind: 'stage-end', id: e.id, ...facts, ms: exit.ms, outcome, trace, stdout: files.stdout, stderr: files.stderr, printed, toolchain: { node: process.version, platform: process.platform, arch: process.arch }, note, ...(atWork && { atWork }), at: now() }
}
