// A set of things claimed or released at once, the folder relative paths are read against, and the
// line about worktrees.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { called, LIVE_MS } from '../src/hands.ts'
import { claim, hear, MAX_MAIL, MAX_SET, release, render, say, state } from '../src/wire.ts'
import type { Result, StateView } from '../src/wire.ts'
import { A, B, C, T0, world, YOU } from './helpers.ts'

const MIN = 60_000
const slashes = (p: string): string => p.replace(/\\/g, '/')
const refused = (r: Result): string => (r.did === 'refused' ? r.refused : `not refused: ${r.did}`)
const held = (s: StateView): [string, string][] => (s.ok ? s.claims.map((c) => [c.show, c.hand]) : [])
const set = (r: Result): string[] => (r.did === 'claimed' && r.set ? r.set.map((s) => s.show) : [])

test('a set is claimed whole, one row per thing, the wider of two that cover each other, each named in full', () => {
  const w = world()
  const lab = slashes(w.lab)
  const r = claim(w.call(A), { things: ['./web/a.ts', './web', 'gpu', 'GPU', './docs/x.md'] })
  assert.deepEqual(set(r), [`${lab}/web`, 'gpu', `${lab}/docs/x.md`])
  assert.equal(render(r), `You hold:\n- ${lab}/web\n- gpu\n- ${lab}/docs/x.md\nRelease them when you are done.`)
  assert.deepEqual(w.events().map((e) => e.t === 'claim' && e.show), [`${lab}/web`, 'gpu', `${lab}/docs/x.md`])
  const n = w.events().length
  assert.match(render(claim(w.call(A), { things: ['gpu', './web/b.ts'] })), /^You already hold all of them/)
  assert.equal(w.events().length, n)
  const more = claim(w.call(A), { things: ['gpu', 'port:1'] })
  assert.deepEqual(more.did === 'claimed' && more.set?.map((s) => [s.show, s.already]), [['gpu', true], ['port:1', false]])
  assert.equal(w.events().length, n + 1)
})

test('a set with anything another hand holds takes none, and every clash is named', () => {
  const w = world()
  const lab = slashes(w.lab)
  claim(w.call(A, 0, { doing: 'the web app' }), { what: './web', why: 'redesign' })
  claim(w.call(C), { what: 'gpu' })
  claim(w.call(B), { what: 'port:2' })
  const r = claim(w.call(B, MIN / 6), { things: ['port:1', './web/a.ts', 'gpu', './api'] })
  assert.ok(r.did === 'held')
  assert.deepEqual(r.clashes?.map((c) => [c.show, c.holder.hand]), [[`${lab}/web/a.ts`, A], ['gpu', C]])
  const words = render(r)
  assert.match(words, /^HELD: none of the set was claimed\./)
  for (const part of [`${lab}/web/a.ts: claude:7a63 holds ${lab}/web`, 'gpu: claude:c0ff holds gpu', 'the web app', 'redesign', 'Say something to claude:7a63, claude:c0ff, or ask the developer']) assert.ok(words.includes(part), `${part} in ${words}`)
  assert.deepEqual(held(state(w.call(B, MIN / 6))).filter(([, hand]) => hand === B), [['port:2', B]], 'what was held before is kept')
  assert.deepEqual(w.events().flatMap((e) => (e.t === 'refused' ? [[e.show, e.by]] : [])), [[`${lab}/web/a.ts`, A], ['gpu', C]])
  assert.equal(w.events().some((e) => e.t === 'claim' && e.hand === B && e.thing !== 'port:2'), false)
})

test('a claim on one thing of a set that lands between the look and the write undoes the whole set', () => {
  const w = world()
  called(w.data, w.call(A).caller, T0)
  claim(w.call(B), { what: 'port:9' })
  const body = JSON.stringify({ t: 'claim', hand: A, thing: 'two', show: 'two' })
  w.db.exec(`create temp trigger slip before insert on records when new.body like '{"t":"claim","hand":"${B}","thing":"two"%' begin
    insert into records (at, project_id, kind, name, how, body, sha, meta) values (new.at, new.project_id, new.kind, new.name, new.how, '${body}', 'x', '{}');
  end`)
  const r = claim(w.call(B), { things: ['one', 'two', 'three'] })
  assert.equal(r.did === 'held' && r.holder.hand, A)
  assert.deepEqual(held(state(w.call(B))).sort(), [['port:9', B], ['two', A]])
})

