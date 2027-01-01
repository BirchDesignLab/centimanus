import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { createCost } from './cost.ts'
import type { DesktopIndex } from './desktop.ts'
import { digest } from './digest.ts'
import { ENGINE_RUN_ID } from './engine.ts'
import type { EngineRuns } from './engine-runs.ts'
import { PRICES } from './prices.ts'
import { transcripts } from './reads.ts'
import { repoLookup } from './repo.ts'
import { createRoom, engineRoom, setInput } from './room.ts'
import type { Room } from './room.ts'
import { readLeft } from './left.ts'
import type { Reads } from './reads.ts'
import { createRuns, RUN_ID } from './runs.ts'
import type { RunsSource } from './runs.ts'
import type { Store } from './store.ts'
import { noState, talkInput } from './talk.ts'
import type { Talk, TalkAnswer } from './talk.ts'
import { aheadInput } from './ahead.ts'
import type { AheadGo } from './ahead.ts'
import { actInput, lookInput, startInput } from './go.ts'
import { planInput } from './plan-in.ts'
import type { Go, HookEvent, KeyCheck, PlanIn, TrailKind, Wire, WireAnswer, Work } from './types.ts'
import { agentsOf, buildDetail, buildInbox, claimedBy, followedBy, HEADLESS_GRACE_MS, PERMISSION_GRACE_MS, QUEUED_GRACE_MS, toRow } from './view.ts'
import type { ViewContext } from './view.ts'
import { answerInput } from './wire.ts'
import { workName } from './work.ts'

export interface AppOptions {
  store: Store
  desktop: DesktopIndex
  token: string
  webRoot: string
  now?: () => number
  log?: (line: string) => void
  // Where transcripts are read: the server's one queue unless given.
  reads?: Reads
  // A session's workflow runs: read from their folders through that queue unless given.
  runs?: RunsSource
  // The engine's runs, read from their own folders. Absent: none are read.
  engine?: EngineRuns
  // The data folder in use and why, shown in /api/health. Absent: not shown.
  data?: { dir: string; why: string }
  // The room on the page: read and changed through the engine as a child process. A test puts a stub here.
  room?: Room
  // Whether a pairing key is the one, for a limit changed from the page. Absent: none is.
  key?: KeyCheck
  // The Codex threads not yet read whole, from the loop that reads them. Absent: none.
  unread?: () => ReadonlySet<string>
  // The wire on the page: read and answered through its own command as a child process. Absent: none
  // is read and the page draws nothing of it.
  wire?: Wire
  // A build on the page: the programs and where each stands, read through the atlas as a child process.
  // Absent: none is read.
  work?: Work
  // What starts a step, answers a run and records your word, from a paired browser. Absent: nothing does.
  go?: Go
  // One yes to several steps of a build. Absent: there is none.
  ahead?: AheadGo
  // What looks at a plan and keeps it as a program, from a paired browser. Absent: nothing does.
  planIn?: PlanIn
  // The conversations of the canvas, had by a child process that starts when a page first asks. Absent:
  // nobody answers.
  talk?: Talk
}

export interface App {
  server: http.Server
  // Tells every open inbox that something changed.
  notify(): void
  close(): Promise<void>
}

const MAX_HOOK_BYTES = 8 * 1024 * 1024
const MAX_API_BYTES = 64 * 1024
// A post from the engine carries a run id and nothing else.
const MAX_ENGINE_BYTES = 1024
// A message, and the whole design that goes with it (`LONGEST_DESIGN` in talk/src/shared.ts, in characters).
const MAX_TALK_BYTES = 1024 * 1024
// A page that listens to a conversation and takes nothing of what waits for it for this long is let go.
// It comes back by itself. A size would not do: a whole conversation is given at once, also to a page
// that reads.
export const TALK_IDLE_MS = 15_000
// A session opens on its newest few events worth reading first. Everything else is a page away.
const TRAIL_KINDS = ['you', 'turn', 'need', 'agent', 'tool'] as const
const TRAIL_KEY: readonly TrailKind[] = ['you', 'turn', 'need']
const TRAIL_FIRST = 8
// Notices that a read changed an answer reach open pages at most this often.
export const READ_NOTICE_MS = 250

