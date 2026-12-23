// The attempts at one cell: each written down as it starts and again as it ends, its output kept
// beside the run, and what the two of a `--twice` come to together.

import fs from 'node:fs'
import path from 'node:path'
import { runCell, unrun } from './cell.ts'
import type { Outcome, Ran } from './cell.ts'
import { npmOf } from './command.ts'
import type { Store } from './git.ts'
import type { Prepared } from './layer.ts'
import type { Recipe } from './recipe.ts'
import { inStore } from './record.ts'
import type { Artifact, Attempt, CellName, Log } from './record.ts'
import { writeJson } from './where.ts'
import type { Env } from './where.ts'

/** `attempts`: the lines of `executions.jsonl` that say how each attempt ended. */
export type Cell = { name: string; tree: string | null; outcome: Outcome; summary: string | null; note: string | null; trace: string | null; attempts: Attempt[] }

/** `work`: the run's work folder. `above`: what is above it. `cells`: the folder in it the cells of this run are in. `dir`: where its output goes. `kept`: where the recipe's bytes are. */
export type Job = { store: Store; recipe: Recipe; env: Env; run: string; work: string; above: string[]; cells: string; dir: string; kept: string; pins: string[]; pinned: Attempt['pinned']; log: Log }

export const shortSha = (sha256: string): string => sha256.slice(0, 12)

// Two attempts are the same when they came to the same outcome and said the same.
const verdictOf = (r: Ran): string => JSON.stringify([r.outcome, r.said?.verdict, r.said?.summary])
const shown = (r: Ran, more: boolean): string => (more && typeof r.said?.summary === 'string' ? `${r.outcome} (${r.said.summary})` : r.outcome)
const digest = (a: Artifact | undefined): string => (a?.sha256 ? shortSha(a.sha256) : 'nothing')

type Done = { ran: Ran; line: Attempt; trace: string | null }

// The layer of a line: the one the cell was given, or was to be given. null: the recipe names no install.
function layerOf(prepared: Prepared | null, given: Ran['packages']): Attempt['layer'] {
  if (!prepared) return null
  if ('failed' in prepared) return { key: prepared.key, install: prepared.install, packages: null, copyMs: null, after: null }
  const { key, install, packages } = prepared.layer
  const had = { key, install, packages: packages.map(({ path, sha256 }) => ({ path, sha256 })) }
  if (given && 'refused' in given) return { ...had, copyMs: null, after: null, refused: given.refused }
  return { ...had, copyMs: given?.copyMs ?? null, after: given?.after ?? null }
}

async function attempt(job: Job, name: string, n: number, tree: string, prepared: Prepared | null): Promise<Done> {
  const { store, recipe, run } = job
  // The table's A and B are `a` and `b` in a line.
  const cell = name.toLowerCase() as CellName
  const id = `${run}/${cell}-${n}`
  const start = new Date().toISOString()
  job.log({ kind: 'attempt-start', id, run, cell, attempt: n, tree, at: start })
  const layer = prepared && 'layer' in prepared ? prepared.layer : null
  // Every attempt has a folder of its own, so nothing one leaves can reach another.
  const ran = prepared && 'failed' in prepared ? unrun('does not install', prepared.failed) : await runCell(store, tree, path.join(job.cells, `${name}-${n}`), recipe, job.env, layer, job.pins)

  const label = path.join(job.dir, n === 1 ? name : `${name}-${n}`)
  let trace: string | null = null
  if (ran.build || ran.check) {
    fs.writeFileSync(`${label}.stdout`, ran.stdout)
    fs.writeFileSync(`${label}.stderr`, ran.stderr)
  }
  if (ran.said) {
    trace = `${label}.trace.json`
    writeJson(trace, ran.said)
  }
  const line: Attempt = {
    kind: 'attempt',
    id,
    run,
    cell,
    attempt: n,
    start,
    end: new Date().toISOString(),
    tree,
    recipe: { sha256: recipe.sha256, kept: job.kept },
    pinned: job.pinned,
    pinnedSeen: ran.pinnedSeen,
    toolchain: { node: process.version, platform: process.platform, arch: process.arch, npm: [recipe.install, recipe.build, recipe.check].some((argv) => argv?.[0] === 'npm') ? npmOf().version : null },
    layer: layerOf(prepared, ran.packages),
    build: ran.build,
    artifacts: ran.artifacts,
    check: ran.check,
    outcome: ran.outcome,
    trace: trace === null ? null : inStore(store, trace),
  }
  job.log(line)
  return { ran, line, trace }
}

// The artifacts two attempts on one tree made differently.
function unlike(first: Ran, second: Ran): string[] {
  if (!first.artifacts.length || !second.artifacts.length) return []
  return first.artifacts.flatMap((a, i) => {
    const b = second.artifacts[i]
    return a.kind === b?.kind && a.sha256 === b.sha256 ? [] : [`${a.path} came to ${digest(a)}, then ${digest(b)}`]
  })
}

/** Runs a cell, once or twice, and gives its row. `beside` is what else the row has to say. */
export async function attempts(job: Job, name: string, tree: string, prepared: Prepared | null, twice: boolean, beside: string[]): Promise<Cell> {
  const { ran: first, line, trace } = await attempt(job, name, 1, tree, prepared)
  // With no packages nothing runs, and a second time would say the same.
  const again = twice && !(prepared && 'failed' in prepared) ? await attempt(job, name, 2, tree, prepared) : null
  const second = again?.ran ?? null
  const other = second ? unlike(first, second) : []
  const apart = second !== null && verdictOf(first) !== verdictOf(second)
  const differs = apart || other.length > 0
  const why = apart && second ? `${shown(first, first.outcome === second.outcome)}, then ${shown(second, first.outcome === second.outcome)}` : differs && first.note === null ? `${shown(first, false)} both times` : first.note
  const notes = [why, ...(other.length ? [`the build is not reproducible: ${other.join(', ')}`] : []), ...new Set([...beside, ...first.beside, ...(second?.beside ?? [])])].filter((n) => n !== null)
  return {
    name,
    tree,
    outcome: differs ? 'differs between runs' : first.outcome,
    // Only a verdict that stood is quoted: anything else says why in its note.
    summary: !differs && first.note === null && typeof first.said?.summary === 'string' ? first.said.summary : null,
    note: notes.length ? notes.join('; ') : null,
    trace,
    attempts: again ? [line, again.line] : [line],
  }
}
