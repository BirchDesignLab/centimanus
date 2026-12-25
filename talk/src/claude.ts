// Claude, spoken to through the installed Claude Code (`claude -p`, with JSON lines both ways). Written from
// what one version of it did against a made-up model, and held to a list of versions that were seen so.
//
// NOBODY CAN TURN IT ON. It is not in the list of who answers (`settings.ts`): the engine cannot hold a call
// to Claude yet, and no message goes out without that.
//
// ONE ANSWER, ONE PROCESS. Each attempt starts the program, goes on with the conversation's session or
// starts one, asks once and closes the program. Two are never at work on one session: Claude Code itself
// would let them, and lose messages.
//
// NO POWER. Every tool of its own is off, no settings, hooks, skills, instructions, tool servers or memory of
// the person's are read, nothing can be approved, and its folder is an empty one. What it can do is call one
// tool of ours, over the same pipe. What it has it says only as an answer begins, so a limit that did not
// hold may be seen when the message is out already, and the words never say otherwise. If it has anything
// else, or its model as much as asks for anything else, the program is ended.
//
// OUR SESSIONS ARE OURS. They are in a config folder of their own, under an id we make, and a message has an
// id that is made from its name. Before a session is gone on with its file is read, and only read, to see
// that it is as we left it.
//
// What was seen of the real one, and what was not, is in `talk/README.md`. `scripts/probes/talk-real-claude.mjs`
// looks again, against a made-up model.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { INSTRUCTIONS, TOOL, TOOLS } from './design.ts'
import { askHold, unasked } from './hold.ts'
import type { Hold } from './hold.ts'
import type { Problem } from './lines.ts'
import { runner, VERSION_ARGS } from './look.ts'
import type { Ask, Provider, Run, Tell } from './provider.ts'
import { endAll, LEAVE_MS, lessAgents, open, within } from './rpc.ts'
import type { Pipe, Program } from './rpc.ts'
import { list, record, speak } from './voice.ts'
import type { Fields } from './voice.ts'
import { CLAUDE_WORDS, saying, scrub } from './words.ts'

/** The versions of Claude Code that were run with these limits. What is leaned on here is partly in no document, so any other is refused. */
export const VERSIONS: readonly string[] = ['2.1.331']
export const CLAUDE_MODEL = 'claude-haiku-5-5'
export const CLAUDE_EFFORT = 'low'

/** Who gets the text and where it stays. What Claude Code adds was seen of the real one (`talk/README.md`). */
const GOES = 'Exactly this goes to Claude, at Anthropic, on your own sign-in, when you press Send. With it go our fixed instructions and the description of our one tool. Claude Code adds a line that says it is a Claude agent, and a few about where it runs: the path of an empty folder on this machine and whether it is in a git repository, the system and its version, the shell, the name of the model and the date. Around it goes a number that stands for this installation of it. It keeps the session in a folder of its own on this machine, and the inbox keeps this text. How long Anthropic keeps it follows your own settings there.'

const TIMES = {
  /** For the version, and for the answer to what is asked before the message. */
  ask: 20_000,
  /** For the engine's word that there is room. */
  hold: 45_000,
  /** For any sign of life while an answer is being written. */
  quiet: 5 * 60_000,
  /** Pieces of text that come this close together are one event. */
  gather: 100,
}

const SERVER = 'design'
const { name: PROPOSE, description, inputSchema } = TOOLS[0]!.tools[0]!
/** What our tool is called there. */
const OURS = `mcp__${SERVER}__${PROPOSE}`

/** How the program is started, less the session. */
export const CLAUDE_ARGS = [
  '-p', '--model', CLAUDE_MODEL, '--effort', CLAUDE_EFFORT,
  '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--replay-user-messages',
  '--system-prompt', INSTRUCTIONS,
  '--tools', '', '--restricted', '--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: { [SERVER]: { type: 'sdk', name: SERVER, alwaysLoad: true } } }),
  '--allowedTools', OURS, '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--disable-slash-commands', '--no-chrome', '--prompt-suggestions', 'false',
  '--max-turns', '12', '--settings', JSON.stringify({ disableAllHooks: true }),
]

