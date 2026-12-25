// Codex, spoken to through `codex app-server`. Written from the schema of one version and held to it.
//
// ONE ANSWER, ONE PROCESS. Each attempt starts the program, goes on with the conversation's thread or
// starts one, asks once and closes the program. So a stop that is not confirmed ends one answer and
// nothing else, and a thread is looked at again before every message.
//
// NO POWER. It is given no environment to run anything in, twice: by the process's own setting and on
// every turn. Every tool we found a switch for is off, its sandbox is read-only, nothing can be approved, and its
// folder is an empty one. What it can do is call one tool of ours, `design.propose`. Anything else it asks
// of us is refused and said. If it starts to do anything else, in any thread or turn, the process is ended.
// One tool has no switch for this model: `exec`, which runs JavaScript with no files and no network. What
// is under it can read the time and nothing else: `apply_patch` has no folder, and there is no tool server
// to read from. Codex refuses a patch, and a read from a server it does not have, by itself
// and does not tell us. It does tell of a question which servers there are, and that ends the answer.
//
// NO ROOM, NO MESSAGE. Once all that costs nothing is in order, the engine is asked to hold one call
// (`hold.ts`). No thread is started or gone on with before its yes, and the hold is kept until the
// answer is over and the program has gone, however that comes.
//
// What was seen of the real one, and what was not, is in `talk/README.md`. `scripts/probes/talk-real-codex.mjs`
// looks again, against a made-up model.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { INSTRUCTIONS, TOOL, TOOLS } from './design.ts'
import { askHold, unasked } from './hold.ts'
import type { Hold } from './hold.ts'
import type { Problem } from './lines.ts'
import type { Ask, Provider, Run, Tell } from './provider.ts'
import { Answered, connect, endAll, LEAVE_MS, lessAgents, within } from './rpc.ts'
import type { Line, Program } from './rpc.ts'
import { homeScope, idHash, isOther, isWhole, signInOf } from './scope.ts'
import { list, record, speak } from './voice.ts'
import type { Fields } from './voice.ts'
import { otherAccount, roomAgain, saying, scrub, WORDS } from './words.ts'

/** The one version of Codex this was written for. Its protocol is partly experimental, so another one is refused. */
export const CODEX_VERSION = '0.177.4'
export const MODEL = 'gpt-6-luna'
export const EFFORT = 'low'

/** Who gets the text and where it stays. What Codex adds was seen of the real one (`talk/README.md`). */
const GOES = 'Exactly this goes to Codex, at OpenAI, when you press Send. With it go our fixed instructions and the description of our one tool. Codex adds its own instructions, the descriptions of its own tools, your AGENTS.md if there is one in its home folder, and a number that stands for this installation of it. Codex keeps the thread in its own history as well, and the inbox keeps this text. Whether it is still signed in to the same account is checked only where Codex says it. Where it does not, an earlier conversation is gone on with on whatever account is signed in there, and after a restart you are asked first.'

const TIMES = {
  /** For an answer to anything we ask but the message itself. */
  ask: 20_000,
  /** For the engine's word that there is room. It reads the account first, which takes seconds. */
  hold: 45_000,
  /** For any sign of life while an answer is being written. */
  quiet: 5 * 60_000,
  /** Pieces of text that come this close together are one event. */
  gather: 100,
}

/** How the program is started: every tool we found a switch for is off, and so are the program a person may have it run after each turn (`notify`) and the text it would add about its sandbox, the date and the time zone. */
export const ARGS = [
  'app-server',
  ...['shell_tool', 'view_image', 'apps', 'plugins', 'browser_use', 'computer_use', 'image_generation', 'goals', 'hooks', 'sleep_tool'].flatMap((f) => ['--disable', f]),
  ...[
    'web_search="disabled"', 'agents.enabled=false', 'tools.experimental_request_user_input.enabled=false', 'skills.include_instructions=false',
    'skills.bundled.enabled=false', 'project_doc_max_bytes=0', 'features.code_mode.direct_only_tool_namespaces=["design"]', 'notify=[]',
    'include_permissions_instructions=false', 'include_environment_context=false',
  ].flatMap((c) => ['-c', c]),
]

/** Ours, less every variable of an agent or its vendor. Codex's own home stays: its sign-in is there. */
export function envOf(from: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...lessAgents(from, 'CODEX_HOME'), CODEX_EXEC_SERVER_URL: 'none' }
}

