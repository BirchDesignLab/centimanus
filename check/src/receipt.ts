// The receipt of one id: one pure function of the journal's lines and of what is kept beside it. `run`
// and `status` share it, and nothing else ever says pass or fail. What is kept is asked for through
// `Kept`, so the function itself reads nothing.

import { digestOf, lower, newest, samePolicy } from './journal.ts'
import type { Caller, Entry, Journal, Launcher, Look, Observed, Request } from './journal.ts'

/** What is on the disk beside the journal. Each answer is of the bytes as they are now. */
export type Kept = {
  /** A kept file whose bytes have this digest, or null. */
  file: (name: string, sha256: string) => Buffer | null
  /** What is gone or not what its name says of a commit, its tree and every file of it, or null. */
  spoiled: (commit: string, tree: string) => string | null
  /** Whether a commit is there and has this tree. */
  has: (commit: string, tree: string) => boolean
  /** The paths that differ between two trees, or null where that cannot be told. */
  differ: (from: string, to: string) => string[] | null
}

export type Status = 'complete' | 'running' | 'waiting' | 'refused' | 'expired' | 'interrupted'
export type Freshness = 'matches' | 'changed' | 'matches-again' | 'unknown'
export type Receipt = {
  v: 1
  exit: number
  id: string
  check: string | null
  root: string | null
  status: Status
  outcome: string | null
  freshness: Freshness
  evidence: 'complete' | 'unavailable'
  summary: string | null
  commit: string | null
  tree: string | null
  ran: { start: string; end: string; ms: number } | null
  observed: { at: string; commit: string; tree: string } | null
  changed: { count: number; first: string[] } | null
  registration: { revision: number; recipe: string } | null
  launcher: Launcher | null
  caller: Caller | null
  /** The code of a refusal or an expiry, and only there. */
  refused?: string
  why: string | null
}

const FIRST = 5

/** Where the recipe of a registration is kept, from the store's folder. */
export const recipeFile = (sha256: string): string => `recipes/${sha256}.json`

type Fresh = { freshness: Freshness; changed: Receipt['changed']; observed: Receipt['observed']; why: string | null }

// How the folder stood at the newest complete look after the stage's end, by the lines after it. A look
// under another policy shows another tree of the same folder, so it says nothing of this one. That a
// look could not be had counts under any policy.
function freshnessOf(e: Entry, j: Journal, kept: Kept): Fresh {
  const none = (why: string): Fresh => ({ freshness: 'unknown', changed: null, observed: null, why })
  if (!e.end || !e.request || !e.registration) return none('no check of it ended')
  const { policy } = e.registration
  const { tree } = e.request
  let newestLook: Request | Observed | null = null
  let missed: string | null = 'the folder was not looked at again after the check ended'
  let other = false
  const looks: Look[] = j.looks.filter((l) => l.n > e.endedAt)
  for (const { entry, sound, line } of looks) {
    if (line?.kind === 'observation-unavailable' || line?.kind === 'refused') {
      missed = `the newest look at the folder could not be had: ${line.kind === 'refused' ? line.why : line.reason}`
      continue
    }
    if (!line || !sound || !entry.registration) {
      missed = `the newest look at the folder is of ${entry.id}, whose lines ${line ? 'do not go together' : 'cannot all be read'}`
      continue
    }
    if (!samePolicy(entry.registration.policy, policy)) continue
    if (!kept.has(line.commit, line.tree)) {
      missed = 'what the newest look at the folder saw is gone from the store, or is not what its line says'
      continue
    }
    newestLook = line
    missed = null
    if (line.tree !== tree) other = true
  }
  const observed = newestLook && { at: newestLook.at, commit: newestLook.commit, tree: newestLook.tree }
  if (missed !== null || !newestLook) return { ...none(missed ?? ''), observed }
  if (newestLook.tree !== tree) {
    const paths = kept.differ(tree, newestLook.tree)
    if (!paths) return { ...none('what changed since cannot be read from the store'), observed }
    return { freshness: 'changed', changed: { count: paths.length, first: paths.slice(0, FIRST) }, observed, why: 'the folder has changed since' }
  }
  return { freshness: other ? 'matches-again' : 'matches', changed: null, observed, why: null }
}

