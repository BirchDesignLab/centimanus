// One look at the folder: a capture and the line that says what came of it, in a process of its own. So
// the time for it holds for all of it, a git that hangs included: whoever started this ends the process
// and all it started. It has `lock` itself, from before its first look until its line is written.

import fs from 'node:fs'
import path from 'node:path'
import { capture, MACHINE } from '../../compare/src/capture.ts'
import type { Between } from '../../compare/src/capture.ts'
import { openStore } from '../../compare/src/git.ts'
import { lower } from './journal.ts'
import type { Line } from './journal.ts'
import { now, underLock } from './store.ts'
import type { Book } from './store.ts'

/** `what`: the line it writes when it is complete. `until`: when the time for it is over, `ms` after it was asked. The hold of `id` is its owner's. */
export type Ask = { dir: string; root: string; id: string; what: 'request' | 'observed'; until: number; ms: number }

/** The line that says a look could not be had. */
export const missed = ({ id, what }: Pick<Ask, 'id' | 'what'>, why: string): Line =>
  what === 'request' ? { v: 1, kind: 'refused', id, code: 'capture-incomplete', why, at: now() } : { v: 1, kind: 'observation-unavailable', id, reason: why, at: now() }

export const late = (ms: number): string => `the folder could not be looked at in ${ms} ms`

function looked(book: Book, ask: Ask, between?: Between): Line {
  const { dir, root, id } = ask
  const policy = book.journal.ids.get(lower(id))?.registration?.policy
  if (!policy) throw new Error(`${id} has no registration`)
  const [started, began] = [performance.now(), now()]
  try {
    const store = openStore(dir)
    // Left by a git that was ended as it moved the ref. With `lock` held no other is at work on it.
    fs.rmSync(path.join(store.git, 'refs', 'captures', 'head.lock'), { force: true })
    const { commit, tree, left } = capture(store, root, policy.exclude, between, MACHINE, {}, (a, b) => JSON.stringify(a.left) === JSON.stringify(b.left))
    if (Date.now() >= ask.until) return missed(ask, late(ask.ms))
    const extra = left.filter((l) => !policy.leave.includes(l.path))
    if (extra.length) return missed(ask, `left out, and not allowed to be: ${extra.map((l) => `${l.path} (${l.why})`).join(', ')}`)
    if (ask.what === 'request') return { v: 1, kind: 'request', id, commit, tree, left, captureMs: Math.round(performance.now() - started), at: now() }
    return { v: 1, kind: 'observed', id, commit, tree, left, began, at: now() }
  } catch (e) {
    // A git that is ended with this process, its time over, says only that it was ended.
    return missed(ask, Date.now() >= ask.until ? late(ask.ms) : (e as Error).message)
  }
}

export const look = async (ask: Ask, between?: Between): Promise<void> => await underLock(ask.dir, `look for ${ask.id}`, ask.until, () => {}, (book) => book.add(looked(book, ask, between)))

/** What a process of its own does. Its last line of standard error says why there is no line of it. */
export async function entry(between?: Between): Promise<void> {
  try {
    await look(JSON.parse(process.argv[2] as string) as Ask, between)
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`)
    process.exitCode = 1
  }
}

if (import.meta.main) await entry()
