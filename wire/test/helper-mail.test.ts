// A helper is a thread a session spawned. It shares that session's hand for claims, and it is shown
// none of its mail: mail marked heard by a helper is mail the session never sees.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mk } from '../../records/test/helpers.ts'
import { open } from '../../records/src/db.ts'
import { parseEvent, readRows } from '../src/log.ts'
import type { Event } from '../src/log.ts'
import { readHand } from '../src/hands.ts'
import { INSTRUCTIONS } from '../src/mcp.ts'
import { rollout, threadId } from './rollouts.ts'
import { start, world } from './server.ts'
import type { World } from './server.ts'

const SESSION = '7a63b1c2-1111-4222-8333-444455556666'
const [ROOT, CHILD, GRANDCHILD] = [threadId(1), threadId(2), threadId(3)] as const

// _meta in the shape mcp.test.ts says a probe captured.
const meta = (thread: string, folder: string) => ({ threadId: thread, 'x-codex-turn-metadata': { thread_id: thread, workspaces: { [folder]: {} } } })

function events(w: World): Event[] {
  const db = open(w.file)
  try {
    return readRows(db).map((r) => parseEvent(r.body) as Event)
  } finally {
    db.close()
  }
}
function readIds(w: World): number[] {
  const db = open(w.file)
  try {
    return readRows(db).map((r) => r.id)
  } finally {
    db.close()
  }
}
const heard = (w: World): string[] => events(w).flatMap((e) => (e.t === 'heard' ? [e.hand] : []))

// A Codex session with two helpers under it, one under the other, and a Claude session that writes
// to it. The Codex root has made one call, so it can be named.
async function pair() {
  const w = world()
  const sessions = mk(w.dir, 'sessions')
  rollout(sessions, Date.now(), ROOT)
  rollout(sessions, Date.now(), CHILD, { parent: ROOT })
  rollout(sessions, Date.now(), GRANDCHILD, { parent: CHILD })
  const claude = start(w, { CLAUDE_CODE_SESSION_ID: SESSION })
  const codex = start(w, { CENTIMANUS_CODEX_DIR: sessions })
  const as = (thread: string) => (name: string, args: object = {}) => codex.call(name, args, meta(thread, w.lab))
  const root = as(ROOT)
  await root('hear')
  const tell = (text: string, more: object = {}) => claude.call('say', { to: `codex:${ROOT}`, text, ...more })
  const end = async (): Promise<void> => {
    await claude.end()
    await codex.end()
  }
  const childIn = (folder: string) => (name: string, args: object = {}) => codex.call(name, args, meta(CHILD, folder))
  return { w, claude, root, childIn, child: as(CHILD), grandchild: as(GRANDCHILD), tell, end }
}

const line = (count: string, them: 'it' | 'them'): string => `${count} for the session that started you. A helper is not shown ${them}: tell that session to call \`hear\`.`
const ONE = line('1 message waits', 'it')

