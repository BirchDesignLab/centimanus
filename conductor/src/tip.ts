// Where a branch stands in a repository, read from git's own files: no git is started, and nothing is
// fetched or locked. A branch's commit is in a file of its own under `refs/heads`, or in `packed-refs` once
// git has packed it (gitrepository-layout); the worktrees of a repository share both. Whatever cannot be read
// is not known, never a guess, and so is a repository that keeps its refs in another way (reftable).

import fs from 'node:fs'
import path from 'node:path'
import { projectOf } from '../../records/src/where.ts'
import { known, notKnown } from './known.ts'
import type { Known } from './known.ts'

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

/** The commit a branch stands at, by any checkout of its repository. */
export function tipOf(folder: string, branch: string): Known<string> {
  const no = (why: string): Known<string> => notKnown(`the commit of branch ${branch} is not known: ${why}`)
  const root = fs.existsSync(path.join(folder, '.git')) ? projectOf(folder)?.root : undefined
  if (root === undefined) return no(`${folder} is no git checkout that can be read`)
  // No branch of git's has these, and each would lead to another file.
  if (branch.includes('\\') || branch.split('/').some((part) => part === '' || part.startsWith('.'))) return no('git has no branch of such a name')
  const ref = `refs/heads/${branch}`
  try {
    const own = textOf(path.join(root, '.git', ref))?.trim()
    const sha = own ?? (textOf(path.join(root, '.git', 'packed-refs')) ?? '').split(/\r?\n/).find((l) => l.endsWith(` ${ref}`))?.slice(0, -ref.length - 1)
    if (sha === undefined) return no(`it is in none of git's files in ${root}`)
    return SHA.test(sha) ? known(sha) : no("git's file for it names no commit")
  } catch {
    return no("git's files could not be read")
  }
}
