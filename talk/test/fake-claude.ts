// Not Claude Code: a stand-in for `claude -p` with JSON lines both ways, written from what version 2.1.331
// said to a made-up model (`scripts/probes/talk-real-claude.mjs`). It asks no model and opens no
// connection. Its lines have the fields the real ones had, less those nobody here reads. It is given a folder:
//   plan.json     what it does, written by the test (`Plan`)
//   go            made by the test: a message that is held for it (`wait`) goes on
//   heard.jsonl   everything it was told, with how it was started, for the test to read
//
// It keeps its sessions where the real one does: a file for each in `projects` of its config folder, with the
// kinds of line the real one had, in their order, each hanging on the one before it (`parentUuid`). They have
// the fields that somebody here could read, and no others.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { linesIn } from './whole.ts'

type Line = Record<string, unknown>
export type Step =
  /** A piece of text, in a block of its own when `block` is another one than before. */
  | { delta: string; block?: number }
  /** The block that is open, whole. */
  | { whole: string }
  /** Our tool, called over the pipe. */
  | { call: unknown; id?: string; over?: Line }
  /** Our tool, called several times in one answer of the model. */
  | { calls: unknown[] }
  /** The answer was cut by its length, and Claude Code asks the model for the rest by itself. */
  | { cut: true }
  /** The session is shortened before the model is asked: a summary is put in the place of what was in it. */
  | { shorten: true }
  /** Another tool: the model writes that it wants it. `late`: only the finished line says so. */
  | { use: string; late?: true }
  | { line: Line }
  | { asks: Line }
  | { end: string; over?: Line }
  | { until: 'interrupt' }
  /** `until go`: only once the test lets it, since what a program says right before it goes may never be read. */
  | { die: true | 'until go' }
  /** Nine megabytes with no line end. */
  | { flood: true }

export type Plan = {
  /** What `--version` says, and whether it fails, never ends, or ends only once the test lets it (`go`). */
  version?: { says?: string; code?: number; stays?: true | 'until go' }
  /** What happens to our `initialize`. */
  initialize?: 'silent' | 'dies' | 'refuses'
  /** Fields of `init` that are other than ours asks for. */
  init?: Line
  /** What it says before `init`. */
  before?: Line[]
  /** It never says `init`, nor that it has the message. */
  mute?: true
  /** The message is kept and nothing is said of it until the test lets it go. */
  wait?: true
  /** It dies with the message kept and nothing said of it. */
  unheard?: true
  turn?: Step[]
  /** What a stop does: it ends the answer, nothing at all, or the answer goes on to its next steps. */
  interrupt?: 'ends' | 'deaf' | 'goes on'
  /** It knows of no session, whatever its folder has. */
  gone?: true
  /** It does not go when its input closes, or only once the test lets it (`go`). */
  stays?: true | 'until go'
}

