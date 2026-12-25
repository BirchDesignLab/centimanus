// Claude, spoken to through the installed Claude Code (`claude -p`, with JSON lines both ways). Written from
// what one version of it did against a made-up model, and held to a list of versions that were seen so.
//
// ONE ANSWER, ONE PROCESS. Each attempt starts the program, goes on with the conversation's session or
// starts one, asks once and closes the program. Two are never at work on one session: Claude Code itself
// would let them, and lose messages.
//
// NO POWER. Every tool of its own is off, no settings, hooks, skills, instructions, tool servers or memory of
// the person's are read, nothing can be approved, and its folder is an empty one. What it can do is call one
// tool of ours, over the same pipe. What it has it says only as an answer begins, so a limit that did not
// hold may be seen when the message is out already, and the words never say otherwise. If it has anything
// else, or its model as much as asks for anything else, the program is ended. Settings that an organization
// put on this machine for everybody still hold: no flag turns those off.
//
// OUR SESSIONS ARE OURS. They are in a config folder of their own, under an id we make, and a message has an
// id that is made from its name. Before a session is gone on with its file is read, and only read, to see
// that it is as we left it (`sessionIn` says what that is). It is never to be shortened: a model that has a
// summary has not seen the turns it is said to have.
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
import { homeScope } from './scope.ts'
import { list, record, speak } from './voice.ts'
import type { Fields } from './voice.ts'
import { CLAUDE_CREDITS, CLAUDE_FULL, CLAUDE_SHORTENED, CLAUDE_WORDS, saying, scrub } from './words.ts'

/** The versions of Claude Code that were run with these limits. What is leaned on here is partly in no document, so any other is refused. */
export const VERSIONS: readonly string[] = ['2.1.331']
export const CLAUDE_MODEL = 'claude-haiku-5-5'
export const CLAUDE_EFFORT = 'low'

/** Who gets the text and where it stays. What Claude Code adds was seen of the real one (`talk/README.md`). */
const GOES = 'Exactly this goes to Claude, at Anthropic, on your own sign-in, when you press Send. With it go our fixed instructions and the description of our one tool. Claude Code adds a line that says it is a Claude agent, and a few about where it runs: the path of an empty folder on this machine and whether it is in a git repository, the system and its version, the shell, the name of the model and the date. Around it goes a number that stands for this installation of it. Settings that an organization put on this machine for everybody still hold. It keeps the session in a folder of its own on this machine, and the inbox keeps this text. Whether there is room is judged by what the last call of these conversations showed, and also by what your engine runs last saw, which may be of another account. Whether it is still signed in to the same account is not checked: an earlier conversation is gone on with on whatever account is signed in there, and after a restart you are asked first. How long Anthropic keeps it follows your own settings there.'

