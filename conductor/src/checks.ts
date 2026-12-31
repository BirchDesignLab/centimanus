// What GitHub says of an open pull request beside its state: what its checks came to, for the commit it
// stands at now, and whether it has conflicts. Pure: it reads what `gh pr list --json` gave (facts.ts asks)
// and finds the run and the job in a check's address. A word that is not in the table, and whatever is not
// of the shape asked for, is not known: never passed, never none.
//
// The shapes were captured on 12-31-26 (test/fixtures/checks): a check run has `name`, `workflowName`,
// `status`, `conclusion` and `detailsUrl`. A status of the older kind has `context`, `state` and `targetUrl`
// in their place (GitHub's documentation; none was captured).

export type Check = { name: string; url: string }
export type Checks =
  | { is: 'passed' | 'running' | 'none' }
  // running: others of them have not ended yet.
  | { is: 'failed'; failed: Check[]; running: boolean }
  | { is: 'not known'; why: string }
// head: the commit all this is about.
export type Standing = { head: string | null; checks: Checks; conflicts: 'yes' | 'no' | 'not known' }

export const CHECKS_FIELDS = 'number,headRefOid,mergeable,statusCheckRollup'
// gh gives at most this many checks of each pull request in a list, and does not say when there are more.
export const CHECKS_MOST = 100

// GitHub's words, of a check run's status and conclusion and of an older status's state. GitHub takes a
// check for good when it ended in success, neutral or skipped; one that ended in any other way failed. One
// that is waiting is held until a person on GitHub lets it go on (a deployment that is to be approved).
const MEANS = new Map<string, 'passed' | 'failed' | 'running' | 'waiting'>([
  ...['SUCCESS', 'NEUTRAL', 'SKIPPED'].map((w) => [w, 'passed'] as const),
  ...['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE'].map((w) => [w, 'failed'] as const),
  ...['QUEUED', 'IN_PROGRESS', 'PENDING', 'REQUESTED', 'EXPECTED'].map((w) => [w, 'running'] as const),
  ['WAITING', 'waiting'],
])

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null)
const text = (v: unknown): string => (typeof v === 'string' ? v : '')

// run: the id of the workflow run it is of, empty where its address names none.
type One = Check & { key: string; run: string; word: string; at: number; job: number }

function oneOf(v: unknown): One | null {
  const o = obj(v)
  const name = text(o?.name) || text(o?.context)
  if (o === null || name === '') return null
  const word = typeof o.state === 'string' ? o.state : o.status === 'COMPLETED' ? text(o.conclusion) : text(o.status)
  const url = text(o.detailsUrl) || text(o.targetUrl)
  // gh prints the year 1 for a start that has not been. One that has yet to begin is newer than any that has.
  const began = Date.parse(text(o.startedAt))
  const at = began > 0 ? began : ['running', 'waiting'].includes(MEANS.get(word) ?? '') ? Infinity : 0
  return { name, url, key: JSON.stringify([text(o.workflowName), name]), run: /\/actions\/runs\/(\d+)/.exec(url)?.[1] ?? '', word, at, job: Number(/\/job\/(\d+)$/.exec(url)?.[1] ?? 0) }
}

const newer = (a: One, b: One | undefined): boolean => b === undefined || a.at > b.at || (a.at === b.at && a.job > b.job)

/**
 * What the checks of one pull request came to together, each by its newest. gh does not say what started a
 * run, so two runs with a check of one name may be a new one in the place of an old one, or two that both
 * count (a workflow for `push` and for `pull_request`). Where the newest is good and the other run's failed,
 * it is not known; one that was only cancelled made room for the newer.
 */
