// Which thread a Codex thread belongs to, read from rollouts in a made-up sessions folder.
//
// The shape of the files is Codex desktop rollouts of 12-21-26 have (the desktop app's cli was 0.179.0).
// They are at <sessions>/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl, and the first line is
// `session_meta` with a payload that has `id`. A thread the developer opened has `source: "vscode"`
// and no `parent_thread_id`; a spawned one has `parent_thread_id` and `source.subagent.thread_spawn`.
// That line is about 20 KB. The ids here are made up.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { mk, tmp } from '../../records/test/helpers.ts'
import { callerOf } from '../src/mcp.ts'
import { codexSessions, lookRoot, META_BYTES, rootCache, rootThread } from '../src/threads.ts'
import { rollout, threadId } from './rollouts.ts'

const NOW = Date.parse('2026-12-22T12:00:00Z')
const [ROOT, CHILD, GRAND, LONE] = [1, 2, 3, 4].map(threadId) as [string, string, string, string]

const world = (): string => mk(tmp('wire-threads'), 'sessions')

test('a spawned thread is the thread at the root, and one the developer opened is itself', () => {
  const sessions = world()
  rollout(sessions, NOW, ROOT)
  rollout(sessions, NOW, CHILD, { parent: ROOT })
  rollout(sessions, NOW, GRAND, { parent: CHILD, daysAgo: 2 })
  for (const thread of [ROOT, CHILD, GRAND]) assert.equal(rootThread(sessions, thread, NOW), ROOT, thread)
})

test('parents are followed five levels and no further', () => {
  const sessions = world()
  const chain = [10, 11, 12, 13, 14, 15, 16].map(threadId)
  chain.forEach((id, i) => rollout(sessions, NOW, id, i ? { parent: chain[i - 1] as string } : {}))
  assert.equal(rootThread(sessions, chain[5] as string, NOW), chain[0])
  assert.equal(rootThread(sessions, chain[6] as string, NOW), chain[1])
})

test('a parent that is named is the root though its own rollout cannot be found', () => {
  const sessions = world()
  rollout(sessions, NOW, ROOT, { daysAgo: 3 })
  rollout(sessions, NOW, CHILD, { parent: ROOT })
  rollout(sessions, NOW, GRAND, { parent: CHILD })
  for (const thread of [CHILD, GRAND]) assert.equal(rootThread(sessions, thread, NOW), ROOT, thread)
})

test('anything missing, too long or not JSON leaves the thread as its own', () => {
  const sessions = world()
  const own = (thread: string, why: string): void => assert.equal(rootThread(sessions, thread, NOW), thread, why)
  own(CHILD, 'no sessions folder has it')
  assert.equal(rootThread(path.join(sessions, 'none'), CHILD, NOW), CHILD)
  assert.equal(rootThread(null, CHILD, NOW), CHILD)

  rollout(sessions, NOW, CHILD, { parent: ROOT })
  const named = (why: string): void => assert.equal(rootThread(sessions, CHILD, NOW), ROOT, why)
  named('its parent has no rollout')
  const file = rollout(sessions, NOW, ROOT)
  assert.equal(rootThread(sessions, CHILD, NOW), ROOT)
  fs.writeFileSync(file, 'not JSON\n')
  named('its parent cannot be read')
  fs.writeFileSync(file, `${JSON.stringify({ type: 'event_msg', payload: { id: ROOT } })}\n`)
  named('its parent has no session_meta first')

  rollout(sessions, NOW, ROOT)
  rollout(sessions, NOW, GRAND, { parent: ROOT, size: META_BYTES })
  own(GRAND, 'a first line over the cap')
  rollout(sessions, NOW, LONE, { parent: ROOT, daysAgo: 3 })
  own(LONE, 'older than the three newest days')
  rollout(sessions, NOW, threadId(5), { parent: '../../x' })
  own(threadId(5), 'a parent that is no id')
})

test('the sessions folder is the one named, else under CODEX_HOME, else under the home folder', () => {
  const home = path.join(path.sep, 'home', 'me')
  assert.equal(codexSessions({}, home), path.join(home, '.codex', 'sessions'))
  assert.equal(codexSessions({ CODEX_HOME: path.join(home, 'cx') }, home), path.join(home, 'cx', 'sessions'))
  assert.equal(codexSessions({ CODEX_HOME: 'x', CENTIMANUS_CODEX_DIR: 'there' }, home), 'there')
  assert.equal(codexSessions({ CENTIMANUS_CODEX_DIR: '' }, home), null, 'empty turns it off')
})

test('a look says whether its answer was read: the walk ended on a rollout that was', () => {
  const sessions = world()
  const is = (thread: string, root: string, read: boolean, why: string): void => assert.deepEqual(lookRoot(sessions, thread, NOW), { root, read }, why)
  is(CHILD, CHILD, false, 'its own rollout is not there')
  rollout(sessions, NOW, CHILD, { parent: ROOT })
  is(CHILD, ROOT, false, "its parent's rollout is not there")
  rollout(sessions, NOW, ROOT)
  is(CHILD, ROOT, true, 'both read')
  is(ROOT, ROOT, true, 'a root that was read')
  assert.deepEqual(lookRoot(null, CHILD, NOW), { root: CHILD, read: true }, 'turned off: there is nothing to wait for')
})

test('a thread whose rollout could not be read is looked at again, and is then a helper of the right root', () => {
  let t = NOW
  let looks = 0
  const root = rootCache(
    (thread) => (++looks <= 2 ? { root: thread, read: false } : { root: ROOT, read: true }),
    () => t,
  )
  const call = () => callerOf({ threadId: CHILD }, { env: {}, cwd: process.cwd(), pid: 1, client: '', root })
  const got = [0, 1, 2, 3].map(() => {
    const c = call()
    t += 1000
    return [c.hand, c.helper === true]
  })
  assert.deepEqual(got, [[`codex:${CHILD}`, false], [`codex:${CHILD}`, false], [`codex:${ROOT}`, true], [`codex:${ROOT}`, true]])
  assert.equal(looks, 3, 'what was read is remembered')
})

test('a thread is looked at once a second at most, and after 30 seconds once more and never again', () => {
  let t = NOW
  const looked: string[] = []
  const root = rootCache(
    (thread) => (looked.push(thread), { root: thread, read: false }),
    () => t,
  )
  const at = (ms: number, thread = CHILD): number => {
    t = NOW + ms
    assert.equal(root(thread), thread)
    return looked.filter((l) => l === thread).length
  }
  assert.equal(at(0), 1)
  assert.equal(at(999), 1)
  assert.equal(at(1000), 2)
  assert.equal(at(1500, LONE), 1, 'each thread on its own')
  assert.equal(at(29_999), 3)
  assert.equal(at(31_000), 4, 'one last look')
  assert.equal(at(90_000), 4)
})

test('a thread that next calls long after its first is given that one last look, and its root is found', () => {
  let t = NOW
  let readable = false
  const root = rootCache(
    (thread) => (readable ? { root: LONE, read: true } : { root: thread, read: false }),
    () => t,
  )
  assert.equal(root(CHILD), CHILD, 'not readable yet: a hand of its own for this call')
  readable = true
  t = NOW + 45_000
  assert.equal(root(CHILD), LONE, 'the late call looks once more')
})
