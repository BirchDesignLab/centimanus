// Who answers, by the two settings: several names, the second yes for each, and what is said of a name that
// nobody has. PATH is empty wherever Codex is named, so that not even a broken rule could find the real one.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { oneLine } from '../src/look.ts'
import { KNOWN, lookOf, providersOf } from '../src/settings.ts'
import type { Entry } from '../src/settings.ts'
import { folder, puppet, refused, talkOn } from './helpers.ts'

/** One more that leaves this machine, made up here. An entry is all it takes. */
const made: string[] = []
const third: Entry = {
  id: 'third-one', live: true,
  make({ yes }) {
    made.push(`third-one, ${yes ? 'let through' : 'closed'}`)
    return { ...puppet('third-one').provider, ready: () => (yes ? { ready: true } : { ready: false, why: 'closed' }) }
  },
  look: ({ yes }) => oneLine('third-one', { what: 'second yes', is: yes ? 'ready' : 'missing', words: 'x', fix: null }),
}
const ALL = [...KNOWN, third]
const talks = (talk: string | undefined, live?: string, known = ALL) => {
  const env = { PATH: '', ...(talk === undefined ? {} : { CENTIMANUS_TALK: talk }), ...(live === undefined ? {} : { CENTIMANUS_TALK_LIVE: live }) }
  const { providers, why } = providersOf(env, 'unused', known)
  return { env, providers, why, ids: providers.map((p) => p.id), ready: Object.fromEntries(providers.map((p) => [p.id, p.ready()])) }
}
/** Codex is not found here where it is let through, so why it is not ready says whether it was. */
const letThrough = (s: ReturnType<typeof talks>): boolean => {
  const { codex } = s.ready
  assert.ok(codex && !codex.ready)
  return /not found/.test(codex.why)
}

test('several are named with commas, and the first is whom a new conversation starts with', () => {
  assert.deepEqual(talks('codex').ids, ['codex'], 'one name means what it meant')
  const s = talks('third-one,codex,offline')
  assert.deepEqual([s.ids, s.why], [['third-one', 'codex', 'offline'], undefined])
  assert.equal(talkOn('unused', s.providers).ask({ do: 'state' }).first, 'third-one')
  assert.deepEqual(talks('offline,offline').ids, ['offline'])
})

test('a name that nobody has is said, and nobody answers: no other of the list either', async () => {
  for (const [talk, odd] of [['somebody', 'somebody'], ['Codex', 'Codex'], ['codex,somebody', 'somebody'], ['codex, offline', ' offline'], ['codex,', ''], ['offline,constructor', 'constructor']] as const) {
    made.length = 0
    const s = talks(talk)
    assert.deepEqual([s.ids, made], [[], []], talk)
    assert.ok(s.why?.includes(`CENTIMANUS_TALK says ${JSON.stringify(odd)}`) && /"offline", "codex", "claude", "third-one"/.test(s.why), s.why ?? '')
    const look = await lookOf(s.env, 'unused', ALL).look()
    assert.deepEqual([look.provider, look.ready, look.items.map((i) => [i.is, i.words])], ['none', false, [['missing', s.why]]])
  }
  for (const none of [undefined, '']) assert.deepEqual([talks(none).ids, talks(none).why], [[], 'Nobody answers here: CENTIMANUS_TALK is not set.'])
})

test('the second yes is for each by name, and "yes" is for Codex alone', () => {
  const who = 'codex,third-one,offline'
  const yes = (live?: string) => { const s = talks(who, live); return [letThrough(s), s.ready['third-one']!.ready, s.ready.offline!.ready] }
  assert.deepEqual(yes(), [false, false, true], 'the script takes none')
  assert.deepEqual(yes('yes'), [true, false, true], 'who said it for one has not said it for two')
  assert.deepEqual(yes('codex'), [true, false, true])
  assert.deepEqual(yes('third-one'), [false, true, true])
  assert.deepEqual(yes('third-one,codex'), [true, true, true])
  assert.deepEqual(talks('offline', 'codex').ids, ['offline'], 'and it names nobody who answers')
})

test('a second yes with a name that nobody has lets nobody through, and that is said', async () => {
  for (const live of ['no', '1', 'true', 'YES', 'yes ', ' yes', 'codex,somebody', 'yes,third-one', 'codex, third-one', 'codex,']) {
    const s = talks('codex,third-one,offline', live)
    assert.deepEqual([letThrough(s), s.ready['third-one']!.ready, s.ready.offline!.ready], [false, false, true], live)
    const { codex } = s.ready
    assert.ok(codex && !codex.ready && /not let through.*CENTIMANUS_TALK_LIVE says "/.test(codex.why), JSON.stringify(codex))
    const look = await lookOf(s.env, 'unused', ALL).look('codex')
    const second = look.items.find((i) => i.what === 'second yes')
    assert.ok(second?.is === 'missing' && second.words.includes('CENTIMANUS_TALK_LIVE says "'), second?.words ?? '')
  }
})

test('a look is of the one that is named, or of the first, and of nobody who is not in the list', async (t) => {
  const looks = lookOf({ PATH: '', CENTIMANUS_TALK: 'offline,third-one', CENTIMANUS_TALK_LIVE: 'third-one' }, folder(t), ALL)
  assert.equal((await looks.look()).provider, 'offline')
  assert.equal((await looks.look('third-one')).provider, 'third-one')
  assert.equal(refused(() => looks.look('codex')), 'other provider')
  for (const id of ['', 'none', 7, null, '../x']) assert.equal(refused(() => looks.look(id)), 'bad request', String(id))
  await looks.close()
})

test('each is looked for by the name of its own program, and by no other', (t) => {
  const file = (name: string): string => (process.platform === 'win32' ? `${name}.exe` : name)
  for (const [there, other] of [['codex', 'claude'], ['claude', 'codex']] as const) {
    const PATH = folder(t)
    // It is no program, and nothing here starts it.
    fs.writeFileSync(path.join(PATH, file(there)), '')
    const { providers } = providersOf({ PATH, CENTIMANUS_TALK: 'codex,claude', CENTIMANUS_TALK_LIVE: 'codex,claude' }, 'unused')
    const ready = Object.fromEntries(providers.map((p) => [p.id, p.ready()]))
    assert.deepEqual(ready[there], { ready: true })
    const no = ready[other]!
    assert.ok(!no.ready && /was not found/.test(no.why))
  }
})

test('to name them starts nothing and makes nothing', (t) => {
  const data = folder(t)
  const { providers } = providersOf({ PATH: '', CENTIMANUS_TALK: 'codex,third-one,offline', CENTIMANUS_TALK_LIVE: 'codex' }, data, ALL)
  assert.equal(providers.length, 3)
  talkOn(data, providers).ask({ do: 'state' })
  assert.deepEqual(fs.readdirSync(data), [])
})
