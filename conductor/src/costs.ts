// The costs table: the one place the forecast's figures live, each with where it came from. A figure
// without a source cannot be built (range, point) and a table holding one is refused by checkCosts, so
// no figure is shown without its source. Figures are per task of a wave unless said otherwise.
//
// HOW FEW RUNS BACK THESE (see scripts/probes/README.md, "wave-costs.mjs, 12-16-26"): no engine run
// folder of a real wave is left on this machine, so no figure here is measured from a wave's own journal.
// The window figures are per call, from one day (12-14-26) of 83 calls in 13 runs (Claude 53, Codex 30).
// The merge wait is from 600 merged pull requests in three repositories. The calls and minutes per task are
// a rough reading of queryModule's recorded waves and two Portal waves, and the task counts of the
// queryModule waves were not recorded, so they are the weakest figures here.
//
// Pure data and two checks. No files, no process.

export type Range = { lo: number; hi: number; source: string }
export type Point = { median: number; high: number; source: string }
export type Median = { median: number; source: string }

export type Costs = {
  // Per task of a wave.
  callsPerTask: Range
  minutesPerTask: Range
  // The review of a wave's branch before its pull request: calls, once for a wave. Its minutes and window
  // points have no figure yet, since no such review has been measured.
  reviewCalls: Range
  // Whole points of one vendor's five-hour window that one call moved.
  windowPerCall: { claude: Point; codex: Point }
  // Minutes from a pull request's opening to its merge.
  mergeWaitMinutes: Median
  // A session step is one unit with its own figure, when there is one. null: no figure.
  session: { calls: Range; minutes: Range } | null
}

const text = (s: unknown): s is string => typeof s === 'string' && s.trim() !== ''
const num = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0

function sourceOf(source: string): string {
  if (!text(source)) throw new Error('a figure must carry its source')
  return source
}

/** A range with its source; throws when the source is empty or the range is not lo <= hi, both non-negative. */
export function range(lo: number, hi: number, source: string): Range {
  if (!num(lo) || !num(hi) || lo > hi) throw new Error(`a range needs 0 <= lo <= hi, not ${lo} to ${hi}`)
  return { lo, hi, source: sourceOf(source) }
}

/** A median and a high figure with its source; throws on an empty source or a high under the median. */
export function point(median: number, high: number, source: string): Point {
  if (!num(median) || !num(high) || high < median) throw new Error(`a point needs 0 <= median <= high, not ${median} and ${high}`)
  return { median, high, source: sourceOf(source) }
}

/** A median with its source; throws on an empty source. */
export function median(value: number, source: string): Median {
  if (!num(value)) throw new Error(`a median must be a non-negative number, not ${value}`)
  return { median: value, source: sourceOf(source) }
}

/** Every way a table is not fit to forecast from: a missing source, a bad figure. Empty when it is fit. */
export function checkCosts(costs: Costs): string[] {
  const bad: string[] = []
  const r = (name: string, f: Range | undefined): void => {
    if (f === undefined || !num(f.lo) || !num(f.hi) || f.lo > f.hi) bad.push(`${name}: not a range`)
    else if (!text(f.source)) bad.push(`${name}: no source`)
  }
  const p = (name: string, f: Point | undefined): void => {
    if (f === undefined || !num(f.median) || !num(f.high) || f.high < f.median) bad.push(`${name}: not a median and a high figure`)
    else if (!text(f.source)) bad.push(`${name}: no source`)
  }
  r('callsPerTask', costs.callsPerTask)
  r('minutesPerTask', costs.minutesPerTask)
  r('reviewCalls', costs.reviewCalls)
  p('windowPerCall.claude', costs.windowPerCall?.claude)
  p('windowPerCall.codex', costs.windowPerCall?.codex)
  if (costs.mergeWaitMinutes === undefined || !num(costs.mergeWaitMinutes.median)) bad.push('mergeWaitMinutes: not a median')
  else if (!text(costs.mergeWaitMinutes.source)) bad.push('mergeWaitMinutes: no source')
  if (costs.session !== null) {
    r('session.calls', costs.session?.calls)
    r('session.minutes', costs.session?.minutes)
  }
  return bad
}

const WINDOW = 'window-costs probe 12-14-26 (83 calls, 13 runs)'
const QM = 'queryModule recorded waves (15 to 69 agents, 44 to 120 minutes; tasks per wave not recorded) and Portal waves (71 agents, 7 tasks): a rough division'
const NONE = 'wave-costs probe 12-16-26: no real wave run folder left'

export const COSTS: Costs = {
  callsPerTask: range(5, 10, `${QM}; ${NONE}`),
  minutesPerTask: range(15, 55, `${QM}; ${NONE}`),
  reviewCalls: range(2, 7, "the kit's branch-review script, read 12-31-26 (tare 1.7.26): 2 calls when it approves at once, 7 with a ruling, a fix and the re-review; counted from the script, not measured"),
  windowPerCall: {
    claude: point(2, 14, `${WINDOW}: Sonnet medium 2 points a call at the median, 14 at most (one implementer); Haiku 0, Opus 1 to 2`),
    codex: point(4, 21, `${WINDOW}: a Codex session moved its five-hour window 4 points at the median and 21 at the ninetieth percentile (38 sessions, one day)`),
  },
  mergeWaitMinutes: median(15.3, 'merge-waits probe 12-14-26 (queryModule, 352 merged pull requests, median 15.3 minutes; mardiGras 20.0 from 98, birchdesignlab 6.6 from 150)'),
  session: null,
}