test('a set over gone hands releases their claims and tells each', () => {
  const w = world()
  claim(w.call(A), { what: './web' })
  claim(w.call(C), { what: 'gpu' })
  const r = claim(w.call(B, MIN), { things: ['./web/a.ts', 'gpu'] })
  assert.deepEqual(r.did === 'claimed' && r.took.map((t) => t.hand).sort(), [A, C].sort())
  assert.match(hear(w.call(A, MIN)).mail[0]?.text ?? '', /claims, in its own words: "[^"]*web\/a\.ts"/)
  assert.match(hear(w.call(C, MIN)).mail[0]?.text ?? '', /claims, in its own words: "gpu"/)
})

test('a set is 64 at most, is not empty, takes `what` or `things` and not both, and one bad thing refuses it', () => {
  const w = world()
  const many = Array.from({ length: MAX_SET + 1 }, (_, i) => `port:${i}`)
  assert.equal(MAX_SET, 64)
  assert.match(refused(claim(w.call(A), { things: many })), /64 things at most/)
  assert.match(refused(claim(w.call(A), { things: [] })), /name the thing/)
  assert.match(refused(claim(w.call(A), {})), /name the thing/)
  assert.match(refused(claim(w.call(A), { what: 'gpu', things: ['gpu'] })), /not both/)
  assert.match(refused(claim(w.call(A), { things: ['gpu', ''] })), /name the thing/)
  assert.match(refused(claim(w.call(YOU), { things: ['gpu'] })), /--for/)
  assert.equal(w.events().length, 0)
  assert.equal(claim(w.call(A), { things: many.slice(0, MAX_SET) }).did, 'claimed')
})

test('a set is released whole or not at all, one row per thing', () => {
  const w = world()
  claim(w.call(A), { things: ['./web', 'gpu', 'port:1'] })
  claim(w.call(B), { what: 'port:2' })
  const n = w.events().length
  const no = release(w.call(A), { things: ['gpu', 'port:2', './web/a.ts'] })
  assert.match(refused(no), /nothing was released/)
  assert.match(refused(no), /port:2/)
  assert.match(refused(no), /through your claim on/)
  assert.equal(w.events().length, n)
  const r = release(w.call(A), { things: ['gpu', './web/a.ts', './web'] })
  assert.ok(r.did === 'released', JSON.stringify(r))
  assert.equal(r.released.length, 2)
  assert.deepEqual(held(state(w.call(A))).map(([, hand]) => hand).sort(), [A, B])
  assert.equal(w.events().length, n + 2)
  assert.match(refused(release(w.call(A), { things: ['port:1'], all: true })), /not both/)
  assert.match(refused(release(w.call(A), { things: ['port:1'], what: 'gpu' })), /not both/)
})

test("`in` is what relative paths are read against, on either slash, itself read against the hand's folder", () => {
  const w = world()
  const at = `${slashes(w.lab)}/trees/one`
  for (const folder of ['trees/one', './trees/one', 'trees\\one\\', path.join(w.lab, 'trees', 'one'), at]) {
    const r = claim(w.call(A), { what: './a.ts', in: folder })
    assert.equal(r.did === 'claimed' && r.show, `${at}/a.ts`, folder)
    assert.equal(release(w.call(A), { what: '.\\a.ts', in: folder }).did, 'released', folder)
  }
  const s = claim(w.call(A), { things: ['./a.ts', 'src\\b.ts', 'gpu', path.join(w.shop, 'c.ts')], in: 'trees/one' })
  assert.deepEqual(set(s), [`${at}/a.ts`, `${at}/src/b.ts`, 'gpu', `${slashes(w.shop)}/c.ts`])
  assert.equal(release(w.call(A), { things: ['src/b.ts', './a.ts'], in: at }).did, 'released')
  assert.match(refused(claim(w.call(A), { what: './a.ts', in: 'host:box' })), /`in`/)
  assert.match(refused(release(w.call(A), { what: 'gpu', in: '' })), /`in`/)
})