/**
 * Ours, less every variable of an agent or its vendor, and then what turns off all that no flag does. `home` is
 * its config folder. Claude Code reads names without its own in them too, and an inbox that a session of it
 * started has some: those go as well.
 */
export function claudeEnv(from: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(Object.entries(lessAgents(from)).filter(([k]) => !/^(DISABLE|ENABLE|MAX|MCP|BASH)_/i.test(k))), CLAUDE_CONFIG_DIR: home, DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1', ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_ARTIFACT: '1',
    CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_ATTACHMENTS: '1', CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
    CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING: '1', CLAUDE_CODE_DISABLE_ULTRATHINK: '1', CLAUDE_CODE_ATTRIBUTION_HEADER: '0', CLAUDE_CODE_GATEWAY_HINT_HEADERS: '0', CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0',
    CLAUDE_CODE_MCP_ALLOWLIST_ENV: '1', CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: '1', CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK: '1', CLAUDE_CODE_MAX_RETRIES: '1', ENABLE_TOOL_SEARCH: 'false',
  }
}

/** The id of the message of that name: always the same one, in the form Claude Code takes (a UUID of version 5). */
export function uuidOf(name: string): string {
  const b = crypto.createHash('sha1').update('centimanus talk\0').update(name).digest().subarray(0, 16)
  b[6] = (b[6]! & 0x0f) | 0x50
  b[8] = (b[8]! & 0x3f) | 0x80
  return b.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
}
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

// What stands in a session in the person's place and nobody typed: what our tool answered, and the mark of a stop.
const noMessage = (content: unknown): boolean =>
  Array.isArray(content) && content.length > 0 && content.map(record).every((c) => c.type === 'tool_result' || (c.type === 'text' && typeof c.text === 'string' && c.text.startsWith('[Request interrupted by user')))

/**
 * A session as its file in our own config folder has it: the time of its first entry, in milliseconds, and the
 * ids of the messages in it, oldest first. `odd` is anything that is not as the tested versions write it. A
 * line of a kind that holds no message is passed over. It only reads.
 */
function sessionIn(home: string, id: string): { at: number; messages: unknown[] } | 'gone' | 'odd' {
  if (!UUID.test(id)) return 'odd'
  try {
    const all = path.join(home, 'projects')
    if (!fs.existsSync(all)) return 'gone'
    const [file, another] = fs.readdirSync(all).map((folder) => path.join(all, folder, `${id}.jsonl`)).filter((f) => fs.existsSync(f))
    if (!file) return 'gone'
    if (another) return 'odd'
    const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l) as Fields)
    if (lines.some((l) => l.sessionId !== id || (l.isSidechain ?? false) !== false)) return 'odd'
    const at = Date.parse(String(lines[0]!.timestamp))
    if (!Number.isFinite(at)) return 'odd'
    return { at, messages: lines.filter((l) => l.type === 'user' && !noMessage(record(l.message).content)).map((l) => l.uuid) }
  } catch {
    return 'odd'
  }
}
/** The time we keep of a new session is that of our message to it. Its first entry is written as the message is read. */
const WRITTEN_IN = 60_000

/** What it began with that is other than it was given, or null. */
function unlike(m: Fields, id: string): string | null {
  const one = (v: unknown, is: (v: unknown) => boolean): boolean => Array.isArray(v) && v.length === 1 && is(v[0])
  if (!one(m.tools, (t) => t === OURS)) return 'it has other tools than ours'
  if (!one(m.mcp_servers, (s) => record(s).name === SERVER && record(s).status === 'connected')) return 'it has another tool server, or does not have ours'
  if (!Array.isArray(m.skills) || m.skills.length) return 'it has skills'
  if (!list(m.plugins).every((p) => record(p).path === 'builtin')) return 'it has plugins'
  if (m.permissionMode !== 'dontAsk') return 'it may ask for permission'
  if (!VERSIONS.includes(m.claude_code_version as string)) return 'it is of another version'
  if (m.model !== CLAUDE_MODEL) return 'it asks another model'
  return m.session_id === id ? null : 'it is in another session'
}

