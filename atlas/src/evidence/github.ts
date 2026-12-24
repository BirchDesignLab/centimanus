// GitHub's answers, read as the few fields that are used. An answer in which one of them is missing or
// is not what it should be is not read by halves: the reader gives back the reason instead. A field that
// is null is one thing, a field that is missing another.

import { known, notKnown } from '../../../conductor/src/known.ts'
import { isRevision } from '../ids.ts'
import type { JobFacts, PullFacts } from './shape.ts'
import { isRepo, momentOf } from './words.ts'

export type RunRow = {
  id: string
  attempt: number
  repo: string
  sha: string
  workflow: { id: string; path: string; name: string }
  event: string
  branch: string | null
  status: string
  conclusion: string | null
  url: string
  createdAt: string
  startedAt: string | null
}

export type JobRow = {
  id: string
  run: string
  attempt: number
  sha: string
  name: string
  status: string
  conclusion: string | null
  url: string
  createdAt: string | null
  startedAt: string | null
  completedAt: string | null
  /** A runner was given to it. */
  runner: boolean
  /** A step of it began. */
  began: boolean
}

type Row = Record<string, unknown>
type Is = (v: unknown) => boolean
const count: Is = (v) => Number.isSafeInteger(v) && (v as number) > 0
const text: Is = (v) => typeof v === 'string' && v !== ''
const time: Is = (v) => momentOf(v) !== null
const sha: Is = (v) => typeof v === 'string' && isRevision(v)
const link: Is = (v) => typeof v === 'string' && /^https:\/\/[\x21-\x7e]+$/.test(v)
const orNull = (is: Is): Is => (v) => v === null || is(v)
const orNone = (is: Is): Is => (v) => v === undefined || v === null || is(v)

const rowOf = (v: unknown): Row => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Row) : {})
const wrong = (o: Row, fields: Record<string, Is>): string | undefined => Object.entries(fields).find(([k, is]) => !is(o[k]))?.[0]
const string = (v: unknown): string | null => (typeof v === 'string' ? v : null)

const RUN = { id: count, run_attempt: count, head_sha: sha, workflow_id: count, path: text, name: orNone(text), event: text, head_branch: orNull(text), status: text, conclusion: orNull(text), html_url: link, created_at: time, run_started_at: orNone(time) }

export function runRow(v: unknown): RunRow | string {
  const o = rowOf(v)
  const repo = rowOf(o.repository).full_name
  const bad = wrong(o, RUN) ?? (isRepo(repo) ? undefined : 'repository')
  if (bad !== undefined) return `a run came without a ${bad} that can be read`
  const path = o.path as string
  return {
    id: String(o.id), attempt: o.run_attempt as number, repo: repo as string, sha: o.head_sha as string,
    // GitHub shows a workflow that has no name by its path.
    workflow: { id: String(o.workflow_id), path, name: string(o.name) ?? path },
    event: o.event as string, branch: string(o.head_branch), status: o.status as string, conclusion: string(o.conclusion),
    url: o.html_url as string, createdAt: o.created_at as string, startedAt: string(o.run_started_at),
  }
}

const JOB = { id: count, run_id: count, run_attempt: count, head_sha: sha, name: text, status: text, conclusion: orNull(text), html_url: link, created_at: orNone(time), started_at: orNull(time), completed_at: orNull(time) }

export function jobRow(v: unknown): JobRow | string {
  const o = rowOf(v)
  const bad = wrong(o, JOB)
  if (bad !== undefined) return `a job came without a ${bad} that can be read`
  return {
    id: String(o.id), run: String(o.run_id), attempt: o.run_attempt as number, sha: o.head_sha as string, name: o.name as string,
    status: o.status as string, conclusion: string(o.conclusion), url: o.html_url as string,
    createdAt: string(o.created_at), startedAt: string(o.started_at), completedAt: string(o.completed_at),
    runner: count(o.runner_id), began: Array.isArray(o.steps) && o.steps.some((s) => realOf(rowOf(s).started_at) !== null),
  }
}

// A time before there was a GitHub Actions stands for none: the year 1 is how an empty one is written.
const ACTIONS = Date.parse('2018-01-01T00:00:00Z')
function realOf(v: unknown): number | null {
  const at = momentOf(v)
  return at === null || at < ACTIONS ? null : at
}

const WAITING = ['queued', 'waiting', 'pending', 'requested']

/**
 * Whether this attempt executed the job, from the answer alone. Seen on GitHub: a job that was not run
 * again is listed in the new attempt with the runner, steps and times it had, all before the attempt
 * began, and with a creation time after them. All of it must agree. What does not is not known: a job
 * that was cancelled while it waited, say, is completed and has no runner. `not started` is of this
 * attempt only: the job may have run in another.
 */
export function ranIn(job: JobRow, attemptStartedAt: string | null): JobFacts['ran'] {
  const idle = !job.runner && !job.began
  if (idle && (job.conclusion === 'skipped' || (job.conclusion === null && WAITING.includes(job.status)))) return 'not started'
  const executed = job.runner && job.began && job.conclusion !== 'skipped' && (job.status === 'in_progress' || job.status === 'completed')
  const started = realOf(job.startedAt)
  const completed = realOf(job.completedAt)
  if (!executed || started === null || (completed === null && job.completedAt !== null)) return 'not known'
  if (job.attempt === 1) return 'in this attempt'
  const attempt = realOf(attemptStartedAt)
  const created = realOf(job.createdAt)
  if (attempt === null || created === null) return 'not known'
  if (started >= attempt && started >= created) return 'in this attempt'
  return started < attempt && started < created && completed !== null && completed <= attempt ? 'in an earlier attempt' : 'not known'
}

const PULL = { number: count, state: text, html_url: link, merged_at: orNull(time), merge_commit_sha: orNull(text) }

export function pullOf(v: unknown): (PullFacts & { repo: string }) | string {
  const o = rowOf(v)
  const head = rowOf(o.head).sha
  const repo = rowOf(rowOf(o.base).repo).full_name
  const bad = wrong(o, PULL) ?? (sha(head) ? undefined : 'head') ?? (isRepo(repo) ? undefined : 'base repository')
  if (bad !== undefined) return `a pull request came without a ${bad} that can be read`
  // Until it is merged, merge_commit_sha is a merge GitHub made to try it, and never what a merge made.
  const mergedAs = o.merged_at === null ? null : sha(o.merge_commit_sha) ? known(o.merge_commit_sha as string) : notKnown('GitHub says it is merged and names no commit for it')
  return { number: o.number as number, url: o.html_url as string, state: o.state as string, head: head as string, mergedAs, repo: repo as string }
}
