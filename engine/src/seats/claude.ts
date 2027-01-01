import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { claudeEffort } from './effort.ts'
import { beatReader, claudeTools } from './heartbeat.ts'
import { jsonLines, runProcess, seatEnv, which } from './proc.ts'
import type { ProcResult } from './proc.ts'
import { claudeLimits, isSignedIn, signInRefusal, readUserToken } from './room.ts'
import type { Limits, SignIn, SignInOptions } from './room.ts'
import { CLAUDE_MODEL } from './tiers.ts'
import { readerRefusal } from './types.ts'
import type { Failure, Seat, SeatRequest, SeatResult, Usage } from './types.ts'
import { CLAUDE_TOKEN, VENDORS } from './vendors.ts'

// What a lean seat leaves out. Measured 11-21-26 on a one-word prompt: the default `claude -p`
// carried about 32,800 prompt tokens; with these flags and the six tools below it carried about
// 9,000, and the second call read all of it from cache. Probed 11-24-26: a lean seat sends the
// inbox no hook events, so it is known only through the engine's journal.
const LEAN = ['--setting-sources', 'project', '--strict-mcp-config', '--disable-slash-commands', '--exclude-dynamic-system-prompt-sections']

// The web tools a reader seat is given (a brief's `--web`).
export const WEB_TOOLS = 'WebFetch,WebSearch'
// A read-only seat's whole tool list: it reads and searches files. No Bash, which could write (#103).
export const READ_TOOLS = 'Read,Glob,Grep'
// A web seat's whole tool list: it reads pages and the repo, and nothing else. No Bash, so it can
// neither fetch outside WebFetch nor save a page anywhere; no Edit or Write (#113).
export const READER_TOOLS = `${READ_TOOLS},${WEB_TOOLS}`

// `proc`: how the process is run. runProcess unless a test says otherwise.
// `signIn`: what the sign-in check said of Claude (room.ts, signIn), asked as each call is made. At `signed
// in with user token` the call is given the user's token, and when it says that Claude is not signed in the
// call is not started. When this is absent, the call has only what the engine's own process has.
// `machine`: a test's stand-in for where that token is read.
export type ClaudeOptions = { bin?: string; lean?: boolean; permissionMode?: string; proc?: typeof runProcess; signIn?: () => SignIn | Promise<SignIn>; machine?: SignInOptions }

export function claudeArgs(req: SeatRequest, o: ClaudeOptions, session: string): string[] {
  const model = req.model ?? CLAUDE_MODEL
  const args = ['-p', '--model', model]
  const effort = claudeEffort(model, req.effort)
  if (effort) args.push('--effort', effort)
  args.push('--output-format', 'stream-json', '--verbose')
  if (req.schema) args.push('--json-schema', JSON.stringify(req.schema))
  // A read-only seat gets no tool server of the person's in any context: --tools says nothing of theirs (#103).
  if (o.lean !== false) args.push(...LEAN)
  else if (!req.writable && !req.web) args.push('--strict-mcp-config')
  const refused = readerRefusal(req)
  if (refused) throw new Error(refused)
  args.push('--tools', req.web ? READER_TOOLS : req.writable ? 'Bash,Read,Edit,Write,Glob,Grep' : READ_TOOLS)
  // auto: a classifier allows ordinary commands and blocks risky ones, with nobody to ask.
  args.push('--permission-mode', o.permissionMode ?? 'auto')
  for (const d of req.extraDirs) args.push('--add-dir', d)
  args.push('--session-id', session)
  if (req.noSession) args.push('--no-session-persistence')
  return args
}

// What one finished call came to, from its stream of events. Pure. What is known of the process
// (started, given up on) is settled before anything the vendor said is read, and comes back
// whatever that reading meets.
export function claudeResult(ran: ProcResult, req: Pick<SeatRequest, 'schema' | 'timeoutMs'>, session: string): SeatResult & { denied: unknown[] } {
  try {
    return readClaude(ran, req, session)
  } catch (e) {
    const why = `what claude said could not be read: ${e instanceof Error ? e.message : 'unknown'}`
    return { ok: false, output: null, session, usage: null, costUsd: null, ms: ran.ms, denials: null, started: ran.started, ...(ran.unended ? { unended: true } : {}), denied: [], failure: 'unread', error: ran.unended ? `${why}; the engine could not end it: process ${ran.pid} may still be running` : why }
  }
}

// The windows as the call's last `rate_limit_event` gave them, read as of now: the call has just ended.
function limitsOf(events: Array<Record<string, unknown>>, now: number): Limits | null {
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i]?.type !== 'rate_limit_event') continue
    const l = claudeLimits(events[i], now)
    if (l) return l
  }
  return null
}

