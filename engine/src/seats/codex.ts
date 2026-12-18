import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { codexEffort } from './effort.ts'
import { beatReader, codexTools } from './heartbeat.ts'
import { jsonLines, runProcess, seatEnv, which } from './proc.ts'
import type { ProcResult } from './proc.ts'
import { readerRefusal } from './types.ts'
import type { Seat, SeatRequest, SeatResult, Usage } from './types.ts'

// What a lean seat leaves out, as Claude's LEAN does. `--ignore-user-config` skips
// $CODEX_HOME/config.toml: its plugins, MCP servers, marketplaces, `notify` program, model and
// web search. The sign-in still comes from CODEX_HOME, and `-C`, `--add-dir` and the `-c` settings
// in codexArgs are the command line's, so all of them stay (`codex exec --help`, 0.177.4). The features
// are those `codex features list` showed on, 12-18-26 on 0.177.4, that put tools or instructions in
// front of the model: plugins, connected apps, subagents, computer use and the browser. Measured
// 12-18-26 (scripts/probes/codex-lean.mjs, 0.177.4, gpt-6.3-astra low, in mardiGras): a short prompt's
// first turn took 9,979 input tokens lean and 12,890 without, about 23 percent less. Both seats quoted
// the repo's AGENTS.md without reading a file, so a lean seat keeps the project's instructions.
// It keeps the config's Windows sandbox too (windowsSandboxOf).
const LEAN = ['--ignore-user-config', ...['plugins', 'apps', 'multi_agent', 'computer_use', 'browser_use'].flatMap((f) => ['--disable', f])]

// The one setting a lean seat takes from config.toml: `[windows] sandbox`. Without it Codex on Windows
// has no sandbox it can run a command in, and rejects every one, `git status` included ("blocked by
// policy"; scripts/probes/codex-refusal.mjs, 12-18-26, 0.177.4). The value is the developer's own
// (`elevated` here), carried over as it is; none, and none is sent. Pure.
export function windowsSandboxOf(toml: string): string | null {
  let section = false
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith('[')) {
      section = line === '[windows]'
      continue
    }
    const m = section ? /^sandbox\s*=\s*["']([A-Za-z_-]+)["']\s*(#.*)?$/.exec(line) : null
    if (m) return m[1] as string
  }
  return null
}

// `[windows] sandbox` from $CODEX_HOME/config.toml, or null when there is none or it cannot be read.
export function readWindowsSandbox(home = process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex')): string | null {
  try {
    return windowsSandboxOf(fs.readFileSync(path.join(home, 'config.toml'), 'utf8'))
  } catch {
    return null
  }
}

// `lean`: on unless false, from the launch option that sets Claude's (`--default-context` turns both off).
// `windowsSandbox`: what a lean seat sends as `windows.sandbox`; read from config.toml when not given.
// `proc`: how the process is run. runProcess unless a test says otherwise.
export type CodexOptions = { bin?: string; lean?: boolean; windowsSandbox?: string | null; proc?: typeof runProcess }

export function codexArgs(req: SeatRequest, last: string, schemaFile: string | null, o: Pick<CodexOptions, 'lean' | 'windowsSandbox'> = {}): string[] {
  const refused = readerRefusal(req)
  if (refused) throw new Error(refused)
  const args = ['exec']
  if (req.model) args.push('-m', req.model)
  const effort = codexEffort(req.effort)
  if (effort) args.push('-c', `model_reasoning_effort="${effort}"`)
  // Without this the seat takes its approval setting from ~/.codex/config.toml. With
  // "on-request", codex exec has nobody to ask and rejects every approval request without a
  // word, so the call fails in a way nobody sees. The sandbox below is what limits the seat.
  args.push('-c', 'approval_policy="never"')
  // Codex's own web search, pinned both ways: ~/.codex/config.toml may turn it on for every call
  // (`web_search = "live"`), so a call that may not read the web says so. Live only for a brief's `--web`.
  // Sent lean or not: a lean seat reads no config, so Codex's own default would decide without it.
  args.push('-c', `web_search="${req.web ? 'live' : 'disabled'}"`)
  if (o.lean !== false) {
    args.push(...LEAN)
    if (o.windowsSandbox) args.push('-c', `windows.sandbox="${o.windowsSandbox}"`)
  }
  args.push('--sandbox', req.writable ? 'workspace-write' : 'read-only', '-C', req.cwd, '--color', 'never', '--skip-git-repo-check')
  for (const d of req.extraDirs) args.push('--add-dir', d)
  args.push('--json')
  if (schemaFile) args.push('--output-schema', schemaFile)
  args.push('-o', last)
  args.push('-') // the prompt comes on stdin
  return args
}