export function checksOf(rollup: unknown): Checks {
  // gh prints null for a commit that has none.
  if (rollup === null) return { is: 'none' }
  if (!Array.isArray(rollup)) return { is: 'not known', why: 'gh did not say what its checks are' }
  const newest = new Map<string, One>()
  const ofRun = new Map<string, One>()
  let odd = rollup.length >= CHECKS_MOST ? `it has ${CHECKS_MOST} checks or more, and gh gives no more than that` : null
  for (const v of rollup) {
    const c = oneOf(v)
    if (c === null) {
      odd ??= 'gh gave a check that is not of the shape asked for'
      continue
    }
    if (newer(c, newest.get(c.key))) newest.set(c.key, c)
    const inRun = `${c.run} ${c.key}`
    if (newer(c, ofRun.get(inRun))) ofRun.set(inRun, c)
  }
  const all = [...newest.values()]
  const unread = [...ofRun.values()].find((c) => !MEANS.has(c.word))
  if (unread !== undefined) odd ??= `"${unread.word}", which GitHub says of ${unread.name}, is not a word this reader knows`
  const named = (which: (c: One) => boolean): string => [...new Set(all.filter(which).map((c) => c.name))].join(', ')
  const waits = named((c) => MEANS.get(c.word) === 'waiting')
  const mixed = named((c) => MEANS.get(c.word) === 'passed' && [...ofRun.values()].some((o) => o.key === c.key && MEANS.get(o.word) === 'failed' && o.word !== 'CANCELLED'))
  const failed = all.filter((c) => MEANS.get(c.word) === 'failed').map(({ name, url }) => ({ name, url }))
  const running = all.some((c) => MEANS.get(c.word) === 'running')
  if (failed.length > 0) return { is: 'failed', failed, running }
  if (running) return { is: 'running' }
  const why = [waits && `${waits} waits for somebody on GitHub`, mixed && `${mixed} failed in one run and passed in another`, odd].filter(Boolean).join('; ')
  if (why !== '') return { is: 'not known', why }
  return { is: all.length === 0 ? 'none' : 'passed' }
}

/** One pull request of the list, or null when it has no number to know it by. */
export function standingOf(v: unknown): { number: number; standing: Standing } | null {
  const o = obj(v)
  if (o === null || !Number.isInteger(o.number)) return null
  const conflicts = o.mergeable === 'CONFLICTING' ? 'yes' : o.mergeable === 'MERGEABLE' ? 'no' : 'not known'
  return { number: o.number as number, standing: { head: text(o.headRefOid) || null, checks: checksOf(o.statusCheckRollup), conflicts } }
}

/** It cannot be merged as it stands: a check failed, or it has conflicts. */
export const isRed = (s: Standing | undefined): boolean => s !== undefined && (s.checks.is === 'failed' || s.conflicts === 'yes')

/** What is said of it after a pull request's address; nothing where all is well. */
export function standingText(s: Standing | undefined, base: string): string {
  if (s === undefined) return ''
  return checksText(s.checks) + (s.conflicts === 'yes' ? `; it has conflicts with ${base}` : s.conflicts === 'not known' && s.checks.is !== 'not known' ? '; whether it has conflicts is not known' : '')
}

function checksText(c: Checks): string {
  switch (c.is) {
    case 'passed':
      return ''
    case 'running':
      return '; its checks still run'
    case 'none':
      return '; it has no checks'
    case 'failed':
      return `; its checks failed: ${c.failed.map((f) => f.name).join(', ')}${c.running ? ', and others still run' : ''}`
    case 'not known':
      return `; whether its checks passed is not known: ${c.why}`
  }
}

// ---------- the addresses ----------

// A pull request's address names its repository.
const PULL = /^(https:\/\/([\w.-]+)\/([\w.-]+\/[\w.-]+))\/pull\/\d+$/

/** The repository as gh's --repo takes it: with its host, unless that is github.com. */
export function repositoryOf(pull: string): string | null {
  const m = PULL.exec(pull)
  return m === null ? null : m[2] === 'github.com' ? (m[3] as string) : `${m[2]}/${m[3]}`
}

/** The run and the job in a check's address, digits alone, and only of the pull request's own repository. */
export function actionsOf(check: string, pull: string): { run: string; job: string | null } | null {
  const repository = PULL.exec(pull)?.[1]
  if (repository === undefined) return null
  const front = `${repository}/actions/runs/`
  if (!check.toLowerCase().startsWith(front.toLowerCase())) return null
  const m = /^(\d{1,20})(?:\/attempts\/\d+)?(?:\/job\/(\d{1,20}))?(?:[?#].*)?$/.exec(check.slice(front.length))
  return m === null ? null : { run: m[1] as string, job: m[2] ?? null }
}