// A usage refusal (#101): the call's last `rate_limit_event` says "rejected". Documented, not captured:
// the Agent SDK TypeScript reference (SDKRateLimitEvent, read 12-18-26) gives `rate_limit_info.status`
// as "allowed", "allowed_warning" or "rejected", with `resetsAt`; the captured allowed events give it in
// seconds (scripts/probes/window-costs.mjs). A rejection with `errorCode: "credits_required"` "cannot
// continue until the user buys usage credits", which no wait clears, so it is no wall. `until`: the
// reset it names, ms, or null.
function wallOf(events: Array<Record<string, unknown>>): { until: number | null } | null {
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i]?.type !== 'rate_limit_event') continue
    const info = (events[i] as { rate_limit_info?: { status?: unknown; resetsAt?: unknown; errorCode?: unknown } }).rate_limit_info
    if (info?.status !== 'rejected' || info.errorCode === 'credits_required') return null
    const at = info.resetsAt
    return { until: typeof at === 'number' && Number.isFinite(at) ? (at < 1e12 ? at * 1000 : at) : null }
  }
  return null
}

// The largest input any one reply was given (fresh, read from cache and written to it), and the
// window of the model that did the most, as the result line names it. Null when no reply said.
function contextOf(events: Array<Record<string, unknown>>, result?: Record<string, any>): { peak: number; window: number | null } | null {
  let peak = 0
  for (const e of events) {
    const u = e.type === 'assistant' ? (e.message as { usage?: Record<string, unknown> } | undefined)?.usage : null
    if (!u) continue
    const n = [u.input_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens].reduce((a: number, v) => a + (typeof v === 'number' ? v : 0), 0)
    if (n > peak) peak = n
  }
  if (!peak) return null
  const windows = Object.values((result?.modelUsage ?? {}) as Record<string, { contextWindow?: unknown }>).map((m) => m?.contextWindow).filter((w): w is number => typeof w === 'number' && w > 0)
  return { peak, window: windows.length ? Math.max(...windows) : null }
}

// A follow-up: the answer Claude Code wakes the seat for when a background command it left has ended.
// Captured 12-18-26 (scripts/probes/two-results.mjs, Claude Code 2.1.331): only such a result carries
// `origin: { kind: "task-notification" }`; the one that answers the prompt has no `origin`.
const followUp = (e: Record<string, any>): boolean => e.origin?.kind === 'task-notification'

function readClaude(ran: ProcResult, req: Pick<SeatRequest, 'schema' | 'timeoutMs'>, session: string, now = Date.now()): SeatResult & { denied: unknown[] } {
  const events = jsonLines(ran.stdout)
  // One call may write more than one result (#74). The last carries the whole call's modelUsage and
  // cost (the same capture: each result's modelUsage is the call's so far, its usage that turn's), so
  // usage, cost and denials are the last one's. The answer is the prompt's: the last result that is
  // not a follow-up, with every result's text kept, in order, when there is no schema.
  const results = events.filter((e) => e.type === 'result') as Array<Record<string, any>>
  const result = results.at(-1)
  const main = results.filter((e) => !followUp(e)).at(-1) ?? result
  const denied: unknown[] = Array.isArray(result?.permission_denials) ? result.permission_denials : []
  const base = {
    session,
    limits: limitsOf(events, now),
    context: contextOf(events, result),
    usage: usageOf(result),
    costUsd: typeof result?.total_cost_usd === 'number' ? result.total_cost_usd : null,
    ms: ran.ms,
    denials: denied.length,
    started: ran.started,
    ...(ran.unended ? { unended: true } : {}),
    ...(results.length > 1 ? { results: results.length } : {}),
    denied,
  }
  const fail = (error: string, failure: Failure) => ({ ok: false, output: null, ...base, error, failure })

  if (!ran.started) return fail(`claude could not be started: ${ran.stderr.slice(-300)}`, 'refused-start')
  if (ran.aborted) return fail(ran.unended ? `the engine could not end it: process ${ran.pid} may still be running` : 'ended by the engine', 'ended')
  if (ran.timedOut) return fail(`timed out after ${Math.round(req.timeoutMs / 1000)}s${ran.unended ? `; the engine could not end it: process ${ran.pid} may still be running` : ''}`, 'timeout')
  // What the vendor said failed, and its usage limit refused: the call is a wall, held as Codex's is.
  const wall = wallOf(events)
  const said = (error: string) => ({ ...fail(error, 'exit'), ...(wall ? { wall } : {}) })
  if (!result || !main) return said(`claude exited ${ran.code} with no result: ${(ran.stderr || ran.stdout).slice(-300)}`)
  if (main.is_error) return said(typeof main.result === 'string' && main.result ? main.result : 'claude reported an error')
  if (!req.schema) return { ok: true, output: results.map((e) => (typeof e.result === 'string' ? e.result : '')).filter((t) => t !== '').join('\n\n'), ...base }
  let output = main.structured_output
  if (!output || typeof output !== 'object') {
    try {
      output = JSON.parse(String(main.result))
    } catch {
      return fail('the result has no structured output', 'unread')
    }
  }
  return { ok: true, output, ...base }
}

