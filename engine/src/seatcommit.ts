// A Codex seat in a linked worktree cannot commit: git writes the worktree's index.lock under the
// main checkout's .git/worktrees/<name>, and Codex's sandbox refuses that folder even when the .git
// is added to it (probe: scripts/probes/codex-worktree-commit.mjs, Codex CLI 0.177.4). When the
// kit asks a Codex build seat or committer to commit, the engine tells it to leave the changes in
// the working tree and write its commit message to a file. The engine stages and commits when
// the seat returns. No broader sandbox is asked for.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { git } from './paths.ts'
import { rowOf } from './seats/vendors.ts'

// The bundled brief workflow: the one script whose args may name the engine's own commit mode or a
// read-only seat. It lives here, not in brief.ts, so the runtime can tell it without importing the
// command's parts.
export const BRIEF_SCRIPT = path.join(import.meta.dirname, '..', 'workflows', 'brief.js')

// Is this script the brief workflow? Paths compare resolved, and without case on Windows.
export function isBriefScript(script: string): boolean {
  const norm = (p: string): string => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p))
  return norm(script) === norm(BRIEF_SCRIPT)
}

// The labels whose seats build: sdd-task's implementer and its fixers, and branch-review's fixer.
export const BUILD_LABEL = /^(implementer|fixer)/
// In controller mode the kit calls committer after the implementer, then committer-pre or
// committer-r<n> after each fixer round (tare 1.7.1 and later).
export const COMMITTER_LABEL = /^committer/

// Who commits a task, as the kit's args name it (tare 1.7.0: sdd-task's `commit`): the implementer
// (the default), nobody ("none": the task changes no tracked file), or a committer agent
// ("controller": the implementer leaves its work in the tree and the kit's committer commits it).
// In a linked worktree the engine takes over only the commit assigned to a Codex seat. In
// controller mode the implementer and fixers leave their changes for the committer.
//
// A fourth mode is the engine's own, for `brief` (a free-form brief, not the kit): "engine". The
// seat is always told not to commit and the engine always commits when it returns, for any build
// seat, whatever the vendor and whatever the folder (a plain checkout or a linked worktree). A
// read-only brief is `none` with `writable: false`; it commits nothing, and a dirty tree after the
// call is reported (readOnlyBrief).
export type CommitMode = 'implementer' | 'none' | 'controller' | 'engine'

// `brief`: the run's script is the bundled brief workflow. The `engine` mode is the brief's own, so
// any other script that names it is read as the kit's default.
export function commitModeOf(args: unknown, brief: boolean): CommitMode {
  const c = args !== null && typeof args === 'object' ? (args as Record<string, unknown>).commit : undefined
  if (c === 'engine') return brief ? 'engine' : 'implementer'
  return c === 'none' || c === 'controller' ? c : 'implementer'
}

// A brief run read-only: only the bundled brief script's args can say so. Any other script is
// writable whatever its args hold.
export function readOnlyBrief(args: unknown, brief: boolean): boolean {
  return brief && commitModeOf(args, brief) === 'none' && (args as Record<string, unknown>).writable === false
}

// The brief script asks for the web (`--web`). Any other script that names it is run as the kit's
// default, without.
export function webBrief(args: unknown, brief: boolean): boolean {
  return brief && args !== null && typeof args === 'object' && (args as Record<string, unknown>).web === true
}

// The label of a web brief's reader: the one call given the web, and never the pen (#113). The
// brief workflow sends the brief to a reader first, then the reader's findings to a writer.
export const READER_LABEL = 'reader'

// Does this call read the web? Only a web brief's reader. Every other call, a web brief's writer
// included, has no web.
export function webCall(args: unknown, brief: boolean, label: string): boolean {
  return webBrief(args, brief) && label === READER_LABEL
}

// Is this call read-only? Every call of a read-only brief, and a web brief's reader: a seat that reads
// the web never writes. Its tree is checked after it as a read-only brief's is.
export function readOnlyCall(args: unknown, brief: boolean, label: string): boolean {
  return readOnlyBrief(args, brief) || webCall(args, brief, label)
}

// A writable brief uses the engine in any checkout. For the kit, main.ts sets seatCommits
// only in a linked worktree.
export function engineCommits(o: { seatCommits: boolean; vendor: string; label: string; args: unknown; brief: boolean }): boolean {
  const mode = commitModeOf(o.args, o.brief)
  if (mode === 'engine') return BUILD_LABEL.test(o.label)
  if (!o.seatCommits || rowOf(o.vendor)?.commitsInWorktree !== false) return false
  if (mode === 'controller') return COMMITTER_LABEL.test(o.label)
  return mode === 'implementer' && BUILD_LABEL.test(o.label)
}

