// A Codex seat in a linked worktree cannot commit: git writes the worktree's index.lock under the
// main checkout's .git/worktrees/<name>, and Codex's sandbox refuses that folder even when the .git
// is added to it (probe: scripts/probes/codex-worktree-commit.mjs, Codex CLI 0.177.4). So for the
// kit's build seats the engine does it for the seat: the seat is told not to try, leaves its
// changes in the working tree and writes the commit message it would have used to a file, and when
// it returns the engine stages and commits. No broader sandbox is asked for.

import fs from 'node:fs'
import path from 'node:path'
import { git } from './paths.ts'

// The labels whose seats build: sdd-task's implementer and its fixers, and branch-review's fixer.
export const BUILD_LABEL = /^(implementer|fixer)/

// Who commits a task, as the kit's args name it (tare 1.7.0: sdd-task's `commit`): the implementer
// (the default), nobody ("none": the task changes no tracked file), or a committer agent
// ("controller": the implementer leaves its work in the tree and the kit's committer commits it).
// The engine commits for a seat only in the first mode: in the other two the kit's own prompt
// already tells the seat not to commit, and a second note, or a second commit, would fight it.
export function commitModeOf(args: unknown): 'implementer' | 'none' | 'controller' {
  const c = args !== null && typeof args === 'object' ? (args as Record<string, unknown>).commit : undefined
  return c === 'none' || c === 'controller' ? c : 'implementer'
}

export const MESSAGE_FILE = 'commit-message.txt'

// Said to the seat after the script's own prompt.
export function worktreeNote(messageFile: string): string {
  return [
    '',
    '---',
    'Engine note, which overrides any step above that commits: this sandbox does not let you run `git add` or `git commit` here (git cannot write its index in a linked worktree), so do not try.',
    'Leave your changes in the working tree, uncommitted, and write the commit message you would have used (the subject, a blank line, the body, and the attribution trailer if the instructions ask for one) to this file:',
    messageFile,
    'Then report as if you had committed: status DONE, an empty commits list, and head as `git rev-parse HEAD` shows it. The engine stages and commits your changes after you return; it does not run the tests again, so run them before you return.',
  ].join('\n')
}

export const headOf = (cwd: string): string | null => {
  const r = git(cwd, ['rev-parse', 'HEAD'])
  return r.ok && r.out ? r.out : null
}

export type Committed = { committed: true; head: string; files: string[]; message: string } | { committed: false; why: string }

// After a seat that was told not to commit has returned: stage what it left and commit it, unless
// HEAD moved (it committed after all) or there is nothing to commit. Files git ignores are not
// staged. The message is the seat's own file, else a plain line saying who made the commit; the
// run's trailer, when the args name one and the message lacks it, ends it.
export function commitForSeat(cwd: string, o: { before: string | null; label: string; messageFile: string; trailer?: string }): Committed {
  if (!o.before) return { committed: false, why: 'HEAD was not known before the call' }
  const now = headOf(cwd)
  if (now !== o.before) return { committed: false, why: now ? 'HEAD moved: the seat committed itself' : 'HEAD cannot be read' }
  const status = git(cwd, ['status', '--porcelain'])
  if (!status.ok) return { committed: false, why: `git status failed: ${status.out}` }
  if (!status.out) return { committed: false, why: 'nothing was changed' }
  const added = git(cwd, ['add', '-A'])
  if (!added.ok) return { committed: false, why: `git add failed: ${added.out}` }
  const staged = git(cwd, ['diff', '--cached', '--name-only'])
  const files = staged.ok ? staged.out.split('\n').filter(Boolean) : []
  if (!files.length) return { committed: false, why: 'nothing was left to stage' }
  let message = ''
  try {
    message = fs.readFileSync(o.messageFile, 'utf8').replace(/\r\n/g, '\n').trim()
  } catch {
    // The seat left none.
  }
  if (!message) message = `${o.label}: changes made by a Codex seat, committed by the engine`
  if (o.trailer && !message.includes(o.trailer.trim())) message = `${message}\n\n${o.trailer.trim()}`
  const file = path.join(path.dirname(o.messageFile), 'commit-message.used.txt')
  fs.writeFileSync(file, `${message}\n`)
  const made = git(cwd, ['commit', '-F', file])
  if (!made.ok) {
    // Left staged for the person to look at, and said.
    return { committed: false, why: `git commit failed: ${made.out}` }
  }
  const head = headOf(cwd)
  return head ? { committed: true, head, files, message } : { committed: false, why: 'the commit was made but HEAD cannot be read' }
}

// What a call that failed left in the tree, kept beside its output: the paths git lists as changed
// or untracked, and the diff against HEAD as it stood. A seat that ran out of time has often done
// most of its work, and nothing else records it. Null when the tree is clean or git cannot say.
// The tree itself is left as it is.
export function keepLeft(cwd: string, outDir: string): { paths: number; file: string } | null {
  const status = git(cwd, ['status', '--porcelain'])
  if (!status.ok || !status.out) return null
  const diff = git(cwd, ['diff', 'HEAD'])
  const file = path.join(outDir, 'left.diff')
  try {
    fs.mkdirSync(outDir, { recursive: true })
    fs.writeFileSync(file, `# git status --porcelain\n${status.out}\n\n# git diff HEAD\n${diff.ok ? diff.out : `(not read: ${diff.out.slice(0, 200)})`}\n`)
  } catch {
    return null
  }
  return { paths: status.out.split('\n').length, file }
}
