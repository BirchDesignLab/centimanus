// What the tests of the look through what goes out share (outgoingpush, outgoingstop and outgoinglaunch): the rig of a
// wave and its review, with a list of made-up names.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { seams } from '../src/main.ts'
import { runIn } from '../src/review.ts'
import type { Runs } from '../src/review.ts'
import type { Look } from '../src/show.ts'
import { sh, tmp } from './helpers.ts'
import { build, setup, text } from './review-rig.ts'
import type { Setup } from './review-rig.ts'

export const NAME = 'big fish'
export const listed = (s: Setup, list: unknown = { names: [{ text: 'red door' }, { text: NAME }] }): void => fs.writeFileSync(path.join(s.data, 'outgoing.json'), typeof list === 'string' ? list : JSON.stringify(list))
// The rig, but what is pushed goes to its own bare origin all the same. `gh`: what it answers to a pull request.
export function world(gh?: { status: number; out: string }): Setup {
  const s = setup()
  const was = seams.push as Runs
  seams.push = (cmd, args) => {
    const got = was(cmd, args)
    return cmd === 'git' && args[0] === 'push' ? runIn(s.dir)(cmd, args) : cmd === 'gh' && args[1] === 'create' && gh ? gh : got
  }
  return s
}
export const onOrigin = (s: Setup): string[] => sh(s.origin, 'for-each-ref', '--format=%(refname:short) %(objectname)').split('\n')
export const calls = (s: Setup): number => s.claude.calls.length + s.codex.calls.length
export const idOf = (s: Setup, n = 0): string => [...text(s).matchAll(/^run (en_\w+)$/gm)][n]?.[1] as string
export const without = (argv: string[], ...flags: string[]): string[] => argv.filter((_, i) => !flags.includes(argv[i] as string) && !flags.includes(argv[i - 1] as string))
// The build, with a file that holds what is given.
export const builds = (s: Setup, what: string, file = 'a.txt') => {
  fs.writeFileSync(path.join(s.dir, file), `one\n${what}\n`)
  sh(s.dir, 'add', '-A')
  return build(s)
}
export const briefOf = (s: Setup): string[] => {
  const file = path.join(tmp('engine-brief-'), 'b.md')
  fs.writeFileSync(file, '# Do it\n\nAll of it.\n')
  return [file, '--repo', s.dir, '--cap', '3', '--on', 'claude']
}
export async function look(s: Setup, command: (argv: string[]) => Promise<number>, argv: string[]): Promise<Look> {
  s.said.length = 0
  assert.equal(await command([...argv, '--show']), 0, text(s))
  const line = s.said.find((l) => l.startsWith('{')) as string
  s.said.length = 0
  return JSON.parse(line) as Look
}
