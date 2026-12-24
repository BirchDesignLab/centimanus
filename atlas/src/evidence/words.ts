// The texts that come from outside: how each is held to its form, and how a free one is written so that
// it cannot pass for our own words. Pure.

/** The moment a time in UTC names, as `2026-12-10T12:00:00Z`, or null: other forms, and days there are not. */
export function momentOf(s: unknown): number | null {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(s)) return null
  const at = Date.parse(s)
  // The 31st of February is read as a day in March.
  return Number.isNaN(at) || new Date(at).toISOString().slice(0, 19) !== s.slice(0, 19) ? null : at
}

const OWNER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/
const REPO = /^[A-Za-z0-9._-]{1,100}$/
/** owner/repo, and nothing that means something else in a path. */
export function isRepo(s: unknown): s is string {
  if (typeof s !== 'string') return false
  const [owner, repo, ...more] = s.split('/')
  return owner !== undefined && repo !== undefined && more.length === 0 && OWNER.test(owner) && REPO.test(repo) && repo !== '.' && repo !== '..'
}

// What shows as a blank, or as nothing: these too would set words apart from the ones before them.
const BLANKS = /[\s\p{Z}\u2800]+/gu
const UNSEEN = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu

/** A free text in quotes it cannot close: on one line, its blanks one each, nothing unseen in it, and cut at `most` characters. */
export function quoted(s: string, most = 120): string {
  const seen = [...s.replace(BLANKS, ' ').replace(UNSEEN, '').replace(BLANKS, ' ').trim()]
  return seen.length > most ? `${JSON.stringify(seen.slice(0, most).join(''))} (cut)` : JSON.stringify(seen.join(''))
}

/** One of GitHub's own words, as `in_progress`: bare if it is one word, else quoted like any text. */
export const word = (s: string): string => (/^[a-z][a-z_]{0,39}$/.test(s) ? s : quoted(s))
