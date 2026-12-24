// `atlas since`: reads two observations and prints what changed between them. It reads the files it is
// given and nothing else: no source is asked, nothing is started and nothing is written.

import fs from 'node:fs'
import path from 'node:path'
import { message } from '../../../conductor/src/known.ts'
import { load } from '../nav/index.ts'
import type { Read } from '../nav/index.ts'
import { listingOf } from '../work/view.ts'
import { compare } from './compare.ts'
import { readObservation } from './observation.ts'
import { plain, sinceText } from './text.ts'

export type Io = { cwd: string; out: (text: string) => void; err: (text: string) => void }

const USAGE = 'usage: atlas since --before <file> --after <file> [--nav <file>] [--json]'
const FILES = ['before', 'after', 'nav']

type Args = { files: Map<string, string>; json: boolean }

function argsOf(argv: string[]): Args | string {
  const files = new Map<string, string>()
  let json = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    const [, name = '', given] = /^--([^=]*)(?:=(.*))?$/s.exec(arg) ?? []
    if (name === 'json' && given === undefined) json = true
    else if (!FILES.includes(name)) return `since does not take ${arg}`
    else if (files.has(name)) return `--${name} is given twice`
    else {
      const file = given ?? argv[++i]
      if (file === undefined || file === '' || (given === undefined && file.startsWith('--'))) return `--${name} needs a file`
      files.set(name, file)
    }
  }
  return files.has('before') && files.has('after') ? { files, json } : 'since needs both --before and --after'
}

// Windows PowerShell 5.1 writes UTF-16 with `>`, and says so in the first two bytes. Any other text
// that is not UTF-8 is refused, since a name in it would be read as another.
function textOf(file: string): Read<string> {
  try {
    const bytes = fs.readFileSync(file)
    return { ok: true, value: new TextDecoder(bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8', { fatal: true }).decode(bytes) }
  } catch (e) {
    return { ok: false, why: message(e) }
  }
}

/** Runs `since` on what follows it on the command line. Returns the exit code: 0 the two were compared, 2 refused or wrong usage. */
export function since(io: Io, argv: string[]): number {
  const refuse = (text: string): number => {
    io.err(`${text}\n`)
    return 2
  }
  if (argv.includes('--help')) {
    io.out(`${USAGE}\n`)
    return 0
  }
  const args = argsOf(argv)
  if (typeof args === 'string') return refuse(`${args}\n${USAGE}`)
  const read = <T>(name: string, as: (text: string) => Read<T>): Read<T> => {
    const file = args.files.get(name) as string
    const got = textOf(path.resolve(io.cwd, file))
    const value = got.ok ? as(got.value) : got
    return value.ok ? value : { ok: false, why: `--${name} ${file}: ${plain(value.why)}` }
  }
  const before = read('before', readObservation)
  if (!before.ok) return refuse(before.why)
  const after = read('after', readObservation)
  if (!after.ok) return refuse(after.why)
  const nav = args.files.has('nav') ? read('nav', load) : null
  if (nav?.ok === false) return refuse(nav.why)
  const got = compare(before.value, after.value, nav === null ? null : nav.value, listingOf)
  if (!got.ok) return refuse(`the two cannot be compared: ${plain(got.why)}`)
  io.out(args.json ? `${JSON.stringify(got.value, null, 2)}\n` : sinceText(got.value))
  return 0
}