const TIMES = {
  /** For the version, which is a start of the program of its own. */
  version: 20_000,
  /** For the answer to what is asked before the message. */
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
 * What goes along of the variables here, in capitals: what a program needs to start on Windows, macOS and Linux,
 * and how it gets out, by a proxy and with whose certificates. Claude Code reads hundreds of others, many with no
 * name of its own in them, so none goes along that is not here.
 */
const ALONG = new Set([
  'PATH', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'TZ',
  'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'COMSPEC', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432',
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
])

/** Those of ours, and then what turns off all that no flag does. `home` is its config folder. */
export function claudeEnv(from: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(Object.entries(from).filter(([k]) => ALONG.has(k.toUpperCase()) || /^LC_[A-Z]+$/i.test(k))), CLAUDE_CONFIG_DIR: home, DISABLE_AUTOUPDATER: '1', DISABLE_COMPACT: '1', DISABLE_AUTO_COMPACT: '1',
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

const blocks = (l: Fields): Fields[] => list(record(l.message).content).map(record)
const MARKS = ['[Request interrupted by user]', '[Request interrupted by user for tool use]']
/** What stands in a session in the person's place and nobody typed, as it was seen: the mark of a stop, and what Claude Code asks when an answer was cut by its length. */
function unspoken(l: Fields): boolean {
  const [one, another] = blocks(l), { content } = record(l.message)
  return (one?.type === 'text' && !another && MARKS.includes(one.text as string)) || (l.isMeta === true && typeof content === 'string' && content.startsWith('Output token limit hit. Resume directly'))
}

/**
 * A session as its file in our own config folder has it: the time of its first entry, in milliseconds, and the
 * ids of the messages in it, oldest first. It only reads. `odd` is anything that is not as the tested version
 * writes it, which is looked at this far:
 *
 * Every line is of this session. What holds a message is the person's or the model's, and has a place: going
 * back from the last line by `parentUuid` comes through every one of them to the one beginning. Beside that way
 * are only answers of our tool, each at its call, since two calls at once are written so. It was not shortened.
 *
 * It cannot see other words under an id of ours, nor an answer that somebody else put in the right place. A line
 * of a kind that is not known and holds no message is passed over.
 */
function sessionIn(home: string, id: string): { at: number; messages: unknown[] } | 'gone' | 'odd' {
  if (!UUID.test(id)) return 'odd'
  try {
    const all = path.join(home, 'projects')
    if (!fs.existsSync(all)) return 'gone'
    const [file, another] = fs.readdirSync(all).map((folder) => path.join(all, folder, `${id}.jsonl`)).filter((f) => fs.existsSync(f))
    if (!file) return 'gone'
    const text = fs.readFileSync(file, 'utf8')
    // The last line is whole only with its end.
    if (another || !text.endsWith('\n')) return 'odd'
    const lines = text.slice(0, -1).split('\n').map((l) => record(JSON.parse(l)))
    if (lines.some((l) => l.sessionId !== id || (l.isSidechain ?? false) !== false || l.subtype === 'compact_boundary' || l.isCompactSummary === true)) return 'odd'
    const at = Date.parse(String(lines[0]!.timestamp))
    if (!Number.isFinite(at)) return 'odd'

    const placed = lines.filter((l) => l.parentUuid !== undefined), byId = new Map(placed.map((l) => [l.uuid, l]))
    // Claude Code keeps a copy of what it sent beside the session: it has a message, and no id and no place.
    const spoken = lines.filter((l) => l.type === 'user' || l.type === 'assistant' || (l.message !== undefined && !(l.type === 'api-request-blob' && l.uuid === undefined && l.parentUuid === undefined)))
    if (spoken.some((l) => typeof l.uuid !== 'string' || record(l.message).role !== l.type || (l.type === 'assistant' && !Array.isArray(record(l.message).content)))) return 'odd'

    const called = new Map(spoken.flatMap((l) => blocks(l).filter((b) => b.type === 'tool_use').map((b) => [b.id, b.name === OURS ? l.uuid : null])))
    const answers = new Map(spoken.filter((l) => l.type === 'user' && blocks(l).length && blocks(l).every((b) => b.type === 'tool_result')).map((l) => [l, blocks(l).map((b) => b.tool_use_id)]))
    const answered = [...answers.values()].flat()
    if ([...called.values()].includes(null) || new Set(answered).size !== answered.length || [...answers].some(([l, ids]) => ids.some((i) => called.get(i) !== l.parentUuid))) return 'odd'

    const way = new Set<Fields>()
    for (let l = placed.findLast((x) => !answers.has(x)); l && !way.has(l); l = byId.get(l.parentUuid)) way.add(l)
    const begins = placed.filter((l) => l.parentUuid === null)
    if (begins.length !== 1 || !way.has(begins[0]!) || !spoken.every((l) => way.has(l) || answers.has(l))) return 'odd'
    return { at, messages: [...way].reverse().filter((l) => l.type === 'user' && !answers.has(l) && !unspoken(l)).map((l) => l.uuid) }
  } catch {
    return 'odd'
  }
}
/** The version in what `claude --version` says, if that is all it says. */
export const versionIn = (text: string): string | undefined => /^(\d[\w.+-]{0,39}) \(Claude Code\)$/.exec(text.trim())?.[1]

/** The time we keep of a new session is that of our message to it. Its first entry is written as the message is read. */
const WRITTEN_IN = 60_000

/** The plugins that are built into the tested version. No flag takes them out of its list. What was seen of the first is in the README. */
const BUILT_IN = ['cc-plugin-agents-md', 'cc-plugin-privacy', 'cc-plugin-plugin-authoring']

/** What it began with that is other than it was given, or null. */
function unlike(m: Fields, id: string): string | null {
  const one = (v: unknown, is: (v: unknown) => boolean): boolean => Array.isArray(v) && v.length === 1 && is(v[0])
  if (!one(m.tools, (t) => t === OURS)) return 'it has other tools than ours'
  if (!one(m.mcp_servers, (s) => record(s).name === SERVER && record(s).status === 'connected')) return 'it has another tool server, or does not have ours'
  if (!Array.isArray(m.skills) || m.skills.length) return 'it has skills'
  if (!Array.isArray(m.plugins) || !m.plugins.map(record).every((p) => p.path === 'builtin' && BUILT_IN.includes(p.name as string))) return 'it has plugins'
  if (m.permissionMode !== 'dontAsk') return 'it may ask for permission'
  if (!VERSIONS.includes(m.claude_code_version as string)) return 'it is of another version'
  if (m.model !== CLAUDE_MODEL) return 'it asks another model'
  if (m.served_by_anthropic !== true) return 'it is not served by Anthropic'
  return m.session_id === id ? null : 'it is in another session'
}

const HARMLESS = ['text', 'thinking', 'redacted_thinking']
const named = (v: unknown): string => scrub(v).slice(0, 60) || 'not named'
/**
 * A tool in it that is not ours, by name, however deep and in whatever line, or null. `calls` has the ids of the
 * calls of ours so far. What the model wrote into one is its own, and is not looked into.
 */
function stray(v: unknown, calls: Set<unknown>, under = ''): string | null {
  if (Array.isArray(v)) return first(v, (one) => stray(one, calls, under))
  if (typeof v !== 'object' || v === null) return null
  const o = v as Fields, { type, name } = o
  if (type === 'server_tool_use' || type === 'mcp_tool_use') return named(type)
  if (type === 'tool_use' || under === 'deferred_tool_use') {
    if (name !== OURS) return named(name)
    calls.add(o.id)
    return null
  }
  if (type === 'tool_result' && !calls.has(o.tool_use_id)) return 'the answer of a tool it was not given'
  // Beside a call its tool is named without the server's part. The call itself has the whole name.
  if (Object.hasOwn(o, 'tool_name') && o.tool_name !== (under === 'tool_use_meta' ? PROPOSE : OURS)) return named(o.tool_name)
  if (Object.hasOwn(o, 'permission_denials') && !(Array.isArray(o.permission_denials) && !o.permission_denials.length)) return 'a permission'
  return first(Object.entries(o), ([k, one]) => stray(one, calls, k))
}
function first<T>(all: T[], of: (v: T) => string | null): string | null {
  for (const v of all) {
    const found = of(v)
    if (found !== null) return found
  }
  return null
}

/** What it does or asks for that it was not given, by name, or null. */
function beyond(m: Fields, calls: Set<unknown>): string | null {
  if (m.type === 'control_request') {
    const request = record(m.request), message = record(request.message)
    if (request.subtype !== 'mcp_message') return named(request.subtype)
    if (request.server_name !== SERVER) return 'another tool server'
    return message.method !== 'tools/call' || record(message.params).name === PROPOSE ? null : named(record(message.params).name)
  }
  const is = String(m.type === 'system' ? m.subtype : m.type)
  if (is === 'permission_denied') return 'a permission'
  if (is.startsWith('hook_')) return 'a hook'
  if (is.startsWith('task_') || (is === 'background_tasks_changed' && !(Array.isArray(m.tasks) && !m.tasks.length))) return 'a task'
  if (typeof m.parent_tool_use_id === 'string') return 'an agent of its own'
  if (is === 'tool_progress' && m.tool_name !== OURS) return named(m.tool_name)
  const event = record(m.event), { content } = record(m.message)
  if (is === 'assistant' && !Array.isArray(content)) return 'an answer of a form that is not known'
  const written = is === 'assistant' ? list(content) : is === 'stream_event' ? [...list(record(event.message).content), ...(event.content_block === undefined ? [] : [event.content_block])] : []
  return stray(m, calls) ?? first(written.map(record), (b) => (HARMLESS.includes(b.type as string) || b.type === 'tool_use' ? null : named(b.type)))
}

/** The kinds of line that are known: those that were seen, and those in the documentation of the Agent SDK. Of any other one is told, once in an answer. */
const KINDS = new Set([
  'control_request', 'control_response', 'command_lifecycle', 'user', 'assistant', 'stream_event', 'result', 'tool_progress', 'tool_use_summary', 'auth_status', 'rate_limit_event', 'prompt_suggestion', 'conversation_reset',
  ...[
    'init', 'status', 'ui_invalidate', 'api_retry', 'compact_boundary', 'informational', 'notification', 'local_command_output', 'thinking_tokens', 'session_state_changed', 'commands_changed', 'background_tasks_changed', 'files_persisted',
    'memory_recall', 'elicitation_complete', 'plugin_install', 'control_request_progress', 'model_refusal_fallback', 'model_refusal_no_fallback', 'mirror_error', 'session_writes_lost', 'worker_shutting_down',
  ].map((s) => `system ${s}`),
])
const kindOf = (m: Fields): unknown => (m.type === 'system' ? `system ${String(m.subtype)}` : m.type)

/** Its session is being shortened, or was: a summary takes the place of what was said. */
const shortened = (m: Fields): boolean => m.type === 'system' && (m.subtype === 'compact_boundary' || (m.subtype === 'status' && m.status === 'compacting'))
/** The ends that say that a thread is as long as its model takes. With the first the model was not asked. */
const FULL_UP = ['blocking_limit', 'prompt_too_long']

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

  /** Where its sign-in and its sessions are now. */
  const scope = (): string => homeScope('claude', 'Anthropic', home)

  function send(ask: Ask, tell: Tell): Run {
    const place = scope()
    const message = uuidOf(ask.name)
    let claude: Pipe | null = null
    let hold: Hold | null = null
    let held = false
    let over = false
    let cancelled = false
    let session = ''
    /** It is one that was there before. */
    let goesOn = false
    let sent = false
    /** It has said what it has, and that is what it was given. */
    let begun = false
    let taken = false
    let quiet: NodeJS.Timeout | null = null
    let ready: ((ok: boolean) => void) | null = null
    let trouble: { error: unknown; text: unknown } | null = null
    /** Something of the answer came: text, or a call of our tool. */
    let came = false
    /** The last it said of the account's limits is that this call is refused for them, or that credits have to be bought. */
    let refused: 'no room' | 'credits' | null = null
    let another = false
    // The message of the model that is coming, the text of it that is, and those whose finished form has not come.
    let speaking = ''
    let coming = ''
    let unfinished: string[] = []
    const calls = new Map<unknown, { ok: boolean; text: string }>()
    /** The calls of our tool, by the ids that they have in its lines. */
    const known = new Set<unknown>()
    /** A line of a kind that is not known was told of. */
    let strange = false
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
    /** The end of a call that was refused for the limits, or null. Once something of an answer came, that is not why it ended. */
    const turnedAway = (detail?: unknown): Parameters<Tell['ended']>[0] | null => {
      if (came || !refused) return null
      if (refused === 'no room') return { how: 'failed', problem: 'no room', words: saying('no room', detail, CLAUDE_WORDS) }
      return { how: 'failed', problem: 'turn failed', words: saying('turn failed', detail, { ...CLAUDE_WORDS, 'turn failed': CLAUDE_CREDITS }) }
    }
    /** An answer that stops coming. */
    const lost = (problem: Problem, words = CLAUDE_WORDS[problem], force = false): void => finish(turnedAway() ?? { how: 'broken off', problem, words }, force)
    const alive = (): void => {
      if (quiet) clearTimeout(quiet)
      if (!over && sent) quiet = setTimeout(() => lost('no answer', undefined, true), times.quiet)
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
        came = true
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
        came ||= text !== ''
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
      came ||= texts.some((b) => b.text !== '')
      if (cancelled) return
      for (const b of texts) voice.whole(unfinished.shift() ?? `${String(m.uuid)}`, b.text as string)
    }
    const ended = (m: Fields): void => {
      // A result of something else than our message is not its end.
      if (typeof m.user_message_uuid === 'string' && m.user_message_uuid !== message) return
      const reason = String(m.terminal_reason), [error] = list(m.errors)
      if (reason.startsWith('aborted_')) return finish(cancelled ? { how: 'cancelled' } : { how: 'broken off', problem: 'interrupted', words: CLAUDE_WORDS.interrupted })
      if (m.subtype === 'success' && m.is_error === false && reason === 'completed') {
        // It was over before it said what it had.
        if (!begun) return unfit('it did not say what it has')
        voice.flush()
        return finish({ how: 'done', last: voice.last() })
      }
      if (typeof error === 'string' && error.includes(`No conversation found with session ID: ${session}`)) return finish({ how: 'failed', problem: 'thread gone', words: CLAUDE_WORDS['thread gone'] })
      if (goesOn && FULL_UP.includes(reason)) return finish({ how: 'failed', problem: 'thread moved on', words: CLAUDE_FULL })
      const said = problemOf(trouble?.error), detail = trouble?.text ?? error ?? (m.subtype === 'success' ? reason : m.subtype)
      const away = said === 'not signed in' ? null : turnedAway(detail)
      if (away) return finish(away)
      const problem = came && said === 'no room' ? 'turn failed' : said
      finish({ how: 'failed', problem, words: saying(problem, detail, CLAUDE_WORDS) })
    }

    const line = (m: Fields): void => {
      // First, and also when the answer is over: nothing in this process may do any of it.
      const reached = beyond(m, known)
      if (reached !== null) return past(`${CLAUDE_WORDS['past its limits']} It was: ${reached}.`)
      if (shortened(m)) return over ? claude?.kill() : finish({ how: 'failed', problem: 'thread moved on', words: CLAUDE_SHORTENED }, true)
      if (m.type === 'system' && m.subtype === 'init') {
        const why = unlike(m, session)
        if (why !== null) return unfit(why)
        begun = true
        if (cancelled && !over) interrupt()
      }
      // Nothing of an answer is let in before that.
      const request = record(record(m.request).message)
      if (!begun && (m.type === 'stream_event' || m.type === 'assistant' || request.method === 'tools/call')) return unfit('it did not say what it has')
      // For the engine, whole: nothing here goes by a figure in it. Also after a stop and when the answer is over, since it is of this call.
      if (m.type === 'rate_limit_event') {
        hold?.put(m)
        const { status, errorCode } = record(m.rate_limit_info)
        // By the documentation of the Agent SDK such a call cannot go on until credits are bought, so waiting does not help.
        refused = status !== 'rejected' ? null : errorCode === 'credits_required' ? 'credits' : 'no room'
      }
      alive()
      if (m.type === 'control_request') return served(m.request_id, request)
      if (over) return
      const kind = kindOf(m)
      if (!strange && !KINDS.has(kind as string)) {
        strange = true
        tell.note('refused a request', `Claude said something of a kind that is not known here, and it was passed over. It was: ${named(kind)}.`)
      }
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
      const said = await run(asking.program, env, times.version, 4 * 1024)
      if (over) return
      const version = said.ok ? versionIn(said.text) : undefined
      if (!version) return fail('other version', `Which version this Claude Code is could not be learned, so nothing was sent: ${said.ok ? 'what it said is no version' : said.why}.`)
      if (!VERSIONS.includes(version)) fail('other version', `This Claude Code is ${version}. This was tested with ${VERSIONS.join(', ')}, and nothing was sent.`)

      let kept = ask.thread
      /** What keeps this session from being gone on with, or null. */
      const amiss = ({ id, createdAt, last }: NonNullable<Ask['thread']>): 'nothing in it' | 'thread gone' | 'thread moved on' | null => {
        const had = sessionIn(home, id)
        if (last === null && (had === 'gone' || (had !== 'odd' && !had.messages.length))) return 'nothing in it'
        if (had === 'gone') return 'thread gone'
        const unsure = ask.unsure.map(uuidOf)
        return had === 'odd' || Math.abs(had.at - createdAt) > WRITTEN_IN || (had.messages.findLast((m) => m === last || !unsure.includes(m as string)) ?? null) !== last ? 'thread moved on' : null
      }
      const why = kept && amiss(kept)
      // One that no message is known to have reached and that has none holds nothing, so nothing is lost with it.
      if (why === 'nothing in it') kept = null
      else if (why) return fail(why)

      const mine = hold = askHold(o.hold, { cwd: o.folder, env: { ...lessAgents(from), CENTIMANUS_DATA: o.data }, ms: times.hold, now })
      holds.add(mine)
      void mine.gone.then(() => holds.delete(mine))
      const may = await mine.may
      if (over) return
      if (!may.ok) return fail('no room', may.words)
      held = true
      if (may.old) tell.note('old figures', may.old)
      void mine.gone.then(() => {
        if (over) return
        if (sent) tell.note('hold lost', 'The engine stopped counting this call before its answer was over. The answer goes on.')
        else finish({ how: 'failed', problem: 'no room', words: unasked('it stopped holding the call') })
      })

      // Asking may take a while, so it is looked at once more, right before it is gone on with.
      if (scope() !== place) {
        mine.end()
        return fail('place changed')
      }
      const since = kept && amiss(kept)
      if (since) {
        mine.end()
        return fail(since === 'nothing in it' ? 'thread moved on' : since)
      }
      goesOn = kept !== null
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
          else lost('child died', flooded ? 'Claude sent more in one piece than is taken, so it was ended here.' : undefined)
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
    get scope() { return scope() },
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
