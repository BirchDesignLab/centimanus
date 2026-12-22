// `dist` is a shared name and `./dist` is a folder, and the two are held apart. A claim says so when
// it looks as if one was meant for the other. It is said and nothing else: no outcome changes.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { mk } from '../../records/test/helpers.ts'
import { claim, render, state } from '../src/wire.ts'
import type { Result } from '../src/wire.ts'
import { A, B, world } from './helpers.ts'

const slashes = (p: string): string => p.replace(/\\/g, '/')
const asName = (name: string, what: 'file' | 'folder' = 'folder'): string => `\`${name}\` was taken as a shared name, not as the ${what} here: \`./${name}\` claims the ${what}.`
const apart = (who: string, name: string, at: string): string => `${who} the shared name \`${name}\`, which is not ${at}: the two are different things.`
const HELD_NAME = 'You hold'
const hints = (r: Result): number => (r.did === 'claimed' || r.did === 'held' ? (r.hints?.length ?? 0) : 0)

test('a bare name that is a folder or a file where the hand works: one line says it was taken as a name, and how to claim what is there', () => {
  const w = world()
  mk(w.lab, 'dist')
  fs.writeFileSync(path.join(w.lab, 'package.json'), '{}')
  assert.equal(render(claim(w.call(A), { what: 'dist' })), `${HELD_NAME} dist. Release it when you are done.\n${asName('dist')}`)
  assert.equal(render(claim(w.call(A), { what: 'package.json' })), `${HELD_NAME} package.json. Release it when you are done.\n${asName('package.json', 'file')}`)
  assert.equal(render(claim(w.call(A), { what: 'dist' })), `You already hold dist.\n${asName('dist')}`)

  // `in` is where the hand works for this call, and a refusal carries the line too.
  mk(w.lab, 'trees', 'out')
  assert.ok(render(claim(w.call(A), { what: 'out', in: 'trees' })).endsWith(`\n${asName('out')}`))
  assert.equal(hints(claim(w.call(A), { what: 'out' })), 0, 'there is no `out` in the folder itself')
  mk(w.lab, 'out')
  const r = claim(w.call(B), { what: 'out' })
  assert.equal(r.did, 'held')
  assert.ok(render(r).endsWith(`\n${asName('out')}`), render(r))
})

test('a bare name that is the path a standing claim holds gets the line, though nothing of that name is there', () => {
  const w = world()
  claim(w.call(A), { what: './build' })
  assert.equal(fs.existsSync(path.join(w.lab, 'build')), false)
  const r = claim(w.call(B), { what: 'build' })
  assert.equal(r.did, 'claimed')
  assert.ok(render(r).endsWith(`\n${asName('build')}`), render(r))
  assert.equal(hints(claim(w.call(B, 0, { cwd: w.shop }), { what: 'build' })), 0, 'the path held is not in that folder')
})

test('a path claimed while its last part is held as a bare name is said to be another thing, with who holds the name', () => {
  const w = world()
  const at = `${slashes(w.lab)}/dist`
  claim(w.call(A), { what: 'Dist' })
  const r = claim(w.call(B), { what: './dist' })
  assert.equal(r.did, 'claimed')
  assert.equal(render(r), `${HELD_NAME} ${at}. Release it when you are done.\n${apart('claude:7a63 holds', 'Dist', at)}`)
  assert.ok(render(claim(w.call(A), { what: path.join(w.lab, 'dist') })).endsWith(`\n${apart('You hold', 'Dist', at)}`), 'held by another, and the name is your own')

  // Only the path a bare word would be where the hand works.
  assert.equal(hints(claim(w.call(B), { what: './web/dist' })), 0)
  assert.equal(hints(claim(w.call(B), { what: path.join(w.shop, 'dist') })), 0)
  assert.ok(render(claim(w.call(B), { what: './dist', in: w.shop })).endsWith(apart('claude:7a63 holds', 'Dist', `${slashes(w.shop)}/dist`)))
})

test('a bare name with nothing of that name on disk or in a claim gives no line, and nor does a name that is not one word', () => {
  const w = world()
  mk(w.lab, 'web')
  for (const what of ['gpu', 'port:9443', 'host:box:~/web']) {
    const r = claim(w.call(A), { what })
    assert.equal(render(r), `You hold ${what}. Release it when you are done.`)
  }
  assert.equal(hints(claim(w.call(B), { what: './gpu' })), 1, 'the other way still speaks')
  assert.equal(hints(claim(w.call(B), { what: './api' })), 0)
})

test('the line never changes who holds what', () => {
  const run = (onDisk: boolean) => {
    const w = world()
    if (onDisk) mk(w.lab, 'dist')
    const results = [
      claim(w.call(A), { what: 'dist' }),
      claim(w.call(B), { what: './dist' }),
      claim(w.call(B), { what: 'dist' }),
      claim(w.call(A), { things: ['dist', './dist', 'gpu'] }),
      claim(w.call(A), { things: ['dist', 'gpu'] }),
    ]
    const s = state(w.call(A))
    return {
      did: results.map((r) => r.did),
      rows: w.events().map((e) => ('thing' in e ? [e.t, e.hand, path.basename(e.thing)] : [e.t])),
      held: s.ok ? s.claims.map((c) => [path.basename(c.thing), c.hand]) : [],
      hints: results.map(hints),
    }
  }
  const [there, not] = [run(true), run(false)]
  assert.deepEqual(there.did, ['claimed', 'claimed', 'held', 'held', 'claimed'])
  assert.deepEqual([there.did, there.rows, there.held], [not.did, not.rows, not.held])
  assert.deepEqual(there.held, [['dist', A], ['dist', B], ['gpu', A]])
  assert.ok((there.hints[0] as number) > (not.hints[0] as number), 'the folder is what differs')
})

test('a link in the folder is not followed', () => {
  const w = world()
  fs.symlinkSync(mk(w.dir, 'elsewhere'), path.join(w.lab, 'linked'), 'junction')
  assert.equal(hints(claim(w.call(A), { what: 'linked' })), 0)
})

test('a network or device path is not looked at', { skip: process.platform !== 'win32' }, () => {
  const w = world()
  mk(w.lab, 'dist')
  const device = `\\\\?\\${w.lab}`
  assert.ok(fs.statSync(`${device}\\dist`).isDirectory(), 'it is there to be found by one who looks')
  assert.equal(hints(claim(w.call(A, 0, { cwd: device }), { what: 'dist' })), 0)
})

test('one call looks for eight names at most, and names five lines and then a count', () => {
  const w = world()
  const names = Array.from({ length: 10 }, (_, i) => `d${i}`)
  for (const name of names) mk(w.lab, name)
  const r = claim(w.call(A), { things: names })
  assert.equal(r.did, 'claimed')
  assert.equal(hints(r), 8)
  const words = render(r)
  assert.equal(words.match(/was taken as a shared name/g)?.length, 5)
  assert.match(words, /\nand 3 more like these\.$/)
})
