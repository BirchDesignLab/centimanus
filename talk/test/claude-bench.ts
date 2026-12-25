// The Claude adapter in a conversation of its own, with a stand-in for each of the two programs it starts:
// Claude Code (`fake-claude.ts`) and the engine's hold (`fake-hold.mjs`).

import fs from 'node:fs'
import path from 'node:path'
import type { TestContext } from 'node:test'
import { createClaude } from '../src/claude.ts'
import type { ClaudeOptions } from '../src/claude.ts'
import type { HoldNote, HoldPlan } from './bench.ts'
import type { Plan } from './fake-claude.ts'
import { begun, closing, folder, reading, talkOn } from './helpers.ts'

export const FAKE = path.join(import.meta.dirname, 'fake-claude.ts')
const HOLDER = path.join(import.meta.dirname, 'fake-hold.mjs')

/** Names that a program could read and Claude Code is not to be given, of each family there is. */
export const FOREIGN = {
  NODE_OPTIONS: '--no-warnings', BUN_OPTIONS: 'x', API_TIMEOUT_MS: '1', AWS_BEARER_TOKEN_BEDROCK: 'x', AWS_PROFILE: 'x', GOOGLE_APPLICATION_CREDENTIALS: 'x', OTEL_EXPORTER_OTLP_ENDPOINT: 'x', USE_STAGING_OAUTH: '1',
  USE_BUILTIN_RIPGREP: '0', FORCE_AUTOUPDATE_PLUGINS: '1', DEBUG: '1', DO_NOT_TRACK: '1', IS_DEMO: '1', NODE_TLS_REJECT_UNAUTHORIZED: '0', GITHUB_TOKEN: 'x', NOBODY_KNOWS_THIS: 'x',
}

type How = { beside?: number[]; pid: number; args: string[]; cwd: string; env: Record<string, string>; names: string[] }
export type Heard = {
  method?: string; uuid?: string; message?: { content: string }; client_composed?: boolean; closed?: true; begun?: true; started?: How; version?: How; tools?: { name: string }[]
  request?: Record<string, unknown>; response?: { response?: { mcp_response?: { id: number; result?: { isError?: boolean; content?: { text: string }[] }; error?: unknown } } }
}
export type Kept = Record<string, unknown> & { type: string; uuid?: string; timestamp?: string }

export function claudeBench(t: TestContext, first: Plan = {}, o: Partial<ClaudeOptions> & { cancelMs?: number; holds?: HoldPlan } = {}) {
  const dir = folder(t), fake = path.join(dir, 'fake'), data = path.join(dir, 'talk')
  fs.mkdirSync(fake)
  const write = (name: string, v: unknown): void => fs.writeFileSync(path.join(fake, name), JSON.stringify(v))
  const read = <T>(name: string): T[] => (fs.existsSync(path.join(fake, name)) ? fs.readFileSync(path.join(fake, name), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as T) : [])
  const plan = (p: Plan): void => write('plan.json', p)
  const holds = (p: HoldPlan): void => write('hold.json', p)
  plan(first)
  if (o.holds) holds(o.holds)
  const env = { ...process.env, ...FOREIGN, CODEX_HOME: 'x', OPENAI_API_KEY: 'x', ANTHROPIC_API_KEY: 'x', ANTHROPIC_BASE_URL: 'x', claude_code_child_session: 'x', CLAUDE_CONFIG_DIR: 'x', CENTIMANUS_X: 'x', DISABLE_COMPACT: 'x', MAX_THINKING_TOKENS: '9999', mcp_timeout: '1', BASH_ENV: 'x' }
  const provider = () => createClaude({ program: (args) => ({ ok: true, program: { file: process.execPath, args: [FAKE, fake, ...args] } }), folder: path.join(data, 'empty'), data: dir, hold: { file: process.execPath, args: [HOLDER, fake] }, env, ...o })
  const make = () => {
    const talk = talkOn(data, provider(), { cancelMs: o.cancelMs ?? 20_000 })
    closing(t, () => talk.close())
    return talk
  }
  const talk = make(), c = begun(talk), heard = () => read<Heard>('heard.jsonl')
  const sessions = path.join(data, 'claude', 'projects', 'made-up')
  return {
    dir, data, fake, plan, holds, provider, talk, make, ...c, r: reading(talk, c.where), heard,
    held: () => read<HoldNote>('hold.jsonl'),
    /** How each answer's program was started, less those that were asked for their version. */
    starts: () => heard().flatMap((h) => h.started ?? []),
    messages: () => heard().filter((h) => h.method === 'message'),
    /** What the calls of our tool were answered. */
    answers: () => heard().flatMap((h) => { const r = h.response?.response?.mcp_response; return r?.result?.content || r?.error ? [r] : [] }),
    go: (): void => fs.writeFileSync(path.join(fake, 'go'), ''),
    hears: async (method: string): Promise<void> => {
      while (!heard().some((h) => h.method === method)) await new Promise((resolve) => setTimeout(resolve, 5))
    },
    /** The files of its sessions, and one of them line by line. */
    sessions: (): string[] => (fs.existsSync(sessions) ? fs.readdirSync(sessions).map((f) => path.join(sessions, f)) : []),
    lines: (file: string): Kept[] => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Kept),
  }
}