test('`in` takes the Git Bash and WSL spellings of a drive', { skip: process.platform !== 'win32' }, () => {
  const w = world()
  for (const folder of ['/c/work/shop', '/mnt/c/work/shop']) {
    const r = claim(w.call(A), { what: './a.ts', in: folder })
    assert.equal(r.did === 'claimed' && r.show, 'C:/work/shop/a.ts')
    assert.equal(release(w.call(A), { what: './a.ts', in: folder }).did, 'released')
  }
})

const worktree = (main: string, name: string): void => void fs.mkdirSync(path.join(main, '.git', 'worktrees', name), { recursive: true })
const LINE = (folder: string): string => `Read against ${slashes(folder)}. If you work in a worktree, name it with "in".`

test('a relative path with no `in`, from a main checkout that has linked worktrees, gets one line', () => {
  const w = world()
  worktree(w.lab, 'one')
  hear(w.call(B))
  const results = [
    claim(w.call(A), { what: './web' }),
    claim(w.call(A), { what: './web' }),
    claim(w.call(B), { what: 'web/a.ts' }),
    claim(w.call(A), { things: ['gpu', './api'] }),
    release(w.call(A), { what: './web' }),
    release(w.call(A), { what: './nothing' }),
    say(w.call(A), { to: B, text: 'x', files: ['a.md'] }),
  ]
  for (const r of results) assert.equal(render(r).split('\n').filter((l) => l === LINE(w.lab)).length, 1, render(r))
  const sub = path.join(w.lab, 'docs')
  fs.mkdirSync(sub)
  assert.ok(render(claim(w.call(C, 0, { cwd: sub }), { what: './x' })).includes(LINE(sub)), 'a folder inside the checkout')
})

test('and no line for a full path, a name, `in`, a linked worktree or a checkout with none', () => {
  const w = world()
  const bare = [claim(w.call(A), { what: './web' }), release(w.call(A), { what: './web' })]
  fs.mkdirSync(path.join(w.shop, '.git', 'worktrees'))
  bare.push(claim(w.call(A, 0, { cwd: w.shop }), { what: './web' }))
  fs.rmSync(path.join(w.shop, '.git', 'worktrees'), { recursive: true })
  fs.writeFileSync(path.join(w.shop, '.git', 'worktrees'), 'not a folder')
  bare.push(claim(w.call(A, 0, { cwd: w.shop }), { what: './api' }))

  worktree(w.lab, 'one')
  const linked = path.join(w.dir, 'linked')
  fs.mkdirSync(linked)
  fs.writeFileSync(path.join(linked, '.git'), `gitdir: ${path.join(w.lab, '.git', 'worktrees', 'one')}\n`)
  hear(w.call(B))
  bare.push(
    claim(w.call(A, 0, { cwd: linked }), { what: './b' }),
    claim(w.call(A), { what: path.join(w.lab, 'c') }),
    claim(w.call(A), { what: '~/d' }),
    claim(w.call(A), { what: 'gpu' }),
    claim(w.call(A), { what: './e', in: '.' }),
    say(w.call(A), { to: B, text: 'no files' }),
    say(w.call(A), { to: B, text: 'full', files: [path.join(w.lab, 'a.md')] }),
    release(w.call(A), { all: true }),
  )
  for (const r of bare) assert.equal(render(r).includes('Read against'), false, render(r))
})

test('a claim made as a set stands by its time like any other', () => {
  const w = world()
  claim(w.call(YOU), { things: ['gpu', 'port:1'], forMinutes: 1 })
  assert.equal(claim(w.call(A, LIVE_MS), { things: ['port:1', 'port:2'] }).did, 'held')
  assert.equal(claim(w.call(A, 2 * MIN), { things: ['port:1', 'port:2'] }).did, 'claimed')
})

