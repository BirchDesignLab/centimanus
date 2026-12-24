// Two observations of one program, side by side: what changed, what waits on a person, whose move is
// next, what is clear, what is not known, and the way back to the place somebody left. It takes what
// was read and gives plain JSON. Pure: no file, no clock, and it does nothing about what it finds.

import type { Listing, Nav, Read } from '../nav/index.ts'
import type { View } from '../work/view.ts'
import { backTo } from './back.ts'
import type { Back } from './back.ts'
import { found } from './changes.ts'
import type { Change } from './changes.ts'
import { canon, indexOf, listingIn, same, tidy, when } from './facts.ts'
import type { Entry } from './facts.ts'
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
  /** What the work view says is clear, each by itself, and how many of them the program has room for. Null when the work was not read. Never a permission. */
  independent: { room: number | null; clear: Entry[] }
  unknowns: Entry[]
  back: Back | null
}

const projectOf = (o: Observation): string | null => (o.work.known ? o.work.value.project : (o.evidence[0]?.asked.project ?? null))
const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

// Why these two cannot be set side by side, or null.
function whyNot(b: Observation, a: Observation): string | null {
  const [was, now] = [projectOf(b), projectOf(a)]
  if (was !== null && now !== null && was !== now) return `they are of two projects, ${was} and ${now}`
  if (a.at < b.at) return `they are in the wrong order: the one given as before is of ${when(b.at)}, and the one given as after is of ${when(a.at)}`
  if (a.at === b.at && !same(a, b)) return `they are both of ${when(a.at)} and differ, so which came later cannot be told`
  if (!b.work.known || !a.work.known) return null
  const [then, later] = [b.work.value, a.work.value]
  if (then.program !== later.program) return `they are of two programs, ${then.program} and ${later.program}`
  const older = later.sources.find((s) => s.at < (then.sources.find((x) => x.source === s.source)?.at ?? s.at))
  if (later.at < then.at || older !== undefined) return `the later one holds an older reading of the work${older === undefined ? '' : ` (its ${older.source} are of ${when(older.at)})`}: read the work again`
  if (later.at === then.at && !same(then, later)) return `they hold two different readings of the work, both of ${when(then.at)}, so which came later cannot be told`
  return null
}

function extentOf(b: Observation, a: Observation, one: boolean, quiet: boolean, unknowns: number): string {
  if (one) return 'It is one observation, given twice. That says nothing about whether anything changed.'
  const both: string[] = []
  if (b.work.known && a.work.known) both.push(`the work of ${count(a.work.value.steps.length, 'step', 'steps')}`)
  const asked = (o: Observation): Set<string> => new Set(o.evidence.filter((e) => e.runs.known).map((e) => canon([e.asked.repo, e.asked.change, e.asked.revision])))
  const again = [...asked(a)].filter((x) => asked(b).has(x)).length
  if (again > 0) both.push(`the runs of ${count(again, 'commit', 'commits')}`)
  if (both.length === 0) return 'Nothing was read in both, so nothing can be said to have changed or not.'
  const what = `What both observations read is ${both.join(' and ')}. A change that was undone in between, and anything no source here shows, is not seen.`
  return `${quiet ? 'Nothing was seen to change. ' : ''}${what}${unknowns === 0 ? '' : ` ${count(unknowns, 'thing', 'things')} not known ${unknowns === 1 ? 'is' : 'are'} listed.`}`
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
  const unknowns = tidy([...loose, ...unknownsOf(before, after, bi, ai)]).filter((u) => !one || u.kind !== 'not read again')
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
      extent: extentOf(before, after, one, quiet, unknowns.length),
      changes: tidy(changes),
      decisions: view === null ? [] : tidy(decisionsOf(was, view)),
      next: view === null ? [] : tidy(nextIn(view)),
      independent: { room: view?.room ?? null, clear: view === null ? [] : tidy(clearIn(view)) },
      unknowns,
      back: nav === null ? null : backTo(nav, bi, ai, listingIn(after, ai, view === null ? null : listingOf(view))),
    },
  }
}
