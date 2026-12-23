// Damage to the journal, and a store that a look leaves as it is.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { describe } from 'node:test'
import { picture } from '../../compare/test/helpers.ts'
import { approve, cli, drive, ends, journalOf, kill, kindsOf, looked, refused, storeOf, test, world } from './helpers.ts'

describe('the journal', { concurrency: 2 }, () => {
  test('the journal: half a last line, a line that is no line, and one for an id', async () => {
    const w = world()
    await approve(w)
    await ends(w, 0, 'run', 'judge', '--id', 'one')
    const one = drive(w, { hold: 'bound' }, ['run', 'judge', '--id', 'live'])
    await one.held
    const whole = fs.readFileSync(journalOf(w))

    const half = '{"v":1,"kind":"stage-st'
    fs.appendFileSync(journalOf(w), half)
    assert.deepEqual((await looked(w, 'one')).slice(0, 3), [0, 'complete', 'matches'])
    assert.equal((await looked(w, 'live'))[0], 4)
    const said = await cli(w, 'status')
    assert.match(said.err, /half a line of 23 bytes: it does not count/)
    // The next that writes says what it found, and every id that had no end is over, the live one too: the
    // lost line may have been its launch.
    await refused(w, 'child-unknown', 'run', 'judge', '--id', 'two')
    const sha256 = crypto.createHash('sha256').update(half).digest('hex')
    const lines = fs.readFileSync(journalOf(w), 'utf8').slice(whole.length).split('\n')
    assert.equal(lines[0], half, 'it stays as it is')
    const [torn, over] = [JSON.parse(lines[1] as string), JSON.parse(lines[2] as string)] as [Record<string, unknown>, Record<string, unknown>]
    assert.deepEqual([torn.kind, torn.bytes, torn.sha256], ['torn', 23, sha256])
    assert.deepEqual([over.id, over.kind, over.during, over.child], ['live', 'interrupted', 'before-start', 'unknown'])
    one.tell('go')
    const r = await one.done
    assert.deepEqual([r.code, r.json.status], [3, 'interrupted'])
    assert.deepEqual(kindsOf(w, 'live'), ['admit', 'request', 'interrupted'], 'it wrote nothing after its end, and started nothing')
    await ends(w, 0, 'status', 'one')
    assert.equal((await cli(w, 'resolve', 'live', '--gone')).code, 0)
    await ends(w, 0, 'run', 'judge', '--id', 'two')

    const good = fs.readFileSync(journalOf(w))
    for (const line of ['what is this', '{"v":1,"kind":"surprise"}']) {
      fs.writeFileSync(journalOf(w), Buffer.concat([good, Buffer.from(`${line}\n`)]))
      for (const id of ['one', 'live']) assert.deepEqual((await looked(w, id)).slice(0, 2), [3, 'unavailable'])
      const before = fs.readFileSync(journalOf(w))
      await refused(w, 'journal-damaged', 'run', 'judge', '--id', 'three')
      // A known id has its receipt, damaged as it is.
      assert.equal((await ends(w, 3, 'run', 'judge', '--id', 'one')).evidence, 'unavailable')
      assert.deepEqual(fs.readFileSync(journalOf(w)), before)
    }
    fs.writeFileSync(journalOf(w), Buffer.concat([good, Buffer.from('{"v":2,"kind":"done","id":"two"}\n')]))
    assert.deepEqual([(await looked(w, 'one')).slice(0, 2), (await looked(w, 'two')).slice(0, 2)], [[5, 'complete'], [3, 'unavailable']])
    await ends(w, 0, 'run', 'judge', '--id', 'three')
    assert.deepEqual((await looked(w, 'one')).slice(0, 3), [0, 'complete', 'matches'])

    // A child that no line can speak of is ended at once.
    const four = drive(w, { hold: 'stage-start' }, ['run', 'judge', '--id', 'four'], { env: { CHECK_GATE: w.gate } })
    await four.held
    fs.appendFileSync(journalOf(w), 'what is this\n')
    four.tell('go')
    const lost = await four.done
    assert.deepEqual([lost.code, lost.json.evidence], [3, 'unavailable'])
    assert.match(lost.err, /four failed: nothing was written/)
    assert.equal(fs.existsSync(path.join(w.gate, 'went-on')), false)
  })

  test('a store with everything in it is only read by `status`, by a process of its own too', async () => {
    const w = world()
    await approve(w)
    await ends(w, 0, 'run', 'judge', '--id', 'one')
    const dead = drive(w, { hold: 'stage-start' }, ['run', 'judge', '--id', 'dead'])
    await dead.held
    await kill(dead)
    fs.appendFileSync(journalOf(w), '{"half')
    const [store, folder, temp] = [picture(storeOf(w)), picture(w.root), picture(w.temp)]
    const times = (): number[] => fs.readdirSync(storeOf(w), { recursive: true }).map((f) => fs.statSync(path.join(storeOf(w), String(f))).mtimeMs)
    const were = times()
    for (const args of [['status'], ['status', 'one'], ['status', 'dead'], ['status', 'none']]) await cli(w, ...args)
    assert.deepEqual([picture(storeOf(w)), picture(w.root), picture(w.temp)], [store, folder, temp])
    assert.deepEqual(times(), were)
  })
})
