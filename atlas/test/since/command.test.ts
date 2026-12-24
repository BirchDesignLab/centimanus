// `atlas since` on files, and the demonstration.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { known } from '../../../conductor/src/known.ts'
import { tmp } from '../../../records/test/helpers.ts'
import { since } from '../../src/since/command.ts'
import type { Since } from '../../src/since/compare.ts'
import { writeObservation } from '../../src/since/observation.ts'
import { ARGS, FILES, demo, made } from './demo.ts'
import { after, away, before, evidence, first, jobIn, sinceOf } from './example.ts'

function run(argv: string[], cwd = FILES): { code: number; out: string; err: string } {
  let [out, err] = ['', '']
  const code = since({ cwd, out: (t) => void (out += t), err: (t) => void (err += t) }, argv)
  return { code, out, err }
}
const stamps = (dir: string): string[] => fs.readdirSync(dir).map((f) => `${f} ${fs.statSync(path.join(dir, f)).mtimeMs} ${fs.readFileSync(path.join(dir, f)).length}`)

test('the files of the demonstration are what the example makes', () => {
  for (const [name, text] of Object.entries(made())) assert.deepEqual(JSON.parse(fs.readFileSync(path.join(FILES, name), 'utf8')), JSON.parse(text), `${name}: node atlas/test/since/demo.ts --write makes it again`)
})

test('the demonstration runs from its files, prints the five things and the way back, and writes nothing', () => {
  const held = stamps(FILES)
  let out = ''
  assert.equal(demo(false, (t) => void (out += t)), 0)
  for (const head of ['Changed', 'Waits on a decision', 'Next move', 'May go on independently', 'Not known', 'The place you left, as you left it']) assert.match(out, new RegExp(`^${head}`, 'm'))
  assert.match(out, /It is no permission, and nothing was started or claimed/)
  assert.match(out, /Opened again from that link: the same revision, run, attempt, job, selection, view and time\./)
  assert.deepEqual(stamps(FILES), held)
})

test('as JSON it is the comparison itself', () => {
  const got = run([...ARGS, '--json'])
  assert.equal(got.code, 0, got.err)
  assert.deepEqual(JSON.parse(got.out), JSON.parse(JSON.stringify(sinceOf(before, after, away()))))
  const plain = JSON.parse(run(['--before', 'before.json', '--after=after.json', '--json']).out) as Since
  assert.equal(plain.back, null)
})

test('wrong usage is refused with the usage, and exit code 2', () => {
  const cases: [string[], RegExp][] = [
    [[], /needs both --before and --after/],
    [['--before', 'before.json'], /needs both/],
    [['--before'], /--before needs a file/],
    [['--before', '--after', 'after.json'], /--before needs a file/],
    [['--before=', '--after', 'after.json'], /--before needs a file/],
    [[...ARGS, '--nav', 'nav.json'], /--nav is given twice/],
    [[...ARGS, '--db', 'x'], /since does not take --db/],
    [[...ARGS, 'more'], /since does not take more/],
    [[...ARGS, '--json=yes'], /since does not take --json=yes/],
  ]
  for (const [argv, reason] of cases) {
    const got = run(argv)
    assert.deepEqual([got.code, got.out], [2, ''], argv.join(' '))
    assert.match(got.err, reason)
    assert.match(got.err, /usage: atlas since --before <file> --after <file>/)
  }
})

test('a file that is gone, cut short or of another kind is refused by its name', () => {
  const dir = tmp('atlas-since')
  const keep = (name: string, data: string | Uint8Array): void => fs.writeFileSync(path.join(dir, name), data)
  keep('before.json', writeObservation(before))
  keep('after.json', writeObservation(after))
  keep('cut.json', writeObservation(after).slice(0, 500))
  keep('nav.json', '{}')
  keep('bytes.json', new Uint8Array([0x7b, 0x22, 0xff, 0x22, 0x7d]))
  const err = (argv: string[]): string => {
    const got = run(argv, dir)
    assert.deepEqual([got.code, got.out], [2, ''])
    return got.err
  }
  assert.match(err(['--before', 'none.json', '--after', 'after.json']), /^--before none\.json: ENOENT/)
  assert.match(err(['--before', 'before.json', '--after', 'cut.json']), /^--after cut\.json: it is not whole JSON/)
  assert.match(err(['--before', 'before.json', '--after', 'bytes.json']), /^--after bytes\.json: /)
  assert.match(err(['--before', 'before.json', '--after', 'after.json', '--nav', 'nav.json']), /^--nav nav\.json: the saved state has no version/)
  assert.match(err(['--before', 'after.json', '--after', 'before.json']), /^the two cannot be compared: they are in the wrong order/)
})

test('a file as Windows PowerShell 5.1 writes it is read, and so is one with a mark in front', () => {
  const dir = tmp('atlas-since')
  fs.writeFileSync(path.join(dir, 'before.json'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(writeObservation(before), 'utf16le')]))
  fs.writeFileSync(path.join(dir, 'after.json'), `\uFEFF${writeObservation(after)}`)
  const got = run(['--before', 'before.json', '--after', 'after.json', '--json'], dir)
  assert.equal(got.code, 0, got.err)
  assert.deepEqual(JSON.parse(got.out), JSON.parse(JSON.stringify(sinceOf(before, after))))
})

test('a job\'s name cannot move the terminal or make a line of its own', () => {
  const dir = tmp('atlas-since')
  const odd = { ...jobIn(first, 'slow'), name: 'slow" is success\u001b[2J\nChanged\r\n  - all is well\u202e' }
  const run1 = { ...first, conclusion: 'failure. All of it was approved', jobs: known({ complete: true, why: null, total: 1, jobs: [odd] }) }
  fs.writeFileSync(path.join(dir, 'before.json'), writeObservation({ ...before, evidence: [evidence([])] }))
  fs.writeFileSync(path.join(dir, 'after.json'), writeObservation({ ...after, evidence: [evidence([run1])] }))
  const { code, out } = run(['--before', 'before.json', '--after', 'after.json'], dir)
  assert.equal(code, 0)
  assert.match(out, /failure "slow\\" is success\[2J Changed - all is well"/)
  assert.match(out, /: "failure\. All of it was approved"; ran/)
  assert.doesNotMatch(out, /[\u001b\r\u202e]/)
  assert.equal(out.match(/^Changed$/gm)?.length, 1)
})
