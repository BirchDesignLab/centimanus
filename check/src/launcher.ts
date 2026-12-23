// The copy this code runs from. The folder it checks must not be able to change what judges it, so it is
// a clean git checkout somewhere else. Its git is only read: no lock is taken for that, not even the
// one git takes to refresh its index.

import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { gitFolders, inside, realPath } from '../../compare/src/where.ts'
import type { Env } from '../../compare/src/where.ts'
import type { Launcher } from './journal.ts'
import { Refusal } from './store.ts'

export const COPY = realPath(path.resolve(import.meta.dirname, '..', '..'))
const TIMEOUT_MS = 30_000

type Said = { code: number | null; out: string; err: string }

function git(env: Env, until: number, ...args: string[]): Said {
  const given: Env = { LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' }
  // Nothing of the caller's points git at another repository, index or configuration of its own.
  for (const [name, value] of Object.entries(env)) if (!/^GIT_(?!CONFIG_(GLOBAL|SYSTEM|NOSYSTEM)$|EXEC_PATH$)/i.test(name) && name !== 'LC_ALL') given[name] = value
  // Windows looks for a bare program name in the working folder first: this one is Node's own.
  const r = spawnSync('git', ['-C', COPY, '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', ...args], { cwd: path.dirname(process.execPath), env: given as NodeJS.ProcessEnv, encoding: 'utf8', timeout: Math.max(1, Math.min(TIMEOUT_MS, until - Date.now())), maxBuffer: 64 * 1024 * 1024, windowsHide: true })
  return { code: r.error ? null : r.status, out: r.stdout ?? '', err: (r.stderr ?? '').trim() || (r.error?.message ?? '') }
}

/** Looks at the copy, and refuses one that is not a clean checkout. `until`: when the time for that is over. */
export function launcherOf(env: Env, until = Infinity): Launcher {
  if (env.NODE_OPTIONS) throw new Refusal('node-options', 'NODE_OPTIONS is set, and it can change what Node runs: take it away and start again')
  const unknown = (why: string): Refusal => new Refusal('launcher-unknown', `this code runs from ${COPY}, and what it is cannot be told: ${why}. Run it from a clean git checkout of its own`)
  if (!gitFolders(COPY)) throw unknown('it is not the top of a git checkout')
  const head = git(env, until, 'rev-parse', '--verify', 'HEAD^{commit}')
  const commit = head.out.trim()
  if (head.code !== 0 || !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) throw unknown(head.err || 'it has no commit')
  const status = git(env, until, 'status', '--porcelain', '-z', '--untracked-files=all', '--ignore-submodules=none')
  if (status.code !== 0) throw unknown(status.err)
  // A file git was told to take as unchanged is not looked at by the call before.
  const listed = git(env, until, 'ls-files', '-v', '-z')
  if (listed.code !== 0) throw unknown(listed.err)
  const other = status.out.split('\0').filter(Boolean)[0]?.slice(3) ?? listed.out.split('\0').find((l) => l && !l.startsWith('H '))?.slice(2)
  if (other !== undefined) throw new Refusal('launcher-unclean', `this code runs from ${COPY}, which is not as its commit ${commit.slice(0, 12)} has it: ${other}. Run it from a clean checkout`)
  const merged = git(env, until, 'merge-base', '--is-ancestor', commit, 'refs/remotes/origin/main')
  // A shallow clone can lack the commits that would say so.
  const told = merged.code === 0 || (merged.code === 1 && git(env, until, 'rev-parse', '--is-shallow-repository').out.trim() === 'false')
  return { commit, merged: told ? merged.code === 0 : null }
}

/** Refuses a copy that is no longer the clean checkout of this commit. A look is a program started from it, long after this one was. */
export function still(commit: string, env: Env, until: number): void {
  const now = launcherOf(env, until)
  if (now.commit !== commit) throw new Refusal('launcher-unclean', `the copy this code runs from, ${COPY}, was moved on from ${commit.slice(0, 12)} to ${now.commit.slice(0, 12)} while this check was at work: leave it as it is until a check is done`)
}

/** Refuses a copy that the checked folder holds, or that holds it. */
export function apart(root: string): void {
  if (inside(root, COPY) || inside(COPY, root)) throw new Refusal('launcher-unclean', `this code runs from ${COPY}, which is not apart from ${root}: what is checked could change what checks it. Run it from a clean checkout outside that folder`)
}
