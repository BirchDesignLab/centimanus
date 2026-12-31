// A seat that starts nothing. A test tells it what each call comes to: an answer after a time, a
// failure, refused commands, a file written, or no return at all.

import fs from 'node:fs'
import path from 'node:path'
import type { Beat } from './heartbeat.ts'
import type { Limits } from './room.ts'
import type { Failure, Seat, SeatRequest, SeatResult, Usage } from './types.ts'

export type FakeReply = {
  output?: unknown
  afterMs?: number
  fail?: string // the call fails with this error
  wall?: { until: number | null } // with fail: Claude's usage limit refused it
  failure?: Failure // with fail: the kind of failure, as a real seat would give it
  unstarted?: boolean // the process could not be started
  signInLost?: true // with unstarted: the run's sign-in is gone
  denials?: number
  write?: { file: string; text: string } // a file the "agent" writes before it answers
  never?: boolean // the call is started and never comes back, unless the engine ends it
  unendable?: boolean // with never: the engine's ending does not take. Alone: the call comes back given up on, as a timeout whose process would not go
  usage?: Usage | null // null: the vendor never reported
  session?: string
  limits?: Limits // the windows the call's own output named
  context?: { peak: number; window: number | null }
  results?: number // the vendor wrote this many answers for the call
  beats?: Beat[] // heartbeats the call gives as it starts, before it waits afterMs
}

export type FakeSeat = Seat & { calls: SeatRequest[] }

let nextPid = 100000

export function fakeSeat(name: string, reply: (req: SeatRequest, nth: number) => FakeReply): FakeSeat {
  const calls: SeatRequest[] = []
  return {
    name,
    calls,
    async run(req: SeatRequest): Promise<SeatResult> {
      calls.push(req)
      const r = reply(req, calls.length)
      const t0 = Date.now()
      const base = { session: r.session ?? null, costUsd: null, denials: r.denials ?? 0 }
      if (r.unstarted) return { ok: false, output: null, ...base, usage: null, ms: 0, started: false, failure: 'refused-start', error: r.fail ?? 'could not be started', ...(r.signInLost ? { signInLost: true } : {}) }
      req.onStart?.(nextPid++)
      if (r.session) req.onSession?.(r.session)
      // What a real seat leaves as it goes: its output file exists from the start.
      fs.mkdirSync(req.outDir, { recursive: true })
      fs.writeFileSync(path.join(req.outDir, 'events.jsonl'), '')
      if (r.never) {
        // Only the engine ending the run brings it back, as a real seat's process would be ended.
        return new Promise<SeatResult>((done) => {
          const end = () => done({ ok: false, output: null, ...base, usage: null, ms: Date.now() - t0, started: true, failure: 'ended', ...(r.unendable ? { unended: true, error: 'the engine could not end it: process 1 may still be running' } : { error: 'ended by the engine' }) })
          if (req.signal?.aborted) end()
          else req.signal?.addEventListener('abort', end, { once: true })
        })
      }
      for (const b of r.beats ?? []) req.onBeat?.(b)
      if (r.afterMs) await new Promise((done) => setTimeout(done, r.afterMs))
      if (r.unendable) return { ok: false, output: null, ...base, usage: null, ms: Date.now() - t0, started: true, unended: true, error: 'timed out; the engine could not end it: process 1 may still be running' }
      if (r.write) {
        fs.mkdirSync(path.dirname(r.write.file), { recursive: true })
        fs.writeFileSync(r.write.file, r.write.text)
      }
      const usage = r.usage === undefined ? { input: 10, cacheWrite: 0, cacheRead: 0, output: 5 } : r.usage
      const ms = Date.now() - t0
      if (r.fail) return { ok: false, output: null, ...base, usage, ms, started: true, error: r.fail, ...(r.failure ? { failure: r.failure } : {}), ...(r.wall ? { wall: r.wall } : {}) }
      fs.appendFileSync(path.join(req.outDir, 'events.jsonl'), `${JSON.stringify({ type: 'result', output: r.output ?? null })}\n`)
      return { ok: true, output: r.output ?? null, ...base, usage, ms, started: true, ...(r.limits ? { limits: r.limits } : {}), ...(r.context ? { context: r.context } : {}), ...(r.results ? { results: r.results } : {}) }
    },
  }
}
