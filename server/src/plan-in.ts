// An approved plan becomes a program, from the page: a look first, then Keep. Both are `conduct plan`, run as a
// child process (child.ts), and what a plan is and what is wrong with one is the conductor's to say. Nothing
// here is paid for and nothing is started.
//
// THE KEY is asked of the wire before anything else, for a look too: it reads a file of this machine. With a
// wrong one nothing is said of the file, not even whether it is there.
//
// THE FILE is a full path of this machine that ends in `.md`, a file itself and no link to one, of 1 MB at
// most. Anything else is refused before the conductor is started, and nothing of a file is said here.
//
// KEEP takes the look's digest (`--expect`), so that what was looked at is written or nothing is. The page
// gives the same fields again: nothing is remembered here between the two. A child that dies, takes too long
// or says something else leaves it not known whether it was kept, and that is what is said.
//
// What was typed is in no log line and no error, and the child's standard error is not passed on.

import fs from 'node:fs'
import path from 'node:path'
import type { Ran } from './child.ts'
import type { GoRefused, KeyCheck, PlanDraft, PlanIn, PlanKeepAnswer, PlanLook, PlanLookAnswer, PlanStep, PlanWhat } from './types.ts'
import { workName } from './work.ts'

// The records wait ten seconds for their file, and it is asked for more than once.
export const PLAN_MS = 60_000
export const MAX_PLAN_BYTES = 1024 * 1024
const LONGEST = 1000
// As on what `done` and `rule` record (go.ts), to which a test holds it.
const WHO = 'you, on the inbox page'

// ---------- what a page may post ----------

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v)
// eslint-disable-next-line no-control-regex
const word = (v: unknown): v is string => typeof v === 'string' && v !== '' && v.length <= LONGEST && !/[\u0000-\u001f\u007f-\u009f]/.test(v)
const MUST = ['key', 'file', 'program']
const MAY = ['repo', 'base', 'atOnce']

type Input<T> = { input: T } | { error: string }
function read<T>(body: unknown, must: string[]): Input<T> {
  const error = `the body is { ${[...must.map((k) => `"${k}"`), ...MAY.map((k) => `"${k}"?`)].join(', ')} }, each 1 to ${LONGEST} characters with no control characters; "program" is at most 200 and does not start with "-"`
  if (!isObject(body)) return { error }
  const keys = Object.keys(body)
  if (!must.every((k) => keys.includes(k)) || !keys.every((k) => (must.includes(k) || MAY.includes(k)) && word(body[k])) || workName(body.program) === null) return { error }
  return { input: body as T }
}
export const planInput = {
  look: (body: unknown): Input<{ key: string } & PlanWhat> => read(body, MUST),
  keep: (body: unknown): Input<{ key: string; digest: string } & PlanWhat> => read(body, [...MUST, 'digest']),
}

// ---------- the file ----------

// A path from the root of a disk of this machine. On Windows no share and no device, and no colon after the
// drive's: that would name a stream inside another file.
const isFull = (p: string): boolean => (process.platform === 'win32' ? /^[A-Za-z]:[\\/][^:]*$/.test(p) : p.startsWith('/'))

/** Why this is no plan's file to look at, or null. Nothing of what is in it is read. */
export function fileProblem(file: string): string | null {
  if (!isFull(file)) return "the plan's file is given by its full path on this machine"
  if (!/\.md$/i.test(file)) return "the plan's file ends in .md"
  let at: fs.Stats
  try {
    at = fs.lstatSync(file)
  } catch {
    return "the plan's file is not there, or cannot be read"
  }
  if (!at.isFile()) return "the plan's file is a link, a folder or no file"
  return at.size > MAX_PLAN_BYTES ? "the plan's file is more than 1 MB" : null
}

// ---------- the conductor's answer ----------

const text = (v: unknown): v is string => typeof v === 'string'
const orNull = (v: unknown): boolean => v === null || text(v)
const lines = (v: unknown): v is string[] => Array.isArray(v) && v.every(text)
const isStep = (s: unknown): s is PlanStep => isObject(s) && text(s.id) && text(s.kind) && ['new', 'changed', 'same', 'kept'].includes(s.is as string) && lines(s.needs) && orNull(s.branch) && orNull(s.on) && (s.cap === null || typeof s.cap === 'number') && [null, 'push', 'pr'].includes(s.then as string | null) && orNull(s.what)

