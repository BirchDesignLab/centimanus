// The checks of a pair are sealed: new files of one seat are copied out of the checkout, and one digest is made
// over all of them. The caller keeps that digest in memory. Before each use the copy is held to it, and the files
// are written out from the copy anew. Nothing here stops anybody from changing one: a change is found.
//
// Until the build is there, no check may become an object of git's: a second worktree shares the store, and the
// seat in it could read it there. So git is only asked here (`rev-parse`, `status`), and the engine hashes by itself.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { plainName } from './judge.ts'

export const MOST_FILES = 40
export const MOST_BYTES = 1024 * 1024

export type SealedFile = { path: string; sha256: string; bytes: number } // `path`: from the checkout, with `/`
export type Seal = { digest: string; files: SealedFile[] }

// What was written cannot be sealed. `why`: each reason, for the seat that is to put it right.
export class NotSealed extends Error {
  why: string[]
  constructor(why: string[]) {
    super(`the checks cannot be sealed: ${why.join('; ')}`)
    this.why = why
  }
}

const sha256 = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex')
const quoted = (name: string): string => JSON.stringify(name.slice(0, 200))

// One digest over each file's name, size and hash. The order they come in makes no difference.
export const sealDigest = (files: SealedFile[]): string => sha256(files.map((f) => `${f.sha256} ${f.bytes} ${f.path}\n`).sort().join(''))

// Why a file with this name is not sealed. `pair` in it keeps these files and the builder's own apart.
export function nameProblem(name: string): string | null {
  const parts = name.split('/')
  if (!plainName(name)) return 'its name may hold only letters, digits and . _ - / and no part of it may begin with a dash'
  if (parts.some((p) => p === '' || p === '.' || p === '..' || p.toLowerCase() === '.git')) return 'its path goes somewhere else'
  if (parts.some((p) => p.endsWith('.') || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p))) return 'Windows takes its name for another'
  if (!(parts.at(-1) as string).toLowerCase().includes('pair')) return 'its name must have "pair" in it'
  return null
}

// A file's bytes, or why they are not taken: no link may stand in its place or on the way to it, and no second
// name may lead to the same bytes.
function plainFile(root: string, name: string): Buffer | string {
  const parts = name.split('/')
  for (let n = 1; n <= parts.length; n++) {
    const stat = fs.lstatSync(path.join(root, ...parts.slice(0, n)), { throwIfNoEntry: false })
    if (!stat) return 'is not there'
    if (stat.isSymbolicLink()) return n < parts.length ? 'is behind a link' : 'is a link'
    if (n < parts.length ? !stat.isDirectory() : !stat.isFile()) return 'is not a file'
    if (n === parts.length && stat.nlink > 1) return 'is a link: its bytes have a second name'
  }
  return fs.readFileSync(path.join(root, name))
}

// The bytes of a sealed file, or what is not as it was sealed.
function sealedFile(root: string, f: SealedFile): Buffer | string {
  const got = plainFile(root, f.path)
  if (typeof got === 'string') return `${f.path} ${got}`
  return sha256(got) === f.sha256 && got.length === f.bytes ? got : `${f.path} is not what was sealed`
}

/** Seals what is new in `checkout`: all of it, and nothing else may have changed since `head`. `claimed`: the
 *  files that the checks are said to be in. `to`: the copy's folder, which this makes. Throws `NotSealed`. */