export const MESSAGE_FILE = 'commit-message.txt'

// Said to a seat in `engine` mode: not about worktrees, since it holds in any folder. The brief has
// no output schema, so there is nothing to report as if committed.
export function engineNote(messageFile: string): string {
  return [
    '',
    '---',
    'Engine note, which overrides any step above that commits: do not run `git add` or `git commit`; the engine commits your work when you return.',
    'Leave your changes in the working tree, uncommitted, and write the commit message you would have used (the subject, a blank line, the body, and the attribution trailer if the instructions ask for one) to this file:',
    messageFile,
    'The engine stages and commits your changes after you return; it does not run the tests again, so run them before you return.',
  ].join('\n')
}

// Said to the seat after the script's own prompt. A committer (COMMITTER_LABEL) is told to reconcile
// and report in the kit's COMMITTED shape; a build seat, to report as an implementer.
export function worktreeNote(messageFile: string, label = ''): string {
  if (COMMITTER_LABEL.test(label)) {
    return [
      '',
      '---',
      'Engine note overriding the staging and commit steps above. Reconcile the reported paths with the tree and check ignores exactly as instructed above.',
      'Do not run `git add` or `git commit`. Leave the reconciled paths in the working tree. The engine stages and commits the changes when you return.',
      'Write the exact commit message given above to the following file.',
      messageFile,
      'Return COMMITTED with committed: true, sha: "", and subject set to the first line of the message.',
      'List the reconciled paths you would have committed in committedFiles. Report ignored and failed as found and set problem to "".',
      'If you would have stopped, report committed: false, sha: "", committedFiles: [] and explain why in problem.',
    ].join('\n')
  }
  return [
    '',
    '---',
    'Engine note, which overrides any step above that commits: this sandbox does not let you run `git add` or `git commit` here (git cannot write its index in a linked worktree), so do not try.',
    'Leave your changes in the working tree, uncommitted, and write the commit message you would have used (the subject, a blank line, the body, and the attribution trailer if the instructions ask for one) to this file:',
    messageFile,
    'Then report as if you had committed: status DONE, an empty commits list, and head as `git rev-parse HEAD` shows it. The engine stages and commits your changes after you return; it does not run the tests again, so run them before you return.',
  ].join('\n')
}

// Said to a read-only seat that can run no command. The key of its call is made from the script's own prompt, so
// one that a run made before this was said is still answered from its journal.
export const READ_ONLY_NOTE = [
  '',
  '---',
  'Engine note: this call is read-only. You can read and search files; you cannot run a command, so no `git` and no test, and you cannot change a file.',
  'Where the brief asks for something that needs one, do the rest, and say in your `LEFT:` line what you could not do and why.',
].join('\n')

export const headOf = (cwd: string, ask: typeof git = git): string | null => {
  const r = ask(cwd, ['rev-parse', 'HEAD'])
  return r.ok && r.out ? r.out : null
}

// Where the working tree stands: HEAD, and how many paths are changed or untracked.
export type Tree = { head: string; changed: number }

// The longest the reads for one tree may take together.
export const TREE_READ_MS = 3_000

// As `git` (paths.ts), but ended at `deadline`, and then a failure like any other.
const gitBy = (deadline: number): typeof git => (cwd, args) => {
  const left = deadline - Date.now()
  if (left <= 0) return { ok: false, out: 'out of time' }
  try {
    const out = execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: left })
    return { ok: true, out: out.trimEnd() }
  } catch (e) {
    return { ok: false, out: e instanceof Error ? e.message : '' }
  }
}

