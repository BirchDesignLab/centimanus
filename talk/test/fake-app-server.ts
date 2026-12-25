// Not Codex: a stand-in for `codex app-server`, written from the schema of the version the adapter is
// for. It asks no model and opens no connection. It is given a folder:
//   plan.json     what it does, written by the test (`Plan`)
//   go            made by the test: an answer that is held for it (`wait`) is given
//   threads.json  the threads it knows, so a later process can go on with one
//   heard.jsonl   everything it was told, with how it was started, for the test to read
//
// A thread has one process at a time, as with the real one: a hold the system lets go when it ends.
// It ends when its input closes, as the real one does.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export type Step =
  | { told: string; params: Record<string, unknown> }
  | { delta: string; item?: string }
  | { call: string; args: unknown; over?: Record<string, unknown> }
  | { ask: string; params?: Record<string, unknown> }
  | { end: 'completed' | 'interrupted' | 'failed'; error?: unknown }
  | { until: 'interrupt' }
  | { die: true }
  | { raw: string }
  /** Nine megabytes with no line end. */
  | { flood: true }
  /** Starts a process of its own, which stays until what it is connected to closes. Detached, or Node itself would end it with this one. */
  | { child: string }

export type Plan = {
  /**
   * What a method is answered with in place of what it would be, or what goes wrong with it. `first` is
   * told before the answer, and `wait` holds the answer until the test lets it go.
   */
  on?: Record<string, { first?: { told: string; params: Record<string, unknown> }[]; wait?: true; result?: unknown; over?: Record<string, unknown>; error?: { message: string }; die?: true; silent?: true }>
  /** What happens in a turn. */
  turn?: Step[]
  /** What a stop does: it ends the turn, says that there is none to end, nothing at all, or the turn goes on to its next steps. */
  interrupt?: 'ends' | 'over' | 'deaf' | 'goes on'
  /** It does not go when its input closes. */
  stays?: true
}

type Thread = { id: string; createdAt: number; turns: { id: string; client: string }[] }
type Message = { id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown }

