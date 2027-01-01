// What may not count as shown: a fault, a build or a search that only looks like it (pairsteps.ts, pair.ts, seen.ts).
// Real git and real `node --test`, stand-ins for both vendors.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { BUILD, GOOD, builds, checksText, faults, opened, pair, plants, put, world, writes } from './pair-rig.ts'
import type { Play } from './pair-rig.ts'
import { sh } from './helpers.ts'

// Its check for D1 asks for no more than that it is there, and the build is wrong.
const WRONG = GOOD.replace("join('-')", "join('+')")
const THERE = `import test from 'node:test'
import assert from 'node:assert/strict'
const load = async () => (await import('../src/slug.mjs').catch(() => ({}))).slug
test('D1.1 words are joined', async () => {
  const slug = await load()
  assert.equal(typeof slug, 'function', 'D1.1: slug is there; got ' + typeof slug)
  assert.notEqual(slug('Hello World'), 'Hello World', 'D1.1: another text comes; got the same')
})
test('D2.1 an empty text is refused', async () => {
  const slug = await load()
  assert.equal(typeof slug, 'function', 'D2.1: slug is there; got ' + typeof slug)
  assert.throws(() => slug(''), undefined, 'D2.1: an empty text is refused; got no error')
})
`
const LOADS = { find: 'export function slug(text) {', replace: 'const dash = DASH\nexport function slug(text) {', breaks: 'there is no dash' }
test('a fault that only breaks the file as it loads is no catch, for a file that is new and for one that was there', async () => {
  const fresh = await pair({ plays: { checks: writes(THERE), implementer: builds(WRONG), ...faults(LOADS, {}) } })
  assert.equal(plants(fresh)[0], 'plant F1: not counted: it only broke what is loaded: no check passed with it in, and each said word for word what it said before anything was built')
  assert.deepEqual([fresh.result.status, fresh.result.parked], ['parked', ['no fault in D1 was shown to be caught']])
  assert.match(String(fresh.result.account), /## 5\. What is not known\n\n- F1, against D1: there is no dash .*each said word for word/)
  // There before, and it gave the text back: so each check says something else than it did then.
  const w = world()
  put(w.dir, 'src/slug.mjs', 'export function slug(text) {\n  return text\n}\n')
  sh(w.dir, 'add', '.')
  sh(w.dir, 'commit', '-q', '-m', 'the old one')
  const there = await pair({ w, plays: { checks: writes(THERE), implementer: builds(WRONG), ...faults(LOADS, {}) } })
  assert.equal(plants(there)[0], 'plant F1: not counted: it only broke the file as it loads: on the build as it is a function of src/slug.mjs ran, and with it in none did')
  assert.equal(there.result.status, 'parked')
})

test('a fault that breaks one file as it loads is no catch, though a function of another file of the build still runs', async () => {
  // Each thing is in a file of its own, and who checks loads them one by one.
  const two: Play = (q, n) => {
    put(q.cwd, 'src/join.mjs', "export const join = (text) => text.toLowerCase().split(' ').join('-')\n")
    put(q.cwd, 'src/empty.mjs', "export const empty = (text) => {\n  if (text === '') throw new Error('empty')\n}\n")
    return builds("export async function slug(text) {\n  const { empty } = await import('./empty.mjs')\n  empty(text)\n  const { join } = await import('./join.mjs')\n  return join(text)\n}\n")(q, n)
  }
  const r = await pair({ plays: { checks: writes(checksText().replace('return slug(text)', 'return await slug(text)')), implementer: two, ...faults(
    { file: 'src/join.mjs', find: 'export const join', replace: 'const dash = DASH\nexport const join' },
    // The same text again, in other line ends: nothing is changed.
    { file: 'src/empty.mjs', find: '(text) => {\n  if', replace: '(text) => {\r\n  if' },
  ) } })
  assert.deepEqual(plants(r), [
    'plant F1: not counted: it only broke the file as it loads: on the build as it is a function of src/join.mjs ran, and with it in none did',
    'plant F2: not counted: it changes nothing',
  ])
  assert.deepEqual([r.result.status, (r.result.parked as string[]).length, r.of('step_process').filter((l) => l.command === BUILD).length], ['parked', 2, 4])
})

test('a builder that lists the worktrees, and writes its own tests with the same imports, has not come across the checks', async () => {
  const IMPORTS = "import test from 'node:test'\nimport assert from 'node:assert/strict'\n"
  const r = await pair({ plays: { implementer: (q, n) => {
    const got = builds()(q, n)
    put(q.cwd, 'test/slug.test.mjs', `${IMPORTS}test('it is there', () => assert.ok(true))\n`)
    return { ...got, events: [...(got.events ?? []), opened(execFileSync('git', ['worktree', 'list'], { cwd: q.cwd, encoding: 'utf8' })), opened(IMPORTS)] }
  } } })
  assert.equal(r.result.status, 'complete', JSON.stringify(r.result))
  assert.match(String(r.result.account), /no line or name of theirs was found, and no path to anything in the folder that they are run in\. The path of that folder itself came up in `implementer`, as `git worktree list` prints it, and nothing of the checks did\./)
})
