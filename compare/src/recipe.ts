// A recipe: a JSON file in the repository being compared that says what to capture, how to build
// and check a cell, and how long each may take. Unknown keys are refused, so a mistyped one is not
// quietly nothing.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Refused } from './git.ts'

export type Recipe = {
  exclude: string[]
  // Installs the packages a cell's code needs. null: the recipe names none.
  install: string[] | null
  // The files the install reads, the folders it makes, and what the build makes.
  manifests: string[]
  packages: string[]
  artifacts: string[]
  build: string[] | null
  check: string[]
  timeoutMs: number
  env: string[]
  pinned: string[]
  sha256: string
  // The recipe as it was read.
  bytes: Buffer
}

const DEFAULT_TIMEOUT_MS = 60_000
const MAX_TIMEOUT_MS = 30 * 60_000

export function readRecipe(file: string): Recipe {
  let data: Record<string, unknown>
  let sha256: string
  let bytes: Buffer
  try {
    bytes = fs.readFileSync(file)
    sha256 = crypto.createHash('sha256').update(bytes).digest('hex')
    data = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>
  } catch (e) {
    throw new Refused(`cannot read the recipe ${file}: ${(e as Error).message}`)
  }
  const wrong = (what: string): never => {
    throw new Refused(`the recipe ${file}: ${what}`)
  }
  const object = (v: unknown, what: string, keys: string[]): Record<string, unknown> => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return wrong(`${what} must be an object`)
    for (const key of Object.keys(v)) if (!keys.includes(key)) wrong(`${what} has no "${key}" (it has ${keys.join(', ')})`)
    return v as Record<string, unknown>
  }
  const strings = (v: unknown, what: string): string[] => (Array.isArray(v) && v.every((x) => typeof x === 'string' && x) ? (v as string[]) : wrong(`"${what}" must be a list of strings`))
  const command = (v: unknown, what: string): string[] => {
    const argv = strings(v, what)
    return argv.length ? argv : wrong(`"${what}" names no program`)
  }

  // From the top of the tree, with slashes.
  const paths = (v: unknown, what: string): string[] =>
    (v === undefined ? [] : strings(v, what)).map((given) => {
      const p = path.posix.normalize(given.replaceAll('\\', '/')).replace(/\/$/, '')
      return p === '.' || p === '..' || p.startsWith('../') || path.isAbsolute(p) ? wrong(`"${what}" names files or folders from the top of the tree, not "${given}"`) : p
    })
  // A pattern would name nothing here, and nothing would say so.
  const exact = (v: unknown, what: string): string[] => {
    const list = paths(v, what)
    const pattern = list.find((p) => /[*?]/.test(p))
    if (pattern !== undefined) wrong(`"${what}" takes exact paths and no patterns, not "${pattern}"`)
    const twice = list.find((p, i) => list.indexOf(p) !== i)
    return twice === undefined ? list : wrong(`"${what}" names "${twice}" twice`)
  }

  const top = object(data, 'the recipe', ['capture', 'install', 'manifests', 'packages', 'artifacts', 'build', 'check', 'timeoutMs', 'env', 'pinned'])
  const capture = top.capture === undefined ? {} : object(top.capture, '"capture"', ['exclude'])
  const exclude = capture.exclude === undefined ? [] : strings(capture.exclude, 'capture.exclude')
  const back = exclude.find((p) => p.startsWith('!'))
  if (back !== undefined) wrong(`"${back}" would bring ignored files in, and "capture.exclude" only leaves files out`)
  const timeoutMs = top.timeoutMs ?? DEFAULT_TIMEOUT_MS
  if (typeof timeoutMs !== 'number' || !(timeoutMs > 0) || timeoutMs > MAX_TIMEOUT_MS) wrong(`"timeoutMs" must be from 1 to ${MAX_TIMEOUT_MS}`)
  const install = top.install === undefined ? null : command(top.install, 'install')
  const [manifests, packages] = [exact(top.manifests, 'manifests'), exact(top.packages, 'packages')]
  for (const [what, list, are] of [['manifests', manifests, 'the files it reads'], ['packages', packages, 'the folders it makes']] as const) {
    if (install === null && top[what] !== undefined) wrong(`"${what}" goes with "install", and there is none`)
    if (install !== null && !list.length) wrong(`"install" needs "${what}", ${are}`)
  }
  const within = packages.find((p) => packages.some((other) => p.startsWith(`${other}/`)))
  if (within !== undefined) wrong(`"packages" names "${within}", which is inside another of them`)
  return {
    exclude,
    install,
    manifests,
    packages,
    artifacts: exact(top.artifacts, 'artifacts'),
    build: top.build === undefined ? null : command(top.build, 'build'),
    check: command(top.check, 'check'),
    timeoutMs: timeoutMs as number,
    env: top.env === undefined ? [] : strings(top.env, 'env'),
    pinned: paths(top.pinned, 'pinned'),
    // Of the bytes that were read, so a run can say which recipe judged it.
    sha256,
    bytes,
  }
}
