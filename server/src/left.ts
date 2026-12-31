// What a run left to be ruled on, for the page: the findings its stop takes decisions on, and what it left
// beside them. It is read from the run's own `result.json` (and `args.json`, for a review), in the folder the
// engine registered, only when a page asks. Nothing from an address is joined to a path: the caller looks the
// run up among those listed. It is bounded in size and in number, and what cannot be read is said to be so:
// then nothing is offered. Nothing here throws, starts or writes anything.

import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { EngineRun, GoRun, LeftItem, RunLeft } from './types.ts'

export const LEFT_BYTES = 4 * 1024 * 1024
// As many findings as are decided on, or shown.
export const LEFT_MOST = 50
const LONGEST_WORDS = 2000
const LONGEST_ID = 200

type Json = Record<string, unknown>
const obj = (v: unknown): Json => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : [])
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
const cut = (s: string): string => (s.length > LONGEST_WORDS ? `${s.slice(0, LONGEST_WORDS)} (cut here)` : s)

const idOf = (f: Json): string => (text(f.item) || text(f.id)).replace(/^\[|\]$/g, '').trim()

// A finding in the forms the kit's scripts leave one: a reviewer's (`id`, `summary`, `fix`), one a ruler
// escalated (`item`, `text`, `reason`), or one that got no ruling (`id`, `text`).
function itemOf(f: Json): LeftItem {
  const line = typeof f.line === 'number' ? String(f.line) : text(f.line)
  const where = text(f.file) && `${text(f.file)}${line && `:${line}`}`
  const words = [[where, text(f.summary) || text(f.text)].filter(Boolean).join(' '), text(f.fix) && `Fix: ${text(f.fix)}`, text(f.reason) && `The ruler: ${text(f.reason)}`]
  return { id: idOf(f), text: cut(words.filter(Boolean).join('\n')), severity: text(f.severity) || null }
}

/**
 * What the result says was left. `decide` is a copy of `decidable` in engine/src/continue.ts, which says why
 * there is no more, and a test holds the two to each other. `asIs` is the conductor's rule for a review's args
 * (`reviewOf`, conductor/src/runs.ts), held to it the same way. `checkedOut`: another commit than the review's
 * was out when it ended. A result that says another end than the run's journal, or for a wave another task, is
 * not gone by. Pure.
 */
export function leftIn(run: Pick<EngineRun, 'script' | 'how' | 'next' | 'what' | 'stopPoint' | 'stoppedTask'>, result: unknown, args: unknown, checkedOut = false): RunLeft {
  const r = obj(result)
  const review = run.script === 'branch-review.js'
  const wave = run.script === 'sdd-wave.js'
  const stop = wave && r.stop !== undefined ? obj(r.stop) : r
  const at = text(stop.stopPoint) || text(stop.stopped) || null
  const task = obj(r.stop).task
  if (at !== run.stopPoint || (wave && (task === undefined ? null : String(task)) !== run.stoppedTask) || (!review && ['parked', 'complete'].some((s) => (r.status === s) !== (run.what === s)))) return { known: false, why: 'its result does not say the end that its journal says' }
  const rules = (run.script === 'sdd-task.js' || wave) && run.how === 'returned' && run.next === 'answer' && (at === 'ruler-concerns' || at === 'ruler-review')
  const all = rules ? list(stop.escalated).filter((f) => idOf(f) !== '') : []
  const first = new Map<string, string>()
  const twice = all.find((f) => {
    const whole = JSON.stringify(f)
    if (!first.has(idOf(f))) first.set(idOf(f), whole)
    return first.get(idOf(f)) !== whole
  })
  if (twice) return { known: false, why: `${idOf(twice).slice(0, LONGEST_ID)} comes twice, with other words, so what is decided is not clear: rule on it in the args, in a terminal` }
  const found = all.map(itemOf)
  const decide = [...new Map(found.map((f) => [f.id, f])).values()]
  if (decide.length > LEFT_MOST) return { known: false, why: `it left ${decide.length} findings, and at most ${LEFT_MOST} are settled here: do it in a terminal` }
  if (decide.some((f) => f.id.length > LONGEST_ID || f.id.includes('='))) return { known: false, why: 'the name of a finding cannot be passed on: settle them in a terminal' }
  const others = list(review ? r.residual : stop.parked).map(itemOf)
  const [head, of] = [text(obj(args).head).toLowerCase(), text(r.reviewedSha).toLowerCase()]
  const asIs = review ? head !== '' && !checkedOut && of.slice(0, head.length) === (of && head) && list(r.fixCommits).length === 0 : null
  return { known: true, decide, others: others.slice(0, LEFT_MOST), more: Math.max(0, others.length - LEFT_MOST), problem: cut(text(stop.problem)) || null, asIs }
}