type Evidence = { missing: string | null; summary: string | null }

function evidenceOf(e: Entry, j: Journal, kept: Kept): Evidence {
  const missing = (why: string): Evidence => ({ missing: why, summary: null })
  if (j.damage !== null) return missing(j.damage)
  if (e.damage !== null) return missing(e.damage)
  const { registration, request, end } = e
  if (!registration) return missing('its registration is not in the journal')
  if (!kept.file(recipeFile(registration.recipe.sha256), registration.recipe.sha256)) return missing('the kept recipe is gone or is not what was approved')
  if (request) {
    const spoiled = kept.spoiled(request.commit, request.tree)
    if (spoiled !== null) return missing(`the version it is bound to is damaged: ${spoiled}`)
  }
  if (!end) return { missing: null, summary: null }
  for (const name of ['stdout', 'stderr'] as const) if (!kept.file(end[name], end.printed[name])) return missing(`the kept ${end[name]} is gone or is not what was kept`)
  if (!end.trace) return { missing: null, summary: null }
  const trace = kept.file(end.trace.file, end.trace.sha256)
  if (!trace) return missing(`the kept ${end.trace.file} is gone or is not what was kept`)
  let said: { verdict?: unknown; summary?: unknown } | null = null
  try {
    said = JSON.parse(trace.toString('utf8')) as { verdict?: unknown; summary?: unknown } | null
  } catch {
    // it says nothing
  }
  if (said?.verdict !== end.verdict) return missing(`the kept ${end.trace.file} does not say the verdict its line says`)
  return { missing: null, summary: typeof said?.summary === 'string' ? said.summary : null }
}

function statusOf(e: Entry, alive: boolean): Status {
  if (e.over) return e.over.kind === 'done' ? 'complete' : e.over.kind
  if (e.lost || !alive) return 'interrupted'
  return e.start ? 'running' : 'waiting'
}

function exitOf(r: Pick<Receipt, 'status' | 'outcome' | 'freshness' | 'evidence' | 'refused'>): number {
  if (r.evidence !== 'complete') return 3
  if (r.status === 'refused') return r.refused === 'capture-incomplete' ? 3 : 2
  if (r.status === 'expired') return 2
  if (r.status === 'interrupted') return 3
  if (r.status !== 'complete') return 4
  if (r.outcome === 'fail') return 1
  if (r.outcome !== 'pass') return 3
  return r.freshness === 'matches' || r.freshness === 'matches-again' ? 0 : 5
}

const INTERRUPTED = {
  'before-start': 'it was interrupted before its check started',
  stage: 'it was interrupted while its check ran',
  after: 'its check had ended, and it was interrupted before it was done',
} as const

const WAITS = 'nothing new starts until you say so with `resolve`'

function interruptedWhy(e: Entry, unresolved: boolean): string {
  const during = e.over?.kind === 'interrupted' ? e.over.during : e.end ? 'after' : e.start ? 'stage' : 'before-start'
  return `${INTERRUPTED[during]}${unresolved ? `. Whether a process of it is left is not known: ${WAITS}` : ''}`
}

