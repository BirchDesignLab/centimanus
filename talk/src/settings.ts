// Who answers, by two settings. `CENTIMANUS_TALK` names somebody: `offline` or `codex`. Unset, nobody
// answers. Codex takes a second one, `CENTIMANUS_TALK_LIVE=yes`, since a message to it leaves this
// machine and is paid for. Without that yes there is no program to start, so nothing can start it, and
// the engine is not asked for room either.

import fs from 'node:fs'
import path from 'node:path'
import { createCodex } from './codex.ts'
import type { CodexOptions } from './codex.ts'
import { HOLD } from './hold.ts'
import { createOffline } from './offline.ts'
import type { Provider } from './provider.ts'

type Env = Record<string, string | undefined>

/** A program by its name on PATH. On Windows only an .exe: nothing here is started through a shell. */
function which(name: string, env: Env): string | null {
  const file = process.platform === 'win32' ? `${name}.exe` : name
  for (const dir of (env.PATH ?? env.Path ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue
    const full = path.join(dir, file)
    if (fs.statSync(full, { throwIfNoEntry: false })?.isFile()) return full
  }
  return null
}

/** The real Codex, or why it is not to be started. This is the only place that names it. */
export function codexProgram(env: Env, args: string[]): ReturnType<CodexOptions['program']> {
  if (env.CENTIMANUS_TALK_LIVE !== 'yes') return { ok: false, problem: 'closed' }
  const file = which('codex', env)
  return file ? { ok: true, program: { file, args } } : { ok: false, problem: 'not found' }
}

/** `data` is the data folder: the conversations are in it, and so is what the engine keeps of the calls that are out. */
export function providerOf(env: Env, data: string, args: string[]): { provider: Provider | null; why?: string } {
  const who = env.CENTIMANUS_TALK ?? ''
  if (who === 'offline') {
    const pace = Number(env.CENTIMANUS_TALK_PACE || NaN)
    return { provider: createOffline(Number.isSafeInteger(pace) && pace >= 0 && pace <= 60_000 ? { pace } : {}) }
  }
  if (who === 'codex') return { provider: createCodex({ program: () => codexProgram(env, args), folder: path.join(data, 'talk', 'empty'), data, hold: HOLD, env }) }
  return { provider: null, why: who ? 'Nobody answers here: CENTIMANUS_TALK is neither "offline" nor "codex".' : 'Nobody answers here: CENTIMANUS_TALK is not set.' }
}
