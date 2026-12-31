// Claude's windows brought up to date by one small paid call (#73). Claude gives no free read of its
// windows: `claude auth status` names none, and the account's usage read answered 429 whenever it was
// probed (scripts/probes/live-windows.mjs, 12-18-26). Every Claude call's own stream carries both
// windows (`rate_limit_event`, seats/claude.ts), so the least call there is, on Haiku with a one-word
// answer, gives them fresh: a reset, and the developer's own use, are seen. The developer chose this,
// 12-18-26: "haiku ping".
//
// It is a paid call outside any run's cap and journal, so it is made only when the figures are older
// than `pingAfterMin` (a setting: room --set claude.ping-after=<minutes>, 0 never), and every one is said.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { keepClaudeLimits, readClaudeLimits, roomDir } from '../budget.ts'
import { claudeSeat } from './claude.ts'
import type { Limits } from './room.ts'
import type { Seat } from './types.ts'
import { VENDORS } from './vendors.ts'

// The model it is made on, by Claude's row: what is said before it, and what the launch's digest holds, is that.
const pingModel = (): string => VENDORS.claude.models.ping as string
export const pingName = (): string => pingModel().replace(/^./, (c) => c.toUpperCase())

export const PING_PROMPT = 'Reply with the single word: ok'
const PING_TIMEOUT_MS = 120_000

export type Ping = { ok: boolean; limits: Limits | null; ms: number; costUsd: number | null; error?: string }

// Whether Claude's figures are old enough to ping for: none known, or older than the setting. Pure.
export function wantsPing(limits: Limits | null, now: number, pingAfterMin: number | undefined): boolean {
  if (!pingAfterMin) return false
  return !limits || now - limits.at > pingAfterMin * 60_000
}

// One Haiku call in a folder of its own, its raw output kept under the data folder's room folder.
// The windows it heard are kept as Claude's figures, as any engine Claude call's are.
export async function pingClaude(data: string, seat: Seat = claudeSeat(), now = Date.now()): Promise<Ping> {
  const outDir = path.join(roomDir(data), 'pings', new Date(now).toISOString().replace(/[:.]/g, '-'))
  let cwd: string | null = null
  try {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'centimanus-ping-'))
    const res = await seat.run({ label: 'ping', prompt: PING_PROMPT, model: pingModel(), writable: false, extraDirs: [], cwd, outDir, timeoutMs: PING_TIMEOUT_MS })
    if (res.limits) keepClaudeLimits(data, res.limits)
    const limits = readClaudeLimits(data)
    const fresh = res.limits ? limits : null
    return { ok: res.ok && fresh !== null, limits: fresh, ms: res.ms, costUsd: res.costUsd, ...(res.ok ? (fresh ? {} : { error: 'the call named no windows' }) : { error: res.error ?? 'the call failed' }) }
  } catch (e) {
    return { ok: false, limits: null, ms: 0, costUsd: null, error: e instanceof Error ? e.message : String(e) }
  } finally {
    if (cwd) fs.rmSync(cwd, { recursive: true, force: true })
  }
}

// What a ping came to, as one line.
export function pingLine(p: Ping, ageMin: number | null): string {
  const was = ageMin === null ? 'nothing was known of them' : `they were ${ageMin} min old`
  const cost = p.costUsd === null ? '' : `, $${p.costUsd.toFixed(4)}`
  if (!p.ok) return `Claude's figures: ${was}; a ${pingName()} ping to bring them up to date failed (${p.error}): the old figures stand`
  return `Claude's figures: ${was}, so a ${pingName()} ping was made (${Math.round(p.ms / 1000)}s${cost}); they are now live. To change when: npm run engine -- room --set claude.ping-after=<minutes>, 0 never`
}