/** `alive`: whether the id's own process is there. `unresolved`: whether it keeps new work from starting. */
export function receiptOf(e: Entry, j: Journal, kept: Kept, state: { alive: boolean; unresolved: boolean }): Receipt {
  const { admit, request, start, end, over, registration } = e
  const status = statusOf(e, state.alive)
  const { missing, summary } = evidenceOf(e, j, kept)
  const outcome = end?.outcome ?? null
  // Damage says nothing of the folder.
  const fresh: Fresh = missing === null ? freshnessOf(e, j, kept) : { freshness: 'unknown', changed: null, observed: null, why: null }
  const now = registration && newest(j, registration.name)
  const superseded = missing === null && end !== null && registration !== null && now !== null && digestOf(now) !== digestOf(registration)
  const freshness = superseded ? 'changed' : fresh.freshness
  const reasons: (string | null)[] =
    missing !== null
      ? [missing]
      : [
          over?.kind === 'refused' || over?.kind === 'expired' ? over.why : null,
          status === 'interrupted' ? interruptedWhy(e, state.unresolved) : null,
          end?.note ?? null,
          end?.atWork ? `something of it was still at work once it had ended${state.unresolved && status !== 'interrupted' ? `: ${WAITS}` : ''}` : null,
          superseded ? `another registration of ${registration.name} was approved since: revision ${now.revision}` : null,
          end && (status === 'complete' || status === 'interrupted') ? fresh.why : null,
        ]
  const told = reasons.filter((r) => r !== null)
  const body = {
    id: e.id,
    check: admit?.name ?? null,
    root: admit?.root ?? null,
    status,
    outcome,
    freshness,
    evidence: missing === null ? ('complete' as const) : ('unavailable' as const),
    summary: outcome === 'pass' || outcome === 'fail' ? summary : null,
    commit: request?.commit ?? null,
    tree: request?.tree ?? null,
    ran: start && end ? { start: start.at, end: end.at, ms: end.ms } : null,
    observed: fresh.observed,
    changed: fresh.changed,
    registration: registration && { revision: registration.revision, recipe: registration.recipe.sha256 },
    launcher: admit && { commit: admit.launcher.commit, merged: admit.launcher.merged },
    caller: admit && { source: admit.caller.source, verified: admit.caller.verified },
    ...(over?.kind === 'refused' || over?.kind === 'expired' ? { refused: over.code } : {}),
    why: told.length ? told.join('; ') : null,
  }
  return { v: 1, exit: exitOf(body), ...body }
}

const short = (hash: string | null): string => (hash === null ? 'nothing' : hash.slice(0, 12))
// What a check says, or a path, may hold characters that move the cursor.
export const plain = (text: string): string => text.replace(/[\t\r\n]+/g, ' ').replace(/\p{Cc}/gu, '')

const FRESH: Record<Freshness, string> = {
  matches: 'the folder had the same bytes at that look',
  'matches-again': 'the folder had other bytes in between, and the same again at that look',
  changed: 'this is not the newest state',
  unknown: 'whether the folder still has these bytes is not known',
}

/** The receipt for a person. */
export function telling(r: Receipt): string {
  const what = r.evidence === 'unavailable' ? 'no verdict, its evidence is unavailable' : r.status === 'complete' ? (r.outcome === 'pass' || r.outcome === 'fail' ? r.outcome : `no verdict, ${r.outcome}`) : r.status
  const { launcher, observed, changed } = r
  const lines = [
    `${plain(r.check ?? 'a check')} ${r.id}: ${what} (exit ${r.exit})`,
    ...(r.summary === null ? [] : [`  it said: ${plain(r.summary)}`]),
    ...(r.why === null ? [] : [`  why: ${plain(r.why)}`]),
    `  version tested: ${r.ran ? `tree ${short(r.tree)}, commit ${short(r.commit)}` : `none${r.tree === null ? '' : `, bound to tree ${short(r.tree)}`}`}`,
    `  ran: ${r.ran ? `${r.ran.start} to ${r.ran.end}, ${r.ran.ms} ms` : 'no check that ended'}`,
    `  folder last looked at: ${observed ? `${observed.at}, tree ${short(observed.tree)}` : 'not since the check ended'}; ${FRESH[r.freshness]}`,
    ...(changed ? [`  changed since: ${changed.count} ${changed.count === 1 ? 'file' : 'files'}: ${changed.first.map(plain).join(', ')}${changed.count > changed.first.length ? ' and more' : ''}`] : []),
    ...(launcher ? [`  launcher: ${short(launcher.commit)}, ${launcher.merged === null ? 'whether it is merged cannot be told' : launcher.merged ? 'merged' : 'NOT MERGED into origin/main'}`] : []),
    '  started from a terminal, by whom is not verified',
    '  the folder can change a moment after any look',
  ]
  return `${lines.join('\n')}\n`
}

/** Whether an id is the one a name is asked for with. */
export const isOf = (e: Entry, name: string): boolean => e.admit === null || lower(e.admit.name) === lower(name)