/** The folder its sign-in and its threads are in, as Codex finds it: the variable, unless it is empty, or its default. `from` is where it runs. */
export function codexHome(env: NodeJS.ProcessEnv, from: string): string {
  const said = Object.entries(env).find(([k]) => (process.platform === 'win32' ? k.toUpperCase() : k) === 'CODEX_HOME')?.[1]
  return said ? path.resolve(from, said) : path.join(os.homedir(), '.codex')
}

/**
 * What Codex says of its sign-in: its kind, and a hash for each id that is there. By the schema `account/read` may
 * have the id of the user and that of the account they work in, and one user can have several accounts. An address
 * or a name in it is not looked at: either can come to be another for the same account.
 */
export function signInIn(v: Fields): string {
  const { type } = record(v.account), id = (what: string, is: unknown): string | null => (typeof is === 'string' && is ? idHash('codex', what, is) : null)
  return signInOf({
    kind: v.account === null || v.account === undefined ? 'none' : typeof type === 'string' && /^[A-Za-z]{1,40}$/.test(type) ? type : 'unknown',
    user: id('user', v.userId), account: id('account', record(v.workspaceRouting).chatgptAccountId),
  })
}

const versionIn = (agent: unknown): string => (typeof agent === 'string' ? /^[^/]*\/(\d[\w.+-]*)/.exec(agent)?.[1]?.slice(0, 40) : undefined) ?? 'not named'

/** Null while there is room, else the words for when there will be. */
export function noRoom(v: Fields, now: number): string | null {
  const limits = record(v.rateLimits)
  const windows = [limits.primary, limits.secondary].map(record)
  const full = windows.filter((w) => typeof w.usedPercent === 'number' && w.usedPercent >= 100)
  if (!full.length && !limits.rateLimitReachedType && v.ordinaryUsageAllowed !== false) return null
  const until = Math.max(0, ...full.map((w) => (typeof w.resetsAt === 'number' ? w.resetsAt * 1000 : 0)))
  return WORDS['no room'] + roomAgain(until, now)
}

const FULL = ['usageLimitExceeded', 'rateLimitExceeded', 'apiKeySpendLimitExceeded', 'projectSpendLimitExceeded', 'organizationSpendLimitExceeded', 'sessionBudgetExceeded']
function failureOf(error: unknown): { problem: Problem; words: string } {
  const e = record(error)
  const problem: Problem = e.codexErrorInfo === 'unauthorized' ? 'not signed in' : FULL.includes(e.codexErrorInfo as string) ? 'no room' : 'turn failed'
  return { problem, words: saying(problem, e.message) }
}

/** What a refused resume means. Codex tells them apart by its words only. A thread is gone only when that very thread is named as missing. */
function lostThread(e: Answered, thread: string): Problem {
  if (e.message.toLowerCase().includes(`no rollout found for thread id ${thread.toLowerCase()}`)) return 'thread gone'
  if (/archived/i.test(e.message)) return 'thread archived'
  return /active writer/i.test(e.message) ? 'thread busy' : 'turn failed'
}

// What may happen in a turn. Whatever else it starts, it was not given.
const HARMLESS = ['userMessage', 'agentMessage', 'reasoning', 'plan', 'contextCompaction', 'sleep']
// What an MCP server may say of itself: they were all to be off. The schema also has `starting` and `ready`.
const OFF = ['notStarted', 'disabled', 'failed', 'cancelled']
const isOurs = (call: Fields): boolean => call.namespace === 'design' && call.tool === 'propose'

class Stop extends Error {}

/**
 * A new thread is given the time of Codex's answer, and a kept one the time of its record, which was
 * written before that. So the second is the same or earlier, by as long as making it took, in seconds.
 */
const MADE_IN = 60

/** How long the engine has to go when it is not to answer any more. */
const ASKED_MS = 1_000

export type CodexOptions = {
  /** The program to start, or why there is none to start, with words where there is more to say. Asked before every start. */
  program: () => { ok: true; program: Program } | { ok: false; problem: Problem; words?: string }
  /** An empty folder for it to be in. Made when it is not there. */
  folder: string
  /** The data folder. The engine counts the calls that are out in it. */
  data: string
  /** What is started to ask the engine for room, and to hold it. */
  hold: Program
  env?: NodeJS.ProcessEnv
  now?: () => number
  times?: Partial<typeof TIMES>
}

