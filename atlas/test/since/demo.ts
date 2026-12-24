// The return, from beginning to end, with no network and nothing written:
//
//   node atlas/test/since/demo.ts [--json]
//
// The two observations and the saved place are files in fixtures/, as a real reader would leave them.
// `--write` makes those files again from example.ts, and a test holds them to it.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { load, readLink, save } from '../../src/nav/index.ts'
import { since } from '../../src/since/command.ts'
import { writeObservation } from '../../src/since/observation.ts'
import { after, away, before } from './example.ts'

export const FILES = path.join(import.meta.dirname, 'fixtures')
export const ARGS = ['--before', 'before.json', '--after', 'after.json', '--nav', 'nav.json']
export const made = (): Record<string, string> => ({ 'before.json': writeObservation(before), 'after.json': writeObservation(after), 'nav.json': save(away()) })

export function demo(json: boolean, out: (text: string) => void): number {
  let got = ''
  const keep = (t: string): void => {
    got += t
  }
  const code = since({ cwd: FILES, out: keep, err: keep }, json ? [...ARGS, '--json'] : ARGS)
  out(got)
  if (code !== 0 || json) return code
  // The link it prints, opened after a restart, is the place that was left and no other.
  const nav = load(fs.readFileSync(path.join(FILES, 'nav.json'), 'utf8'))
  const place = readLink(/^ {2}open +(\S+)$/m.exec(got)?.[1] ?? '')
  assert.ok(nav.ok && nav.value.left !== null && place.ok)
  assert.deepEqual(place.value, nav.value.left.place)
  out('\nOpened again from that link: the same revision, run, attempt, job, selection, view and time.\n')
  return 0
}

if (import.meta.main) {
  if (process.argv.includes('--write')) {
    fs.mkdirSync(FILES, { recursive: true })
    for (const [name, text] of Object.entries(made())) fs.writeFileSync(path.join(FILES, name), `${JSON.stringify(JSON.parse(text), null, 1)}\n`)
  } else process.exitCode = demo(process.argv.includes('--json'), (t) => process.stdout.write(t))
}