// The wire when none is given: not in use.
const NO_WIRE: Wire = {
  version: () => 0,
  view: () => ({ known: true, used: false, at: 0, hands: [], claims: [], refusals: [], asks: [], answered: [], messages: [], more: { messages: 0, refusals: 0, asks: 0, answered: 0 } }),
  tick: () => {},
  answer: async () => ({ ok: false, error: 'this server reads no wire', key: false }),
}

// The builds when no reader is given: none is read.
const NOT_READ_WORK = { known: false, at: 0, reason: 'this server reads no work' } as const
const NO_WORK: Work = { programs: async () => NOT_READ_WORK, program: async () => NOT_READ_WORK }

const GO_FAILED = 'the inbox failed at this. Look at the inbox before you try again'
const none = async () => ({ ok: false, error: 'this server starts nothing', key: false, began: 'no' }) as const
const NO_GO: Go = { look: none, start: none, stop: none, clear: none, done: none, rule: none }
const NO_AHEAD: AheadGo = { look: none, start: none, stop: none, read: () => null }
const noPlan = async () => ({ ok: false, error: 'this server keeps no plan', key: false, kept: 'no' }) as const
const NO_PLAN_IN: PlanIn = { look: noPlan, keep: noPlan }

const TALK_STATUS: Record<string, number> = { 'bad request': 400, 'no conversation': 404, stopped: 503 }
const talkStatus = (a: TalkAnswer): number => (a.ok ? 200 : (TALK_STATUS[a.code] ?? 422))

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

const PAGE_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
}