// The tree as a call finds it, for the journal. Null when git cannot say within the bound; never
// throws. No optional locks: a plain `status` may take index.lock while another seat commits.
// Untracked files are asked for by name, so a setting that hides them does not.
export function treeAt(cwd: string, boundMs = TREE_READ_MS): Tree | null {
  const ask = gitBy(Date.now() + boundMs)
  const head = headOf(cwd, ask)
  if (!head) return null
  const status = ask(cwd, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal'])
  return status.ok ? { head, changed: status.out ? status.out.split('\n').length : 0 } : null
}

// A commit not made may carry what the seat left after committing itself, or the message file
// the engine used when git refused the commit and left the work staged.
export type Committed =
  | { committed: true; head: string; files: string[]; message: string }
  | { committed: false; why: string; left?: { paths: number; file: string }; file?: string }

// The kit checks a committer's paths against committedFiles and ignored. For a build seat
// verifyHead checks head and commits instead. Keep both reports in step with the engine.
export function reportCommit(output: unknown, made: Committed): unknown {
  if (output === null || typeof output !== 'object' || Array.isArray(output)) return output
  const o = output as Record<string, unknown>
  const committer = typeof o.committed === 'boolean'
  if (made.committed === false) {
    return committer ? { ...o, committed: false, sha: '', committedFiles: [], problem: made.why } : output
  }
  const subject = made.message.split('\n')[0]?.trim() ?? ''
  if (committer) return { ...o, committed: true, sha: made.head, subject, committedFiles: made.files, problem: '' }
  if (!Array.isArray(o.commits)) return output
  const had = o.commits.filter((c) => !(c !== null && typeof c === 'object' && (c as { sha?: unknown }).sha === made.head))
  return { ...o, head: made.head, commits: [...had, { sha: made.head, subject }] }
}

type CommitOptions = { before: string | null; label: string; messageFile: string; trailer?: string; vendor?: string }

// After a seat that was told not to commit has returned: stage what it left and commit it, unless
// HEAD moved (it committed after all) or there is nothing to commit. Files git ignores are not
// staged. The message is the seat's own file, else a plain line saying who made the commit; the
// run's trailer, when the args name one and the message lacks it, ends it.
export function commitForSeat(cwd: string, o: CommitOptions): Committed {
  if (!o.before) return { committed: false, why: 'HEAD was not known before the call' }
  const now = headOf(cwd)
  if (now !== o.before) {
    if (!now) return { committed: false, why: 'HEAD cannot be read' }
    // The seat committed, but may have left some of its work: kept as a diff beside its output.
    const left = keepLeft(cwd, path.dirname(o.messageFile))
    return { committed: false, why: 'HEAD moved: the seat committed itself', ...(left ? { left } : {}) }
  }
  const status = git(cwd, ['status', '--porcelain'])
  if (!status.ok) return { committed: false, why: `git status failed: ${status.out}` }
  if (!status.out) return { committed: false, why: 'nothing was changed' }
  // Build seats and committers both stage all tree changes. Preflight requires git to ignore
  // the run folder, so the journal, seat output and commit message stay out of the commit.
  const added = git(cwd, ['add', '-A'])
  if (!added.ok) return { committed: false, why: `git add failed: ${added.out}` }
  const staged = git(cwd, ['diff', '--cached', '--name-only', '--no-renames', '-z'])
  if (!staged.ok) return { committed: false, why: `git diff failed: ${staged.out}` }
  const files = staged.out.split('\0').filter(Boolean)
  if (!files.length) return { committed: false, why: 'nothing was left to stage' }
  let message = ''
  try {
    message = fs.readFileSync(o.messageFile, 'utf8').replace(/\r\n/g, '\n').trim()
  } catch {
    // The seat left none.
  }
  const who = o.vendor ?? 'codex'
  if (!message) message = `${o.label}: changes made by a ${rowOf(who)?.name ?? who} seat, committed by the engine`
  if (o.trailer && !message.includes(o.trailer.trim())) message = `${message}\n\n${o.trailer.trim()}`
  const file = path.join(path.dirname(o.messageFile), 'commit-message.used.txt')
  fs.writeFileSync(file, `${message}\n`)
  const made = git(cwd, ['commit', '-F', file])
  if (!made.ok) {
    // Left staged for the person to look at, and said.
    return { committed: false, why: `git commit failed: ${made.out}`, file }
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

// What a brief's calls came to in the tree, for the run's end and its journal: the engine's commits
// (or why none was made) and the paths a read-only call left changed. Only `engine` mode and a
// read-only brief record one; the kit's modes do not.
export type Finish = {
  // `file`, on a commit the engine tried and git refused: the message file it used. The work is staged.
  commits: Array<{ label: string; ok: true; head: string; files: string[] } | { label: string; ok: false; why: string; file?: string }>
  // `afterCommit`: a seat that committed its own work and left more in the tree (any brief mode).
  left: Array<{ label: string; paths: number; file: string; afterCommit?: true }>
  // A read-only brief's seat that moved HEAD all the same: it committed.
  moved?: Array<{ label: string; from: string; to: string }>
}
