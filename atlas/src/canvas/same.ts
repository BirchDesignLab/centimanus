// One text for equal data, whatever order its fields were set in. For data that JSON can hold.

function ordered(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(ordered)
  if (typeof v !== 'object' || v === null) return v
  return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, ordered(x)]))
}
export const stable = (v: unknown): string => JSON.stringify(ordered(v))
export const same = (a: unknown, b: unknown): boolean => a === b || stable(a) === stable(b)