const HARMLESS = ['text', 'thinking', 'redacted_thinking']
const named = (v: unknown): string => scrub(v).slice(0, 60) || 'not named'
/** What it does or asks for that it was not given, by name, or null. */
function beyond(m: Fields): string | null {
  const wants = (b: Fields): string | null => (HARMLESS.includes(b.type as string) || (b.type === 'tool_use' && b.name === OURS) ? null : named(b.type === 'tool_use' ? b.name : b.type))
  if (m.type === 'control_request') {
    const request = record(m.request), message = record(request.message)
    if (request.subtype !== 'mcp_message') return named(request.subtype)
    if (request.server_name !== SERVER) return 'another tool server'
    return message.method !== 'tools/call' || record(message.params).name === PROPOSE ? null : named(record(message.params).name)
  }
  if (m.type === 'system') return m.subtype === 'permission_denied' ? 'a permission' : String(m.subtype).startsWith('hook_') ? 'a hook' : null
  if (typeof m.parent_tool_use_id === 'string') return 'an agent of its own'
  if (m.type === 'stream_event') return record(m.event).type === 'content_block_start' ? wants(record(record(m.event).content_block)) : null
  return m.type === 'assistant' ? list(record(m.message).content).map((b) => wants(record(b))).find((w) => w !== null) ?? null : null
}

const SIGNED_OUT = ['authentication_failed', 'oauth_org_not_allowed', 'account_on_hold']
const FULL = ['rate_limit', 'billing_error']
const problemOf = (error: unknown): Problem => (SIGNED_OUT.includes(error as string) ? 'not signed in' : FULL.includes(error as string) ? 'no room' : 'turn failed')

class Stop extends Error {}

/** How long the engine has to go when it is not to answer any more. */
const ASKED_MS = 1_000

export type ClaudeOptions = {
  /** The program with these arguments, or why there is none to start, with words where there is more to say. Asked before every start. */
  program: (args: string[]) => { ok: true; program: Program } | { ok: false; problem: Problem; words?: string }
  /** An empty folder for it to be in. Made when it is not there. Its path is told to the model. */
  folder: string
  /** The data folder. The engine counts the calls that are out in it, and `talk/claude` in it is Claude Code's config folder here, with its sign-in and its sessions. */
  data: string
  /** What is started to ask the engine for room, and to hold it. */
  hold: Program
  env?: NodeJS.ProcessEnv
  now?: () => number
  times?: Partial<typeof TIMES>
}

