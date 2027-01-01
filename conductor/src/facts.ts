// The facts that come from outside the program: pull requests from GitHub, and the developer's
// rulings and "done"s from the records file. Read only: nothing here writes, and no process is
// started except `gh`, through a runner that is passed in (ghRunner is the real one, a test passes a
// stand-in). Whatever cannot be read is "not known" (known.ts), never a throw and never an empty
// answer.
//
// The record kinds read here, which `conduct rule` and `conduct done` (task 4) write:
//
//   ruling  kind `ruling`, name = the ruling's own name (what a program's `ruled:<name>` need names),
//           body = the developer's words, meta { who }. A versioned record (`put`), so a ruling can
//           be worded again over the first. The need holds when the name exists in the project.
//   done    kind `done`, name = `<program name>/<step id>` (doneName below), body = a note or empty,
//           meta { who }. A versioned record (`put`), so a `done` said by mistake can be dropped.
//           `done:<step>` holds when the name exists in the project and is not dropped.
//
// Both are read with the records' own `list`, which lists a name whether it was written with put or
// with add and leaves out a name whose current version is a drop. The project is the repository the
// program drives (decision D2 of the plan).

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { open } from '../../records/src/db.ts'
import { list } from '../../records/src/records.ts'
import { CHECKS_FIELDS, standingOf } from './checks.ts'
import type { Standing } from './checks.ts'
import { known, message, notKnown } from './known.ts'
import type { Known } from './known.ts'
import type { Program } from './program.ts'

export const RULING_KIND = 'ruling'
export const DONE_KIND = 'done'

// The record name of a step said done. Backslashes are slashes, as the records keep names.
export const doneName = (program: Pick<Program, 'name'>, stepId: string): string => `${program.name}/${stepId}`.replace(/\\/g, '/')

// ---------- the records ----------

// Opens the records file for reading. A file that is not there is not made (opening a file with the
// records' own `open` makes it); one that will not open, or was made by a newer tool, is not known.
export function openRecords(file: string): Known<DatabaseSync> {
  if (!fs.existsSync(file)) return notKnown(`there is no records file at ${file}`)
  try {
    return known(open(file))
  } catch (e) {
    return notKnown(`the records file ${file} could not be opened: ${message(e)}`)
  }
}

function names(db: Known<DatabaseSync>, project: string, kind: string): Known<string[]> {
  if (!db.known) return db
  try {
    return known(list(db.value, { project, kind }).map((l) => l.name))
  } catch (e) {
    return notKnown(`the ${kind} records of ${project} could not be read: ${message(e)}`)
  }
}

/** The names of the `ruling` records in the project. */
export const rulings = (db: Known<DatabaseSync>, project: string): Known<string[]> => names(db, project, RULING_KIND)

/** The ids of the program's steps the developer said done, in the program's order. */
export function saidDone(db: Known<DatabaseSync>, project: string, program: Program): Known<string[]> {
  const got = names(db, project, DONE_KIND)
  if (!got.known) return got
  const said = new Set(got.value)
  return known(program.steps.filter((s) => said.has(doneName(program, s.id))).map((s) => s.id))
}

// ---------- GitHub ----------

// What `gh pr list --json` gives for the fields asked for. state is OPEN, CLOSED or MERGED.
export type PullRequest = {
  number: number
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  headRefName: string
  baseRefName: string
  mergedAt: string | null
  url: string
  // The commit its branch stood at: what is reviewed, never what a merge made. Left out when gh did not
  // say it. No state is judged by it.
  headRefOid?: string
  // Whether its branch is another repository's: a fork can have one of the same name. Left out when gh did not say. No
  // state is judged by it.
  isCrossRepository?: boolean
}

export type PullRequests = {
  // Each branch's pull requests, newest first (highest number first). A branch that has had several
  // (one closed, one opened again) keeps all of them: the caller picks, with mergedInto below.
  byBranch: Map<string, PullRequest[]>
  // The list came back at the limit, so there may be more than it holds: a branch with no pull
  // request in it, or with a closed or an open one, may have another that was cut away.
  truncated: boolean
  // Branches whose pull requests were asked for by name (completeBranches below): what byBranch
  // holds for them is all there is, so a truncated list does not make them not known.
  complete: Set<string>
  // Why a branch that was to be asked for by name is not in complete.
  unread?: Map<string, string>
}

