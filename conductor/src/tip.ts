// Where a branch stands in a repository, read from git's own files: no git is started, and nothing is
// fetched or locked. A branch's commit is in a file of its own under `refs/heads`, or in `packed-refs` once
// git has packed it (gitrepository-layout); the worktrees of a repository share both. Whatever cannot be read
// is not known, never a guess, and so is a repository that keeps its refs in another way (reftable).
//
// Where a ref stood before is in its log (`logs/<ref>`, one line for each time it moved: from, to, who, when and
// why, gitrepository-layout). It is there only for what happened in this repository, and not for ever.

import fs from 'node:fs'
import path from 'node:path'
import { projectOf } from '../../records/src/where.ts'
import { known, notKnown } from './known.ts'
import type { Known } from './known.ts'
import type { Approval } from './runs.ts'

const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

// A file's text, or null when it is not there.
function textOf(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch (e) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(String((e as NodeJS.ErrnoException).code))) return null
    throw e
  }
}

const rootOf = (folder: string): string | undefined => (fs.existsSync(path.join(folder, '.git')) ? projectOf(folder)?.root : undefined)
// No branch of git's has these, and each would lead to another file.
const isName = (branch: string): boolean => !branch.includes('\\') && branch.split('/').every((part) => part !== '' && !part.startsWith('.'))

/** The commit a branch stands at, by any checkout of its repository. `where`: whose branch, as git names it. */
export function tipOf(folder: string, branch: string, where = 'refs/heads'): Known<string> {
  const no = (why: string): Known<string> => notKnown(`the commit of branch ${branch} is not known: ${why}`)
  const root = rootOf(folder)
  if (root === undefined) return no(`${folder} is no git checkout that can be read`)
  if (!isName(branch)) return no('git has no branch of such a name')
  const ref = `${where}/${branch}`
  try {
    const own = textOf(path.join(root, '.git', ref))?.trim()
    const sha = own ?? (textOf(path.join(root, '.git', 'packed-refs')) ?? '').split(/\r?\n/).find((l) => l.endsWith(` ${ref}`))?.slice(0, -ref.length - 1)
    if (sha === undefined) return no(`it is in none of git's files in ${root}`)
    return SHA.test(sha) ? known(sha) : no("git's file for it names no commit")
  } catch {
    return no("git's files could not be read")
  }
}

const ORIGIN = 'refs/remotes/origin'

/** Origin's default branch, as this repository has it. */
export function defaultOf(folder: string): Known<string> {
  const root = rootOf(folder)
  const no = notKnown(`origin's default branch is not known in ${folder}`)
  if (root === undefined) return no
  try {
    const name = /^ref: refs\/remotes\/origin\/(.+)$/.exec(textOf(path.join(root, '.git', ORIGIN, 'HEAD'))?.trim() ?? '')?.[1]
    return name === undefined ? no : known(name)
  } catch {
    return no
  }
}

// The moves of a ref that only add to what it holds. After any other (a rebase, a reset, an amended commit, a forced
// push) what it stood at before says nothing of what it holds now.
const ADDS = /^(?:commit|merge|pull|cherry-pick|revert|fetch|branch: Created)(?!.*(?:amend|rebase|forced))/

// One move of a ref by its log: when (git keeps whole seconds), and whether it only added to what the ref held. One that
// does not begin where the one before it ended says that others are gone from the log, so nothing is known to be added.
type Move = { from: string; to: string; at: number; adds: boolean }
function movesOf(folder: string, branch: string, where: string, now: string): Move[] {
  const moves: Move[] = []
  for (const line of (textOf(path.join(rootOf(folder) ?? '', '.git', 'logs', where, branch)) ?? '').split('\n')) {
    const [, from, to, at, why] = /^([0-9a-f]+) ([0-9a-f]+) [^\t]*?(\d+) [+-]\d{4}(?:\t(.*))?$/.exec(line) ?? []
    if (from !== undefined && to !== undefined) moves.push({ from, to, at: Number(at), adds: ADDS.test(why ?? '') && (moves.length === 0 || moves.at(-1)?.to === from) })
  }
  // A log that ends elsewhere than where the ref stands tells nothing of it.
  return moves.at(-1)?.to === now ? moves : []
}

// The commits a ref is known to have stood at, oldest first, each of which it still holds.
function stoodAt(moves: Move[], now: string): string[] {
  const at = moves.slice(Math.max(0, moves.findLastIndex((m) => !m.adds))).flatMap((m) => (m.adds ? [m.from, m.to] : [m.to]))
  return [...at.filter((sha) => !/^0+$/.test(sha)), now]
}

// Whether a ref has only been added to since a time (ms), by a log that goes back to before it. A move in the very second
// counts as one since then.
function onlyAdded(moves: Move[], since: number): boolean {
  const second = Math.floor(since / 1000)
  return moves[0] !== undefined && moves[0].at <= second && moves.every((m) => m.at < second || m.adds)
}

// Whether the file that names origin's default branch was written since a time (ms): it may have named another one before.
function isNamedSince(folder: string, since: number): boolean {
  return fs.statSync(path.join(rootOf(folder) ?? '', '.git', ORIGIN, 'HEAD')).mtimeMs >= since
}

/**
 * Whether a review of a branch read all that its pull request into `base` would hold, or a part of it. The engine asks
 * git for that (`partOf`, engine/src/review.ts): a review must read from where the two part, or from before. Here it is
 * the whole where it reads from a commit that both the branch and origin's `base` stood at; and a part where it reads
 * from one that only the branch did. Where neither shows it is not known.
 *
 * It is the whole too where the engine held it to that as it began, for that same branch of origin's, and that branch
 * has only been added to since. One that was set back in the meantime parts from the branch earlier, and the engine, which
 * asks once more before it pushes, then refuses. So after any other move, and with no log that shows there was none, what
 * the engine saw to is no proof.
 */
export function coverOf(folder: string, branch: string, base: string, a: Approval): Known<'whole' | 'part'> {
  const words = `whether it read all that a pull request into ${base} would hold is not known`
  const no = notKnown(words)
  const into = defaultOf(folder)
  try {
    const [tip, onto] = [tipOf(folder, branch), tipOf(folder, base, ORIGIN)]
    if (a.base === null || !tip.known || !onto.known) return no
    const moves = movesOf(folder, base, ORIGIN, onto.value)
    const isHeld = a.held && into.known && into.value === base
    if (isHeld && a.began !== null && onlyAdded(moves, a.began) && !isNamedSince(folder, a.began)) return known('whole')
    const own = stoodAt(movesOf(folder, branch, 'refs/heads', tip.value), tip.value)
    const [isOurs, isTheirs] = [own.includes(a.base), stoodAt(moves, onto.value).includes(a.base)]
    if (isOurs && isTheirs && !a.sliced) return known('whole')
    if (isHeld) return notKnown(`${words}: the engine saw to it at the launch, and that origin's ${base} has only been added to since the review began is not known here`)
    if (!isOurs || isTheirs) return no
    // The commit it was made at may be one of origin's that no log here shows.
    return own[0] === a.base ? no : known('part')
  } catch {
    return no
  }
}
