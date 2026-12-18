import assert from 'node:assert/strict'
import { test } from 'node:test'
import { envVar, makeEnvReader } from '../src/env.ts'

test('env: the new name only, the old name only (used, one notice), both (the new wins, no notice), neither', () => {
  const said: string[] = []
  const read = makeEnvReader((line) => said.push(line))

  assert.equal(read('CENTIMANUS_DATA', { CENTIMANUS_DATA: 'new' }), 'new')
  assert.deepEqual(said, [])

  assert.equal(read('CENTIMANUS_DATA', { ONETOOL_DATA: 'old' }), 'old')
  assert.deepEqual(said, ['ONETOOL_DATA is read for now; set CENTIMANUS_DATA instead'])
  // Once per process per variable: a second read says nothing more, a different variable says its own.
  assert.equal(read('CENTIMANUS_DATA', { ONETOOL_DATA: 'old2' }), 'old2')
  assert.equal(said.length, 1)
  assert.equal(read('CENTIMANUS_PORT', { ONETOOL_PORT: '9' }), '9')
  assert.deepEqual(said.slice(1), ['ONETOOL_PORT is read for now; set CENTIMANUS_PORT instead'])

  // Both set: the new one wins, and no notice is given (a fresh reader, so none was told before).
  const quiet: string[] = []
  const read2 = makeEnvReader((line) => quiet.push(line))
  assert.equal(read2('CENTIMANUS_DATA', { CENTIMANUS_DATA: 'new', ONETOOL_DATA: 'old' }), 'new')
  assert.deepEqual(quiet, [])

  // A set but empty new variable is set: it wins over the old one.
  assert.equal(read2('CENTIMANUS_DATA', { CENTIMANUS_DATA: '', ONETOOL_DATA: 'old' }), '')
  assert.deepEqual(quiet, [])

  // Neither.
  assert.equal(read2('CENTIMANUS_RECORDS', {}), undefined)
  assert.deepEqual(quiet, [])
})

test('env: a name that is not CENTIMANUS_* is refused, and a notice that cannot be written changes nothing', () => {
  const read = makeEnvReader(() => {
    throw new Error('stderr is closed')
  })
  assert.throws(() => read('DATA', {}), /not a CENTIMANUS_\* variable/)
  assert.equal(read('CENTIMANUS_KIT', { ONETOOL_KIT: 'k' }), 'k')
  assert.equal(typeof envVar, 'function')
})
