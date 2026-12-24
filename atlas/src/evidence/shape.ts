// What was read of the runs of one source about one change at one revision. The first source is
// GitHub Actions: a workflow run at one attempt is a run, and a job of that attempt is a result.
//
// Every id is the source's own, as text. A branch, a time and a job's name are shown and name nothing:
// two jobs of one name are two results. Nothing here says that a change passed: a job's conclusion is
// that job's, a run's is that run's, and neither is an approval.

import type { Known } from '../../../conductor/src/known.ts'
import type { ResultRef, RunRef } from '../ids.ts'

/** What the reader was asked for. The change is the caller's word: no source says which change a run is of. */
export type Asked = { repo: string; project: string; change: string; revision: string; run: string | null; attempt: number | null; job: string | null }

/** `status` and `conclusion` in the source's own words. A conclusion is null until there is one. */
export type Outcome = { status: string; conclusion: string | null }

export type JobFacts = Outcome & {
  ref: ResultRef
  job: string
  name: string
  url: string
  startedAt: string | null
  completedAt: string | null
  /**
   * Whether it was executed in this attempt. When some jobs of a run are run again, GitHub lists the
   * others in the new attempt too, under new ids, with the outcome and times they had before.
   * `not started`: in this attempt it was skipped, or still waits. In another it may have run.
   */
  ran: 'in this attempt' | 'in an earlier attempt' | 'not started' | 'not known'
}

export type RunFacts = Outcome & {
  ref: RunRef
  run: string
  attempt: number
  /** The newest attempt there is of the run. A later one takes nothing from this one. */
  newestAttempt: Known<number>
  workflow: { id: string; path: string; name: string }
  event: string
  branch: string | null
  url: string
  createdAt: string
  /** When this attempt began. */
  startedAt: string | null
  /** The commit the source files the run under. Always the revision asked for: a run of another is in `elsewhere`. */
  filedUnder: string
  /** The commit its jobs worked on. For a pull request that is mostly a merge made for the run, and is not `filedUnder`. */
  checkedOut: Known<string>
  /**
   * `complete`: the run has ended, and every job the source counts of this attempt is here. While it goes
   * on it never is: a job that needs others is made only when they have ended, and `total` is of those
   * made so far. If not complete, one that is missing may be there or may come, and `why` says why.
   */
  jobs: Known<{ complete: boolean; why: string | null; total: number | null; jobs: JobFacts[] }>
}

/** A pull request the source ties to the revision. `head` is its head now; `mergedAs` the commit its merge made, null while it is not merged. */
export type PullFacts = { number: number; url: string; state: string; head: string; mergedAs: Known<string> | null }

export type Evidence = {
  v: 1
  source: 'github actions'
  /** When the source answered. For a reading from a recording that is when the recording was begun, not when it was read. */
  at: number
  /** Read from a recording, not from the source. */
  recorded: boolean
  asked: Asked
  /** `complete`: every run the source has under the revision is here, each at the attempt read. If not, `why` says why. */
  runs: Known<{ complete: boolean; why: string | null; runs: RunFacts[] }>
  /** A run that was asked for and is filed under another commit. It has no ref: it is no evidence about the revision asked for. */
  elsewhere: { run: string; attempt: number; filedUnder: string; url: string }[]
  pulls: Known<PullFacts[]>
}

/** The run part of a ref: the workflow run and the attempt, since another attempt is another run. */
export const runIdOf = (run: string, attempt: number): string => `actions-${run}-${attempt}`