export function createApp(o: AppOptions): App {
  const now = o.now ?? (() => Date.now())
  const log = o.log ?? (() => {})
  const clients = new Set<http.ServerResponse>()
  // Pages that listen to a conversation, each with how it is given something. They are told of it and of nothing else.
  const listening = new Map<http.ServerResponse, (text: string) => void>()
  const talk = o.talk
  const timers = new Set<NodeJS.Timeout>()
  const reads = o.reads ?? transcripts
  const runs = o.runs ?? createRuns({ store: o.store, reads, now, engine: o.engine })
  let revision = 0
  let dropped = 0
  // Posts to a posting address with a token that is not the current one: a hook installed before
  // the token changed, or a probe. Counted apart from a body that was dropped.
  let staleToken = 0
  let notice: NodeJS.Timeout | null = null

  const notify = (): void => {
    revision += 1
    for (const res of clients) res.write(`data: ${revision}\n\n`)
  }

  // A change that only time brings: a grace period running out.
  const notifyLater = (ms: number): void => {
    const t = setTimeout(() => {
      timers.delete(t)
      notify()
    }, ms)
    t.unref()
    timers.add(t)
  }

  // A read that changed an answer. However many come in a burst, open pages hear once.
  const stopHearing = reads.onChange(() => {
    if (notice) return
    notice = setTimeout(() => {
      notice = null
      notify()
    }, READ_NOTICE_MS)
    notice.unref()
  })

  const cost = createCost(PRICES, reads)
  const engine = o.engine
  const room = o.room ?? createRoom({ run: engineRoom(), now })
  const key: KeyCheck = o.key ?? (async () => ({ ok: false, error: 'this server checks no key', key: false }))
  const wire = o.wire ?? NO_WIRE
  const work = o.work ?? NO_WORK
  const go = o.go ?? NO_GO
  const ahead = o.ahead ?? NO_AHEAD
  const planIn = o.planIn ?? NO_PLAN_IN
  // The wire's answer can be megabytes and every open page fetches it, on the loop the hooks post to:
  // its text is made once for each answer kept and served from there.
  let wireText: { of: WireAnswer; text: string } | null = null
  const textOfWire = (): string => {
    const view = wire.view()
    if (wireText?.of !== view) wireText = { of: view, text: JSON.stringify(view) }
    return wireText.text
  }
  const repo = repoLookup(now)
  const context = (): ViewContext => ({ now: now(), desktop: (id) => o.desktop.lookup(id), desktopKnown: o.desktop.known, cost, runs: (id) => runs.list(id), engineTouch: engine ? (id) => engine.touch(id) : undefined, repo, unread: o.unread?.() })

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      log(`error ${req.method} ${req.url}: ${err instanceof Error ? err.message : String(err)}`)
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  })

  // While someone is looking: notice when the desktop app's own records move (a session came on
  // screen, a title changed), and keep idle connections open.
  const lookAtWire = (): void => {
    try {
      wire.tick()
    } catch (err) {
      log(`error reading the wire: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  const watch = setInterval(() => {
    if (clients.size === 0) return
    lookAtWire()
    if (o.desktop.refresh(now(), 2000)) notify()
  }, 2500)
  watch.unref()
  const keepAlive = setInterval(() => {
    for (const res of clients) res.write(': keep\n\n')
    for (const give of [...listening.values()]) give(': keep\n\n')
  }, 20_000)
  keepAlive.unref()

  // Only this machine, by this address. A page elsewhere that points a hostname at 127.0.0.1
  // arrives with its own Host and is refused.
  const hostOk = (host: string | undefined): boolean => {
    const address = server.address() as AddressInfo | null
    if (!address || !host) return false
    return host === `127.0.0.1:${address.port}` || host === `localhost:${address.port}` || host === `[::1]:${address.port}`
  }

  const sameSite = (req: http.IncomingMessage): boolean => {
    const site = req.headers['sec-fetch-site']
    if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') return false
    const origin = req.headers.origin
    if (typeof origin === 'string') {
      try {
        if (!hostOk(new URL(origin).host)) return false
      } catch {
        return false
      }
    }
    return true
  }

  const tokenOk = (given: string): boolean => {
    const a = Buffer.from(given)
    const b = Buffer.from(o.token)
    return a.length === b.length && crypto.timingSafeEqual(a, b)
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://local')
    const p = url.pathname
    // The two posting addresses first, ahead of the host check below. A wrong Host, method or token
    // gets the same empty 200 as a good post, at once, with the body unread and nothing journaled,
    // so a sender learns nothing from the answer and no hook ever sees a refusal.
    const posting = p.startsWith('/hook/') ? 'hook' : p.startsWith('/engine/') ? 'engine' : null
    if (posting) {
      if (!hostOk(req.headers.host) || req.method !== 'POST') return nothing(res)
      if (!tokenOk(p.slice(posting.length + 2))) {
        staleToken += 1
        return nothing(res)
      }
      return posting === 'hook' ? hook(req, res) : look(req, res)
    }
    if (!hostOk(req.headers.host)) return json(res, 403, { error: 'this address is not served' })
    if (p.startsWith('/api/')) {
      if (!sameSite(req)) return json(res, 403, { error: 'cross-site requests are refused' })
      return api(req, res, p)
    }
    if (req.method === 'GET' || req.method === 'HEAD') return page(req, res, p)
    json(res, 405, { error: 'method not allowed' })
  }

  // Where Claude Code posts its hook events.
  //
  // Whatever arrives, the answer is an empty 200. To Claude Code that reads as "no opinion", so
  // this endpoint can never allow or refuse a tool call, answer a prompt, or hold a turn open.
  // Reached only by a POST to this machine's own address with the right token.
  async function hook(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const body = await readBody(req, MAX_HOOK_BYTES)
    res.writeHead(200, { 'content-length': '0' }).end()
    let e: HookEvent | null = null
    try {
      e = body === null ? null : (JSON.parse(body) as HookEvent)
    } catch {
      e = null
    }
    // The inbox's own marks and an engine run's lines are journaled by the inbox alone, never from a post here.
    if (!e || typeof e !== 'object' || typeof e.session_id !== 'string' || !e.session_id || typeof e.hook_event_name !== 'string' || e.hook_event_name.startsWith('Inbox.') || e.hook_event_name.startsWith('Engine.') || e.hook_event_name.startsWith('Codex.')) {
      dropped += 1
      return
    }
    o.store.ingest(e, 'claude-code', now())
    notify()
    if (e.hook_event_name === 'PermissionRequest') notifyLater(PERMISSION_GRACE_MS + 100)
    if (e.hook_event_name === 'Stop') {
      notifyLater(QUEUED_GRACE_MS + 100)
      notifyLater(HEADLESS_GRACE_MS + 100)
    }
  }

  // Where the engine says "look now". The post carries a run id and nothing else, and the answer
  // is an empty 200 whatever arrives: the engine never waits on it and learns nothing from it.
  // The id is looked up among the runs registered in the inbox's own folder, as listed; nothing
  // from the address or the body is joined to a path. A post that is lost costs one period.
  async function look(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const body = await readBody(req, MAX_ENGINE_BYTES)
    res.writeHead(200, { 'content-length': '0' }).end()
    if (body === null || !engine) return
    let id: unknown
    try {
      id = (JSON.parse(body) as { runId?: unknown }).runId
    } catch {
      return
    }
    if (typeof id !== 'string') return
    try {
      engine.look(id)
    } catch (err) {
      log(`error reading run: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  async function api(req: http.IncomingMessage, res: http.ServerResponse, p: string): Promise<void> {
    if (p === '/api/inbox' && req.method === 'GET') {
      o.desktop.refresh(now())
      return json(res, 200, { ...buildInbox(o.store.all(), context(), revision), wire: wire.version() })
    }
    // What happened since the page was last in front. Only the page's own post moves "last looked".
    if (p === '/api/since') {
      if (req.method !== 'GET') return json(res, 405, { error: 'get only' })
      o.desktop.refresh(now())
      const at = now()
      const since = o.store.looked()
      // A seat's hook session belongs to its engine run: the inbox shows it under the run, so the digest does not count it twice.
      const c: ViewContext = { now: at, desktop: (id) => o.desktop.lookup(id), desktopKnown: o.desktop.known, claimed: claimedBy(o.store.all()), unread: o.unread?.() }
      const sessionOf = (id: string): { project: string; title: string; firstEventAt: number } | null => {
        const s = o.store.get(id)
        const row = s ? toRow(s, c) : null
        return s && row && row.firstClass ? { project: row.project, title: row.title, firstEventAt: s.firstEventAt } : null
      }
      return json(res, 200, digest(since === null ? [] : o.store.eventsSince(since), { since, now: at, sessionOf }))
    }
    if (p === '/api/looked') {
      if (req.method !== 'POST') return json(res, 405, { error: 'post only' })
      if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, 415, { error: 'json only' })
      await readBody(req, MAX_API_BYTES)
      const looked = now()
      o.store.setLooked(looked)
      return json(res, 200, { ok: true, looked })
    }
    // The room: each vendor's sign-in, windows, limits and reserves, as the engine says them. The page
    // shows what is needed and starts no login. A room that is not known is an answer, never an error.
    if (p === '/api/room') {
      if (req.method !== 'GET') return json(res, 405, { error: 'get only' })
      return json(res, 200, await room.read())
    }
    // One limit or reserve changed, through the engine's own `room --set`: what a paired browser may do, by
    // the same check as its other acts below, and the key before the engine is started. The body is checked
    // against a fixed list and the spec is built from the checked parts.
    if (p === '/api/room/set') return theirs(req, res, setInput, async (i) => {
      const checked = await key(i.pairing)
      return checked.ok ? room.set(i.spec) : checked
    })
    // The wire: who is on it, what each holds, what they say and what they ask. Answered at once from
    // what is kept.
    if (p === '/api/wire') {
      if (req.method !== 'GET') return json(res, 405, { error: 'get only' })
      return jsonText(res, 200, textOfWire())
    }
    // What a paired browser may do: answer an ask on the wire, look at a start and make it, stop a run,
    // see to one that died, and record a done or a ruling. All of them are held to the same (theirs), and each checks the key.
    if (p === '/api/wire/answer') return theirs(req, res, answerInput, (i) => wire.answer(i), { error: 'the wire could not answer' })
    if (p === '/api/go/look') return theirs(req, res, lookInput, (i) => go.look(i))
    if (p === '/api/go/start') return theirs(req, res, startInput, (i) => go.start(i), { error: GO_FAILED, began: 'not known' })
    if (p === '/api/go/stop') return theirs(req, res, actInput.stop, (i) => go.stop(i))
    if (p === '/api/go/clear') return theirs(req, res, actInput.clear, (i) => go.clear(i))
    // Several steps by one yes (ahead.ts), and where that stands: read with no key, as the builds are.
    if (p === '/api/ahead') return req.method === 'GET' ? json(res, 200, { now: now(), ahead: ahead.read() }) : json(res, 405, { error: 'get only' })
    if (p === '/api/ahead/look') return theirs(req, res, aheadInput.look, (i) => ahead.look(i))
    if (p === '/api/ahead/start') return theirs(req, res, startInput, (i) => ahead.start(i))
    if (p === '/api/ahead/stop') return theirs(req, res, aheadInput.stop, (i) => ahead.stop(i))
    if (p === '/api/work/done') return theirs(req, res, actInput.done, (i) => go.done(i))
    if (p === '/api/work/rule') return theirs(req, res, actInput.rule, (i) => go.rule(i))
    // And look at a plan and keep it as a program. The look reads a file of this machine, so it is held to the same.
    if (p === '/api/plan/look') return theirs(req, res, planInput.look, (i) => planIn.look(i))
    if (p === '/api/plan/keep') return theirs(req, res, planInput.keep, (i) => planIn.keep(i), { error: GO_FAILED, kept: 'not known' })
    // A build: the programs the records keep, and where each step of one stands, as the atlas says
    // (work.ts). The names are checked here, before a child sees them. A read that did not work is an
    // answer, as the room's is.
    if (p === '/api/work' || p === '/api/work/program') {
      if (req.method !== 'GET') return json(res, 405, { error: 'get only' })
      if (p === '/api/work') return json(res, 200, await work.programs())
      const q = new URL(req.url ?? '/', 'http://local').searchParams
      const project = workName(q.get('project'))
      const name = workName(q.get('name'))
      if (project === null || name === null) return json(res, 400, { error: '"project" and "name" are each 1 to 200 characters, with no control characters, and do not start with "-"' })
      return json(res, 200, await work.program(project, name, q.get('fresh') === '1'))
    }
    if (p === '/api/talk' || p.startsWith('/api/talk/')) return talking(req, res, p)
    if (p === '/api/health' && req.method === 'GET') {
      return json(res, 200, { ok: true, revision, dropped, staleToken, watching: clients.size, desktopKnown: o.desktop.known, data: o.data ?? null, ...o.store.stats() })
    }
    if (p === '/api/stream' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive' })
      res.write(`retry: 2000\ndata: ${revision}\n\n`)
      clients.add(res)
      req.on('close', () => clients.delete(res))
      lookAtWire()
      return
    }
    // One journaled event, whole: what a row of the trail opens to.
    const ev = /^\/api\/events\/(\d{1,15})$/.exec(p)
    if (ev) {
      if (req.method !== 'GET') return json(res, 405, { error: 'get only' })
      const found = o.store.event(Number(ev[1]))
      return found ? json(res, 200, found) : json(res, 404, { error: 'no such event' })
    }
    // A session's runs, and one run by the name of one of its own run folders. GET only.
    const r = /^\/api\/sessions\/([\w-]{1,80})\/runs(?:\/([^/]*))?$/.exec(p)
    if (r) {
      const id = r[1] ?? ''
      if (!o.store.get(id)) return json(res, 404, { error: 'no such session' })
      if (req.method !== 'GET') return json(res, 405, { error: 'get only' })
      if (r[2] === undefined) return json(res, 200, runs.list(id))
      const run = RUN_ID.test(r[2]) || ENGINE_RUN_ID.test(r[2]) ? runs.get(id, r[2]) : null
      return run ? json(res, 200, run) : json(res, 404, { error: 'no such run' })
    }
    const m = /^\/api\/sessions\/([\w-]{1,80})(?:\/(seen|unseen|snooze|forget|trail|left))?$/.exec(p)
    if (!m) return json(res, 404, { error: 'not found' })
    const id = m[1] ?? ''
    const action = m[2]
    const state = o.store.get(id)
    if (!state) return json(res, 404, { error: 'no such session' })

    if (!action) {
      if (req.method !== 'GET') return json(res, 405, { error: 'get only' })
      o.desktop.refresh(now())
      const c = context()
      // A thread's row counts its helpers, which are sessions of their own.
      const detail = buildDetail(state, { ...c, followed: followedBy(o.store.all()), agents: agentsOf(o.store.all(), c.now, c.unread) }, o.store.trailPage(id, { limit: TRAIL_FIRST, kinds: TRAIL_KEY }).items, o.store.trailCounts(id))
      return detail ? json(res, 200, detail) : json(res, 404, { error: 'no such session' })
    }

    // What an engine run left to be ruled on, read from its own folder now. A result that cannot be read is an answer.
    if (action === 'left') {
      if (req.method !== 'GET') return json(res, 405, { error: 'get only' })
      if (!state.engine) return json(res, 404, { error: 'no such engine run' })
      const reg = engine?.registration(id) ?? null
      return json(res, 200, reg ? await readLeft(state.engine, reg.runDir) : { known: false, why: 'its folder is not known here' })
    }

    // A page of the trail: ?kinds=you,turn&before=<event id>&limit=50. No kinds means every kind.
    if (action === 'trail') {
      if (req.method !== 'GET') return json(res, 405, { error: 'get only' })
      const q = new URL(req.url ?? '/', 'http://local').searchParams
      const kinds = (q.get('kinds') ?? '').split(',').filter((k): k is TrailKind => (TRAIL_KINDS as readonly string[]).includes(k))
      const before = Number(q.get('before'))
      const limit = Number(q.get('limit'))
      return json(res, 200, o.store.trailPage(id, { kinds: kinds.length ? kinds : undefined, before: Number.isFinite(before) && before > 0 ? before : undefined, limit: Number.isFinite(limit) && limit > 0 ? limit : 50 }))
    }

    // A browser sends this content type across sites only after asking first, and nothing here answers.
    if (req.method !== 'POST') return json(res, 405, { error: 'post only' })
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, 415, { error: 'json only' })
    const raw = await readBody(req, MAX_API_BYTES)
    let input: Record<string, unknown> = {}
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : {}
      if (parsed && typeof parsed === 'object') input = parsed as Record<string, unknown>
    } catch {
      return json(res, 400, { error: 'unreadable json' })
    }
    const at = now()
    if (action === 'seen') o.store.ingest({ hook_event_name: 'Inbox.Seen', session_id: id }, 'inbox', at)
    else if (action === 'unseen') o.store.ingest({ hook_event_name: 'Inbox.Unseen', session_id: id }, 'inbox', at)
    else if (action === 'forget') o.store.ingest({ hook_event_name: 'Inbox.Forget', session_id: id }, 'inbox', at)
    else {
      const minutes = typeof input.minutes === 'number' && Number.isFinite(input.minutes) ? Math.max(0, Math.min(1440, input.minutes)) : 60
      const until = minutes === 0 ? 0 : at + minutes * 60_000
      o.store.ingest({ hook_event_name: 'Inbox.Snooze', session_id: id, until }, 'inbox', at)
      if (until) notifyLater(until - at + 100)
    }
    notify()
    json(res, 200, { ok: true })
  }

  // A post that is somebody's own word, by the pairing key in its body. The browser has to say that the page
  // itself sent it: a header that is missing is refused too, not only a wrong one. That stops no program,
  // which types what it likes: the key does, and the wire checks it. Nothing of the body is logged.
  async function theirs<T>(req: http.IncomingMessage, res: http.ServerResponse, read: (body: unknown) => { input: T } | { error: string }, act: (input: T) => Promise<{ ok: boolean }>, broke: object = { error: GO_FAILED }): Promise<void> {
    if (req.method !== 'POST') return json(res, 405, { error: 'post only' })
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, 415, { error: 'json only' })
    if (req.headers['sec-fetch-site'] !== 'same-origin') return json(res, 403, { error: 'only the page itself does this' })
    const raw = await readBody(req, MAX_API_BYTES)
    if (raw === null) return json(res, 413, { error: 'too large' })
    let body: unknown
    try {
      body = JSON.parse(raw)
    } catch {
      return json(res, 400, { error: 'unreadable json' })
    }
    const asked = read(body)
    if ('error' in asked) return json(res, 400, { error: asked.error })
    const done = await act(asked.input).catch(() => ({ ok: false, key: false, ...broke }))
    return json(res, done.ok ? 200 : 422, done)
  }

  // A conversation with whoever answers on the canvas. A post is held to the same as an answer on the
  // wire: the browser has to say that the page itself sent it. The body is cut down to the fields a page
  // may name, and nothing of it is logged. All else is the child's to decide. A look is a read, but it
  // starts programs, so it too is for the page itself and nobody else.
  async function talking(req: http.IncomingMessage, res: http.ServerResponse, p: string): Promise<void> {
    const q = new URL(req.url ?? '/', 'http://local').searchParams
    const where = { project: q.get('project'), conversation: q.get('conversation') }
    const nobody: TalkAnswer = { ok: false, code: 'nobody', error: 'Nobody answers here.' }
    const reply = (a: TalkAnswer): void => json(res, talkStatus(a), a)
    if (p === '/api/talk' && req.method === 'POST') {
      if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, 415, { error: 'json only' })
      if (req.headers['sec-fetch-site'] !== 'same-origin') return json(res, 403, { error: 'only the page itself talks' })
      const raw = await readBody(req, MAX_TALK_BYTES)
      if (raw === null) return json(res, 413, { error: 'too large' })
      let body: unknown
      try {
        body = JSON.parse(raw)
      } catch {
        return json(res, 400, { error: 'unreadable json' })
      }
      const input = talkInput(body)
      if ('error' in input) return reply({ ok: false, code: 'bad request', error: input.error })
      return reply(talk ? await talk.ask(input.asked) : nobody)
    }
    if (p !== '/api/talk' && p !== '/api/talk/state' && p !== '/api/talk/look' && p !== '/api/talk/stream') return json(res, 404, { error: 'not found' })
    if (req.method !== 'GET') return json(res, 405, { error: p === '/api/talk' ? 'get or post only' : 'get only' })
    if (p === '/api/talk/look') {
      if (req.headers['sec-fetch-site'] !== 'same-origin') return json(res, 403, { error: 'only the page itself looks' })
      return reply(talk ? await talk.ask({ do: 'look', ...(q.has('provider') ? { provider: q.get('provider') } : {}) }) : nobody)
    }
    if (p === '/api/talk/state') return reply(talk ? await talk.ask({ do: 'state' }) : noState(nobody.error))
    if (!talk) return reply(nobody)
    if (p === '/api/talk') return reply(await talk.ask({ do: 'kept', ...where }))

    // Every line after one, then those to come. A browser that lost the connection asks again with the
    // number of the last line it had, which goes before the one in the address.
    const last = [req.headers['last-event-id'], q.get('after'), '0'].find((v) => typeof v === 'string' && /^\d{1,9}$/.test(v))
    let stop = (): void => {}
    let left = false
    const begin = (): void => {
      if (res.headersSent) return
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive' })
      res.write('retry: 2000\n\n')
    }
    // What was given to the page and not yet taken, and the wait for it to take some.
    let waits = 0
    let idle: NodeJS.Timeout | undefined
    const look = (): void => {
      clearTimeout(idle)
      if (waits && !left) idle = setTimeout(() => res.destroy(), TALK_IDLE_MS)
    }
    const give = (text: string): void => {
      if (left || res.writableEnded) return
      if (!waits++) look()
      res.write(text, () => {
        waits--
        look()
      })
    }
    res.on('close', () => {
      left = true
      look()
      listening.delete(res)
      stop()
    })
    const followed = await talk.follow({ ...where, after: Number(last) }, {
      line(text) {
        if (left || res.writableEnded) return
        begin()
        give(`id: ${/^\{"line":(\d+)/.exec(text)?.[1] ?? ''}\ndata: ${text}\n\n`)
      },
      gone(why) {
        if (left || res.writableEnded) return
        begin()
        res.end(`event: gone\ndata: ${JSON.stringify({ why })}\n\n`)
      },
    })
    if (!followed.ok) return left || res.headersSent ? undefined : reply(followed)
    stop = followed.stop
    if (left) return stop()
    begin()
    listening.set(res, give)
  }

  async function page(req: http.IncomingMessage, res: http.ServerResponse, p: string): Promise<void> {
    let rel: string
    try {
      rel = decodeURIComponent(p)
    } catch {
      return json(res, 400, { error: 'bad path' })
    }
    if (!fs.existsSync(path.join(o.webRoot, 'index.html'))) {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', ...PAGE_HEADERS })
      res.end('The interface is not built yet. Run: npm run build\n')
      return
    }
    let file = path.join(o.webRoot, rel === '/' ? 'index.html' : rel)
    if (file !== o.webRoot && !file.startsWith(o.webRoot + path.sep)) return json(res, 403, { error: 'outside the interface' })
    let stat = fs.statSync(file, { throwIfNoEntry: false })
    if (!stat || !stat.isFile()) {
      // An address inside the app, not a file: the app works it out.
      if (path.extname(rel)) return json(res, 404, { error: 'not found' })
      file = path.join(o.webRoot, 'index.html')
      stat = fs.statSync(file)
    }
    const fixed = p.startsWith('/assets/')
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'content-length': String(stat.size),
      'cache-control': fixed ? 'public, max-age=31536000, immutable' : 'no-cache',
      ...PAGE_HEADERS,
    })
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    fs.createReadStream(file).pipe(res)
  }

  return {
    server,
    notify,
    close: () =>
      new Promise((resolve) => {
        clearInterval(watch)
        clearInterval(keepAlive)
        stopHearing()
        if (notice) clearTimeout(notice)
        for (const t of timers) clearTimeout(t)
        for (const res of [...clients, ...listening.keys()]) res.end()
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}

// The answer of a posting address: an empty 200, and nothing else.
function nothing(res: http.ServerResponse): void {
  res.writeHead(200, { 'content-length': '0' }).end()
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  jsonText(res, status, JSON.stringify(body))
}

// A body that is already JSON.
function jsonText(res: http.ServerResponse, status: number, text: string): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': String(Buffer.byteLength(text)), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  res.end(text)
}

// The body as text, or null when it is larger than allowed. The rest is still read off the wire
// so the sender is never left hanging.
function readBody(req: http.IncomingMessage, max: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let over = false
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > max) {
        over = true
        chunks.length = 0
      } else if (!over) chunks.push(c)
    })
    req.on('end', () => resolve(over ? null : Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}
