import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { envVar } from './env.ts'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export function port(): number {
  const n = Number(envVar('CENTIMANUS_PORT') ?? 7717)
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : 7717
}

// The data folder: `CENTIMANUS_DATA`, else `data/` in the main checkout, so every worktree of a repo
// shares one (limits, calls out, runs, records, the hook token). The main checkout is found by reading
// files only, never by running git: a linked worktree's `.git` is a file "gitdir: <common>/worktrees/<name>",
// that folder's `commondir` names the common git folder (relative to it), and the main checkout is
// that folder's parent. Anything unreadable or unexpected is this checkout's own `data/`; it never throws.
// The same rule is kept, as a small copy of its own, in engine/src/paths.ts and records/src/where.ts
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

// The secret in the hook address. It keeps a web page in a browser from posting made-up events:
// a page can reach 127.0.0.1, but it cannot guess this.
export function token(create: boolean): string | null {
  const file = path.join(dataDir(), 'token')
  try {
    const t = fs.readFileSync(file, 'utf8').trim()
    if (/^[\w-]{24,}$/.test(t)) return t
  } catch {
    // none yet
  }
  if (!create) return null
  const t = crypto.randomBytes(24).toString('base64url')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${t}\n`)
  return t
}

export function hookUrl(t: string): string {
  return `http://127.0.0.1:${port()}/hook/${t}`
}
