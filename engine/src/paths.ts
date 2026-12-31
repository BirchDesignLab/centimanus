// Where the engine keeps what the inbox reads: under the inbox's own data folder, found by the
// same rule the server uses. The engine does not import the server; a test holds the two agree.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { envVar } from './env.ts'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

// The data folder: `CENTIMANUS_DATA`, else `data/` in the main checkout, so every worktree of a repo
// shares one (limits, calls out, runs, records, the hook token). The main checkout is found by reading
// files only, never by running git: a linked worktree's `.git` is a file "gitdir: <common>/worktrees/<name>",
// that folder's `commondir` names the common git folder (relative to it), and the main checkout is
// that folder's parent. Anything unreadable or unexpected is this checkout's own `data/`; it never throws.
// The same rule is kept, as a small copy of its own, in server/src/config.ts and records/src/where.ts
// (no package imports another); a test in each holds the three to the same cases.
export type DataWhy = 'CENTIMANUS_DATA' | 'main checkout' | 'this checkout'

function mainCheckoutOf(root: string): string | null {
  try {
    const entry = path.join(root, '.git')
    const stat = fs.statSync(entry)
    if (!stat.isFile() || stat.size > 4096) return null
    const said = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(entry, 'utf8'))
    if (!said) return null
    const gitDir = path.resolve(root, said[1] as string)
    const common = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim())
    if (path.basename(common) !== '.git' || !fs.statSync(common).isDirectory()) return null
    return path.dirname(common)
  } catch {
    return null
  }
}

export function dataFolder(root: string = ROOT, env: Record<string, string | undefined> = process.env): { dir: string; why: DataWhy } {
  const set = envVar('CENTIMANUS_DATA', env)
  if (set) return { dir: path.resolve(set), why: 'CENTIMANUS_DATA' }
  const main = mainCheckoutOf(root)
  return main ? { dir: path.join(main, 'data'), why: 'main checkout' } : { dir: path.join(root, 'data'), why: 'this checkout' }
}

export function dataDir(): string {
  return dataFolder().dir
}

// One small file per run, so the inbox knows a run exists and where its folder is.
export const runsDir = (data: string): string => path.join(data, 'engine-runs')
// A finished run's folder, kept beside its registration (keep.ts). `runId` must be a run id: the
// caller checks it, so it names one folder under engine-runs and nothing else.
export const keptDir = (data: string, runId: string): string => path.join(runsDir(data), runId)
// Beside a run's registration while somebody asks it to end (stop.ts): the run looks for it and takes it away.
export const stopFile = (data: string, runId: string): string => path.join(runsDir(data), `${runId}.stop`)
// Beside it once the launch it is of has begun to push: how far that is (wholeLaunch in main.ts), for whoever
// asks it to stop then. It stays. Before that it is there only while the launch waits for git and hears nothing.
export const pushFile = (data: string, runId: string): string => path.join(runsDir(data), `${runId}.push`)
// One file per checkout that a run owns.
export const locksDir = (data: string): string => path.join(data, 'engine-locks')
// One folder per launch refused for its run folder, holding the journal that says so.
export const refusedDir = (data: string): string => path.join(data, 'engine-refused')

// Git, asked a question. Never throws: a failure is `ok: false` with what git said.
export function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env): { ok: boolean; out: string } {
  try {
    const out = execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    return { ok: true, out: out.replace(/\r\n/g, '\n').trimEnd() }
  } catch (e) {
    const err = e as { stderr?: unknown; message?: string }
    return { ok: false, out: String(err.stderr ?? err.message ?? e).trim() }
  }
}

// True when `inner` is `outer` or under it.
export function within(outer: string, inner: string): boolean {
  const rel = path.relative(path.resolve(outer), path.resolve(inner))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

// A folder as the disk names it: through links and junctions, and on Windows with its short (8.3)
// names given in full, as git gives them. A path that cannot be resolved stays as it is spelled.
export const realOf = (p: string): string => {
  try {
    return fs.realpathSync.native(p)
  } catch {
    return path.resolve(p)
  }
}

// The nearest folder that exists at or above a path.
export function nearest(p: string): string | null {
  let at = path.resolve(p)
  for (;;) {
    if (fs.existsSync(at)) return at
    const up = path.dirname(at)
    if (up === at) return null
    at = up
  }
}

// A path as it lands: its nearest folder that exists, resolved as above, and the rest as named.
// Two spellings of one place, short or long, land on one path.
export function landing(p: string): string {
  const abs = path.resolve(p)
  const n = nearest(abs)
  return n ? path.join(realOf(n), path.relative(n, abs)) : abs
}
