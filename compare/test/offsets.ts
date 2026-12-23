// A second oracle, for where else a hunk could sit. It is for tiny files: every offset there is gets
// tried, the other ranges staying, and the two files that come of it are compared as bytes. It knows
// nothing of how compare/src/lineage.ts goes line by line, and takes nothing from it. The first
// oracle, in ref/, is about what each unit requires and what every choice holds.

export type Hint = [oldAt: number, oldCount: number, newAt: number, newCount: number]

const same = (a: string[], b: string[]): boolean => a.join('') === b.join('')

// Whether these ranges, laid on either file with the other's lines in them, give the other file, with
// a line that stays between each two.
function legal(before: string[], after: string[], ranges: Hint[]): boolean {
  const forth: string[] = []
  const back: string[] = []
  let [i, j] = [0, 0]
  for (const [k, [p, d, q, n]] of ranges.entries()) {
    if (p < i + (k ? 1 : 0) || q < j + (k ? 1 : 0) || p - i !== q - j || p + d > before.length || q + n > after.length) return false
    forth.push(...before.slice(i, p), ...after.slice(q, q + n))
    back.push(...after.slice(j, q), ...before.slice(p, p + d))
    ;[i, j] = [p + d, q + n]
  }
  return same([...forth, ...before.slice(i)], after) && same([...back, ...after.slice(j)], before)
}

/** These ranges with one of them moved. */
export const shifted = (ranges: Hint[], k: number, by: number): Hint[] => ranges.map(([p, d, q, n], i) => (i === k ? [p + by, d, q + by, n] : [p, d, q, n]))

/** Every offset but its own at which this range gives the same two files. */
export function offsets(before: string[], after: string[], ranges: Hint[], k: number): number[] {
  const reach = before.length + after.length
  return Array.from({ length: 2 * reach + 1 }, (_, i) => i - reach).filter((by) => by !== 0 && legal(before, after, shifted(ranges, k, by)))
}

// For each line of the later file, which line of the earlier one it is; null: the edge put it in.
function origins(after: string[], ranges: Hint[]): (number | null)[] {
  return after.map((_, j) => {
    let by = 0
    for (const [p, d, q, n] of ranges) {
      if (j < q) break
      if (j < q + n) return null
      by = p + d - (q + n)
    }
    return j + by
  })
}

/** The lines of the later file that stayed, and at some other place of this range would be another line or a new one. */
export function touched(before: string[], after: string[], ranges: Hint[], k: number): number[] {
  const own = origins(after, ranges)
  const others = offsets(before, after, ranges, k).map((by) => origins(after, shifted(ranges, k, by)))
  return own.flatMap((from, j) => (from !== null && others.some((o) => o[j] !== from) ? [j] : []))
}