const threadOf = (e: Record<string, any>): string | null => (e.type === 'thread.started' && typeof e.thread_id === 'string' ? e.thread_id : null)

// What one finished call came to, from its stream of events and its last message. `lastText` is
// null when the file was never written; `unread`, when there was one and it could not be read.
// Pure. What is known of the process is settled before anything the vendor said is read, and
// comes back whatever that reading meets.
export function codexResult(ran: ProcResult, lastText: string | null, req: Pick<SeatRequest, 'schema' | 'timeoutMs'>, unread = ''): SeatResult {
  try {
    return readCodex(ran, lastText, req, unread)
  } catch (e) {
    const why = `what codex said could not be read: ${e instanceof Error ? e.message : 'unknown'}`
    return { ok: false, output: null, session: null, usage: null, costUsd: null, ms: ran.ms, denials: null, started: ran.started, ...(ran.unended ? { unended: true } : {}), error: ran.unended ? `${why}; the engine could not end it: process ${ran.pid} may still be running` : why }
  }
}

function readCodex(ran: ProcResult, lastText: string | null, req: Pick<SeatRequest, 'schema' | 'timeoutMs'>, unread: string): SeatResult {
  let usage: Usage | null = null
  let session: string | null = null
  let failure = ''
  for (const e of jsonLines(ran.stdout) as Array<Record<string, any>>) {
    session = threadOf(e) ?? session
    if (e.type === 'turn.completed' && e.usage) {
      // Codex's input figure is gross: the cached part is inside it. Here `input` is net of it.
      usage ??= { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }
      const cached = e.usage.cached_input_tokens ?? 0
      usage.input += Math.max(0, (e.usage.input_tokens ?? 0) - cached)
      usage.cacheRead += cached
      usage.cacheWrite += e.usage.cache_write_input_tokens ?? 0
      usage.output += e.usage.output_tokens ?? 0
    }
    if (e.type === 'turn.failed' || e.type === 'error') failure = JSON.stringify(e.error ?? e.message ?? e).slice(0, 300)
  }
  // Codex reports tokens, not dollars, and no count of refused commands.
  const base = { session, usage, costUsd: null, ms: ran.ms, denials: null, started: ran.started, ...(ran.unended ? { unended: true } : {}) }
  const fail = (error: string): SeatResult => ({ ok: false, output: null, ...base, error })

  if (!ran.started) return fail(`codex could not be started: ${ran.stderr.slice(-300)}`)
  if (ran.aborted) return fail(ran.unended ? `the engine could not end it: process ${ran.pid} may still be running` : 'ended by the engine')
  if (ran.timedOut) return fail(`timed out after ${Math.round(req.timeoutMs / 1000)}s${ran.unended ? `; the engine could not end it: process ${ran.pid} may still be running` : ''}`)
  if (failure) return fail(`codex failed: ${failure}`)
  if (ran.code !== 0) return fail(`codex exited ${ran.code}: ${(ran.stderr || ran.stdout).slice(-300)}`)
  if (unread) return fail(`the last message could not be read: ${unread}`)
  if (lastText === null) return fail('codex wrote no last message')
  if (!req.schema) return { ok: true, output: lastText, ...base }
  try {
    return { ok: true, output: dropNulls(JSON.parse(lastText), req.schema), ...base }
  } catch {
    return fail('the last message is not valid JSON')
  }
}