// Whether the run's end names another commit that was checked out: from the last lines of its journal.
async function otherOut(file: string): Promise<boolean> {
  let h: fs.FileHandle | null = null
  try {
    h = await fs.open(file, 'r')
    const { size } = await h.stat()
    const { buffer, bytesRead } = await h.read(Buffer.alloc(Math.min(size, 256 * 1024)), 0, null, Math.max(0, size - 256 * 1024))
    const end = buffer.toString('utf8', 0, bytesRead).split('\n').findLast((l) => l.includes('"run_end"'))
    return end === undefined || text(obj(obj(JSON.parse(end)).outcome).checkedOut) !== ''
  } catch {
    return true
  } finally {
    await h?.close().catch(() => {})
  }
}

async function jsonIn(file: string): Promise<{ value: unknown; sha: string } | { why: string }> {
  let h: fs.FileHandle | null = null
  try {
    h = await fs.open(file, 'r')
    const s = await h.stat()
    if (!s.isFile() || s.size > LEFT_BYTES) return { why: 'its result is no file, or over 4 MB' }
    const bytes = await h.readFile()
    const value: unknown = JSON.parse(bytes.toString('utf8'))
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? { value, sha: createHash('sha256').update(bytes).digest('hex') } : { why: 'its result is not in a form that is known here' }
  } catch (e) {
    return { why: (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'its result is not there' : 'its result could not be read' }
  } finally {
    await h?.close().catch(() => {})
  }
}

// The same, read from the run's folder, with the sha-256 of the result as it is on the disk.
async function readWhole(run: EngineRun, runDir: string): Promise<{ l: RunLeft; sha: string }> {
  const result = await jsonIn(path.join(runDir, 'result.json'))
  if ('why' in result) return { l: { known: false, why: result.why }, sha: '' }
  const { value, sha } = result
  if (run.script !== 'branch-review.js') return { l: leftIn(run, value, null), sha }
  const args = await jsonIn(path.join(runDir, 'args.json'))
  return { l: leftIn(run, value, 'value' in args ? args.value : null, await otherOut(path.join(runDir, 'journal.jsonl'))), sha }
}

/** The same, for the page to show. */
export const readLeft = async (run: EngineRun, runDir: string): Promise<RunLeft> => (await readWhole(run, runDir)).l

/**
 * Whether what the run left goes with what is asked: each finding decided and no other, or a review whose args
 * are good as they are, or a new wave from the end its journal says. `left` is the sha-256 of the result that was
 * read, '' where the way on reads nothing from it: at the go it is the same again.
 */
export async function leftFor(run: EngineRun | null, runDir: string | null, what: GoRun): Promise<{ left: string } | { why: string }> {
  if (!('decisions' in what) && run?.next !== 'fresh-review' && run?.next !== 'new-wave') return { left: '' }
  const { l, sha } = run && runDir !== null ? await readWhole(run, runDir) : { l: { known: false as const, why: 'its folder is not known here' }, sha: '' }
  if (!l.known) return { why: `what run ${what.run} left cannot be read: ${l.why}` }
  if (!('decisions' in what)) return l.asIs !== false ? { left: sha } : { why: `run ${what.run} is a review that is not made again with the args it has: name the branch's head in new ones` }
  const given = new Set(what.decisions.map((d) => d.item))
  return l.decide.length > 0 && l.decide.length === given.size && l.decide.every((f) => given.has(f.id)) ? { left: sha } : { why: `the decisions are not one for each finding that run ${what.run} left` }
}
