// The Codex adapter in a conversation of its own, with a stand-in for each of the two programs it starts:
// Codex (`fake-app-server.ts`) and the engine's hold (`fake-hold.mjs`).

import fs from 'node:fs'
import path from 'node:path'
import type { TestContext } from 'node:test'
import { ARGS, createCodex } from '../src/codex.ts'
import type { CodexOptions } from '../src/codex.ts'
import type { Line } from '../src/lines.ts'
import type { Plan } from './fake-app-server.ts'
import { begun, closing, eventsIn, folder, put, reading, talkOn } from './helpers.ts'

const FAKE = path.join(import.meta.dirname, 'fake-app-server.ts')
const HOLDER = path.join(import.meta.dirname, 'fake-hold.mjs')

/** What the stand-in for the engine's hold does. `says`: the very text in place of its yes. `stays`: it does not go when its input closes. */
export type HoldPlan = { says?: string; silent?: true; die?: true; stays?: true }
export type HoldNote = { asked?: { pid: number; args: string[]; cwd: string; data?: string; names: string[]; before: string[] }; letGo?: { codexGone: boolean }; told?: string }

export type Heard = { id?: number | string; method?: string; params?: Record<string, unknown>; result?: { success?: boolean; contentItems?: { text: string }[] }; error?: unknown; started?: { args: string[]; cwd: string; names: string[]; server?: string; home?: string; pid: number }; closed?: true }

export function bench(t: TestContext, first: Plan = {}, o: Partial<CodexOptions> & { cancelMs?: number; holds?: HoldPlan } = {}) {
  const dir = folder(t)
  const fake = path.join(dir, 'fake')
  const data = path.join(dir, 'talk')
  fs.mkdirSync(fake)
  const plan = (p: Plan): void => fs.writeFileSync(path.join(fake, 'plan.json'), JSON.stringify(p))
  plan(first)
  const holds = (p: HoldPlan): void => fs.writeFileSync(path.join(fake, 'hold.json'), JSON.stringify(p))
  if (o.holds) holds(o.holds)
  const env = { ...process.env, CODEX_HOME: path.join(dir, 'home'), CODEX_THREAD: 'x', OPENAI_API_KEY: 'x', ANTHROPIC_API_KEY: 'x', CLAUDE_CODE: 'x', CENTIMANUS_X: 'x' }
  const provider = () => createCodex({ program: () => ({ ok: true, program: { file: process.execPath, args: [FAKE, fake, ...ARGS] } }), folder: path.join(data, 'empty'), data: dir, hold: { file: process.execPath, args: [HOLDER, fake] }, env, ...o })
  const make = () => {
    const talk = talkOn(data, provider(), { cancelMs: o.cancelMs ?? 20_000 })
    closing(t, () => talk.close())
    return talk
  }
  const talk = make()
  const c = begun(talk)
  const heard = (): Heard[] => fs.readFileSync(path.join(fake, 'heard.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Heard)
  const of = (method: string): Record<string, unknown>[] => heard().flatMap((h) => (h.method === method ? [h.params ?? {}] : []))
  const held = (): HoldNote[] => (fs.existsSync(path.join(fake, 'hold.jsonl')) ? fs.readFileSync(path.join(fake, 'hold.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as HoldNote) : [])
  // Lets an answer go that the stand-in holds, and waits until it was asked for something.
  const go = (): void => fs.writeFileSync(path.join(fake, 'go'), '')
  const hears = async (method: string): Promise<void> => {
    while (!fs.existsSync(path.join(fake, 'heard.jsonl')) || !fs.readFileSync(path.join(fake, 'heard.jsonl'), 'utf8').includes(`"method":"${method}"`)) await new Promise((resolve) => setImmediate(resolve))
  }
  return { dir, data, fake, plan, holds, held, go, hears, provider, talk, make, ...c, r: reading(talk, c.where), heard, of }
}
export type End = Extract<Line, { kind: 'ended' }>
export const problemOf = (e: End): string => (e.how === 'failed' || e.how === 'broken off' ? `${e.how}: ${e.problem}` : e.how)
export const ops = (id: string): unknown => ({ v: 1, operations: put(id).ops })
export const words = (lines: Line[]): string => eventsIn(lines).map((e) => (e.type === 'say' ? e.text : '')).join('')
export const notes = (lines: Line[]): string[] => lines.flatMap((l) => (l.kind === 'note' ? [l.what] : []))