export function codexSeat(o: CodexOptions = {}): Seat {
  return {
    name: 'codex',
    async run(req: SeatRequest): Promise<SeatResult> {
      const bin = o.bin ?? which('codex')
      fs.mkdirSync(req.outDir, { recursive: true })
      const last = path.join(req.outDir, 'last.json')
      fs.rmSync(last, { force: true })
      let schemaFile: string | null = null
      if (req.schema) {
        schemaFile = path.join(req.outDir, 'schema.json')
        fs.writeFileSync(schemaFile, JSON.stringify(strictify(req.schema), null, 2))
      }
      const args = codexArgs(req, last, schemaFile, { lean: o.lean, windowsSandbox: o.windowsSandbox !== undefined ? o.windowsSandbox : readWindowsSandbox() })
      fs.writeFileSync(path.join(req.outDir, 'argv.json'), JSON.stringify([bin, ...args], null, 2))

      // The session id arrives on the first line of the stream; say so as soon as it does.
      let head = ''
      let told = false
      const beats = req.onBeat ? beatReader(codexTools, req.onBeat) : null
      const ran = await (o.proc ?? runProcess)(bin, args, {
        cwd: req.cwd,
        env: seatEnv(['CODEX_HOME']),
        input: req.prompt,
        timeoutMs: req.timeoutMs,
        outFile: path.join(req.outDir, 'events.jsonl'),
        errFile: path.join(req.outDir, 'stderr.txt'),
        onStart: req.onStart,
        signal: req.signal,
        onStdout: (chunk) => {
          beats?.(chunk)
          if (told) return
          head += chunk
          for (const e of jsonLines(head.slice(0, head.lastIndexOf('\n') + 1)) as Array<Record<string, any>>) {
            const id = threadOf(e)
            if (id) {
              told = true
              req.onSession?.(id)
              return
            }
          }
        },
      })
      // What the process came to is settled first, a give-up included, so nothing that goes wrong
      // with what it left can lose that.
      let lastText: string | null = null
      let unread = ''
      try {
        lastText = fs.existsSync(last) ? fs.readFileSync(last, 'utf8') : null
      } catch (e) {
        unread = e instanceof Error ? e.message : String(e)
      }
      return codexResult(ran, lastText, req, unread)
    },
  }
}

// Codex's structured output wants every property required and no extra properties. A schema written
// for Claude may leave properties optional, so those become "value or null" here and the nulls are
// removed again from the answer.
export function strictify(s: any): any {
  if (!s || typeof s !== 'object') return s
  if (Array.isArray(s)) return s.map(strictify)
  const out: any = { ...s }
  if (out.type === 'object' && out.properties) {
    const required = new Set<string>(out.required ?? [])
    const props: Record<string, any> = {}
    for (const [k, v] of Object.entries(out.properties)) props[k] = required.has(k) ? strictify(v) : nullable(strictify(v))
    out.properties = props
    out.required = Object.keys(props)
    out.additionalProperties = false
  }
  if (out.items) out.items = strictify(out.items)
  return out
}

function nullable(p: any): any {
  if (!p || typeof p.type !== 'string') return p
  return { ...p, type: [p.type, 'null'], ...(p.enum ? { enum: [...p.enum, null] } : {}) }
}

export function dropNulls(v: any, s: any): any {
  if (!s || typeof s !== 'object' || v === null || typeof v !== 'object') return v
  if (Array.isArray(v)) return v.map((x) => dropNulls(x, s.items))
  const required = new Set<string>(s.required ?? [])
  const out: Record<string, any> = {}
  for (const [k, x] of Object.entries(v)) {
    if (x === null && !required.has(k)) continue
    out[k] = dropNulls(x, s.properties?.[k])
  }
  return out
}
