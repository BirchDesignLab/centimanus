// Codex's windows as its account says them now, without a model call (#73). Probed 12-18-26 with
// Codex CLI 0.177.4 (scripts/probes/live-windows.mjs): `codex app-server` speaks JSON-RPC on stdio, and
// after `initialize` its `account/rateLimits/read` answers in about 0.6 s with `rateLimits.primary`
// and `.secondary`, each `usedPercent`, `windowDurationMins` and `resetsAt` in seconds. No thread is
// started, so nothing is paid for. Only that read is sent; nothing that changes the account.
//
// The app server exits when its input closes, before it answers, so the conversation is held open by
// a child process: this file, run as a script, which prints the reply on one line. The engine's room
// checks are synchronous, so it is started with spawnSync and its line read back (readCodexLive).

import { spawn, spawnSync } from 'node:child_process'
import { readCodexLimits } from './room.ts'
import type { Limits, Window } from './room.ts'
import { which } from './proc.ts'
import { VENDORS } from './vendors.ts'

// The longest the read may take before the figures are read from Codex's own files instead.
export const LIVE_TIMEOUT_MS = 15_000

const windowOf = (v: unknown): Window | null => {
  const w = v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : null
  if (!w || typeof w.usedPercent !== 'number' || typeof w.windowDurationMins !== 'number' || typeof w.resetsAt !== 'number') return null
  return { usedPercent: w.usedPercent, windowMinutes: w.windowDurationMins, resetsAt: w.resetsAt < 1e12 ? w.resetsAt * 1000 : w.resetsAt }
}

// The windows in an `account/rateLimits/read` result, as of `at`. Null when it names none. Pure.
export function codexLiveLimits(result: unknown, at: number): Limits | null {
  const r = result !== null && typeof result === 'object' ? (result as Record<string, unknown>).rateLimits : null
  if (!r || typeof r !== 'object') return null
  const raw = r as Record<string, unknown>
  const windows = [windowOf(raw.primary), windowOf(raw.secondary)].filter((w): w is Window => w !== null)
  return windows.length ? { at, windows, source: 'live' } : null
}

// The conversation itself: initialize, then the one read. Resolves with the read's result, or null.
// `args`: the app server's own command, before the bin's; a test puts a script in front of it.
export function askCodex(bin: string, timeoutMs = LIVE_TIMEOUT_MS, args: string[] = ['app-server']): Promise<unknown> {
  return new Promise((done) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    } catch {
      done(null)
      return
    }
    let over = false
    const end = (v: unknown): void => {
      if (over) return
      over = true
      clearTimeout(timer)
      try {
        child.stdin?.end()
        child.kill()
      } catch {
        // already gone
      }
      done(v)
    }
    const timer = setTimeout(() => end(null), timeoutMs)
    child.on('error', () => end(null))
    child.on('exit', () => end(null))
    let buf = ''
    child.stdout?.on('data', (d: Buffer) => {
      buf += d.toString('utf8')
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        let m: { id?: unknown; result?: unknown; error?: unknown } | null = null
        try {
          m = JSON.parse(line)
        } catch {
          continue
        }
        if (m?.id === 1) {
          child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'initialized' })}\n`)
          child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'account/rateLimits/read', params: null })}\n`)
        } else if (m?.id === 2) end(m.error ? null : m.result)
      }
    })
    child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'centimanus', title: 'Centimanus', version: '0' } } })}\n`)
  })
}

// Codex's windows now, read by a child process. Null when Codex cannot be started, is signed out, or
// does not answer in time: not known, and the caller falls back.
export function readCodexLive(bin: string, timeoutMs = LIVE_TIMEOUT_MS): Limits | null {
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', import.meta.filename, bin], { encoding: 'utf8', timeout: timeoutMs + 5_000, windowsHide: true })
  const last = String(r.stdout ?? '').trim().split('\n').at(-1)
  if (r.status !== 0 || !last) return null
  try {
    return codexLiveLimits(JSON.parse(last), Date.now())
  } catch {
    return null
  }
}

// The longest the read after a Codex call may take (#91): the call's end waits for it, so it is kept
// short. A read takes about 0.6 to 2 s.
export const AFTER_CALL_TIMEOUT_MS = 8_000

// Codex's windows now, read in this process without blocking it: for the read after each Codex call,
// while other calls may be running. Null when Codex cannot be started, or no answer comes in time.
// `args`: as askCodex's.
export async function readCodexLiveAsync(bin: string, timeoutMs = AFTER_CALL_TIMEOUT_MS, args?: string[]): Promise<Limits | null> {
  try {
    const got = await askCodex(bin, timeoutMs, args)
    return got === null ? null : codexLiveLimits(got, Date.now())
  } catch {
    return null
  }
}

// What the room checks read: the account's figures now, else the newest a Codex session wrote under
// its home, marked as from the last call. `live` and `find` are replaced in tests.
export function codexLimitsNow(home: string, live: (bin: string) => Limits | null = readCodexLive, find: () => string = () => which(VENDORS.codex.program)): Limits | null {
  let bin: string | null = null
  try {
    bin = find()
  } catch {
    // Not startable here: only its files are read.
  }
  const now = bin ? live(bin) : null
  if (now) return now
  const kept = readCodexLimits(home)
  return kept ? { ...kept, source: 'last call' } : null
}

if (import.meta.main) {
  const got = await askCodex(String(process.argv[2] ?? 'codex'))
  if (got === null) process.exitCode = 1
  else process.stdout.write(`${JSON.stringify(got)}\n`)
}
