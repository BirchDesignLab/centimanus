// THE CLAIM RULE: of any number of hands claiming at once, exactly one holds. Proved twice: with
// real processes released at the same moment, and with the one interleaving that matters forced
// (another hand's claim landing between our look and our write), which processes hit only by luck.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { open } from '../../records/src/db.ts'
import { called, LIVE_MS } from '../src/hands.ts'
import { claim, state } from '../src/wire.ts'
import { A, B, T0, world, YOU } from './helpers.ts'

const CHILD = path.join(import.meta.dirname, 'claimer.ts')
const HANDS = 8

type Said = { hand: string; did: string; refused: string | null; holder: string | null }

function start(args: string[]): Promise<Said> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', CHILD, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let out = ''
    let err = ''
    child.stdout.on('data', (d: Buffer) => (out += d.toString()))
    child.stderr.on('data', (d: Buffer) => (err += d.toString()))
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve(JSON.parse(out) as Said) : reject(new Error(`exit ${code}: ${err}`))))
  })
}

async function race(whatOf: (n: number) => string | string[]): Promise<{ said: Said[]; holders: string[]; held: string[] }> {
  const { file, data } = world()
  const running = Array.from({ length: HANDS }, (_, n) => start([file, data, String(n), ...[whatOf(n)].flat()]))
  const failed = Promise.all(running).then(
    () => new Promise<never>(() => {}),
    (e: unknown) => Promise.reject(e),
  )
  const ready = (async () => {
    while (!Array.from({ length: HANDS }, (_, n) => path.join(data, `ready-${n}`)).every((f) => fs.existsSync(f))) await new Promise((r) => setTimeout(r, 10))
  })()
  await Promise.race([ready, failed])
  fs.writeFileSync(path.join(data, 'go'), '')
  const said = await Promise.all(running)
  const db = open(file)
  const s = state({ db, data, now: Date.now() })
  db.close()
  assert.ok(s.ok)
  return { said, holders: s.ok ? s.claims.map((c) => c.hand) : [], held: s.ok ? s.claims.map((c) => c.thing) : [] }
}

function oneHolds({ said, holders }: { said: Said[]; holders: string[] }): void {
  const all = JSON.stringify(said)
  const won = said.filter((s) => s.did === 'claimed')
  assert.equal(won.length, 1, `exactly one was told it holds: ${all}`)
  assert.equal(said.filter((s) => s.did === 'held').length, HANDS - 1, `every other was told it is held: ${all}`)
  assert.deepEqual(holders, [won[0]?.hand], 'and the log agrees: one claim stands, the winner\'s')
}

test('eight processes claim one thing at once and exactly one holds', { timeout: 60_000 }, async () => {
  for (let round = 0; round < 2; round++) oneHolds(await race(() => 'gpu'))
})

test('eight processes claim a folder and a file under it at once and exactly one holds', { timeout: 60_000 }, async () => {
  oneHolds(await race((n) => (n % 2 ? './web/app.ts' : './web')))
})

test('eight processes claim sets that overlap in one thing and exactly one holds all of its set, the rest nothing', { timeout: 60_000 }, async () => {
  for (let round = 0; round < 2; round++) {
    // The shared thing is first in some sets and last in others.
    const { said, holders, held } = await race((n) => (n % 2 ? [`own:${n}`, 'gpu'] : ['gpu', `own:${n}`]))
    const all = JSON.stringify(said)
    const won = said.filter((s) => s.did === 'claimed')
    assert.equal(won.length, 1, `exactly one was told it holds: ${all}`)
    assert.equal(said.filter((s) => s.did === 'held').length, HANDS - 1, `every other was told it is held: ${all}`)
    const winner = won[0]?.hand as string
    assert.deepEqual(holders, [winner, winner], "two claims stand, both the winner's")
    assert.deepEqual(held.sort(), ['gpu', `own:${winner.slice('claude:hand'.length)}`])
  }
})

// The other hand's claim is written by a trigger as ours is being written, so it has the lower id and
// was not there when we first looked.
function slipIn(w: ReturnType<typeof world>, thing: string, when: string): void {
  const body = JSON.stringify({ t: 'claim', hand: A, thing, show: thing })
  w.db.exec(`create temp trigger slip before insert on records when new.body like '${when}' begin
    insert into records (at, project_id, kind, name, how, body, sha, meta) values (new.at, new.project_id, new.kind, new.name, new.how, '${body}', 'x', '{}');
  end`)
}

test('a claim that lands between the look and the write wins: ours is released and refused', () => {
  const w = world()
  called(w.data, w.call(A).caller, T0)
  claim(w.call(B), { what: 'port:1' }) // makes the machine project, which the trigger reads off our row
  slipIn(w, 'gpu', `{"t":"claim","hand":"${B}"%`)
  const r = claim(w.call(B), { what: 'gpu' })
  assert.equal(r.did === 'held' && r.holder.hand, A)
  assert.deepEqual(w.events().map((e) => e.t), ['claim', 'claim', 'claim', 'release', 'refused'])
  const s = state(w.call(B))
  assert.deepEqual(s.ok && s.claims.map((c) => [c.thing, c.hand]), [['port:1', B], ['gpu', A]])
})

