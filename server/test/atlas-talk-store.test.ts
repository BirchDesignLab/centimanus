// What the browser keeps of the page's conversations: when it is written, what another tab may have written
// meanwhile, what happens when there is no room, and what becomes of a record that cannot be read.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { grab, hold, see, set } from '../../atlas/src/canvas/index.ts'
import { ROOM } from '../../web/src/atlas/talk/keeper.ts'
import { decodeList, decodeTalk, keysOf } from '../../web/src/atlas/talk/kept.ts'
import { SAVES } from '../../web/src/atlas/talk/session.ts'
import type { Session } from '../../web/src/atlas/talk/session.ts'
import { FIRST, SECOND, settle, world } from './atlas-talk-help.ts'

const KEYS = keysOf('atlas-1')
const title = (s: Session) => see(s.now().design!).find((p) => p.id === 'title')?.texts.text
const write = (s: Session, text: string) => s.change((d) => set(d, 'title', 'text', text))
/** Every key that is written from here on, in order. */
function writes(w: ReturnType<typeof world>): string[] {
  const all: string[] = [], { setItem } = w.storage
  w.storage.setItem = function (k, v) {
    if (!k.endsWith('.room')) all.push(k)
    setItem.call(this, k, v)
  }
  return all
}

test('two tabs that only listen take nothing from each other, and the one in use is saved', async (t) => {
  const w = world(t), used = await w.visit()
  await w.say(used, FIRST)
  w.give(2)
  await w.pass()
  const idle = await w.visit()
  // Each hears the same lines. One writes them down, and the other finds another text than its own.
  w.give(1)
  idle.flush()
  w.give(1)
  used.flush()
  w.give(1)
  idle.flush()
  assert.deepEqual([used.now().warning, idle.now().warning], ['', ''])
  write(used, 'Mine')
  await w.pass()
  assert.equal(used.now().warning, '')
  // Lines alone never go over what a person did elsewhere.
  w.give(1)
  idle.flush()
  assert.equal(idle.now().warning, '', 'nothing of its own is lost')
  used.leave()
  assert.equal(title(w.open()), 'Mine')
  // A record that is ahead of this tab is not put back by lines alone.
  const key = KEYS.talk(used.now().current!), ahead = w.store.get(key)!.replace(/"line":(\d+)/, (_, n: string) => `"line":${Number(n) + 5}`)
  w.store.set(key, ahead)
  const late = w.open()
  w.store.set(key, ahead.replace(/"line":(\d+)/, (_, n: string) => `"line":${Number(n) + 5}`))
  const more = w.store.get(key)
  late.enter()
  await settle()
  late.flush()
  assert.equal(w.store.get(key), more)
})

test('what a person did in another tab is not written over, and that is said once there is something to lose', async (t) => {
  const w = world(t), one = await w.visit()
  await w.say(one, FIRST)
  w.give()
  await w.pass()
  const two = await w.visit()
  write(two, 'Theirs')
  await w.pass()
  write(one, 'Mine')
  await w.pass()
  assert.match(one.now().warning, /Another tab changed/)
  assert.deepEqual([title(one), title(w.open())], ['Mine', 'Theirs'])
  // Words that were typed elsewhere and not sent are somebody's too.
  two.type('from two')
  await w.pass()
  one.type('from one')
  await w.pass()
  assert.match(one.now().warning, /Another tab has words typed/)
  assert.equal(w.store.get(KEYS.draft), 'from two')
  // To take back one's own is not to take away theirs, and there is nothing to say.
  one.type('')
  await w.pass()
  assert.deepEqual([w.store.get(KEYS.draft), /typed/.test(one.now().warning)], ['from two', false])
  two.type('')
  await w.pass()
  one.type('from one!')
  await w.pass()
  assert.equal(w.store.get(KEYS.draft), 'from one!', 'and when they are gone there is room for these')
  // Nor does it take away what was typed on from them somewhere else.
  const three = await w.visit()
  three.type('from three')
  await w.pass()
  one.type('')
  await w.pass()
  assert.equal(w.store.get(KEYS.draft), 'from three')
})