export function seal(o: { checkout: string; head: string; claimed: string[]; to: string }): Seal {
  const env = { ...process.env }
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[k]
  const git = (...args: string[]): string => {
    const got = spawnSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], { cwd: o.checkout, env, encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true })
    if (got.error || got.status !== 0) throw new Error(`git could not say what is new in ${o.checkout}: ${got.error?.message ?? got.stderr.trim()}`)
    return got.stdout
  }
  // Git gives names from the top of a checkout.
  if (git('rev-parse', '--show-prefix').trim()) throw new Error(`${o.checkout} is not the top of its checkout`)
  const why: string[] = []
  if (git('rev-parse', 'HEAD').trim() !== o.head) why.push('something was committed: the checks may not be in git before the build is done')
  const names: string[] = []
  for (const line of git('status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames', '--ignore-submodules=none').split('\0').filter(Boolean)) {
    const [state, name] = [line.slice(0, 2), line.slice(3)]
    if (state === '??') names.push(name)
    else why.push(`${quoted(name)} ${state[0] === 'A' ? 'was added to git: the checks may not be in git before the build is done' : 'is a file that git tracks, and was changed: only new files may be written'}`)
  }
  if (!names.length) why.push('there is no new file')
  if (names.length > MOST_FILES) why.push(`there are ${names.length} new files, and ${MOST_FILES} are the most`)
  for (const name of new Set(o.claimed)) if (!names.includes(name)) why.push(`${quoted(name)} is said to have a check, and is no new file: it is not there, or git ignores it`)

  const found: Array<{ file: SealedFile; text: Buffer }> = []
  let bytes = 0
  for (const name of names.slice(0, MOST_FILES)) {
    const problem = nameProblem(name)
    if (problem) {
      why.push(`${quoted(name)}: ${problem}`)
      continue
    }
    // Its size is asked before it is read.
    bytes += fs.lstatSync(path.join(o.checkout, name), { throwIfNoEntry: false })?.size ?? 0
    if (bytes > MOST_BYTES) {
      why.push(`the new files have more than ${MOST_BYTES} bytes together`)
      break
    }
    const text = plainFile(o.checkout, name)
    if (typeof text === 'string') why.push(`${quoted(name)} ${text}`)
    else found.push({ file: { path: name, sha256: sha256(text), bytes: text.length }, text })
  }
  if (why.length) throw new NotSealed(why)

  const files = found.map((f) => f.file)
  const made = { digest: sealDigest(files), files }
  fs.mkdirSync(o.to)
  for (const { file, text } of found) {
    fs.mkdirSync(path.dirname(path.join(o.to, file.path)), { recursive: true })
    fs.writeFileSync(path.join(o.to, file.path), text, { flag: 'wx' })
  }
  const wrong = copyProblem(files, made.digest, o.to)
  if (wrong) throw new Error(`the copy of the checks could not be made: ${wrong}`)
  return made
}

/** What is not as it was sealed in the copy, null when all of it is. `digest` is the one kept in memory, and
 *  `files` may come from a journal. */
export function copyProblem(files: SealedFile[], digest: string, copy: string): string | null {
  if (sealDigest(files) !== digest) return 'the list of the sealed files is not the one that was sealed'
  for (const f of files) {
    const got = sealedFile(copy, f)
    if (typeof got === 'string') return `in the copy ${got}`
  }
  const there = fs.readdirSync(copy, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory())
  return there.length === files.length ? null : 'the copy has a file that was not sealed'
}

/** The same of the files where they are used. What else is in that folder is not looked at. */
export function placeProblem(files: SealedFile[], tree: string): string | null {
  for (const f of files) {
    const got = sealedFile(tree, f)
    if (typeof got === 'string') return got
  }
  return null
}

/** Writes the sealed files into `tree` from the copy, after the copy is held to `digest`. When one of them may
 *  not be written, none is. `again`: they were there before, from the seat or from this, and are written anew;
 *  else a file in the place of one is somebody's own, and is never written over. */
export function layOut(o: { files: SealedFile[]; digest: string; copy: string; tree: string; again: boolean }): void {
  const wrong = copyProblem(o.files, o.digest, o.copy)
  if (wrong) throw new Error(`the checks are not used: ${wrong}`)
  const texts = o.files.map((f) => {
    const text = sealedFile(o.copy, f)
    if (typeof text === 'string') throw new Error(`the checks are not used: in the copy ${text}`)
    const now = plainFile(o.tree, f.path)
    if (typeof now === 'string' && now !== 'is not there') throw new Error(`the checks are not put into ${o.tree}: ${f.path} ${now}`)
    if (typeof now !== 'string' && !o.again) throw new Error(`the checks are not put into ${o.tree}: it has a ${f.path} of its own`)
    return { to: path.join(o.tree, f.path), text }
  })
  for (const { to, text } of texts) {
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.writeFileSync(to, text, { flag: o.again ? 'w' : 'wx' })
  }
}
