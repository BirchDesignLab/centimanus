// Two observations of one program, side by side: what changed, what waits on a person, whose move is
// next, what is clear, what is not known, and the way back to the place somebody left. It takes what
// was read and gives plain JSON. Pure: no file, no clock, and it does nothing about what it finds.

import type { Listing, Nav, Read } from '../nav/index.ts'
import type { View } from '../work/view.ts'
import { backTo } from './back.ts'
import type { Back } from './back.ts'
import { found } from './changes.ts'
import type { Change } from './changes.ts'
import { idText, indexOf, listingIn, projectOf, repoId, same, tidy, when, workRead } from './facts.ts'
import type { Entry, Index } from './facts.ts'
import { clearIn, decisionsOf, nextIn } from './moves.ts'
import type { Decision, Next } from './moves.ts'
import type { Observation } from './observation.ts'
import { unknownsOf } from './unknowns.ts'

export type Since = {
  v: 1
  project: string | null
  program: string | null
  from: number
  to: number
  /** One observation given twice. */
  same: boolean
  /** Nothing was seen to change. `extent` says how far that goes. */
  quiet: boolean
  extent: string
  changes: Change[]
  decisions: Decision[]
  next: Next[]
  /**
   * What the work view says is clear, each by itself, and how many of them the program had room for when the
   * work was `read`. What something else read stands against is among the unknowns. Null when the work was not
   * read. Never a permission.
   */
  independent: { read: number | null; room: number | null; clear: Entry[] }
  unknowns: Entry[]
  back: Back | null
}

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

// Why these two cannot be set side by side, or null.
function whyNot(b: Observation, a: Observation): string | null {
  const [was, now] = [projectOf(b), projectOf(a)]
  if (was !== null && now !== null && was !== now) return `they are of two projects, ${idText(was)} and ${idText(now)}`
  if (a.at < b.at) return `they are in the wrong order: the one given as before is of ${when(b.at)}, and the one given as after is of ${when(a.at)}`
  if (a.at === b.at && !same(a, b)) return `they are both of ${when(a.at)} and differ, so which came later cannot be told`
  if (!b.work.known || !a.work.known) return null
  const [then, later] = [b.work.value, a.work.value]
  if (then.program !== later.program) return `they are of two programs, ${idText(then.program)} and ${idText(later.program)}`
  const older = later.sources.find((s) => s.at < (then.sources.find((x) => x.source === s.source)?.at ?? s.at))
  if (later.at < then.at || older !== undefined) return `the later one holds an older reading of the work${older === undefined ? '' : ` (its ${older.source} are of ${when(older.at)})`}: read the work again`
  if (later.at === then.at && !same(then, later)) return `they hold two different readings of the work, both of ${when(then.at)}, so which came later cannot be told`
  return null
}

const list = (xs: string[]): string => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`)

// What was read on both sides, each time anew. A source that failed on one side is no common ground, nor is
// a reading that asked for less, nor one that was only kept over.
function common(b: Observation, a: Observation, bi: Index, ai: Index): string[] {
  const both: string[] = []
  if (b.work.known && a.work.known && a.work.value.at > b.work.value.at) {
    const [then, now] = [b.work.value, a.work.value]
    const read = now.sources.filter((s) => s.known && then.sources.some((x) => x.source === s.source && x.known))
    const names = read.map((s) => (s.cut || then.sources.some((x) => x.source === s.source && x.cut) ? `${s.source} (from a list that is cut)` : s.source)).sort()
    const steps = now.steps.filter((s) => then.steps.some((x) => x.step === s.step)).length
    if (names.length > 0) both.push(`the ${list(names)} of ${count(steps, 'step', 'steps')}`)
  }
  let [runs, pulls] = [0, 0]
  const single = new Set<string>()
  for (const [id, now] of ai.scopes) {
    const was = bi.scopes.get(id)
    if (was === undefined) continue
    if (was.pulls.known && now.pulls.known && now.pullsRead > was.pullsRead) pulls += 1
    if (was.runs.whole && now.runs.whole && now.runs.read > was.runs.read) runs += 1
    else for (const [key, f] of ai.runs) if (repoId(f.repo) === repoId(now.repo) && key.startsWith(`${now.key}/r/`) && f.read > (bi.runs.get(key)?.read ?? Infinity)) single.add(key)
  }
  if (runs > 0) both.push(`every run of ${count(runs, 'commit', 'commits')}`)
  if (single.size > 0) both.push(`${count(single.size, 'run', 'runs')} of commits whose runs were not all read`)
  if (pulls > 0) both.push(`the pull requests of ${count(pulls, 'commit', 'commits')}`)
  return both
}

function extentOf(both: string[], one: boolean, quiet: boolean, unknowns: number): string {
  if (one) return 'It is one observation, given twice. That says nothing about whether anything changed.'
  const more = unknowns === 0 ? '' : ` ${count(unknowns, 'thing', 'things')} not known ${unknowns === 1 ? 'is' : 'are'} listed.`
  if (both.length === 0) return `Nothing was read anew in both, so nothing can be said to have changed or not.${more}`
  return `${quiet ? 'Nothing was seen to change. ' : ''}What was read in both is ${list(both)}. A change that was undone in between, and anything no source here shows, is not seen.${more}`
}

/**
 * What changed from `before` to `after`, or why the two cannot be compared. `nav` is where somebody
 * is, when there is one. `listingOf` is the work view's own (atlas/src/work/view.ts), passed in so
 * that this needs nothing of Node's.
 */
export function compare(before: Observation, after: Observation, nav: Nav | null, listingOf: (view: View) => Listing): Read<Since> {
  const why = whyNot(before, after)
  if (why !== null) return { ok: false, why }
  const [bi, ai] = [indexOf(before), indexOf(after)]
  const view = after.work.known ? after.work.value : null
  const was = before.work.known ? before.work.value : null
  const one = before.at === after.at
  const { changes, loose } = found(before, after, bi, ai)
  // Of one observation given twice, that it was not read again is said by `extent` already.
  const { decisions, against } = view === null ? { decisions: [], against: [] } : decisionsOf(was, view, ai)
  const clear = view === null ? { clear: [], against: [] } : clearIn(view, ai)
  const unknowns = tidy([...loose, ...against, ...clear.against, ...unknownsOf(before, after, bi, ai)]).filter((u) => !one || u.kind !== 'not read again')
  const quiet = changes.length === 0
  return {
    ok: true,
    value: {
      v: 1,
      project: projectOf(after) ?? projectOf(before),
      program: view?.program ?? was?.program ?? null,
      from: before.at,
      to: after.at,
      same: one,
      quiet,
      extent: extentOf(common(before, after, bi, ai), one, quiet, unknowns.length),
      changes: tidy(changes),
      decisions: tidy(decisions),
      next: view === null ? [] : tidy(nextIn(view, ai)),
      independent: { read: view === null ? null : workRead(view), room: view?.room ?? null, clear: tidy(clear.clear) },
      unknowns,
      back: nav === null ? null : backTo(nav, bi, ai, listingIn(after, ai, view === null ? null : listingOf(view))),
    },
  }
}
