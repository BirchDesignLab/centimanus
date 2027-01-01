// The brief that mends a red pull request, for a look of go.ts. The conductor makes it (`conduct fix --json`),
// since it knows what the brief says, which command runs it and what stands against that, and only it reads the
// logs. Here its answer is held to what the atlas said a moment before, and to the very file it names: what
// starts is the brief that was shown. Nothing here is paid for, and nothing is started.
//
// A log is somebody else's words. It is in the brief, which the page shows as text, and in nothing else: no
// command, no note and no error here has a word of it.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import type { Ran } from './child.ts'
import { clean, parsed, wordsOf } from './said.ts'
import type { Json } from './said.ts'
import type { WorkStanding, WorkStep } from './types.ts'

// The conductor asks gh for where the pull request stands (75 s at most) and for up to eight logs, a minute each.
export const MEND_MS = 10 * 60_000

export type Clear = Extract<NonNullable<WorkStep['mend']>, { answer: 'clear' }>
// `file`, `digest`: the brief that the engine is given, to be the same at the go.
export type Brief = { args: string[]; file: string; digest: string; text: string; notes: string[] }

/**
 * What is wrong with a pull request, in one form: at which commit, which checks failed, and whether it has conflicts. That
 * one of the two is not known is said as such, since GitHub may be about to say either.
 */
export function redOf(pull: number, { head, checks, conflicts }: WorkStanding): string {
  const failed = checks.is === 'failed' ? checks.failed.map((f) => JSON.stringify([f.name, f.url])).sort() : checks.is === 'not known' ? checks.is : []
  return JSON.stringify([pull, head, failed, conflicts])
}

const digestOf = (text: string | Buffer): string => createHash('sha256').update(text).digest('hex')

/** Whether the brief's file still has the words that were looked at. */
export function isSame({ file, digest }: Pick<Brief, 'file' | 'digest'>): boolean {
  try {
    return digestOf(fs.readFileSync(file)) === digest
  } catch {
    return false
  }
}

const text = (v: unknown): v is string => typeof v === 'string'
const texts = (v: unknown): v is string[] => Array.isArray(v) && v.every(text)
const isLog = (v: unknown): v is { job: string; cut: number; why: string | null } => v !== null && typeof v === 'object' && text((v as Json).job) && typeof (v as Json).cut === 'number' && ((v as Json).why === null || text((v as Json).why))

// How many logs are in it, and of which there is none and why.
function notesOf(logs: { job: string; cut: number; why: string | null }[], noLog: string[]): string[] {
  const has = logs.filter((l) => l.why === null)
  if (logs.length + noLog.length === 0) return []
  return [
    `${has.length === 0 ? 'no log is' : `${has.length} ${has.length === 1 ? 'log is' : 'logs are'}`} in the brief, of ${logs.length + noLog.length} checks or jobs that failed`,
    ...logs.flatMap((l) => (l.why !== null ? [`the log of job ${l.job} could not be read: ${l.why}`] : l.cut > 0 ? [`the log of job ${l.job} is there by its end: ${l.cut} characters were left out`] : [])),
    ...(noLog.length > 0 ? [`no log could be asked for of ${noLog.join(', ')}: they name no job of this repository`] : []),
  ].map((n) => clean(n).replace(/\n/g, ' '))
}

/** The brief for this step, made now and held to `m`. `conduct`: the conductor, with the options that find the program. */
export async function briefFor(conduct: (args: string[], timeoutMs: number) => Promise<Ran>, step: { program: string; id: string }, options: string[], m: Clear, on: string): Promise<Brief | { error: string }> {
  const r = await conduct(['fix', step.program, step.id, ...options, `--on=${on}`, '--json'], MEND_MS)
  const j = parsed(r.stdout)
  if (j?.ok === false && texts(j.problems) && j.problems.length > 0) return { error: clean(j.problems.join('\n')) }
  if (r.code === 3 && j?.ok === true) return { error: 'somebody else made a brief for this at the same moment: look once more' }
  if (r.code !== 0) return { error: wordsOf({ ...r, stdout: '' }, 'making the brief') }
  const { file, digest, brief, args, logs, noLog, pull, standing, against } = j ?? {}
  if (!text(file) || !text(digest) || !text(brief) || !texts(args) || args[0] !== 'brief' || args[1] !== file || !Array.isArray(logs) || !logs.every(isLog) || !texts(noLog) || typeof pull !== 'number' || !texts(against) || digestOf(brief) !== digest) return { error: "the conductor's answer about the brief could not be read" }
  if (redOf(pull, standing as WorkStanding) !== redOf(m.pull, m.standing)) return { error: 'what is wrong with the pull request changed as it was looked at: look once more' }
  if (against.length > 0) return { error: `it is not mended as it stands now:\n${clean(against.join('\n'))}` }
  return { args, file, digest, text: brief, notes: notesOf(logs, noLog) }
}
