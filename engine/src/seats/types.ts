// A seat is one vendor's command-line agent, run headless for a single call.

import type { Limits } from './room.ts'

export type Usage = {
  input: number // uncached input tokens
  cacheWrite: number
  cacheRead: number // given apart: never added into a total
  output: number
}

export type SeatRequest = {
  label: string
  prompt: string
  schema?: unknown // JSON schema for the answer; absent means free text
  cwd: string
  model?: string
  effort?: string
  writable: boolean
  // The seat may read the web: a Claude seat is given WebFetch and WebSearch, a Codex seat live web
  // search (otherwise disabled, whatever ~/.codex/config.toml says). A brief's `--web` only.
  web?: boolean
  extraDirs: string[] // folders outside cwd the agent may write to
  outDir: string // where the raw output of this call is kept, written as it arrives
  timeoutMs: number
  // Aborted when the engine ends the run: the seat ends its process, by the tree.
  signal?: AbortSignal
  // Called once the process exists, with its id.
  onStart?: (pid: number) => void
  // Called when the vendor's session id is known.
  onSession?: (session: string) => void
}

export type SeatResult = {
  ok: boolean
  output: unknown // the structured answer, or the text when there was no schema
  session: string | null
  usage: Usage | null // null when the vendor never reported it: unknown, not zero
  costUsd: number | null // list-price equivalent, when the CLI reports one
  ms: number
  denials: number | null // commands the vendor refused the seat; null when it does not say (Codex), or nothing could be read
  started: boolean // false when the process could not be started at all
  // The engine tried to end it and gave up: it, or a command it started, may still be running.
  unended?: boolean
  error?: string
  // The vendor's usage windows as this call's own output gave them last, when it gives them.
  limits?: Limits | null
  // How full the call's context got: the largest input of any one reply, and the model's window
  // when the vendor names it.
  context?: { peak: number; window: number | null } | null
  // How many answers the vendor wrote for this one call, when more than one: a Claude seat that left
  // a background command is woken when it ends and answers again (#74).
  results?: number
}

export interface Seat {
  name: string
  run(req: SeatRequest): Promise<SeatResult>
}

export const noUsage = (): Usage => ({ input: 0, cacheWrite: 0, cacheRead: 0, output: 0 })
