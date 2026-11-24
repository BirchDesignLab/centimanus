// Where the engine keeps what the inbox reads: under the inbox's own data folder, found by the
// same rule the server uses. The engine does not import the server; a test holds the two agree.

import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export function dataDir(): string {
  return process.env.ONETOOL_DATA ? path.resolve(process.env.ONETOOL_DATA) : path.join(ROOT, 'data')
}

// One small file per run, so the inbox knows a run exists and where its folder is.
export const runsDir = (data: string): string => path.join(data, 'engine-runs')
// One file per checkout that a run owns.
export const locksDir = (data: string): string => path.join(data, 'engine-locks')
// One folder per launch refused for its run folder, holding the journal that says so.
export const refusedDir = (data: string): string => path.join(data, 'engine-refused')

// Git, asked a question. Never throws: a failure is `ok: false` with what git said.
export function git(cwd: string, args: string[]): { ok: boolean; out: string } {
  try {
    const out = execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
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
