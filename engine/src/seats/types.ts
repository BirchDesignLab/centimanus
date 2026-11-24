// A seat is one vendor's command-line agent, run headless for a single call.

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
  denials: number // commands the vendor refused the seat
  started: boolean // false when the process could not be started at all
  // The engine tried to end it and gave up: it, or a command it started, may still be running.
  unended?: boolean
  error?: string
}

export interface Seat {
  name: string
  run(req: SeatRequest): Promise<SeatResult>
}

export const noUsage = (): Usage => ({ input: 0, cacheWrite: 0, cacheRead: 0, output: 0 })
