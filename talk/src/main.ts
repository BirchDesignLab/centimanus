// `talk serve --data <dir>`: the conversations of one data folder, for a server that starts it.
//
// It speaks JSON lines, and nothing else goes to standard output.
//   in    { "id": 1, "do": "send", ... }             something to do, or to answer
//         { "id": 2, "do": "follow", ... }           every line of a conversation, and those to come
//         { "id": 3, "do": "unfollow", "of": 2 }
//         { "id": 4, "do": "look" }                  what a first message needs; its answer takes a while
//   out   { "id": 1, "ok": true, ... } or { "id": 1, "ok": false, "code", "error" }
//         { "of": 2, "line": "<a kept line, as it is>" }
//         { "of": 2, "gone": "<why there is no more>" }
//
// One process has the conversations of a data folder at a time. The hold is an open transaction on a
// file of its own, which the system lets go when the process ends, however it ends. It ends when its
// input closes, and what was being answered then is written down as broken off.

import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ARGS } from './codex.ts'
import type { Looker } from './look.ts'
import { splitter } from './rows.ts'
import { lookOf, providerOf } from './settings.ts'
import { createTalk, Refusal } from './talk.ts'
import type { Talk } from './talk.ts'

const LONGEST_REQUEST = 1024 * 1024
const HELD = 'serve.hold'

/** The one hold on a folder of conversations, or null when another process has it. */
export function hold(dir: string): DatabaseSync | null {
  fs.mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(path.join(dir, HELD), { timeout: 2_000 })
  try {
    db.exec('begin immediate')
    return db
  } catch {
    db.close()
    return null
  }
}

export function serve(data: string, env: Record<string, string | undefined>): void {
  const dir = path.join(data, 'talk')
  const say = (v: object): void => void process.stdout.write(`${JSON.stringify(v)}\n`)
  const follows = new Map<unknown, () => void>()
  let held: DatabaseSync | null = null
  let made: Talk | null = null
  let looker: Looker | null = null

  const talk = (): Talk => {
    if (made) return made
    held = hold(dir)
    if (!held) throw new Refusal('nobody', 'Another inbox on this machine has the conversations of this data folder.')
    const { provider, why } = providerOf(env, data, ARGS)
    return made = createTalk({ dir, provider, ...(why ? { why } : {}) })
  }

  const answer = (row: string): void => {
    let id: unknown = null
    try {
      const v: unknown = JSON.parse(row)
      if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Refusal('bad request', 'a request is an object')
      const { id: its, ...asked } = v as Record<string, unknown>
      id = its ?? null
      if (asked.do === 'unfollow') {
        follows.get(asked.of)?.()
        follows.delete(asked.of)
        return say({ id, ok: true })
      }
      if (asked.do === 'follow') {
        // Held back until the answer to the request itself is out.
        let first: string[] | null = []
        const stop = talk().follow(asked, {
          line: (line) => (first ? void first.push(line) : say({ of: id, line })),
          gone(why) {
            follows.delete(id)
            say({ of: id, gone: why })
          },
        })
        follows.set(id, stop)
        say({ id, ok: true })
        for (const line of first) say({ of: id, line })
        first = null
        return
      }
      if (asked.do === 'look') {
        // Where another process has the conversations nobody answers here, whatever a look would say. A folder that
        // nobody has had yet has no such file, and a look makes none.
        if (fs.existsSync(path.join(dir, HELD))) talk()
        void (looker ??= lookOf(env, data)).look().then((l) => say({ id, ok: true, ...l }))
        return
      }
      say({ id, ok: true, ...talk().ask(asked) })
    } catch (e) {
      const known = e instanceof Refusal
      say({ id, ok: false, code: known ? e.code : e instanceof SyntaxError ? 'bad request' : 'failed', error: known ? e.message : 'This could not be done.' })
    }
  }

  let ending = false
  const end = (): void => {
    if (ending) return
    ending = true
    void Promise.all([made?.close(), looker?.close()]).finally(() => {
      held?.close()
      process.exit(0)
    })
  }
  // A stop typed in a terminal reaches the server too, which then closes this input.
  process.on('SIGINT', () => {})
  process.stdin.on('data', splitter(LONGEST_REQUEST, answer, end))
  process.stdin.on('end', end)
  process.stdin.on('error', end)
  process.stdout.on('error', end)
}

if (import.meta.main) {
  const [command, flag, data, ...more] = process.argv.slice(2)
  if (command !== 'serve' || flag !== '--data' || !data || more.length) {
    process.stderr.write('usage: talk serve --data <dir>\nThe inbox server starts this. It speaks JSON lines on standard input and output.\n')
    process.exitCode = 2
  } else serve(path.resolve(data), process.env)
}
