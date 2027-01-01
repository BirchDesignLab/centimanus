// What a child process of this checkout printed, as words for a page or as an object. Pure.

import type { Ran } from './child.ts'

export type Json = Record<string, unknown>

// As plain text: line breaks stay, every other control character goes, and in `tabbed` tabs stay as well. Of a long text
// `plain` keeps the end.
// eslint-disable-next-line no-control-regex
export const tabbed = (text: string): string => text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').trim()
export const clean = (text: string): string => tabbed(text).replace(/\t/g, '').trim()
export const plain = (text: string): string => clean(text).slice(-2000)

// Why a question to the engine gave no answer, in its own words when it had any.
export const wordsOf = (r: Ran, what: string): string => (r.timedOut ? `${what} took too long and was ended` : plain(r.stderr) || plain(r.stdout) || `${what} ended with ${r.code === null ? 'no code' : `code ${r.code}`} and said nothing`)

export const parsed = (text: string): Json | null => {
  try {
    const v: unknown = JSON.parse(text)
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null
  } catch {
    return null
  }
}