function main(dir: string): void {
  const at = (name: string): string => path.join(dir, name)
  const plan = JSON.parse(fs.readFileSync(at('plan.json'), 'utf8')) as Plan
  const threads = (): Record<string, Thread> => (fs.existsSync(at('threads.json')) ? (JSON.parse(fs.readFileSync(at('threads.json'), 'utf8')) as Record<string, Thread>) : {})
  const keep = (t: Thread): void => fs.writeFileSync(at('threads.json'), JSON.stringify({ ...threads(), [t.id]: t }))
  const note = (v: unknown): void => fs.appendFileSync(at('heard.jsonl'), `${JSON.stringify(v)}\n`)
  const put = (v: unknown): void => void process.stdout.write(`${JSON.stringify(v)}\n`)
  note({ started: { pid: process.pid, args: process.argv.slice(3), cwd: process.cwd(), names: Object.keys(process.env), server: process.env.CODEX_EXEC_SERVER_URL, home: process.env.CODEX_HOME } })

  let thread: Thread | null = null
  let turn = ''
  let asks = 0
  const answers = new Map<string, () => void>()
  let interrupted = (): void => {}
  const stopped = new Promise<void>((resolve) => { interrupted = resolve })

  const run = async (steps: Step[]): Promise<void> => {
    const place = { threadId: thread!.id, turnId: turn }
    const request = (method: string, params: object): Promise<void> => {
      const id = `s${++asks}`
      put({ id, method, params })
      return new Promise((resolve) => answers.set(id, resolve))
    }
    for (const s of steps) {
      if ('told' in s) put({ method: s.told, params: { ...place, ...s.params } })
      else if ('delta' in s) put({ method: 'item/agentMessage/delta', params: { ...place, itemId: s.item ?? 'i1', delta: s.delta } })
      else if ('call' in s) await request('item/tool/call', { ...place, callId: s.call, namespace: 'design', tool: 'propose', arguments: s.args, ...s.over })
      else if ('ask' in s) await request(s.ask, { ...place, ...s.params })
      else if ('end' in s) end(s.end, s.error)
      else if ('until' in s) await stopped
      else if ('raw' in s) process.stdout.write(`${s.raw}\n`)
      else if ('flood' in s) process.stdout.write('x'.repeat(9 * 1024 * 1024))
      else if ('child' in s) spawn(process.execPath, ['-e', "require('net').connect(process.argv[1]).on('error', () => {}).on('close', () => process.exit()).resume()", s.child], { detached: true, stdio: 'ignore', windowsHide: true })
      else process.exit(3)
    }
  }
  const end = (status: string, error: unknown = null): void => put({ method: 'turn/completed', params: { threadId: thread!.id, turn: { id: turn, status, error, items: [] } } })

  let held: DatabaseSync | null = null
  const holdOn = (id: string): void => {
    held = new DatabaseSync(at(`${id}.hold`), { timeout: 0 })
    try {
      held.exec('begin immediate')
    } catch {
      throw new Error(`thread ${id} already has an active writer`)
    }
  }
  const threadAnswer = (): object => ({
    thread: { id: thread!.id, createdAt: thread!.createdAt, environments: [], turns: [] }, model: 'gpt-6-luna', reasoningEffort: 'low',
    approvalPolicy: 'never', sandbox: { type: 'readOnly', networkAccess: false }, instructionSources: [],
  })

  const usual: Record<string, (p: Record<string, unknown>) => unknown> = {
    initialize: () => ({ userAgent: 'centimanus/0.177.4 (Windows 10.0; x86_64) unknown', codexHome: 'C:\\Users\\somebody\\.codex' }),
    'account/read': () => ({ account: { type: 'chatgpt', email: 'somebody@example.com', planType: 'pro', workspaceName: 'Somewhere' }, requiresOpenaiAuth: true, userId: 'user-1' }),
    'account/rateLimits/read': () => ({ ordinaryUsageAllowed: true, rateLimits: { primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1 }, secondary: null } }),
    'config/read': () => ({ config: { mcp_servers: { 'one.two': { command: 'x' }, wire: { command: 'y' } } } }),
    'thread/start': () => {
      thread = { id: `th-${Object.keys(threads()).length + 1}`, createdAt: 1000 + Object.keys(threads()).length, turns: [] }
      holdOn(thread.id)
      return threadAnswer()
    },
    'thread/resume': (p) => {
      const kept = threads()[p.threadId as string]
      if (!kept) throw new Error(`no rollout found for thread id ${String(p.threadId)}`)
      holdOn(kept.id)
      thread = kept
      return threadAnswer()
    },
    'thread/turns/list': (p) => ({ data: thread!.turns.slice().reverse().slice(0, p.limit as number).map((t) => ({ id: t.id, status: 'completed', items: [{ type: 'userMessage', id: 'u', clientId: t.client, content: [] }] })) }),
    'turn/start': (p) => {
      turn = `turn-${thread!.turns.length + 1}`
      thread!.turns.push({ id: turn, client: p.clientUserMessageId as string })
      keep(thread!)
      return { turn: { id: turn, status: 'inProgress', items: [], error: null } }
    },
  }

  const hear = (m: Message): void => {
    note(m)
    if (!m.method) {
      const waits = answers.get(String(m.id))
      answers.delete(String(m.id))
      return waits?.()
    }
    if (m.id === undefined) return
    const odd = plan.on?.[m.method] ?? {}
    if (m.method === 'turn/interrupt') {
      if (plan.interrupt === 'deaf') return
      if (plan.interrupt === 'over') return put({ id: m.id, error: { code: -32600, message: 'no active turn to interrupt' } })
      interrupted()
      if (plan.interrupt !== 'goes on') end('interrupted')
      return put({ id: m.id, result: {} })
    }
    // A turn is made before it goes wrong: that is when the message is in the thread and nobody was told.
    let result: unknown
    try {
      result = usual[m.method]?.(m.params ?? {})
    } catch (e) {
      return put({ id: m.id, error: { code: -32600, message: (e as Error).message } })
    }
    for (const f of odd.first ?? []) put({ method: f.told, params: f.params })
    const answer = (): void => {
      if (odd.die) process.exit(3)
      if (odd.silent) return
      if (odd.error) return put({ id: m.id, error: { code: -32600, ...odd.error } })
      put({ id: m.id, result: odd.result ?? { ...(result as object), ...odd.over } })
      if (m.method !== 'turn/start') return
      put({ method: 'turn/started', params: { threadId: thread!.id, turn: { id: turn, status: 'inProgress' } } })
      void run(plan.turn ?? [{ delta: 'Hello.' }, { end: 'completed' }])
    }
    const held = (): void => void (odd.wait && !fs.existsSync(at('go')) ? setTimeout(held, 5) : answer())
    held()
  }

  let rest = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (d: string) => {
    const rows = (rest + d).split('\n')
    rest = rows.pop() ?? ''
    for (const row of rows) hear(JSON.parse(row) as Message)
  })
  process.stdin.on('end', () => {
    note({ closed: true })
    if (!plan.stays) process.exit(0)
  })
  if (plan.stays) setInterval(() => {}, 60_000)
}

if (import.meta.main) {
  // Its test is given up after a minute. One that was told to stay does not outlive that by much.
  setTimeout(() => process.exit(9), 90_000).unref()
  main(process.argv[2]!)
}
