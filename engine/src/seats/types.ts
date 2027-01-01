// A seat is one vendor's command-line agent, run headless for a single call.

import type { Beat } from './heartbeat.ts'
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
  // The seat may read the web, and is then a reader: a Claude seat is given the web tools and Read,
  // Glob and Grep, and no Bash, Edit or Write; a Codex seat live web search in a read-only sandbox.
  // Otherwise Codex's web search is disabled, whatever ~/.codex/config.toml says. A brief's `--web`
  // only, and never with `writable` (readerRefusal).
  web?: boolean
  // The vendor's program is told to keep no file of its own of this call (`--no-session-persistence`, `codex exec
  // --ephemeral`, by their help): nothing of it is then there for a later seat of the same person to find. That none
  // is left is the program's word.
  noSession?: boolean
  extraDirs: string[] // folders outside cwd the agent may write to
  outDir: string // where the raw output of this call is kept, written as it arrives
  timeoutMs: number
  // Aborted when the engine ends the run: the seat ends its process, by the tree.
  signal?: AbortSignal
  // Called once the process exists, with its id.
  onStart?: (pid: number) => void
  // Called when the vendor's session id is known.
  onSession?: (session: string) => void
  // Called as the seat's tools are seen in the vendor's stream, with the count so far and the last
  // one's name (heartbeat.ts). Never a tool's input or output.
  onBeat?: (b: Beat) => void
}

// What kind of failure a call was, from what its process did and never from its words: it could not
// be started, the engine ended it, it ran past its time, it exited or the vendor said it failed, or
// what it left could not be read. The feedback signal seat:failed takes its code from here.
export type Failure = 'refused-start' | 'ended' | 'timeout' | 'exit' | 'unread'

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
  failure?: Failure // set when ok is false and the seat knows the kind
  // Claude only: the sign-in this run was launched with is gone (#108), so the process was not started and
  // no later call on it could be. The run ends here, to be gone on from, and says `error`.
  signInLost?: true
  // Claude only: the vendor's usage limit refused the call, so nothing ran (#101). `until`: the reset
  // the refusal named, ms, or null. Codex's refusal is known by its words (seats/room.ts isUsageWall).
  wall?: { until: number | null }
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

// A seat that reads the web never writes (#113): a page can carry text aimed at the agent, so the
// seat that reads untrusted pages holds no pen and no shell. Both adapters refuse such a request
// before a process is started; the brief workflow splits a web brief into a reader and a writer.
export function readerRefusal(req: Pick<SeatRequest, 'web' | 'writable'>): string | null {
  return req.web === true && req.writable ? 'a seat that may read the web may not also write (#113): a web brief runs a reader, then a writer without the web' : null
}