test('a release does not fold: each thing named that is held is let go', () => {
  const w = world()
  const lab = slashes(w.lab)
  claim(w.call(A), { what: './web/a.ts' })
  claim(w.call(A), { what: './web' })
  const both = release(w.call(A), { things: ['./web', './web/a.ts'] })
  assert.equal(both.did, 'released', refused(both))
  assert.deepEqual(held(state(w.call(A))), [])

  // The wider one named alone leaves the narrower claim, and says so.
  claim(w.call(A), { what: './web/a.ts' })
  claim(w.call(A), { what: './web' })
  assert.match(render(release(w.call(A), { what: './web' })), /You still hold: .*web\/a\.ts\.$/)
  assert.deepEqual(held(state(w.call(A))), [[`${lab}/web/a.ts`, A]])
  release(w.call(A), { all: true })

  // Claimed as a set that folded to one row, released by the same list.
  claim(w.call(A), { things: ['./api', './api/x.ts'] })
  assert.match(render(release(w.call(A), { things: ['./api/x.ts', './api'] })), /^Released: .*api\.$/)
  assert.deepEqual(held(state(w.call(A))), [])

  // One of another hand's: none of them.
  claim(w.call(A), { what: './web/a.ts' })
  claim(w.call(A), { what: './web' })
  claim(w.call(B), { what: 'gpu' })
  assert.match(refused(release(w.call(A), { things: ['./web', './web/a.ts', 'gpu'] })), /nothing was released: .*gpu/)
  assert.equal(held(state(w.call(A))).length, 3)
})

test('a held set names 12 clashes and then a count, and the whole result keeps to the limit', () => {
  const w = world()
  const things = Array.from({ length: MAX_SET }, (_, i) => `./some/folder/number/${i}/x.ts`)
  claim(w.call(A, 0, { doing: 'd'.repeat(200) }), { things, why: 'y'.repeat(200) })
  called(w.data, w.call(B).caller, T0)
  say(w.call(A), { to: B, text: 'MAILTEXT' })
  const r = claim(w.call(B), { things })
  const words = render(r)
  assert.equal(r.did === 'held' && r.clashes?.length, MAX_SET, 'the result keeps them all')
  assert.equal(words.match(/^- .* holds /gm)?.length, 12)
  assert.match(words, /\nand 52 more clashes\.\n/)
  assert.ok(words.length <= MAX_MAIL, String(words.length))
  assert.match(words, /MAILTEXT/)
})

test("mail that does not fit beside a claim's answer is not shown and not marked heard", () => {
  const w = world()
  called(w.data, w.call(B).caller, T0)
  say(w.call(A), { to: B, text: 'MAILTEXT' })
  const r = claim(w.call(B), { things: Array.from({ length: MAX_SET }, (_, i) => `./${'p'.repeat(200)}/${i}`) })
  assert.equal(r.did, 'claimed')
  assert.ok(render(r).length > MAX_MAIL, 'the answer alone is over the limit, and names everything claimed')
  assert.deepEqual([r.mail, r.more], [[], 1])
  assert.match(render(r), /\n\n1 message waits: `hear` shows it\./)
  assert.equal(w.events().some((e) => e.t === 'heard'), false)
  assert.match(render(hear(w.call(B))), /MAILTEXT/)
})

test('the answer of a claim is taken off the room for mail', () => {
  const w = world()
  called(w.data, w.call(B).caller, T0)
  for (let i = 0; i < 3; i++) say(w.call(A), { to: B, text: `${i} ${'m'.repeat(3800)}` })
  const r = claim(w.call(B), { things: Array.from({ length: 20 }, (_, i) => `./${'p'.repeat(150)}/${i}`) })
  assert.ok(render(r).length <= MAX_MAIL, String(render(r).length))
  assert.deepEqual([r.mail.length, r.more], [1, 2])
})

test('one message longer than the whole limit is still heard, by `hear`', () => {
  const w = world()
  called(w.data, w.call(B).caller, T0)
  say(w.call(A), { to: B, text: `x${'\n'.repeat(3990)}y` })
  assert.deepEqual(claim(w.call(B), { what: 'gpu' }).mail, [])
  assert.equal(hear(w.call(B)).mail.length, 1)
})

test('`in` may be a drive root, on either slash', { skip: process.platform !== 'win32' }, () => {
  for (const root of ['C:/', 'C:\\', 'c:/', '/c']) {
    const w = world()
    const r = claim(w.call(A), { what: './made-up.txt', in: root })
    assert.equal(r.did, 'claimed', `${root}: ${refused(r)}`)
    assert.deepEqual(held(state(w.call(A))).map(([show, hand]) => [show.toLowerCase(), hand]), [['c:/made-up.txt', A]])
  }
})
