// What the tests of the page's conversations share: the conversations themselves (talk/src), on a folder of
// their own, behind a stand-in for the network that a test can cut, hold and lose answers on; somebody who
// answers when the test says so; and the browser's storage and clock, in hand. Nothing waits by the clock.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { TestContext } from 'node:test'
import type { Line } from '../../talk/src/lines.ts'
import { scriptOf } from '../../talk/src/offline.ts'
import type { About, Ask, Said, Tell } from '../../talk/src/provider.ts'
import { createTalk, Refusal } from '../../talk/src/talk.ts'
import type { Client, Ears, Reply } from '../../web/src/atlas/talk/client.ts'
import { createSession, DOUBLE_MS } from '../../web/src/atlas/talk/session.ts'
import type { Session } from '../../web/src/atlas/talk/session.ts'

export const FIRST = 'When I come back, show me the last result I inspected and give me a way back to the whole project.'
export const SECOND = 'Keep that where I put it. Put the newer result beside the original and show me which revision each covers.'
export const SUBJECT = 'p/demo/c/12@a1b2c3d4e5f60718293a4b5c6d7e8f9001122334/r/77/o/tests'
export const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)) }

const ALL = { propose: true, stop: true, resume: true }
/** Whom the tests name, as their adapters say it of themselves. */
export const known = (id: string): About => (id === 'offline'
  ? { id, name: 'Offline script', kind: 'script', at: 'this machine', model: null, goes: 'It stays on this machine.', can: ALL }
  : { id, name: 'Codex', kind: 'model', at: 'OpenAI', model: 'gpt-6-luna', goes: 'It goes to Codex.', can: ALL })

/** What the server says where this one alone answers. */
export const state = (id: string, over: object = {}): Reply => ({ ok: true, providers: [{ ...known(id), ready: true, ...over }], first: id })