// Runs `gh` with these arguments in this folder. The only process the conductor starts. Never
// throws: a failure is ok false and why. ms: the most time the call may take, when less than a minute.
export type Runner = (args: string[], cwd: string, ms?: number) => { ok: true; out: string } | { ok: false; why: string }

export const PR_LIMIT = 300
export const PR_FIELDS = 'number,state,headRefName,baseRefName,mergedAt,url,headRefOid,isCrossRepository'

const GH_ONE_MS = 60_000
// All that one look at a program asks gh, together. The server ends the whole look at 90 s
// (server/src/work.ts), so this leaves time for what is read beside it and for the answer.
export const GH_TOGETHER_MS = 75_000
const SLOW = 'GitHub was slow'

/** A runner with one bound over all its calls, from now on: each is given what is left, and with nothing left none is made. */
export function within(run: Runner, now: () => number, ms = GH_TOGETHER_MS): Runner {
  const end = now() + ms
  return (args, cwd) => {
    const left = end - now()
    return left > 0 ? run(args, cwd, left) : { ok: false, why: SLOW }
  }
}

// The real runner: `gh` from the PATH, no shell, at most a minute, and room for a failed job's whole log.
export const ghRunner: Runner = (args, cwd, ms = GH_ONE_MS) => {
  const timeout = Math.min(GH_ONE_MS, ms)
  const got = spawnSync('gh', args, { cwd, encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true })
  if ((got.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') return { ok: false, why: `${SLOW}: gh gave no answer in ${Math.ceil(timeout / 1000)} s` }
  if (got.error) return { ok: false, why: `gh could not be run: ${got.error.message}` }
  if (got.status !== 0) {
    const said = String(got.stderr ?? '').trim().split('\n')[0] ?? ''
    return { ok: false, why: `gh exited ${got.status === null ? `on ${String(got.signal)}` : got.status}: ${said}` }
  }
  return { ok: true, out: String(got.stdout ?? '') }
}

const STATES = ['OPEN', 'CLOSED', 'MERGED']

function pullRequestOf(v: unknown): PullRequest | null {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  if (!Number.isInteger(o.number) || typeof o.state !== 'string' || !STATES.includes(o.state)) return null
  if (typeof o.headRefName !== 'string' || o.headRefName === '' || typeof o.baseRefName !== 'string' || typeof o.url !== 'string') return null
  if (o.mergedAt !== null && typeof o.mergedAt !== 'string') return null
  return { number: o.number as number, state: o.state as PullRequest['state'], headRefName: o.headRefName, baseRefName: o.baseRefName, mergedAt: o.mergedAt, url: o.url, ...(typeof o.headRefOid === 'string' && o.headRefOid !== '' ? { headRefOid: o.headRefOid } : {}), ...(typeof o.isCrossRepository === 'boolean' ? { isCrossRepository: o.isCrossRepository } : {}) }
}

// What one `gh pr list` call printed, as a list of whatever is in it.
function listIn(got: ReturnType<Runner>): Known<unknown[]> {
  if (!got.ok) return notKnown(got.why)
  if (got.out.trim() === '') return notKnown('gh printed nothing')
  let raw: unknown
  try {
    raw = JSON.parse(got.out)
  } catch {
    return notKnown('gh did not print JSON')
  }
  return Array.isArray(raw) ? known(raw) : notKnown('gh printed JSON that is not a list of pull requests')
}

// The same, read as pull requests of the shape asked for.
function parseList(got: ReturnType<Runner>): Known<PullRequest[]> {
  const raw = listIn(got)
  if (!raw.known) return raw
  const prs: PullRequest[] = []
  for (const r of raw.value) {
    const pr = pullRequestOf(r)
    if (!pr) return notKnown('gh printed a pull request that is not of the shape asked for')
    prs.push(pr)
  }
  return known(prs)
}

export function call(run: Runner, args: string[], repo: string): ReturnType<Runner> {
  try {
    return run(args, repo)
  } catch (e) {
    return { ok: false, why: `gh could not be run: ${message(e)}` }
  }
}

export const byBranchOf = (prs: PullRequest[]): Map<string, PullRequest[]> => {
  const byBranch = new Map<string, PullRequest[]>()
  for (const pr of [...prs].sort((a, b) => b.number - a.number)) byBranch.set(pr.headRefName, [...(byBranch.get(pr.headRefName) ?? []), pr])
  return byBranch
}

/**
 * The repository's pull requests by branch, from one `gh pr list` call in `repo`. Exactly one call.
 * A runner that fails or throws, output that is empty, is not JSON, or is not a list of pull requests
 * of the shape asked for (any one wrong: the list is not trusted by halves) is not known.
 */
export function pullRequests(repo: string, run: Runner): Known<PullRequests> {
  const got = parseList(call(run, ['pr', 'list', '--state', 'all', '--limit', String(PR_LIMIT), '--json', PR_FIELDS], repo))
  if (!got.known) return got
  return known({ byBranch: byBranchOf(got.value), truncated: got.value.length >= PR_LIMIT, complete: new Set() })
}

/**
 * For a list cut at its limit: one `gh pr list --state all --head <branch>` call for each of these
 * branches, merged in and marked complete, whatever the list holds for it: a closed one in the list
 * says nothing of an older one cut away. The caller leaves out a branch the list settles already. A
 * branch whose call fails, or comes back at the limit itself, is not marked: it may have another. A
 * list that is not cut, or not known, is returned as it is, and no call is made.
 */
export function completeBranches(repo: string, prs: Known<PullRequests>, branches: string[], run: Runner): Known<PullRequests> {
  if (!prs.known || !prs.value.truncated) return prs
  const byBranch = new Map(prs.value.byBranch)
  const complete = new Set(prs.value.complete)
  const unread = new Map(prs.value.unread)
  for (const branch of new Set(branches)) {
    if (complete.has(branch)) continue
    const got = parseList(call(run, ['pr', 'list', '--state', 'all', '--head', branch, '--limit', String(PR_LIMIT), '--json', PR_FIELDS], repo))
    if (!got.known) {
      unread.set(branch, got.why)
      continue
    }
    const mine = got.value.filter((p) => p.headRefName === branch)
    if (mine.length > 0) byBranch.set(branch, byBranchOf(mine).get(branch) ?? [])
    if (got.value.length < PR_LIMIT) complete.add(branch)
  }
  return known({ byBranch, truncated: true, complete, unread })
}

/** Why a branch could not be asked for by name, in brackets, where that is known. */
export const unreadText = (prs: PullRequests, branch: string): string => (prs.unread?.has(branch) ? ` (${prs.unread.get(branch)})` : '')

/** The newest pull request in the list that is merged into `base`, or undefined. A closed pull request, or one merged elsewhere, is not it. */
export const mergedInto = (prs: PullRequest[] | undefined, base: string): PullRequest | undefined => prs?.find((p) => p.state === 'MERGED' && p.mergedAt !== null && p.baseRefName === base)

/** The newest open pull request in the list into `base`, or undefined. */
export const openInto = (prs: PullRequest[] | undefined, base: string): PullRequest | undefined => prs?.find((p) => p.state === 'OPEN' && p.baseRefName === base)

const STANDINGS_LIMIT = 100
// A whole commit id, of either length git has.
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

/**
 * What the checks of these open pull requests into `base` came to, and whether each has conflicts: one
 * `gh pr list` call for all of them, and none where there is none to ask for. Each that was asked for is
 * in the answer; one that could not be read is there as not known. So is one of which this answer and the
 * list it came from do not name one and the same whole commit: nobody could say what the checks are of.
 */
export function standings(repo: string, base: string, pulls: Pick<PullRequest, 'number' | 'headRefOid'>[], run: Runner): Map<number, Standing> {
  if (pulls.length === 0) return new Map()
  const got = listIn(call(run, ['pr', 'list', '--state', 'open', '--base', base, '--limit', String(STANDINGS_LIMIT), '--json', CHECKS_FIELDS], repo))
  const read = new Map((got.known ? got.value : []).flatMap((v) => standingOf(v) ?? []).map((x) => [x.number, x.standing]))
  const why = got.known ? `it is not in the list of open pull requests into ${base} that gh gave` : got.why
  const unknown = (why: string): Standing => ({ head: null, checks: { is: 'not known', why }, conflicts: 'not known' })
  return new Map(pulls.map(({ number, headRefOid }) => {
    const s = read.get(number)
    if (s === undefined) return [number, unknown(why)]
    if (!COMMIT.test(s.head ?? '') || !COMMIT.test(headRefOid ?? '')) return [number, unknown('gh did not say which commit it stands at')]
    return [number, s.head === headRefOid ? s : unknown('it moved while it was read')]
  }))
}