test('a conversation begun in one tab stays in the list whatever another tab begins', async (t) => {
  const w = world(t), one = await w.visit(), two = await w.visit()
  await w.say(one, 'From one')
  w.give()
  await w.say(two, 'From two')
  w.give()
  one.flush()
  two.flush()
  assert.deepEqual(two.now().talks.map((x) => x.about).sort(), ['From one', 'From two'])
  assert.deepEqual((await w.visit()).now().talks.map((x) => x.about).sort(), ['From one', 'From two'])
  // One that was taken out in the other tab does not come back with the next write.
  const gone = one.now().current!
  one.fresh()
  one.forget(gone)
  two.fresh()
  two.flush()
  assert.deepEqual(decodeList(w.store.get(KEYS.list)!, 'demo')!.talks.map((x) => x.about), ['From two'])
})

test('a letter typed writes the letter, lines wait, and a page that is hidden or left has written them', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give(2)
  await w.pass()
  const key = KEYS.talk(s.now().current!), all = writes(w)
  s.type('a')
  assert.deepEqual([...w.timers].map((x) => x.ms), [SAVES.hand])
  await w.pass()
  assert.deepEqual(all.splice(0), [KEYS.draft])
  w.give(1)
  assert.deepEqual([...w.timers].map((x) => x.ms), [SAVES.lines], 'the journal has them')
  w.give(1)
  assert.equal(w.timers.size, 1)
  // What the person does does not wait for them.
  write(s, 'Mine')
  assert.deepEqual([...w.timers].map((x) => x.ms), [SAVES.hand])
  await w.pass()
  assert.deepEqual(all.splice(0), [key])
  w.give(1)
  w.page.hidden = true
  s.seen()
  assert.deepEqual(all.splice(0), [key], 'as it goes out of sight')
  const { line } = decodeTalk(w.store.get(key)!, 'demo')!
  assert.equal(line, s.now().line)
  // Behind another page nothing is written for lines alone. What the person did still is.
  w.give(1)
  await w.pass()
  assert.deepEqual(all.splice(0), [])
  s.pick('title')
  await w.pass()
  assert.deepEqual(all.splice(0), [key])
})

test('each conversation is written alone', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, 'One')
  w.give()
  const first = s.now().current!
  s.fresh()
  await w.say(s, 'Two')
  await w.pass()
  const all = writes(w)
  w.give()
  write(s, 'Mine')
  await w.pass()
  assert.deepEqual(all, [KEYS.talk(s.now().current!)])
  assert.notEqual(first, s.now().current)
})

test('a page that is closed right after it began a conversation still knows it, and the message in it', async (t) => {
  const w = world(t), s = await w.visit(), { post } = w.client
  let then: string[] = []
  w.client.post = (b) => {
    if ((b as { do: string }).do === 'send') then = [...w.store.keys()]
    return post(b)
  }
  s.type(FIRST)
  await s.send('p/demo', 'Demo')
  const id = s.now().current!
  assert.ok(then.includes(KEYS.list) && then.includes(KEYS.talk(id)) && then.includes(KEYS.sending), 'all of it is there before the message goes')
  await settle()
  s.leave()
  // Also when the list was not written: the message says where it was sent, and each record names itself.
  w.store.delete(KEYS.list)
  const again = await w.visit()
  assert.deepEqual(again.now().talks.map((x) => [x.conversation, x.about]), [[id, FIRST]])
  assert.equal(w.store.has(KEYS.sending), false, 'what has arrived is not kept as on its way')
  // Closed before the page heard of its own message. The next one hears of it, and only then writes.
  w.give()
  again.resume(id)
  await settle()
  w.net.cut()
  w.net.lose = 'answer'
  again.type(SECOND)
  await again.send('p/demo', 'Demo')
  again.leave()
  assert.equal(w.store.has(KEYS.sending), true)
  const third = await w.visit()
  assert.equal(third.now().sending, null)
  await w.pass()
  assert.equal(w.store.has(KEYS.sending), false, 'nor by the page after it')
  const b = world(t), c = await b.visit()
  b.net.lose = null
  c.type(FIRST)
  await c.send('p/demo', 'Demo')
  const to = c.now().current!
  b.store.set(KEYS.sending, JSON.stringify({ message: 'm', text: 'words', subject: 's', label: 'l', base: 0, design: null, conversation: to }))
  b.store.delete(KEYS.list)
  b.store.delete(KEYS.talk(to))
  const back = b.open()
  assert.deepEqual([back.now().current, back.now().sending?.text, back.now().talks.length], [to, 'words', 1])
})