test('a claim left beside an earlier one, its second look never made, gives way when its hand claims again', () => {
  const w = world()
  called(w.data, w.call(A).caller, T0)
  claim(w.call(B), { what: 'gpu' })
  claim(w.call(A), { what: 'port:1' })
  // Written straight in, as a process that died between its two looks leaves it.
  w.db.prepare("insert into records (at, project_id, kind, name, how, body, sha, meta) select at, project_id, kind, name, how, ?, 'y', '{}' from records limit 1").run(JSON.stringify({ t: 'claim', hand: A, thing: 'gpu', show: 'gpu' }))
  const r = claim(w.call(A), { what: 'gpu' })
  assert.equal(r.did === 'held' && r.holder.hand, B)
  const s = state(w.call(A))
  assert.deepEqual(s.ok && s.claims.map((c) => [c.thing, c.hand]), [['gpu', B], ['port:1', A]])
})

test('a claim whose second look cannot be made is taken back and said to be not held', () => {
  const w = world()
  claim(w.call(A), { what: 'port:1' })
  // Makes the read that follows our write fail: the view of the log goes while the row lands.
  const real = w.db.prepare.bind(w.db)
  let wrote = false
  const db = new Proxy(w.db, {
    get(target, key) {
      if (key !== 'prepare') {
        const v = Reflect.get(target, key) as unknown
        return typeof v === 'function' ? v.bind(target) : v
      }
      return (sql: string) => {
        if (/^insert into records/.test(sql)) wrote = true
        else if (wrote && /order by r\.id/.test(sql)) {
          wrote = false
          throw new Error('disk gone')
        }
        return real(sql)
      }
    },
  })
  const r = claim({ ...w.call(B), db }, { what: 'gpu' })
  assert.match(r.did === 'refused' ? r.refused : r.did, /could not be checked.*disk gone/)
  const s = state(w.call(B))
  assert.deepEqual(s.ok && s.claims.map((c) => c.thing), ['port:1'])
})

// `w.db`, with `first` run once, just before this connection next takes the write lock.
function beforeLock(w: ReturnType<typeof world>, first: () => void): ReturnType<typeof world>['db'] {
  let ran = false
  return new Proxy(w.db, {
    get(target, key) {
      if (key === 'exec') {
        return (sql: string) => {
          if (/^begin/.test(sql) && !ran) {
            ran = true
            first()
          }
          return target.exec(sql)
        }
      }
      const v = Reflect.get(target, key) as unknown
      return typeof v === 'function' ? v.bind(target) : v
    },
  })
}

test('a gone hand that comes back as another takes over: only one of the two is told it holds', () => {
  const w = world()
  claim(w.call(A), { what: 'gpu' })
  const other = open(w.file)
  let back: ReturnType<typeof claim> | undefined
  const db = beforeLock(w, () => (back = claim({ ...w.call(A, 2 * LIVE_MS + 1), db: other }, { what: 'gpu' })))
  const took = claim({ ...w.call(B, 2 * LIVE_MS), db }, { what: 'gpu' })
  other.close()
  assert.deepEqual([back?.did, took.did], ['claimed', 'held'])
  const s = state(w.call(B, 2 * LIVE_MS + 1))
  assert.deepEqual(s.ok && s.claims.map((c) => [c.thing, c.hand]), [['gpu', A]])
})

test('a claim that runs out while its owner extends it: only one of the two is told it holds', () => {
  const w = world()
  claim(w.call(YOU), { what: 'gpu', forMinutes: 1 })
  const other = open(w.file)
  // The owner asks just before its claim runs out; the other hand gets the file first, just after.
  let time = T0 + 59_999
  let took: ReturnType<typeof claim> | undefined
  const db = beforeLock(w, () => {
    time = T0 + 60_001
    took = claim({ ...w.call(B, 60_001), db: other }, { what: 'gpu' })
  })
  const kept = claim({ ...w.call(YOU, 59_999), db, clock: () => time }, { what: 'gpu', forMinutes: 1 })
  other.close()
  assert.deepEqual([took?.did, kept.did], ['claimed', 'held'])
  const s = state(w.call(B, 60_001))
  assert.deepEqual(s.ok && s.claims.map((c) => [c.thing, c.hand]), [['gpu', B]])
})

test('a claim that cannot take the records file in time is refused as not written', () => {
  const w = world()
  claim(w.call(A), { what: 'port:1' })
  const other = open(w.file)
  other.exec('begin immediate')
  const r = claim(w.call(B, 0, { wait: 30 }), { what: 'gpu' })
  other.exec('rollback')
  other.close()
  assert.match(r.did === 'refused' ? r.refused : r.did, /could not be written/)
  assert.equal(claim(w.call(B), { what: 'gpu' }).did, 'claimed')
})
