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

/**
 * Removes the cells that were left by ids that have ended and have nothing that could be at work. Only
 * by the names the journal has: a store elsewhere can be of the same worktree, and share the place.
 */
export function sweep(at: Place, places: Places, j: Journal): void {
  const mine = cellsOf(at, places)
  for (const e of j.ids.values()) {
    if (!e.start || !e.over || e.damage !== null || blocks(e, false)) continue
    const cell = path.resolve(at.dir, e.start.cell)
    if (mine.includes(path.dirname(cell)) && path.basename(cell).startsWith(`${e.key}-`) && fs.existsSync(cell)) removed(cell)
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
    // Ended by the developer: only when all of it was seen to end is it known to be gone.
    return exit === null || (exit.killed === 'unsure' && stop.aborted && !exit.timedOut) ? null : exit
  })
  return { before, seen }
}

/** Keeps what a check printed and gives the line of its end. `stopped`: the developer ended it, and then it has no verdict. */
export function ended(dir: string, e: Entry, exit: Exit, argv: string[], pinnedSeen: PinnedSeen, above: string[], stopped: boolean): StageEnd {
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
  return { v: 1, kind: 'stage-end', id: e.id, ...facts, ms: exit.ms, outcome, trace, stdout: files.stdout, stderr: files.stderr, printed, toolchain: { node: process.version, platform: process.platform, arch: process.arch }, note, at: now() }
}
