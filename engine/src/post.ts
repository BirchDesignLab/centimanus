// Tells the inbox to look at a run now. The post carries the run's id and nothing else. The
// engine never waits on it and never reads the answer: the inbox reads the run's own journal, and
// a post that is lost costs it at most one period of its own loop.

import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { envVar } from './env.ts'

export const POST_GAP_MS = 250

export function inboxPort(): number {
  const n = Number(envVar('CENTIMANUS_PORT') ?? 7717)
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : 7717
}

// A function that posts "look now" for a run, or null when the inbox has never run here (no
// token in its data folder). Failures of any kind are swallowed.
export function lookNow(data: string, port: number = inboxPort()): ((runId: string) => void) | null {
  let token: string
  try {
    token = fs.readFileSync(path.join(data, 'token'), 'utf8').trim()
  } catch {
    return null
  }
  if (!/^[\w-]{24,}$/.test(token)) return null
  return (runId: string): void => {
    try {
      const body = JSON.stringify({ runId })
      const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: `/engine/${token}`, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }, timeout: 1000 })
      req.on('error', () => {})
      req.on('timeout', () => req.destroy())
      req.on('response', (res) => res.resume())
      req.end(body)
    } catch {
      // The inbox is not there. The run goes on.
    }
  }
}

// Many lines in a burst are one post: the first at once, and one more when the burst is over.
export function spaced(post: () => void, gapMs: number = POST_GAP_MS): { now: () => void; soon: () => void } {
  let last = 0
  let timer: NodeJS.Timeout | null = null
  const now = (): void => {
    if (timer) clearTimeout(timer)
    timer = null
    last = Date.now()
    post()
  }
  return {
    now,
    soon(): void {
      if (timer) return
      const wait = last + gapMs - Date.now()
      if (wait <= 0) return now()
      timer = setTimeout(now, wait)
      timer.unref()
    },
  }
}
