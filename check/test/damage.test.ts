// Damage to what is kept, file by file, on a store a real run made. Each is put back before the next.
// Nothing damaged gives 0, 1 or 5, and a look at it writes nothing.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe } from 'node:test'
import zlib from 'node:zlib'
import type { Line } from '../src/journal.ts'
import { approve, ends, git, linesOf, looked, refused, runDir, storeOf, test, world, write } from './helpers.ts'
import type { World } from './helpers.ts'

/** Every object a file of its own, so that one can be taken away or lied about. */
function loosen(w: World): string {
  const bare = path.join(storeOf(w), 'store.git')
  const packs = path.join(bare, 'objects', 'pack')
  for (const name of fs.readdirSync(packs)) {
    const [from, aside] = [path.join(packs, name), path.join(w.gate, name)]
    fs.chmodSync(from, 0o666)
    fs.renameSync(from, aside)
  }
  for (const name of fs.readdirSync(w.gate).filter((n) => n.endsWith('.pack'))) {
    const { status, stderr } = spawnSync('git', ['--git-dir', bare, 'unpack-objects', '-q'], { input: fs.readFileSync(path.join(w.gate, name)), windowsHide: true, encoding: 'utf8' })
    assert.equal(status, 0, stderr)
  }
  return bare
}
const objectAt = (bare: string, oid: string): string => path.join(bare, 'objects', oid.slice(0, 2), oid.slice(2))
const lie = (type: string, body: string): Buffer => zlib.deflateSync(Buffer.from(`${type} ${Buffer.byteLength(body)}\0${body}`))

describe('damage', { concurrency: 2 }, () => {
  test('a file that is kept, gone or changed: no verdict, whatever it was', async () => {
    const w = world()
    await approve(w)
    await ends(w, 0, 'run', 'judge', '--id', 'good')
    write(w.root, 'a.txt', 'fail\n')
    await ends(w, 1, 'run', 'judge', '--id', 'bad')
    assert.deepEqual([(await looked(w, 'good')).slice(0, 3), (await looked(w, 'bad')).slice(0, 3)], [[5, 'complete', 'changed'], [1, 'complete', 'matches']])
    const bare = loosen(w)
    const line = (id: string, kind: Line['kind']): { commit: string; tree: string } => linesOf(w).find((l) => 'id' in l && l.id === id && l.kind === kind) as unknown as { commit: string; tree: string }
    const [good, bad, last] = [line('good', 'request'), line('bad', 'request'), line('bad', 'observed')]
    const blob = git(bare, 'rev-parse', `${bad.tree}:a.txt`).trim()
    const recipe = path.join(storeOf(w), 'recipes', fs.readdirSync(path.join(storeOf(w), 'recipes'))[0] as string)

    const files: [file: string, lies: Buffer | string, id: string, says: RegExp][] = [
      [recipe, '{}', 'bad', /kept recipe/],
      [path.join(runDir(w, 'bad'), 'trace.json'), '{"verdict":"pass"}', 'bad', /trace\.json/],
      [path.join(runDir(w, 'bad'), 'check.stdout'), 'x', 'bad', /check\.stdout/],
      [path.join(runDir(w, 'bad'), 'check.stderr'), 'x', 'bad', /check\.stderr/],
      [path.join(runDir(w, 'good'), 'trace.json'), '{"verdict":"pass","summary":"more"}', 'good', /trace\.json/],
      [objectAt(bare, bad.commit), lie('commit', `tree ${good.tree}\n\nx`), 'bad', /damaged/],
      [objectAt(bare, bad.tree), lie('tree', ''), 'bad', /damaged/],
      // The same length, and all git's own sums right: only its name gives it away.
      [objectAt(bare, blob), lie('blob', 'pass\n'), 'bad', new RegExp(`${blob} is not what its name says`)],
    ]
    for (const [file, lies, id, says] of files) {
      const was = fs.readFileSync(file)
      fs.chmodSync(file, 0o666)
      for (const now of [lies, null]) {
        if (now === null) fs.rmSync(file)
        else fs.writeFileSync(file, now)
        const [exit, evidence, , why] = await looked(w, id)
        assert.deepEqual([exit, evidence], [3, 'unavailable'], `${file} ${now === null ? 'gone' : 'changed'}`)
        if (now !== null || !file.includes('objects')) assert.match(why, says)
      }
      fs.writeFileSync(file, was)
    }
    assert.deepEqual((await looked(w, 'bad')).slice(0, 3), [1, 'complete', 'matches'], 'all is back')

    // A look whose commit is gone is no look: neither fresh nor damage.
    assert.notEqual(last.commit, bad.commit)
    fs.chmodSync(objectAt(bare, last.commit), 0o666)
    fs.rmSync(objectAt(bare, last.commit))
    assert.deepEqual([(await looked(w, 'good')).slice(0, 3), (await looked(w, 'bad')).slice(0, 3)], [[5, 'complete', 'unknown'], [1, 'complete', 'unknown']])
    // No new check is started on a recipe that is not the one approved.
    fs.appendFileSync(recipe, ' ')
    assert.match(await refused(w, 'approval-changed', 'run', 'judge'), /kept recipe/)
  })
})