test("a helper's call takes no mail: it is left for the session that started it, and the result ends with how many wait", async () => {
  const p = await pair()
  await p.tell('MAILTEXT')
  for (const [call, name, args] of [
    [p.child, 'who', {}],
    [p.child, 'claim', { what: 'gpu' }],
    [p.grandchild, 'claim', { what: 'gpu' }],
    [p.child, 'release', { what: 'gpu' }],
    [p.child, 'say', { to: 'claude:7a63', text: 'from the helper' }],
    [p.grandchild, 'ask', { text: 'ship it?' }],
  ] as const) {
    const r = await call(name, args)
    assert.equal(r.isError, false, r.text)
    assert.ok(r.text.endsWith(`\n\n${ONE}`), `${name}: ${r.text}`)
    assert.doesNotMatch(r.text, /MAILTEXT|New for you/, name)
  }
  assert.deepEqual(heard(p.w), [], 'nothing is marked heard')

  const shown = await p.root('who')
  assert.match(shown.text, /New for you \(1\):\n- #\d+ from claude:7a63 .*\n {4}MAILTEXT/)
  assert.deepEqual(heard(p.w), [`codex:${ROOT}`])
  assert.doesNotMatch((await p.child('who')).text, /started you/, 'nothing waits, so no line')
  await p.end()
})

test("a helper's claims, releases, says and asks are the hand of the session that started it", async () => {
  const p = await pair()
  await p.claude.call('who')
  assert.match((await p.child('claim', { what: 'gpu' })).text, /^You hold gpu\./)
  assert.match((await p.root('claim', { what: 'gpu' })).text, /^You already hold gpu\./)
  assert.match((await p.grandchild('release', { what: 'gpu' })).text, /^Released: gpu\./)
  await p.child('say', { to: 'claude:7a63', text: 'from the helper' })
  await p.child('ask', { text: 'ship it?' })
  const hands = events(p.w).flatMap((e) => (e.t === 'claim' || e.t === 'release' || e.t === 'ask' ? [e.hand] : e.t === 'say' ? [e.from] : []))
  assert.deepEqual(hands, [1, 2, 3, 4].map(() => `codex:${ROOT}`))
  await p.end()
})

test('a blocking message is counted in that line and said to be blocking', async () => {
  const p = await pair()
  await p.tell('first', { blocking: true })
  assert.ok((await p.child('who')).text.endsWith(`\n\n${line('1 blocking message waits', 'it')}`))
  await p.tell('second')
  assert.ok((await p.child('who')).text.endsWith(`\n\n${line('2 messages, 1 of them blocking, wait', 'them')}`))
  await p.tell('third', { blocking: true })
  assert.ok((await p.child('claim', { what: 'gpu' })).text.endsWith(`\n\n${line('3 messages, 2 of them blocking, wait', 'them')}`))
  await p.root('hear')
  await p.tell('fourth', { blocking: true })
  await p.tell('fifth', { blocking: true })
  assert.ok((await p.child('who')).text.includes(line('2 blocking messages wait', 'them')))
  await p.end()
})

test('a helper that calls hear gets that line and no mail, as a plain result', async () => {
  const p = await pair()
  await p.tell('HEARD-BEFORE')
  await p.root('hear')
  await p.tell('MAILTEXT')
  for (const args of [{}, { again: true }]) {
    const r = await p.child('hear', args)
    assert.deepEqual([r.isError, r.text], [false, ONE], JSON.stringify(args))
  }
  const sent = await p.child('hear', { sent: true })
  assert.equal(sent.isError, false)
  assert.ok(sent.text.startsWith('Nothing sent in the last 24 hours.') && sent.text.endsWith(`\n\n${ONE}`), sent.text)
  assert.equal(heard(p.w).length, 1, "only the root's own hear marked anything")
  assert.match((await p.root('hear')).text, /MAILTEXT/)
  assert.equal((await p.child('hear')).text, 'No new messages.')
  await p.end()
})

test('a session that started no helper is shown its mail as before', async () => {
  const p = await pair()
  await p.tell('MAILTEXT')
  const r = await p.root('hear')
  assert.match(r.text, /^New for you \(1\):\n- #\d+ from claude:7a63 .*\n {4}MAILTEXT$/)
  assert.doesNotMatch(r.text, /helper|started you/)
  assert.deepEqual(heard(p.w), [`codex:${ROOT}`])
  assert.equal((await p.root('hear')).text, 'No new messages.')
  await p.end()
})

test('the instructions tell a helper that is shown mail to hand it back to the session that started it', () => {
  assert.match(INSTRUCTIONS, /helper or subagent.*shown wire mail.*word for word.*message numbers.*report to the session that started you.*marked heard/)
})

test("a helper's call keeps the hand here and changes nothing else it says of itself", async () => {
  const p = await pair()
  const other = p.w.shop
  await p.root('who', { doing: 'doing-a' })
  const before = readHand(p.w.data, `codex:${ROOT}`)
  assert.ok(before)
  await new Promise((r) => setTimeout(r, 20))
  await p.childIn(other)('who', { doing: 'doing-b' })
  const after = readHand(p.w.data, `codex:${ROOT}`)
  assert.ok(after && after.touchedAt > before.touchedAt && after.calledAt > before.calledAt, 'the hand is kept alive')
  assert.deepEqual({ ...after, touchedAt: 0, calledAt: 0 }, { ...before, touchedAt: 0, calledAt: 0 })
  const shown = (await p.claude.call('who')).text
  assert.match(shown, /doing-a/)
  assert.doesNotMatch(shown, /doing-b|shop/)
  await p.end()
})

test('a helper answering a message it was not shown is told to tell the session that started it', async () => {
  const p = await pair()
  await p.tell('MAILTEXT')
  const id = readIds(p.w).at(-1)
  const r = await p.child('say', { re: id, text: 'yes' })
  assert.equal(r.isError, true)
  assert.ok(r.text.startsWith(`Refused: #${id} was not shown to you, and a helper is shown none of the mail: tell the session that started you.`), r.text)
  assert.doesNotMatch(r.text, /then answer/)
  assert.match((await p.root('say', { re: id, text: 'yes' })).text, /call `hear`, then answer/)
  await p.end()
})

test('the server looks again for a rollout that was not there on the first call', async () => {
  const w = world()
  const sessions = mk(w.dir, 'sessions')
  rollout(sessions, Date.now(), ROOT)
  const codex = start(w, { CENTIMANUS_CODEX_DIR: sessions })
  const child = () => codex.call('claim', { what: 'gpu' }, meta(CHILD, w.lab))
  await codex.call('claim', { what: 'port:1' }, meta(ROOT, w.lab))
  await child()
  rollout(sessions, Date.now(), CHILD, { parent: ROOT })
  await new Promise((r) => setTimeout(r, 1100))
  await codex.call('claim', { what: 'port:2' }, meta(CHILD, w.lab))
  assert.deepEqual(events(w).flatMap((e) => (e.t === 'claim' ? [e.hand] : [])), [`codex:${ROOT}`, `codex:${CHILD}`, `codex:${ROOT}`])
  await codex.end()
})