test('what does not grow needs no room, and the list and what is typed are kept where a design is not', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give()
  write(s, 'Some words of mine')
  s.leave()
  // So little is free that nothing may grow. The page is loaded again, so it remembers no look for room.
  const used = [...w.store.values()].reduce((n, v) => n + v.length, 0)
  w.room.most = used + ROOM.map - 1000
  const again = await w.visit()
  again.show('map')
  await w.pass()
  assert.deepEqual([again.now().warning, w.open().now().view], ['', 'map'])
  // With just the room for it, what grows is kept too.
  w.room.most = used + ROOM.map + 40_000
  write(again, 'And some more words than there were before')
  await w.pass()
  assert.deepEqual([again.now().warning, title(w.open())], ['', 'And some more words than there were before'])

  w.room.most = used + ROOM.map - 1000
  const first = again.now().current!
  again.fresh()
  await w.say(again, FIRST)
  w.give()
  again.type('half a thought')
  await w.pass()
  assert.match(again.now().warning, /no room left/)
  const later = w.open()
  assert.deepEqual([later.now().talks.map((x) => x.about), later.now().current, later.now().draft], [[FIRST, FIRST], again.now().current, 'half a thought'])
  // An earlier one taken out makes room.
  again.forget(first)
  w.room.most = used + ROOM.map + 40_000
  write(again, 'Kept again')
  await w.pass()
  assert.equal(again.now().warning, '')
  assert.equal(title(w.open()), 'Kept again')
})

test('what could not be written lasts for the visit, also over another conversation', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give()
  await w.pass()
  const first = s.now().current!
  w.room.full = true
  write(s, 'Only here')
  s.fresh()
  assert.equal(s.now().design, null)
  s.resume(first)
  assert.equal(title(s), 'Only here')
  w.room.full = false
  s.pick('title')
  await w.pass()
  assert.deepEqual([title(w.open()), s.now().warning], ['Only here', ''])
})

test('an earlier conversation can be taken out of this browser, and the one that is open cannot', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give()
  const first = s.now().current!
  s.forget(first)
  assert.equal(s.now().talks.length, 1)
  const other = await w.visit()
  s.fresh()
  s.forget(first)
  assert.deepEqual([s.now().talks, w.store.has(KEYS.talk(first)), decodeList(w.store.get(KEYS.list)!, 'demo')!.talks], [[], false, []])
  // A tab that still has it open does not bring it back unsaid.
  write(other, 'Mine')
  await w.pass()
  assert.match(other.now().warning, /Another tab/)
  assert.equal(w.store.has(KEYS.talk(first)), false)
  assert.equal(w.net.talk.ask({ do: 'kept', project: 'demo', conversation: first }).conversation, first, 'the server still has what was said')
})

test('a design that cannot be read is put aside and named, and everything else goes on', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, 'Another')
  w.give()
  s.fresh()
  await w.say(s, FIRST)
  w.give()
  s.leave()
  const id = s.now().current!, key = KEYS.talk(id), broken = w.store.get(key)!.replace('\\"kind\\":\\"heading\\"', '\\"kind\\":\\"headline\\"')
  assert.notEqual(broken, w.store.get(key))
  w.store.set(key, broken)
  w.page.now = 5000
  const again = await w.visit(), to = KEYS.aside(key, 5000)
  assert.equal(w.store.get(to), broken)
  assert.ok(again.now().warning.includes(to) && again.now().warning.includes(FIRST.slice(0, 60)), 'it is named, and so is where it went')
  assert.match(again.now().warning, /made again.*without your changes by hand.*after a keep are not in it/)
  assert.equal(see(again.now().design!).length, 6)
  write(again, 'Mine')
  again.fresh()
  await w.say(again, SECOND)
  await w.pass()
  const third = await w.visit()
  assert.deepEqual([third.now().talks.length, third.now().warning, third.now().current], [3, '', again.now().current], 'at the next visit nothing is wrong any more')
  third.resume(id)
  assert.equal(title(third), 'Mine')
})

