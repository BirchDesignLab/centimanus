// A seat that starts nothing. A test tells it what each call comes to: an answer after a time, a
// failure, refused commands, a file written, or no return at all.

import fs from 'node:fs'
import path from 'node:path'
import type { Seat, SeatRequest, SeatResult, Usage } from './types.ts'

export type FakeReply = {
  output?: unknown
  afterMs?: number
  fail?: string // the call fails with this error
  unstarted?: boolean // the process could not be started
  denials?: number
  write?: { file: string; text: string } // a file the "agent" writes before it answers
  never?: boolean // the call is started and never comes back
  usage?: Usage | null // null: the vendor never reported
  session?: string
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
      if (r.unstarted) return { ok: false, output: null, ...base, usage: null, ms: 0, started: false, error: r.fail ?? 'could not be started' }
      req.onStart?.(nextPid++)
      if (r.session) req.onSession?.(r.session)
      // What a real seat leaves as it goes: its output file exists from the start.
      fs.mkdirSync(req.outDir, { recursive: true })
      fs.writeFileSync(path.join(req.outDir, 'events.jsonl'), '')
      if (r.never) return new Promise<SeatResult>(() => {})
      if (r.afterMs) await new Promise((done) => setTimeout(done, r.afterMs))
      if (r.write) {
        fs.mkdirSync(path.dirname(r.write.file), { recursive: true })
        fs.writeFileSync(r.write.file, r.write.text)
      }
      const usage = r.usage === undefined ? { input: 10, cacheWrite: 0, cacheRead: 0, output: 5 } : r.usage
      const ms = Date.now() - t0
      if (r.fail) return { ok: false, output: null, ...base, usage, ms, started: true, error: r.fail }
      fs.appendFileSync(path.join(req.outDir, 'events.jsonl'), `${JSON.stringify({ type: 'result', output: r.output ?? null })}\n`)
      return { ok: true, output: r.output ?? null, ...base, usage, ms, started: true }
    },
  }
}