// modelUsage counts every model the call used, subagents included; the top-level usage does not.
// No result line means the vendor never reported: unknown, not zero. A modelUsage with a model it
// gives no figures for is not counted as zero for that model: the top-level usage is used instead.
function usageOf(result?: Record<string, any>): Usage | null {
  if (!result) return null
  const byModel = result.modelUsage && typeof result.modelUsage === 'object' ? Object.values(result.modelUsage as Record<string, any>) : []
  if (byModel.length && byModel.every((m) => m !== null && typeof m === 'object')) {
    const u: Usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }
    for (const m of byModel) {
      u.input += m.inputTokens ?? 0
      u.output += m.outputTokens ?? 0
      u.cacheRead += m.cacheReadInputTokens ?? 0
      u.cacheWrite += m.cacheCreationInputTokens ?? 0
    }
    return u
  }
  const t = result.usage
  if (!t || typeof t !== 'object') return null
  return { input: t.input_tokens ?? 0, output: t.output_tokens ?? 0, cacheRead: t.cache_read_input_tokens ?? 0, cacheWrite: t.cache_creation_input_tokens ?? 0 }
}

export function claudeSeat(o: ClaudeOptions = {}): Seat {
  return {
    name: 'claude',
    async run(req: SeatRequest): Promise<SeatResult> {
      // The engine picks the session id, so it is known before the process starts.
      // Looked up when a call is made, so a run with no Claude seat does not need the program.
      const bin = o.bin ?? which(VENDORS.claude.program)
      const session = randomUUID()
      const args = claudeArgs(req, o, session)
      fs.mkdirSync(req.outDir, { recursive: true })
      fs.writeFileSync(path.join(req.outDir, 'argv.json'), JSON.stringify([bin, ...args], null, 2))
      // Claude's sign-in for unattended jobs (`claude setup-token`) is the one agent variable a seat keeps.
      const env = seatEnv([CLAUDE_TOKEN])
      const unstarted = (error: string): SeatResult => ({ ok: false, output: null, session: null, usage: null, costUsd: null, ms: 0, denials: null, started: false, failure: 'refused-start', error })
      const state = await o.signIn?.()
      if (state && !isSignedIn(state)) return unstarted(signInRefusal('claude', state, ', so the call was not started'))
      const ofUser = state === 'signed in with user token'
      if (ofUser) {
        // Read as late as can be, into this one child's environment and nowhere else.
        const got = readUserToken(o.machine)
        if ('lost' in got) return { ...unstarted(got.lost), signInLost: true }
        // Not with CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: the shell of 2.1.331 has no token without it either, and
        // with it the permission mode is `default` in place of `auto` (scripts/probes/claude-env-scrub.mjs).
        env[CLAUDE_TOKEN] = got.token
      }
      req.onSession?.(session)
      const ran = await (o.proc ?? runProcess)(bin, args, {
        cwd: req.cwd,
        env,
        // A seat that prints its environment does not leave the token in what the engine keeps.
        ...(ofUser ? { hide: CLAUDE_TOKEN } : {}),
        input: req.prompt,
        timeoutMs: req.timeoutMs,
        outFile: path.join(req.outDir, 'events.jsonl'),
        errFile: path.join(req.outDir, 'stderr.txt'),
        onStart: req.onStart,
        signal: req.signal,
        ...(req.onBeat ? { onStdout: beatReader(claudeTools, req.onBeat) } : {}),
      })
      // What the process came to is settled first, a give-up included, so nothing that goes wrong
      // with what is kept of it can lose that.
      const { denied, ...res } = claudeResult(ran, req, session)
      try {
        if (denied.length) fs.writeFileSync(path.join(req.outDir, 'permission-denials.json'), JSON.stringify(denied, null, 2))
      } catch {
        // The refused commands are still counted in the result; only their file is missing.
      }
      return res
    },
  }
}