function lookOf(j: Json): PlanLook | null {
  const { name, project, repo, base, atOnce, plan, writes, steps, changes, notes, digest } = j
  if (![name, project, repo, base, plan, digest].every(text) || typeof atOnce !== 'number' || !isObject(writes) || typeof writes.program !== 'boolean' || typeof writes.plan !== 'boolean') return null
  if (!Array.isArray(steps) || !steps.every(isStep) || !lines(changes) || !lines(notes)) return null
  return { name, project, repo, base, atOnce, plan, writes, steps, changes, notes, digest } as PlanLook
}

// A refusal: every problem, and a draft where the plan has no table.
function notMade(j: Json): { problems: string[]; draft: PlanDraft | null } | null {
  const { problems, draft } = j
  if (j.ok !== false || !lines(problems) || problems.length === 0) return null
  if (draft !== null && !(isObject(draft) && text(draft.text) && lines(draft.says))) return null
  return { problems, draft: draft as PlanDraft | null }
}

function objectIn(stdout: string): Json {
  try {
    const v: unknown = JSON.parse(stdout)
    return isObject(v) ? v : {}
  } catch {
    return {}
  }
}

// The versions a write made, null for one that was as it is kept.
const isWrote = (v: unknown): boolean => isObject(v) && [v.program, v.plan].every((n) => n === null || Number.isSafeInteger(n))

const refused = (error: string): GoRefused => ({ ok: false, error, key: false })
const how = (r: Ran): string => (!r.started ? 'the conductor could not be started' : r.timedOut ? 'the conductor took too long and was ended' : `the conductor ended with ${r.code === null ? 'no code' : `code ${r.code}`} and gave no answer that can be read`)

// ---------- the rules ----------

export function createPlanIn(o: { db: string; conduct: (args: string[]) => Promise<Ran>; key: KeyCheck; work: { forget(): void } }): PlanIn {
  const busy = new Set<string>()

  // The key, the file, then one of its kind at a time: another one is told to wait.
  async function held<T>(kind: string, key: string, w: PlanWhat, act: () => Promise<T>): Promise<T | GoRefused> {
    const checked = await o.key(key).catch(() => refused('the key could not be checked: nothing was read'))
    if (!checked.ok) return { ok: false, error: checked.error, key: checked.key }
    const why = fileProblem(w.file) ?? (w.repo !== undefined && !isFull(w.repo) ? 'the repository is given by its full path on this machine' : null)
    if (why !== null) return refused(why)
    if (busy.has(kind)) return refused('another one is on its way: wait until it is over, then try again')
    busy.add(kind)
    try {
      return await act()
    } finally {
      busy.delete(kind)
    }
  }

  // Each value in one word with its option, so that none is taken for an option itself.
  const args = (w: PlanWhat, last: string): string[] => ['plan', w.program, w.file, `--db=${o.db}`, `--who=${WHO}`, ...(w.repo === undefined ? [] : [`--repo=${w.repo}`]), ...(w.base === undefined ? [] : [`--base=${w.base}`]), ...(w.atOnce === undefined ? [] : [`--at-once=${w.atOnce}`]), '--json', last]

  async function look(w: PlanWhat): Promise<PlanLookAnswer> {
    const r = await o.conduct(args(w, '--show'))
    const j = objectIn(r.stdout)
    const seen = r.code === 0 && j.ok === true ? lookOf(j) : null
    if (seen) return { ok: true, look: seen, problems: [], draft: null }
    const not = r.code === 2 ? notMade(j) : null
    return not ? { ok: true, look: null, ...not } : refused(how(r))
  }

  async function keep(w: PlanWhat, digest: string): Promise<PlanKeepAnswer> {
    const r = await o.conduct(args(w, `--expect=${digest}`))
    const j = objectIn(r.stdout)
    // Only the answer of a write says that it was kept, and only of this program: a look's has no `wrote`.
    if (r.code === 0 && j.ok === true && j.name === w.program && text(j.project) && isWrote(j.wrote) && lines(j.split)) return { ok: true, project: j.project, name: w.program }
    const not = r.code === 2 ? notMade(j) : null
    if (not) return { ...refused(not.problems.join('\n')), kept: 'no' }
    if (!r.started) return { ...refused(how(r)), kept: 'no' }
    const name = /^[\w.-]+$/.test(w.program) ? w.program : '<program>'
    return { ...refused(`${how(r)}. To see whether it was kept, look at the plan again: when it was, there is nothing to keep. Or in a terminal: npm run conduct -- status ${name}`), kept: 'not known' }
  }

  return {
    look: ({ key, ...w }) => held('look', key, w, () => look(w)),
    async keep({ key, digest, ...w }) {
      const got = await held('keep', key, w, () => keep(w, digest).finally(() => o.work.forget()))
      return got.ok || 'kept' in got ? got : { ...got, kept: 'no' }
    },
  }
}