export function createClaude(o: ClaudeOptions): Provider {
  const times = { ...TIMES, ...o.times }
  const now = o.now ?? (() => Date.now())
  const from = o.env ?? process.env
  const home = path.join(o.data, 'talk', 'claude')
  const { run, close } = runner()
  // Every program that has not gone yet, and the sessions they may still be writing to.
  const programs = new Set<Pipe>()
  const holds = new Set<Hold>()
  const holding = new Map<string, Promise<void>>()

  function send(ask: Ask, tell: Tell): Run {
    const message = uuidOf(ask.name)
    let claude: Pipe | null = null
    let hold: Hold | null = null
    let held = false
    let over = false
    let cancelled = false
    let session = ''
    let sent = false
    /** It has said what it has, and that is what it was given. */
    let begun = false
    let taken = false
    let quiet: NodeJS.Timeout | null = null
    let ready: ((ok: boolean) => void) | null = null
    let trouble: { error: unknown; text: unknown } | null = null
    let another = false
    // The message of the model that is coming, the text of it that is, and those whose finished form has not come.
    let speaking = ''
    let coming = ''
    let unfinished: string[] = []
    const calls = new Map<unknown, { ok: boolean; text: string }>()
    const voice = speak(tell, { gather: times.gather, shut: () => over || cancelled })

    const leave = (force = false): void => {
      over = true
      if (quiet) clearTimeout(quiet)
      voice.end()
      // Not granted yet: it is let go now. A granted one is let go when the program has gone.
      if (!held) hold?.end(ASKED_MS)
      if (force) claude?.kill()
      else claude?.end()
    }
    const finish = (end: Parameters<Tell['ended']>[0], force = false): void => {
      if (over) return
      voice.flush()
      leave(force)
      tell.ended(end)
    }
    const fail = (problem: Problem, words = CLAUDE_WORDS[problem], force = false): never => {
      finish({ how: 'failed', problem, words }, force)
      throw new Stop()
    }
    const alive = (): void => {
      if (quiet) clearTimeout(quiet)
      if (!over && sent) quiet = setTimeout(() => finish({ how: 'broken off', problem: 'no answer', words: CLAUDE_WORDS['no answer'] }, true), times.quiet)
    }
    const interrupt = (): void => claude?.put({ type: 'control_request', request_id: 'stop', request: { subtype: 'interrupt' } })

    // An answer that is over takes no more lines. The program is ended all the same.
    const past = (words: string): void => (over ? claude?.kill() : finish({ how: 'failed', problem: 'past its limits', words }, true))
    const unfit = (why: string): void => past(`Claude did not begin with the limits it was given: ${why}. It was ended, and the message may have gone out by then.`)

    const answersFrom = (model: unknown): void => {
      if (another || typeof model !== 'string' || model === '<synthetic>' || model === CLAUDE_MODEL || /^-\d{8}$/.test(model.slice(CLAUDE_MODEL.length)) && model.startsWith(CLAUDE_MODEL)) return
      another = true
      tell.note('another model', `${named(model)} answers, not ${CLAUDE_MODEL}.`)
    }

    /** One line of our tool server, which has no process of its own. */
    const served = (requestId: unknown, m: Fields): void => {
      const answer = (more: object): void => claude?.put({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response: { mcp_response: { jsonrpc: '2.0', id: m.id ?? 0, ...more } } } })
      const params = record(m.params)
      if (m.method === 'initialize') return answer({ result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: SERVER, version: String(TOOL) } } })
      if (m.method === 'tools/list') return answer({ result: { tools: [{ name: PROPOSE, description, inputSchema }] } })
      if (m.method === 'tools/call') {
        const id = record(params._meta)['claudecode/toolUseId'] ?? `call ${String(m.id)}`
        const said = calls.get(id) ?? voice.propose(params.arguments)
        calls.set(id, said)
        return answer({ result: { content: [{ type: 'text', text: said.text }], ...(said.ok ? {} : { isError: true }) } })
      }
      answer(typeof m.method === 'string' && m.method.startsWith('notifications/') ? { result: {} } : { error: { code: -32601, message: 'There is no such thing here.' } })
    }

    const streamed = (e: Fields): void => {
      if (e.type === 'message_start') {
        const { id, model } = record(e.message)
        speaking = String(id)
        unfinished = []
        answersFrom(model)
      } else if (e.type === 'content_block_delta') {
        const { type, text } = record(e.delta), item = `${speaking}:${String(e.index)}`
        if (type !== 'text_delta' || typeof text !== 'string') return
        if (item !== coming) unfinished.push(coming = item)
        voice.say(item, text)
      }
    }
    // Each finished block comes as a line of its own, without its number: they come in their order.
    const finished = (m: Fields): void => {
      const { model, content } = record(m.message)
      const texts = list(content).map(record).filter((b) => b.type === 'text' && typeof b.text === 'string')
      // What Claude Code says of itself comes in the model's place, and is no part of an answer.
      if (m.error !== undefined && m.error !== null) return void (trouble = { error: m.error, text: texts[0]?.text })
      answersFrom(model)
      if (cancelled) return
      for (const b of texts) voice.whole(unfinished.shift() ?? `${String(m.uuid)}`, b.text as string)
    }
    const ended = (m: Fields): void => {
      // A result of something else than our message is not its end.
      if (typeof m.user_message_uuid === 'string' && m.user_message_uuid !== message) return
      const reason = String(m.terminal_reason), [error] = list(m.errors)
      if (reason.startsWith('aborted_')) return finish(cancelled ? { how: 'cancelled' } : { how: 'broken off', problem: 'interrupted', words: CLAUDE_WORDS.interrupted })
      if (m.subtype === 'success' && m.is_error === false && reason === 'completed') {
        voice.flush()
        return finish({ how: 'done', last: voice.last() })
      }
      if (typeof error === 'string' && error.includes(`No conversation found with session ID: ${session}`)) return finish({ how: 'failed', problem: 'thread gone', words: CLAUDE_WORDS['thread gone'] })
      const problem = problemOf(trouble?.error)
      finish({ how: 'failed', problem, words: saying(problem, trouble?.text ?? error ?? (m.subtype === 'success' ? reason : m.subtype), CLAUDE_WORDS) })
    }

    const line = (m: Fields): void => {
      // First, and also when the answer is over: nothing in this process may do any of it.
      const reached = beyond(m)
      if (reached !== null) return past(`${CLAUDE_WORDS['past its limits']} It was: ${reached}.`)
      if (m.type === 'system' && m.subtype === 'init') {
        const why = unlike(m, session)
        if (why !== null) return unfit(why)
        begun = true
        if (cancelled && !over) interrupt()
      }
      // Nothing of an answer is let in before that.
      const request = record(record(m.request).message)
      if (!begun && (m.type === 'stream_event' || m.type === 'assistant' || request.method === 'tools/call')) return unfit('it did not say what it has')
      alive()
      if (m.type === 'control_request') return served(m.request_id, request)
      if (over) return
      if (m.type === 'control_response' && record(m.response).request_id === 'hello') ready?.(record(m.response).subtype === 'success')
      else if (m.type === 'stream_event') streamed(record(m.event))
      else if (m.type === 'assistant') finished(m)
      else if (m.type === 'result') ended(m)
      else if (m.type === 'user' && m.isReplay === true && m.uuid === message && !taken) {
        taken = true
        tell.taken(message)
      }
    }

    async function go(): Promise<void> {
      if (ask.thread && ask.thread.tool !== TOOL) fail('other tool')
      const asking = o.program(VERSION_ARGS)
      if (!asking.ok) return fail(asking.problem, asking.words)
      fs.mkdirSync(o.folder, { recursive: true })
      if (fs.readdirSync(o.folder).length) fail('limits not taken', `${CLAUDE_WORDS['limits not taken']} The folder it works in is not empty.`)
      fs.mkdirSync(home, { recursive: true })
      // The program of the last answer may still be going, and it writes to the session.
      const before = ask.thread && holding.get(ask.thread.id)
      if (before && !(await within(before, LEAVE_MS * 2))) fail('thread busy')
      if (over) return

      const env = claudeEnv(from, home)
      const said = await run(asking.program, env, times.ask, 4 * 1024)
      if (over) return
      const version = said.ok ? /^(\d[\w.+-]{0,39}) \(Claude Code\)$/.exec(said.text.trim())?.[1] : undefined
      if (!version) return fail('other version', `Which version this Claude Code is could not be learned, so nothing was sent: ${said.ok ? 'what it said is no version' : said.why}.`)
      if (!VERSIONS.includes(version)) fail('other version', `This Claude Code is ${version}. This was tested with ${VERSIONS.join(', ')}, and nothing was sent.`)

      let kept = ask.thread
      if (kept) {
        const { id, createdAt, last } = kept
        const had = sessionIn(home, id)
        // One that no message is known to have reached and that has none holds nothing, so nothing is lost with it.
        if (last === null && (had === 'gone' || (had !== 'odd' && !had.messages.length))) kept = null
        else if (had === 'gone') return fail('thread gone')
        else {
          const unsure = ask.unsure.map(uuidOf)
          if (had === 'odd' || Math.abs(had.at - createdAt) > WRITTEN_IN || (had.messages.findLast((m) => m === last || !unsure.includes(m as string)) ?? null) !== last) return fail('thread moved on')
        }
      }

      const mine = hold = askHold(o.hold, { cwd: o.folder, env: { ...lessAgents(from), CENTIMANUS_DATA: o.data }, ms: times.hold, now })
      holds.add(mine)
      void mine.gone.then(() => holds.delete(mine))
      const may = await mine.may
      if (over) return
      if (!may.ok) return fail('no room', may.words)
      held = true
      void mine.gone.then(() => {
        if (over) return
        if (sent) tell.note('hold lost', 'The engine stopped counting this call before its answer was over. The answer goes on.')
        else finish({ how: 'failed', problem: 'no room', words: unasked('it stopped holding the call') })
      })

      session = kept?.id ?? crypto.randomUUID()
      const found = o.program([...CLAUDE_ARGS, kept ? '--resume' : '--session-id', session])
      if (!found.ok) {
        mine.end()
        return fail(found.problem, found.words)
      }
      const { promise: hello, resolve } = Promise.withResolvers<boolean>()
      ready = resolve
      const mind = claude = open(found.program, { cwd: o.folder, env }, {
        line,
        gone(started, flooded) {
          programs.delete(mind)
          if (!started) finish({ how: 'failed', problem: 'not found', words: CLAUDE_WORDS['not found'] })
          else finish({ how: 'broken off', problem: 'child died', words: flooded ? 'Claude sent more in one piece than is taken, so it was ended here.' : CLAUDE_WORDS['child died'] })
          resolve(false)
        },
      })
      programs.add(mind)
      void mind.gone.then(() => mine.end())
      // And its call is not counted beside the next one.
      const both = Promise.all([mind.gone, mine.gone]).then(() => {})
      holding.set(session, both)
      void both.then(() => {
        if (holding.get(session) === both) holding.delete(session)
      })

      mind.put({ type: 'control_request', request_id: 'hello', request: { subtype: 'initialize', sdkMcpServers: [SERVER] } })
      if (!(await within(hello, times.ask))) return finish({ how: 'broken off', problem: 'no answer', words: CLAUDE_WORDS['no answer'] }, true)
      if (over) return
      if (!(await hello)) fail('limits not taken')

      tell.thread(kept ? 'resumed' : 'new', { id: session, createdAt: kept?.createdAt ?? now(), tool: TOOL }, { model: CLAUDE_MODEL, effort: CLAUDE_EFFORT, version })
      if (over) return
      sent = true
      alive()
      // `client_composed`: what is typed is text, and never a command or the name of a file to read.
      mind.put({ type: 'user', uuid: message, message: { role: 'user', content: ask.shared }, parent_tool_use_id: null, client_composed: true })
    }

    void go().catch((e: unknown) => {
      if (over || e instanceof Stop) return
      finish({ how: 'failed', problem: 'turn failed', words: CLAUDE_WORDS['turn failed'] }, true)
    })

    return {
      cancel() {
        cancelled = true
        if (!sent) finish({ how: 'cancelled' })
        // Before it has begun there is nothing to stop. It is asked to as soon as there is.
        else if (begun) interrupt()
      },
      abandon: () => leave(true),
    }
  }

  return {
    id: 'claude', name: 'Claude', kind: 'model', at: 'Anthropic', model: CLAUDE_MODEL, goes: GOES,
    can: { propose: true, stop: true, resume: true },
    ready() {
      const found = o.program(VERSION_ARGS)
      return found.ok ? { ready: true } : { ready: false, why: found.words ?? CLAUDE_WORDS[found.problem] }
    },
    send,
    async close() {
      // The programs first: a call is counted until its program has gone.
      for (const these of [programs, holds]) await endAll(these)
      await close()
    },
  }
}
