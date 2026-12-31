// What `conduct add` and `conduct plan` both do to make or change a program: read their arguments and
// the words they keep, find the program that is there, and hold what goes into a printed command.

import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import type { DatabaseSync } from 'node:sqlite'
import { MAX_BODY_BYTES, get, list } from '../../records/src/records.ts'
import type { Meta, Row } from '../../records/src/records.ts'
import { branchOf, projectOf } from '../../records/src/where.ts'
import { openRecords } from './facts.ts'
import { PROGRAM_KIND, quote, shellForm, stepFolder } from './main.ts'

// ---------- the arguments ----------

export type Args = { pos: string[]; value: Map<string, string>; flag: Set<string> }
export type Options = Record<string, { type: 'string' | 'boolean' }>

// A string is why the line could not be read at all.
export function readArgs(argv: string[], options: Options): Args | string {
  let got
  try {
    got = parseArgs({ args: argv, options, allowPositionals: true, tokens: true })
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
  const value = new Map<string, string>()
  const flag = new Set<string>()
  for (const t of got.tokens) {
    if (t.kind !== 'option') continue
    if (value.has(t.name) || flag.has(t.name)) return `--${t.name} is given twice`
    if (t.value === undefined) flag.add(t.name)
    else value.set(t.name, t.value)
  }
  return { pos: got.positionals, value, flag }
}

// A number where the word is one; else the word, for parseProgram to refuse.
export const numberOr = (v: string): number | string => (/^[0-9]+(\.[0-9]+)?$/.test(v) ? Number(v) : v)

// ---------- what may go into a printed command ----------

// A word the printed command cannot say: it would be left as a placeholder.
export const breaks = (v: string): boolean => shellForm(v) === null

export const unfit = (what: string, v: string): string => `${what} ${JSON.stringify(v)} would break the printed command: PowerShell and Bash have no one form for it. Take out double quotes and line breaks, and do not mix a ' with $, !, \\ or a backtick`

// A branch name git takes and a shell reads as one word.
export const branchName = (v: string): boolean => /^[\p{L}\p{N}_][\p{L}\p{N}._/+-]*$/u.test(v) && !/\.\.|\/\/|\/\.|[./]$|\.lock(\/|$)/.test(v)

// A new program's name. It is typed into commands and is the front of its records' names.
export const PROGRAM_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

// What one step puts into its printed command. Each word has the name the person gave it by.
export type StepWords = {
  brief: string | undefined
  branch: string | undefined
  branchLabel: string
  options: (readonly [label: string, value: string])[]
  needs: string[]
  repo: unknown
}

export function stepWordProblems(w: StepWords): string[] {
  const out: string[] = []
  if (w.brief !== undefined && breaks(w.brief)) out.push(unfit('the brief path', w.brief))
  const branch = w.branch
  if (branch !== undefined && !branchName(branch)) out.push(`${w.branchLabel} ${JSON.stringify(branch)} is not a branch name: letters, digits, dots, dashes, underscores, plus and slashes`)
  for (const [label, v] of w.options) if (breaks(v)) out.push(unfit(label, v))
  for (const n of w.needs) if (n.startsWith('ruled:') && breaks(n)) out.push(unfit('the need', n))
  if (branch !== undefined && branchName(branch) && typeof w.repo === 'string') {
    const folder = stepFolder({ id: '', branch }, { repo: w.repo })
    if (breaks(folder)) out.push(unfit("the step's folder", folder))
  }
  return out
}

// ---------- a new program ----------

export const fullFolder = (repo: string | undefined, cwd: string): string => (repo === undefined ? '' : path.resolve(cwd, repo).replace(/\\/g, '/'))

// A --repo that is not a folder, a --base that is not a branch.
export function placeProblems(repo: string | undefined, base: string | undefined, cwd: string): string[] {
  const out: string[] = []
  if (repo !== undefined && !fs.statSync(path.resolve(cwd, repo), { throwIfNoEntry: false })?.isDirectory()) out.push(`--repo ${repo} is not a folder`)
  if (base !== undefined && !branchName(base)) out.push(`--base ${JSON.stringify(base)} is not a branch name`)
  return out
}

// What a new program starts as, with no step yet. `noRepo` is what the command says when none was given.
export function newProgram(a: Args, name: string, cwd: string, problems: string[], noRepo: string): Record<string, unknown> {
  if (!PROGRAM_NAME.test(name)) problems.push(`the program name ${JSON.stringify(name)} must be letters, digits, dots, dashes and underscores, starting with a letter or digit`)
  const repo = a.value.get('repo')
  if (repo === undefined) problems.push(noRepo)
  const base = a.value.get('base') ?? 'main'
  const atOnce = a.value.get('at-once')
  problems.push(...placeProblems(repo, base, cwd))
  return { version: 1, name, repo: fullFolder(repo, cwd), base, ...(atOnce === undefined ? {} : { atOnce: numberOr(atOnce) }), steps: [] }
}

// ---------- words that are kept ----------

export function readWords(file: string, given: string): { ok: true; text: string } | { ok: false; why: string } {
  let bytes: Buffer
  try {
    bytes = fs.readFileSync(file)
  } catch {
    return { ok: false, why: `cannot read ${given}` }
  }
  if (bytes.length > MAX_BODY_BYTES) return { ok: false, why: `${given} is more than 5 MB` }
  let text: string
  try {
    // The mark Windows writes first is kept: the record holds the file's bytes.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return { ok: false, why: `${given} is not UTF-8` }
  }
  if (text.includes('\u0000')) return { ok: false, why: `${given} holds a NUL` }
  if (text.trim() === '') return { ok: false, why: `${given} is empty` }
  return { ok: true, text }
}

// ---------- the program that is there ----------

export function headsOf(db: DatabaseSync, project: string, kind: string, name: string): Row[] {
  const got = get(db, { project, kind, name })
  return got?.form === 'versioned' ? got.heads : []
}

// The projects that keep a program of this name (a dropped one is not kept).
export const keptIn = (db: DatabaseSync, name: string): string[] => list(db, { kind: PROGRAM_KIND }).filter((l) => l.name === name).map((l) => l.project)

// Reads the records, when the file is there; nothing is made.
export function reading<T>(records: string, none: T, f: (db: DatabaseSync) => T): T | { why: string } {
  if (!fs.existsSync(records)) return none
  const opened = openRecords(records)
  if (!opened.known) return { why: opened.why }
  try {
    return f(opened.value)
  } finally {
    opened.value.close()
  }
}

export function splitRefusal(name: string, project: string, heads: Row[]): string {
  const ids = heads.map((h) => h.id).sort((a, b) => a - b)
  const at = `${quote(name, 'the program name')} --project ${quote(project, '--project')}`
  return [
    `program ${name} in ${project} is split: two writers wrote over the same version. Settle it first: read each version,`,
    ...ids.map((id) => `    npm run records -- get program ${at} --id ${id}`),
    '  then write one that covers them all:',
    `    npm run records -- put program ${at} --over ${ids.join(',')} --file <file>`,
  ].join('\n')
}

export function metaOf(a: Args, cwd: string): Meta {
  const who = a.value.get('who')
  return { ...(who ? { who } : {}), cwd, worktree: projectOf(cwd)?.worktree ?? null, branch: branchOf(cwd) }
}

// What a command about this program needs after the name: --project only where the name alone would
// not find it, --db when one was given.
export function findFlags(a: Args, name: string, project: string, records: string): string {
  const names = reading(records, [], (db) => keptIn(db, name))
  const elsewhere = Array.isArray(names) && names.some((x) => x !== project)
  return flagsOf(a.value.has('project') || elsewhere ? project : null, a.value.has('db') ? records : null)
}

/** The two as a command takes them; null leaves one out. */
export const flagsOf = (project: string | null, db: string | null): string =>
  `${project === null ? '' : ` --project ${quote(project, '--project')}`}${db === null ? '' : ` --db ${quote(db.replace(/\\/g, '/'), '--db')}`}`
