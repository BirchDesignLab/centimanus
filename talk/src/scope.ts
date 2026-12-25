// Where a message goes, in one form: a yes is to it, a thread is of it, and a page names it. There is one
// notion of it for all three, so they cannot differ.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const hashOf = (of: readonly (string | null)[]): string => crypto.createHash('sha256').update(JSON.stringify(of), 'utf8').digest('hex').slice(0, 32)

/** 32 characters of a sha-256, in hex. */
export const isScope = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v)

/**
 * Where a message to one who answers goes, by its id, the place it names and the scope it says of its own. That
 * one is in it and cannot be read from it. The same after a restart where nothing changed.
 */
export const goesTo = (p: { id: string; at: string; scope?: string }): string => hashOf(['centimanus talk goes to', p.id, p.at, p.scope ?? null])

/** What a yes is for: one recipient, and the bytes of one text. JSON has no line end in it, so what stands before the first one is the recipient. */
export const digestOf = (p: { id: string; at: string; scope?: string }, shared: string): string =>
  crypto.createHash('sha256').update(`${JSON.stringify([p.id, p.at, goesTo(p)])}\n${shared}`, 'utf8').digest('hex')

/** A folder in the one form that it has on the disk, however it was written. Of one that is not there yet that is so for as much of it as is. */
export function oneForm(folder: string): string {
  const all = path.resolve(folder)
  for (let at = all, rest = ''; ; rest = path.join(path.basename(at), rest), at = path.dirname(at)) {
    try {
      return path.join(fs.realpathSync.native(at), rest)
    } catch {
      if (path.dirname(at) === at) return all
    }
  }
}

/** The scope of one whose sign-in and threads are in a folder on this machine. */
export const homeScope = (vendor: string, at: string, folder: string): string => hashOf(['centimanus talk home', vendor, at, oneForm(folder)])

/** An id of a sign-in by what a vendor calls it, to compare and nothing else. What it is called cannot be read from it. */
export const idHash = (vendor: string, what: string, id: string): string => hashOf(['centimanus talk account', vendor, what, id])

// WHAT IS SAID OF A SIGN-IN stands in one text: `kind=chatgpt user=<hash> account=<hash>`, with only what the vendor
// said. One that has a single word for all of it gives a hash with no name.
const SIGN_IN = /^(?:[0-9a-f]{32}|[a-z]+=[A-Za-z0-9]{1,40}(?: [a-z]+=[A-Za-z0-9]{1,40}){0,5})$/
const partsOf = (s: string): Map<string, string> => new Map(s.split(' ').map((p) => (p.includes('=') ? [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)] : ['', p])))
export const isSignIn = (v: unknown): v is string => typeof v === 'string' && SIGN_IN.test(v) && partsOf(v).size === v.split(' ').length
export const signInOf = (parts: Record<string, string | null>): string => Object.entries(parts).filter(([, v]) => v !== null).map(([k, v]) => `${k}=${v}`).join(' ')
/** Whether two are not taken for one: something that is said of both is not the same, or one is a single word and the other has parts. */
export const isOther = (a: string, b: string): boolean => {
  const one = partsOf(a), two = partsOf(b)
  return one.has('') !== two.has('') || [...two].some(([k, v]) => one.has(k) && one.get(k) !== v)
}
/** Whether it says enough to tell one account from every other: the user, and the account they work in. */
export const isWhole = (s: string | undefined): boolean => {
  const parts = partsOf(s ?? '')
  return s !== undefined && (parts.has('') || (parts.has('user') && parts.has('account')))
}
/** What is known of one after more of it was said. */
export const withMore = (known: string | undefined, said: string): string => (known === undefined || partsOf(known).has('') || partsOf(said).has('') ? said : signInOf(Object.fromEntries([...partsOf(known), ...partsOf(said)])))