test('a list that cannot be read is put aside, and is made again from the conversations themselves', async (t) => {
  for (const text of ['{"v":2,"project":"demo","talks":[{}]}', 'no json', '{"v":3}']) {
    const w = world(t), s = await w.visit()
    await w.say(s, FIRST)
    w.give()
    s.leave()
    w.store.set(KEYS.list, text)
    w.store.set(KEYS.sending, '{"message":1}')
    const again = await w.visit()
    assert.deepEqual(again.now().talks.map((x) => x.about), [FIRST], text)
    assert.deepEqual([w.store.get(KEYS.aside(KEYS.list, 1000)), w.store.get(KEYS.aside(KEYS.sending, 1000))], [text, '{"message":1}'])
    assert.match(again.now().warning, /The list .* could not be read.*A message that was on its way could not be read/)
    again.resume(s.now().current!)
    await settle()
    assert.equal(again.now().heard.turns.length, 1)
    await w.pass()
    assert.equal((await w.visit()).now().warning, '')
  }
})

test('one that cannot even be put aside is left as it is', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give()
  s.leave()
  const key = KEYS.talk(s.now().current!), broken = w.store.get(key)!.replace('"line":', '"lime":')
  w.store.set(key, broken)
  const { setItem } = w.storage
  w.storage.setItem = function (k, v) {
    if (k.includes('.aside.')) throw Error('QuotaExceededError')
    setItem.call(this, k, v)
  }
  const again = await w.visit()
  write(again, 'Mine')
  await w.pass()
  assert.equal(w.store.get(key), broken)
  assert.match(again.now().warning, /left as it is, so what you do here lasts for this visit/)
})

test('the one record of an older build is dropped, and a browser that has no storage has a page all the same', async (t) => {
  const w = world(t)
  w.store.set(KEYS.old, '{"v":1,"project":"demo","talks":[{"conversation":"c"}]}')
  const s = await w.visit()
  assert.deepEqual([s.now().talks, s.now().warning, w.store.has(KEYS.old)], [[], '', false])
  for (const name of ['getItem', 'setItem', 'removeItem', 'key'] as const) w.storage[name] = () => { throw Error('SecurityError') }
  const blocked = await w.visit()
  assert.match(blocked.now().warning, /Storage is unavailable/)
  await w.say(blocked, FIRST)
  w.give()
  await w.pass()
  assert.equal(see(blocked.now().design!).length, 6)
  assert.match(blocked.now().warning, /Storage is unavailable/)
})

test('words that are being typed into a piece are kept as they stand, and the piece stays in the hand', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give()
  await w.pass()
  // The canvas tells the design of each key.
  s.change((d) => hold(grab(d, 'title', 'text'), 'Typed and not let go'))
  await w.pass(SAVES.hand)
  assert.equal(title(w.open()), 'Typed and not let go')
  assert.equal(s.now().design!.grip?.id, 'title')
  s.change((d) => hold(d, 'Typed and not let go, and more'))
  s.leave()
  assert.equal(title(w.open()), 'Typed and not let go, and more')
})

test('a design saved by an older canvas is put aside with the reason, and made again; the rest of the record stays', async (t) => {
  // Saved by this page with the canvas before its version 2: two conversations, with changes by hand, and words not sent.
  const old = JSON.parse(readFileSync(new URL('./fixtures/atlas-talk-canvas-v1.json', import.meta.url), 'utf8')) as [string, string][]
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give()
  const first = s.now().current!
  s.fresh()
  await w.say(s, FIRST)
  w.give()
  const second = s.now().current!
  s.leave()
  w.store.clear()
  const real = (text: string) => text.replaceAll('<first>', first).replaceAll('<second>', second)
  for (const [k, v] of old) w.store.set(real(k), real(v))
  const was = new Map(w.store)
  w.page.now = 7000
  const again = await w.visit()
  for (const id of [second, first]) {
    if (id === first) { again.resume(first); await settle() }
    const key = KEYS.talk(id), to = KEYS.aside(key, 7000)
    assert.equal(again.now().current, id)
    assert.equal(w.store.get(to), was.get(key), 'it is all there, under another key')
    assert.match(again.now().warning, /could not be read: This design was saved by another version\. It was put aside/)
    assert.ok(again.now().warning.includes(to))
    assert.deepEqual([again.now().heard.turns.length, see(again.now().design!).length, title(again)], [1, 6, 'You left off here'])
  }
  assert.deepEqual([again.now().draft, again.now().talks.map((x) => x.conversation)], ['Half a thought', [second, first]])
  write(again, 'By hand again')
  again.leave()
  const third = await w.visit()
  assert.deepEqual([third.now().warning, third.now().current, title(third), third.now().talks.length, third.now().draft], ['', first, 'By hand again', 2, 'Half a thought'])
})
