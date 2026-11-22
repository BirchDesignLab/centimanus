import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export function port(): number {
  const n = Number(process.env.ONETOOL_PORT ?? 7717)
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : 7717
}

export function dataDir(): string {
  return process.env.ONETOOL_DATA ? path.resolve(process.env.ONETOOL_DATA) : path.join(ROOT, 'data')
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
