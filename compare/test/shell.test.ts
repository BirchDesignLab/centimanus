// A printed command is for a shell the developer pastes it into, so an argument has to come out of
// that shell as it went in. The real shell of this machine is asked.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ordinal } from '../src/choice.ts'
import { picks } from '../src/main.ts'
import { argument, quote } from '../src/shell.ts'
import { inShell, tmp, write } from './helpers.ts'

test('every argument comes back out of the real shell as it went in', () => {
  const dir = tmp('compare-shell')
  write(dir, 'argv.mjs', 'process.stdout.write(JSON.stringify(process.argv.slice(2)))')
  const texts = ["C:/work/O'Brien $demo", '#1,c4b12d', '1,3', '100000', 'none', 'plain/path.json', "it''s", '$(whoami)', '`tick`', '$env:PATH ${HOME}', 'a;b & c | d', '!history!', '%PATH%', 'caf\u00e9 \u2019curly\u2018', '(x) {y} [z] *', '~/x', '@x', '--flag']
  for (const as of [quote, argument]) {
    const said = inShell(`node ./argv.mjs ${texts.map((t) => as(t)).join(' ')}`, { cwd: dir })
    assert.deepEqual(JSON.parse(said), texts)
  }
})

test('each shell has its own way with a quote, and what is plain is written alike for both', () => {
  const root = "C:/work/O'Brien $demo"
  assert.equal(quote(root, 'PowerShell'), "'C:/work/O''Brien $demo'")
  assert.equal(quote(root, 'a POSIX shell'), "'C:/work/O'\\''Brien $demo'")
  for (const shell of ['PowerShell', 'a POSIX shell'] as const) {
    assert.equal(quote('#12,c4b12d', shell), '"#12,c4b12d"')
    assert.equal(argument('C:/work/demo', shell), 'C:/work/demo')
    assert.equal(argument('C:/my work', shell), '"C:/my work"')
  }
})

test('a number is written with its sign and read back as one, whatever its length; six digits alone are a name', () => {
  for (const id of [1, 12, 99_999, 100_000, 123_456, 1_234_567]) assert.deepEqual(picks(ordinal(id), 'a'), [id])
  assert.deepEqual(picks('12, #3 ,C4B12D', 'a'), [12, 3, 'c4b12d'])
  assert.deepEqual(picks('100000', 'a'), ['100000'])
  for (const bad of ['#0', '#c4b12d', '##1', '#', '0', '1.5', '']) assert.throws(() => picks(bad, 'a'), /--a is unit numbers or names/, bad)
})