export function world(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-talk-'))
  const asks: { ask: Ask; tell: Tell; script: Said[]; at: number }[] = []
  /** Those who answer from here on, by an id the tests know or as they are made up in one. The first is whom a new conversation starts with. */
  const make = (...all: (string | About)[]) => createTalk({
    dir, cancelMs: 60_000, providers: all.map((who) => ({
      ...(typeof who === 'string' ? known(who) : who), ready: () => ({ ready: true }), close: async () => {},
      send(ask, tell) {
        const mine = { ask, tell, script: scriptOf(ask), at: 0 }
        asks.push(mine)
        // Stops when it is told to, as the script does.
        return { cancel: () => tell.ended({ how: 'cancelled' }), abandon: () => {} }
      },
    })),
  })
  const net = {
    talk: make('offline'),
    /** Everything asked for, in order. */
    posts: [] as Record<string, unknown>[], keeps: 0, follows: [] as number[],
    /** The next post is lost: before the server has it, or with its answer. */
    lose: null as null | 'before' | 'answer',
    /** Answers to posts wait here while this is a list. */
    held: null as null | (() => void)[],
    /** What a look comes to, when the test says so. Each is one that was asked for. */
    looks: [] as { of: string | undefined; say: (r: Reply) => void; left: () => boolean }[],
    /** Nothing gets through. */
    down: false,
    ears: new Set<{ ears: Ears; stop: () => void }>(),
    /** Every open stream breaks, or is told that there is no more. */
    cut(how: 'lost' | 'gone' = 'lost') {
      for (const s of [...net.ears]) {
        s.stop()
        if (how === 'lost') s.ears.lost()
        else s.ears.gone('The process stopped.')
      }
    },
    /** Another process has the conversations from here on: a restart, or somebody else who answers. */
    restart(...all: (string | About)[]) {
      net.cut('gone')
      net.talk = make(...(all.length ? all : ['offline']))
    },
  }
  const ask = (body: object): Reply => {
    try { return { ok: true, ...net.talk.ask({ ...body }) } }
    catch (e) {
      if (e instanceof Refusal) return { ok: false, code: e.code, error: e.message, ...e.now }
      throw e
    }
  }
  const nothing: Reply = { ok: false, code: 'unknown', error: '' }
  const client: Client = {
    state: async () => (net.down ? nothing : ask({ do: 'state' })),
    async post(body) {
      const { lose } = net
      net.lose = null
      net.posts.push(body as Record<string, unknown>)
      if (net.down || lose === 'before') return nothing
      const r = ask(JSON.parse(JSON.stringify(body)) as object)
      if (net.held) await new Promise<void>((go) => net.held!.push(go))
      return lose ? nothing : r
    },
    look: (signal, of) => new Promise((say) => void net.looks.push({ of, say, left: () => signal.aborted })),
    async kept(where) {
      net.keeps++
      return net.down ? nothing : ask({ do: 'kept', ...where })
    },
    follow(where, after, ears) {
      net.follows.push(after)
      const s = { ears, stop: () => {} }
      let over = false
      // As the browser does: nothing comes before the caller has its stop.
      queueMicrotask(() => {
        if (over) return
        if (net.down) return ears.lost()
        try {
          let open = false
          const line = (text: string) => { if (!open) { open = true; ears.open() } ears.line(text) }
          const off = net.talk.follow({ ...where, after }, { line, gone: (why) => { s.stop(); ears.gone(why) } })
          s.stop = () => { over = true; off(); net.ears.delete(s) }
          net.ears.add(s)
          if (!open) { open = true; ears.open() }
        } catch { ears.lost() }
      })
      return () => { over = true; s.stop() }
    },
  }

  const store = new Map<string, string>(), room = { full: false, most: Infinity }
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem(k: string, v: string) {
      const others = [...store].reduce((n, [x, t]) => n + (x === k ? 0 : t.length), 0)
      if (room.full || others + v.length > room.most) throw Error('QuotaExceededError')
      store.set(k, v)
    },
    removeItem: (k: string) => void store.delete(k),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() { return store.size },
  }
  const timers = new Set<{ ms: number; then: () => void }>(), page = { hidden: false, now: 1000 }
  let ids = 0
  const open = (atlas = 'atlas-1', project = 'demo', with_: Client | null = client): Session => createSession({
    atlas, project, client: with_, storage, newId: () => `m-${++ids}`, clock: () => page.now, hidden: () => page.hidden,
    after(ms, then) {
      const mine = { ms, then }
      timers.add(mine)
      return () => void timers.delete(mine)
    },
  })
  /** An atlas in sight, with its thread open, once somebody is known to answer. */
  const visit = async (atlas?: string, project?: string): Promise<Session> => {
    const s = open(atlas, project)
    s.sight(false)
    s.enter()
    await Promise.all([s.ask(), settle()])
    return s
  }
  const say = async (s: Session, text: string, subject = SUBJECT, label = 'Tests on #12') => {
    s.type(text)
    await s.send(subject, label)
    await settle()
  }
  /** So many more events of the newest answer, or all of them and its end. */
  const give = (n = Infinity) => {
    const mine = asks.at(-1)!
    for (let i = 0; i < n && mine.at < mine.script.length; i++) mine.tell.event(mine.at + 1, mine.script[mine.at++])
    if (n === Infinity) mine.tell.ended({ how: 'done', last: mine.script.length })
  }
  const journal = (s: Session): Line[] => {
    const r = ask({ do: 'kept', project: 'demo', conversation: s.now().current })
    return r.ok ? r.lines as Line[] : []
  }
  /** So long that a press is no longer the second one of a double press. */
  const rest = (): void => { page.now += DOUBLE_MS }
  /** Calls what waits, up to so long. Gives the waits there were. */
  const pass = async (most = Infinity): Promise<number[]> => {
    const due = [...timers].filter((x) => x.ms <= most)
    for (const x of due) { timers.delete(x); x.then() }
    await settle()
    return due.map((x) => x.ms)
  }
  t.after(async () => {
    await net.talk.close()
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 })
  })
  return { dir, net, asks, store, storage, room, timers, page, client, open, visit, say, give, journal, pass, rest }
}