function main(dir: string, args: string[]): void {
  const at = (name: string): string => path.join(dir, name)
  const plan = JSON.parse(fs.readFileSync(at('plan.json'), 'utf8')) as Plan
  const note = (v: unknown): void => fs.appendFileSync(at('heard.jsonl'), `${JSON.stringify(v)}\n`)
  const put = (v: Line): void => void process.stdout.write(`${JSON.stringify(v)}\n`)
  const how = { pid: process.pid, args, cwd: process.cwd(), env: Object.fromEntries(Object.entries(process.env).filter(([k]) => /CLAUDE|ANTHROPIC|CODEX|OPENAI|CENTIMANUS|ONETOOL|^(ENABLE|DISABLE|MAX|MCP|BASH)_/i.test(k))), names: Object.keys(process.env) }
  if (args[0] === '--version') {
    note({ version: how })
    process.stdout.write(plan.version?.says ?? '2.1.331 (Claude Code)\n')
    process.exitCode = plan.version?.code ?? 0
    if (plan.version?.stays) setInterval(() => { if (plan.version?.stays === 'until go' && fs.existsSync(at('go'))) process.exit() }, 5)
    return
  }
  // Whether another one is still at work: two on one session lose messages, and the real one lets them.
  const lives = (pid: number): boolean => {
    try {
      return process.kill(pid, 0)
    } catch {
      return false
    }
  }
  const before = linesIn<{ started?: { pid: number } }>(at('heard.jsonl')).flatMap((l) => l.started?.pid ?? [])
  note({ started: { ...how, beside: before.filter(lives) } })

  const flag = (name: string): string | undefined => args[args.indexOf(name) + 1 || args.length]
  const resumed = flag('--resume'), id = resumed ?? flag('--session-id')!
  const kept = path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects', 'made-up', `${id}.jsonl`)
  const keep = (v: Line): void => fs.appendFileSync(kept, `${JSON.stringify({ ...v, sessionId: id })}\n`)
  const now = (): string => new Date().toISOString()
  // The last line that has an id, and whether nothing has come yet to the last one from the person's side.
  let last: string | null = null, waiting = false
  /** A line with a place in the session: after the last one, or after another. It gives its id. */
  const link = (v: Line, on = last): string => {
    const uuid = (v.uuid as string | undefined) ?? crypto.randomUUID()
    keep({ parentUuid: on, isSidechain: false, ...v, uuid, timestamp: now(), version: '2.1.331' })
    if (v.message) waiting = v.type === 'user'
    return last = uuid
  }
  if (resumed && (plan.gone || !fs.existsSync(kept))) {
    put({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: id, errors: [`No conversation found with session ID: ${id}`] })
    process.exitCode = 1
    return void process.stdin.resume()
  }
  if (!resumed && fs.existsSync(kept)) return void process.exit(1)
  fs.mkdirSync(path.dirname(kept), { recursive: true })
  for (const l of resumed ? linesIn<Line>(kept) : []) {
    if (typeof l.uuid !== 'string') continue
    last = l.uuid
    if (l.message) waiting = l.type === 'user'
  }

  let asks = 0, messages = 0, open: { id: string; index: number } | null = null, said = '', block = -1, user = ''
  const answers = new Map<string, (v: Line) => void>()
  let interrupted = (): void => {}
  const stopped = new Promise<void>((resolve) => { interrupted = resolve })

  const ask = (request: Line): Promise<Line> => {
    const request_id = `c${++asks}`
    put({ type: 'control_request', request_id, request })
    return new Promise((resolve) => answers.set(request_id, resolve))
  }
  const rpc = (message: Line): Promise<Line> => ask({ subtype: 'mcp_message', server_name: 'design', message: { jsonrpc: '2.0', ...message } })
  const stream = (event: Line): void => put({ type: 'stream_event', event, session_id: id, parent_tool_use_id: null })
  const message = (content: Line[], over: Line = {}): string => {
    put({ type: 'assistant', message: { id: open?.id ?? 'none', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content }, session_id: id, parent_tool_use_id: null, ...over })
    return link({ type: 'assistant', message: { role: 'assistant', model: 'claude-haiku-5-5', content } })
  }
  /** What stands in the person's place and nobody typed: in a list on the wire, and in the file as it is. */
  const own = (text: string, more: Line = {}): void => {
    put({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, session_id: id, parent_tool_use_id: null, uuid: link({ type: 'user', message: { role: 'user', content: text }, ...more }) })
  }
  const begin = (): { id: string; index: number } => {
    if (open) return open
    open = { id: `msg_${++messages}`, index: -1 }
    block = -1
    stream({ type: 'message_start', message: { id: open.id, model: 'claude-haiku-5-5', content: [] } })
    return open
  }
  const close = (): void => {
    if (open && open.index >= 0) stream({ type: 'content_block_stop', index: open.index })
  }
  const start = (content_block: Line): void => {
    const m = begin()
    close()
    said = ''
    stream({ type: 'content_block_start', index: ++m.index, content_block })
  }
  const over = (): void => {
    close()
    if (open) stream({ type: 'message_stop' })
    open = null
  }
  const result = (reason: string, more: Line = {}): void => {
    put({ type: 'result', subtype: 'success', is_error: false, terminal_reason: reason, session_id: id, user_message_uuid: user, result: 'x', permission_denials: [], ...more })
    if (reason !== 'completed') process.exitCode = 1
    link({ type: 'attachment', attachment: { type: 'prompt_snapshot' } })
    keep({ type: 'last-prompt', leafUuid: last })
    keep({ type: 'cost-state' })
  }
  /** Calls of our tool in one answer: each is a line of its own, and what it was answered hangs on it. */
  const called = async (all: { input: unknown; id?: string | undefined; more?: Line | undefined }[]): Promise<void> => {
    const made = all.map(({ input, id: given, more }, i) => {
      const tool = given ?? `toolu_${asks}_${i}`, use = { type: 'tool_use', id: tool, name: 'mcp__design__propose' }
      start({ ...use, input: {} })
      return { tool, input, more, line: message([{ ...use, input }], { tool_use_meta: [{ id: tool, display_name: 'Propose', server_display_name: 'design', tool_name: 'propose' }] }) }
    })
    for (const { tool, input, more, line } of made) {
      const answer = await rpc({ id: 100 + asks, method: 'tools/call', params: { name: 'propose', arguments: input, _meta: { 'claudecode/toolUseId': tool }, ...more } })
      const content = [{ type: 'tool_result', tool_use_id: tool, content: answer.content, ...(answer.isError ? { is_error: true } : {}) }]
      put({ type: 'user', message: { role: 'user', content }, session_id: id, parent_tool_use_id: null, uuid: link({ type: 'user', message: { role: 'user', content } }, line) })
    }
    over()
  }

  const run = async (steps: Step[]): Promise<void> => {
    for (const s of steps) {
      if ('delta' in s) {
        if (!open || (s.block ?? 0) !== block) {
          start({ type: 'text', text: '' })
          block = s.block ?? 0
        }
        said += s.delta
        stream({ type: 'content_block_delta', index: open!.index, delta: { type: 'text_delta', text: s.delta } })
      } else if ('whole' in s) message([{ type: 'text', text: s.whole }])
      else if ('call' in s) await called([{ input: s.call, id: s.id, more: s.over }])
      else if ('calls' in s) await called(s.calls.map((input) => ({ input })))
      else if ('cut' in s) {
        if (said) message([{ type: 'text', text: said }])
        said = ''
        over()
        own('Output token limit hit. Resume directly, no apology.', { isMeta: true })
      } else if ('shorten' in s) {
        put({ type: 'system', subtype: 'status', status: 'compacting', session_id: id })
        put({ type: 'system', subtype: 'status', status: null, compact_result: 'success', session_id: id })
        put({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 995_009 }, session_id: id })
        link({ type: 'system', subtype: 'compact_boundary' }, null)
        own('This session is being continued from a previous conversation.', { isCompactSummary: true })
      } else if ('use' in s) {
        const use = { type: 'tool_use', id: 'toolu_x', name: s.use, input: {} }
        if (s.late) begin()
        else start(use)
        message([use])
      } else if ('line' in s) put(s.line)
      else if ('asks' in s) void ask(s.asks)
      else if ('end' in s) {
        if (said && !steps.some((x) => 'whole' in x)) message([{ type: 'text', text: said }])
        over()
        result(s.end, s.over)
      } else if ('until' in s) await stopped
      else if ('flood' in s) process.stdout.write('x'.repeat(9 * 1024 * 1024))
      else {
        while (s.die === 'until go' && !fs.existsSync(at('go'))) await new Promise((resolve) => setTimeout(resolve, 5))
        process.exit(3)
      }
    }
  }

  const hear = async (m: Line): Promise<void> => {
    const request = (m.request ?? {}) as Line
    note({ ...m, ...(m.type === 'control_request' ? { method: request.subtype } : m.type === 'user' ? { method: 'message' } : {}) })
    if (m.type === 'control_response') {
      const { request_id, response } = m.response as { request_id: string; response: { mcp_response?: { result?: Line } } }
      return answers.get(request_id)?.(response?.mcp_response?.result ?? {})
    }
    const answer = (response: Line): void => put({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response } })
    if (request.subtype === 'initialize') {
      if (plan.initialize === 'dies') process.exit(3)
      if (plan.initialize === 'silent') return
      if (plan.initialize === 'refuses') return put({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: 'no such thing' } })
      await rpc({ id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {} } })
      void rpc({ method: 'notifications/initialized' })
      note({ tools: (await rpc({ id: 1, method: 'tools/list' })).tools })
      return answer({ commands: [], claude_code_version: '2.1.331' })
    }
    if (request.subtype === 'interrupt') {
      if (plan.interrupt === 'deaf') return
      answer({ still_queued: [] })
      interrupted()
      if (plan.interrupt === 'goes on') return
      if (said) message([{ type: 'text', text: said }], { aborted: true })
      link({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } })
      over()
      return result('aborted_streaming', { subtype: 'error_during_execution', is_error: true, errors: ['x'], result: undefined })
    }
    user = m.uuid as string
    keep({ type: 'queue-operation', operation: 'enqueue', timestamp: now(), content: (m.message as Line).content })
    keep({ type: 'queue-operation', operation: 'dequeue', timestamp: now() })
    // After a stop, or an answer that never came.
    if (waiting) link({ type: 'assistant', message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'No response requested.' }] } })
    link({ type: 'user', uuid: user, promptSource: 'sdk', message: m.message })
    if (!resumed) for (const type of ['environment', 'model', 'session_context', 'date', 'prompt_snapshot']) link({ type: 'attachment', attachment: { type } })
    // What was sent is kept beside the session: that line has a message, and no place among the others.
    keep({ type: 'api-request-shape', timestamp: now() })
    keep({ type: 'api-request-blob', hash: 'x', message: { role: 'user', content: [{ type: 'text', text: '# Environment' }] } })
    keep({ type: 'api-request', timestamp: now() })
    if (plan.unheard) process.exit(3)
    while (plan.wait && !fs.existsSync(at('go'))) await new Promise((resolve) => setTimeout(resolve, 5))
    put({ type: 'command_lifecycle', command_uuid: user, state: 'started', session_id: id })
    for (const line of plan.before ?? []) put(line)
    if (!plan.mute) {
      note({ begun: true })
      put({
        type: 'system', subtype: 'init', cwd: process.cwd(), session_id: id, tools: ['mcp__design__propose'], mcp_servers: [{ name: 'design', status: 'connected', source: 'sdk' }], model: 'claude-haiku-5-5', permissionMode: 'dontAsk',
        slash_commands: [], apiKeySource: 'ANTHROPIC_API_KEY', served_by_anthropic: true, claude_code_version: '2.1.331', skills: [],
        plugins: ['agents-md', 'privacy', 'plugin-authoring'].map((n) => ({ name: `cc-plugin-${n}`, path: 'builtin', source: `cc-plugin-${n}@builtin` })), ...plan.init,
      })
      put({ type: 'system', subtype: 'status', status: 'requesting', session_id: id })
      put({ type: 'user', message: m.message, session_id: id, parent_tool_use_id: null, uuid: user, isReplay: true })
    }
    await run(plan.turn ?? [{ delta: 'Hello.' }, { end: 'completed' }])
  }

  let rest = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (d: string) => {
    const rows = (rest + d).split('\n')
    rest = rows.pop() ?? ''
    for (const row of rows) void hear(JSON.parse(row) as Line)
  })
  process.stdin.on('end', () => {
    note({ closed: true })
    if (!plan.stays) process.exit()
  })
  if (plan.stays) setInterval(() => { if (plan.stays === 'until go' && fs.existsSync(at('go'))) process.exit() }, 5)
}

if (import.meta.main) {
  // Its test is given up after a minute. One that was told to stay does not outlive that by much.
  setTimeout(() => process.exit(9), 90_000).unref()
  main(process.argv[2]!, process.argv.slice(3))
}
