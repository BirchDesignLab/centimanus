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

/** An account by what a vendor calls it, to compare and nothing else. What it is called cannot be read from it. */
export const accountHash = (vendor: string, ...ids: string[]): string => hashOf(['centimanus talk account', vendor, ...ids])
