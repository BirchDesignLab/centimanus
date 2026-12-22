// Writes a rollout in a made-up Codex sessions folder, in the shape threads.test.ts says.

import fs from 'node:fs'
import path from 'node:path'
import { mk } from '../../records/test/helpers.ts'

export const threadId = (n: number): string => `019b3f2a-9999-7000-8000-${String(n).padStart(12, '0')}`

// `size` is how long the instructions in the first line are: about 20 KB in a real one.
export function rollout(sessions: string, now: number, id: string, o: { parent?: string; daysAgo?: number; size?: number } = {}): string {
  const day = new Date(now - (o.daysAgo ?? 0) * 86_400_000)
  const two = (n: number): string => String(n).padStart(2, '0')
  const folder = mk(sessions, String(day.getFullYear()), two(day.getMonth() + 1), two(day.getDate()))
  const spawned = o.parent === undefined ? { source: 'vscode' } : { parent_thread_id: o.parent, source: { subagent: { thread_spawn: { parent_thread_id: o.parent, depth: 1, agent_path: '/root/review_desk', agent_nickname: 'desk', agent_role: null } } } }
  const meta = { timestamp: day.toISOString(), type: 'session_meta', payload: { id, cli_version: '0.179.0', ...spawned, base_instructions: 'x'.repeat(o.size ?? 20_000) } }
  const file = path.join(folder, `rollout-2026-12-21T10-00-00-${id}.jsonl`)
  fs.writeFileSync(file, `${JSON.stringify(meta)}\n${JSON.stringify({ type: 'event_msg', payload: {} })}\n`)
  return file
}