export function createCodex(o: CodexOptions): Provider {
  const times = { ...TIMES, ...o.times }
  const now = o.now ?? (() => Date.now())
  // Every program that has not gone yet, and the threads they may still be writing to.
  const open = new Set<Line>()
  const holds = new Set<Hold>()
  const holding = new Map<string, Promise<void>>()

  /** Where its sign-in and its threads are now. */
  const scope = (): string => homeScope('codex', 'OpenAI', codexHome(o.env ?? process.env, o.folder))

  function send(ask: Ask, tell: Tell): Run {
    const place = scope()
    let codex: Line | null = null
    let hold: Hold | null = null
    let held = false
    let over = false
    let cancelled = false
    let thread: string | null = null
    let sent = false
    let turn: string | null = null
    let quiet: NodeJS.Timeout | null = null
    const calls = new Map<string, unknown>()
    const voice = speak(tell, { gather: times.gather, shut: () => over || cancelled })

    const leave = (force = false): void => {
      over = true
      if (quiet) clearTimeout(quiet)
      voice.end()
      // Not granted yet: it is let go now. A granted one is let go when the program has gone.
      if (!held) hold?.end(ASKED_MS)
      if (force) codex?.kill()
      else codex?.end()
    }
    const finish = (end: Parameters<Tell['ended']>[0], force = false): void => {
      if (over) return
      voice.flush()
      leave(force)
      tell.ended(end)
    }
    const fail = (problem: Problem, words = WORDS[problem], force = false): never => {
      finish({ how: 'failed', problem, words }, force)
      throw new Stop()
    }
    const alive = (): void => {
      if (quiet) clearTimeout(quiet)
      if (!over && sent) quiet = setTimeout(() => finish({ how: 'broken off', problem: 'no answer', words: WORDS['no answer'] }, true), times.quiet)
    }

    const interrupt = (): void => {
      // An error here says that the turn was over already. Its end comes, or our side closes it.
      if (codex && thread && turn) codex.ask('turn/interrupt', { threadId: thread, turnId: turn }, times.ask).catch(() => {})
    }
    const took = (id: unknown): void => {
      if (turn !== null || typeof id !== 'string' || !id) return
      turn = id
      tell.taken(id)
      if (cancelled) interrupt()
    }

    const reached = (what: string): void => {
      // An answer that is over takes no more lines. The program is ended all the same.
      if (over) return codex?.kill()
      finish({ how: 'failed', problem: 'past its limits', words: `${WORDS['past its limits']} It was: ${what || 'not named'}.` }, true)
    }

    const told = (method: string, p: Fields): void => {
      // First, and whatever thread or turn it names: nothing in this process may do any of it.
      const item = record(p.item)
      if ((method === 'item/started' || method === 'item/completed') && !HARMLESS.includes(item.type as string) && !(item.type === 'dynamicToolCall' && isOurs(item))) return reached(scrub(item.type).slice(0, 60))
      if (method === 'mcpServer/startupStatus/updated' && !OFF.includes(p.status as string)) {
        if (sent || over) return reached('a tool server')
        return finish({ how: 'failed', problem: 'limits not taken', words: `${WORDS['limits not taken']} A tool server that was to be off is not.` }, true)
      }
      if (over || !thread || p.threadId !== thread) return
      alive()
      if (method === 'turn/started' && sent) return took(record(p.turn).id)
      const of = method === 'turn/completed' ? record(p.turn).id : p.turnId
      if (turn === null || of !== turn) return
      switch (method) {
        case 'item/agentMessage/delta':
          if (typeof p.itemId === 'string' && typeof p.delta === 'string') voice.say(p.itemId, p.delta)
          break
        case 'item/completed': {
          if (item.type !== 'agentMessage' || typeof item.id !== 'string' || typeof item.text !== 'string') break
          voice.whole(item.id, item.text)
          break
        }
        case 'model/rerouted':
          tell.note('another model', `${scrub(p.toModel) || 'Another model'} answers, not ${scrub(p.fromModel) || MODEL}.`)
          break
        case 'turn/completed': {
          const t = record(p.turn)
          voice.flush()
          if (t.status === 'completed') finish({ how: 'done', last: voice.last() })
          else if (t.status === 'interrupted') finish(cancelled ? { how: 'cancelled' } : { how: 'broken off', problem: 'interrupted', words: WORDS.interrupted })
          else finish({ how: 'failed', ...failureOf(t.error) })
        }
      }
    }

    const asked = (id: string | number, method: string, p: Fields): void => {
      if (!codex) return
      if (over || method !== 'item/tool/call' || !isOurs(p) || !turn || p.threadId !== thread || p.turnId !== turn || typeof p.callId !== 'string') {
        codex.refuse(id, 'This client takes no part in that.')
        if (!over) tell.note('refused a request', `Codex asked for ${JSON.stringify(scrub(method).slice(0, 80))} and was refused.`)
        return
      }
      alive()
      let said = calls.get(p.callId)
      if (said === undefined) {
        const { ok, text } = voice.propose(p.arguments)
        said = { success: ok, contentItems: [{ type: 'inputText', text }] }
        calls.set(p.callId, said)
      }
      codex.answer(id, said)
    }
    async function go(): Promise<void> {
      if (ask.thread && ask.thread.tool !== TOOL) fail('other tool')
      const found = o.program()
      if (!found.ok) return fail(found.problem, found.words)
      fs.mkdirSync(o.folder, { recursive: true })
      if (fs.readdirSync(o.folder).length) fail('limits not taken', `${WORDS['limits not taken']} The folder it works in is not empty.`)
      // The program of the last answer may still be going, and it holds the thread.
      const before = ask.thread && holding.get(ask.thread.id)
      if (before && !(await within(before, LEAVE_MS * 2))) fail('thread busy')
      if (over) return
      // The yes was for that one, and the wait may have been long. Codex reads the folder as it starts.
      if (scope() !== place) fail('place changed')

      const line = codex = connect(found.program, { cwd: o.folder, env: envOf(o.env ?? process.env) }, {
        told, asked,
        gone(started, flooded) {
          open.delete(line)
          if (!started) finish({ how: 'failed', problem: 'not found', words: WORDS['not found'] })
          else finish({ how: 'broken off', problem: 'child died', words: flooded ? 'Codex sent more in one piece than is taken, so it was ended here.' : WORDS['child died'] })
        },
      })
      open.add(line)
      // Anything asked of it, while the answer is still wanted.
      const call = async (method: Parameters<Line['ask']>[0], params: unknown): Promise<Fields> => {
        const said = await line.ask(method, params, times.ask).catch((e: unknown) => {
          if (over) throw new Stop()
          throw e
        })
        if (over) throw new Stop()
        return said
      }

      const hello = await call('initialize', { clientInfo: { name: 'centimanus', title: 'Centimanus', version: '0' }, capabilities: { experimentalApi: true, requestAttestation: false } })
      const version = versionIn(hello.userAgent)
      if (version !== CODEX_VERSION) fail('other version', `This Codex is ${version}. This was written for ${CODEX_VERSION}, and nothing was sent.`)
      line.tell('initialized')

      const account = await call('account/read', { refreshToken: false })
      if (!account.account && account.requiresOpenaiAuth !== false) fail('not signed in')
      // A thread that is known to be of another sign-in is never gone on with. The person may have said to go on
      // where it cannot be told, and that is no yes to another. Of a thread that never said enough they were asked
      // before this began, unless it was made since the start.
      const who = signInIn(account), its = ask.thread?.account
      if (its !== undefined && isOther(its, who)) fail('thread moved on', otherAccount('Codex'))
      if (isWhole(its) && !isWhole(who) && !ask.goOn) fail('account not known')
      // Not every account has windows to read. One that says nothing is not held back here.
      const limits = await call('account/rateLimits/read', null).catch((e: unknown) => {
        if (e instanceof Answered) return {}
        throw e
      })
      const full = noRoom(limits, now())
      if (full) fail('no room', full)

      const settings = await call('config/read', { includeLayers: false, cwd: o.folder }).catch((e: unknown): never => {
        if (e instanceof Answered) return fail('limits not taken')
        throw e
      })
      const servers = Object.keys(record(record(settings.config).mcp_servers))
      const common = {
        model: MODEL, cwd: o.folder, approvalPolicy: 'never', sandbox: 'read-only', developerInstructions: INSTRUCTIONS,
        config: { model_reasoning_effort: EFFORT, ...(servers.length ? { mcp_servers: Object.fromEntries(servers.map((s) => [s, { enabled: false }])) } : {}) },
      }

      const env = { ...envOf(o.env ?? process.env), CENTIMANUS_DATA: o.data }
      const mine = hold = askHold(o.hold, { cwd: o.folder, env, ms: times.hold, now })
      holds.add(mine)
      void mine.gone.then(() => holds.delete(mine))
      void line.gone.then(() => mine.end())
      const may = await mine.may
      if (over) throw new Stop()
      if (!may.ok) return fail('no room', may.words)
      held = true
      void mine.gone.then(() => {
        if (over) return
        if (sent) tell.note('hold lost', 'The engine stopped counting this call before its answer was over. The answer goes on.')
        else finish({ how: 'failed', problem: 'no room', words: unasked('it stopped holding the call') })
      })

      let how: 'new' | 'resumed' = 'resumed'
      let got: Fields | null = null
      if (ask.thread) {
        got = await call('thread/resume', { threadId: ask.thread.id, excludeTurns: true, ...common }).catch((e: unknown) => {
          if (!(e instanceof Answered)) throw e
          const problem = lostThread(e, ask.thread!.id)
          // A thread that no message is known to have reached holds nothing, so nothing is lost with it.
          return problem === 'thread gone' && ask.thread!.last === null ? null : fail(problem, saying(problem, problem === 'turn failed' ? e.message : ''))
        })
      }
      if (!got) {
        how = 'new'
        got = await call('thread/start', { ...common, ephemeral: false, environments: [], threadSource: 'centimanus-talk', dynamicTools: TOOLS })
      }
      const t = record(got.thread)
      const sandbox = record(got.sandbox)
      if (typeof t.id !== 'string' || !t.id || !Number.isSafeInteger(t.createdAt)) return fail('turn failed')
      if (got.approvalPolicy !== 'never' || sandbox.type !== 'readOnly' || sandbox.networkAccess !== false || list(t.environments).length) fail('limits not taken')

      if (how === 'resumed') {
        const kept = ask.thread!
        const earlier = kept.createdAt - (t.createdAt as number)
        if (t.id !== kept.id || earlier < 0 || earlier > MADE_IN) fail('thread moved on')
        const page = await call('thread/turns/list', { threadId: kept.id, limit: ask.unsure.length + 1, sortDirection: 'desc', itemsView: 'summary' })
        // Turns of ours that we never heard were taken are known by the name we gave the message.
        const ours = (v: unknown): boolean => list(record(v).items).map(record).some((i) => i.type === 'userMessage' && ask.unsure.includes(i.clientId as string))
        const newest = list(page.data).find((v) => record(v).id === kept.last || !ours(v))
        if ((newest === undefined ? null : record(newest).id) !== kept.last) fail('thread moved on')
      }
      thread = t.id
      // And its call is not counted beside the next one.
      const both = Promise.all([line.gone, mine.gone]).then(() => {})
      holding.set(t.id, both)
      void both.then(() => {
        if (holding.get(t.id as string) === both) holding.delete(t.id as string)
      })
      tell.thread(how, { id: t.id, createdAt: how === 'resumed' ? ask.thread!.createdAt : t.createdAt as number, tool: TOOL }, { model: MODEL, effort: EFFORT, version, account: who })
      const sources = list(got.instructionSources).length
      if (sources) tell.note('loaded instructions', `Codex also loaded ${sources} instruction ${sources === 1 ? 'file' : 'files'} of its own, and they are shared with the message.`)
      if (typeof got.model === 'string' && got.model !== MODEL) tell.note('another model', `${scrub(got.model)} answers, not ${MODEL}.`)
      if (over) return

      sent = true
      alive()
      const begun = await call('turn/start', {
        threadId: t.id, clientUserMessageId: ask.name, input: [{ type: 'text', text: ask.shared, text_elements: [] }],
        environments: [], cwd: o.folder, model: MODEL, effort: EFFORT, approvalPolicy: 'never', sandboxPolicy: { type: 'readOnly', networkAccess: false },
      })
      took(record(begun.turn).id)
    }

    void go().catch((e: unknown) => {
      if (over || e instanceof Stop) return
      if (e instanceof Answered) finish({ how: 'failed', problem: 'turn failed', words: saying('turn failed', e.message) })
      else finish({ how: 'broken off', problem: 'no answer', words: WORDS['no answer'] }, true)
    })

    return {
      cancel() {
        cancelled = true
        if (!sent) finish({ how: 'cancelled' })
        else interrupt()
      },
      abandon: () => leave(true),
    }
  }

  return {
    id: 'codex', name: 'Codex', kind: 'model', at: 'OpenAI', model: MODEL, goes: GOES,
    get scope() { return scope() },
    can: { propose: true, stop: true, resume: true, account: true },
    ready() {
      const found = o.program()
      return found.ok ? { ready: true } : { ready: false, why: found.words ?? WORDS[found.problem] }
    },
    send,
    async close() {
      // The programs first: a call is counted until its program has gone.
      for (const these of [open, holds]) await endAll(these)
    },
  }
}
