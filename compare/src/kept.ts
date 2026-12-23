// What is kept by its digest: each artifact a build made, under `artifacts/<kind>/<sha256>/content`,
// and the recipes as they were read, under `recipes/`. Each is written once. A place that is there
// already is read again before it is taken as kept, and one that is not what its name says is refused
// and never written over. The kind is in the place: a file that holds exactly `[]` and an empty
// folder have one digest.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { contentsOf, digestOf, fileDigest, sha256 } from './digest.ts'
import type { Digest } from './digest.ts'
import { copyFolder, fromTop, kindAt, removeFolder, Unsupported } from './folder.ts'
import { Refused } from './git.ts'
import type { Store } from './git.ts'
import type { Recipe } from './recipe.ts'
import { inStore } from './record.ts'
import type { Artifact } from './record.ts'

const TRIES = 40
const WAIT_MS = 50

// Windows refuses to move a folder while another program (a virus scanner, say) looks into it.
function move(from: string, to: string): void {
  for (let left = TRIES; ; left--) {
    try {
      fs.renameSync(from, to)
      return
    } catch (e) {
      if (left <= 1 || !['EPERM', 'EACCES', 'EBUSY'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WAIT_MS)
    }
  }
}

// Only for what holds no link: a kept artifact is in no project a link could be told from.
const digestAt = (place: string, kind: 'file' | 'folder'): Digest => (kind === 'file' ? fileDigest(place) : digestOf(contentsOf(place, place)))

// Whether what stands at a kept place is what the place says.
function holds(store: Store, place: string, kind: 'file' | 'folder', digest: string): boolean {
  if (kindAt(store.dir, inStore(store, place)) !== kind) return false
  try {
    return digestAt(place, kind).sha256 === digest
  } catch (e) {
    if (e instanceof Unsupported) return false
    throw e
  }
}

const spoiled = (place: string): Refused => new Refused(`${place} is not what its name says: something changed it since it was kept. It is left as it is; move it away, and what it was can be kept again`)

// Moves what was written aside to its place, or holds the place to its name when it is there.
function put(store: Store, aside: string, place: string, kind: 'file' | 'folder', digest: string): void {
  if (fs.lstatSync(place, { throwIfNoEntry: false })) {
    if (!holds(store, place, kind, digest)) throw spoiled(place)
    return
  }
  fs.mkdirSync(path.dirname(place), { recursive: true })
  move(aside, place)
}

function aside<T>(store: Store, under: string, job: (place: string) => T): T {
  const dir = path.join(store.dir, under)
  fs.mkdirSync(dir, { recursive: true })
  const place = path.join(dir, `aside-${process.pid}-${crypto.randomBytes(6).toString('hex')}`)
  try {
    return job(place)
  } finally {
    removeFolder(place)
  }
}

/** Keeps the recipe's bytes, and gives where. */
export function keepRecipe(store: Store, recipe: Recipe): string {
  const place = path.join(store.dir, 'recipes', `${recipe.sha256}.json`)
  aside(store, 'recipes', (file) => {
    fs.writeFileSync(file, recipe.bytes)
    put(store, file, place, 'file', sha256(recipe.bytes))
  })
  return inStore(store, place)
}

export const missing = (name: string): Artifact => ({ path: name, kind: 'missing', sha256: null, files: 0, bytes: 0, kept: null, afterCheck: null })

/** Keeps what a build made at a path of its cell. The digest is that of the bytes that were kept. */
export function keepArtifact(store: Store, cell: string, name: string): Artifact {
  const kind = kindAt(cell, name)
  if (kind === 'missing') return missing(name)
  if (kind === 'link') {
    // The path itself, or the folder on the way to it. It is not followed, so nothing is said of what is there.
    const parts = name.split('/')
    const link = parts.map((_, i) => parts.slice(0, i + 1).join('/')).find((p) => kindAt(cell, p) === 'link') as string
    return { ...missing(name), kind: 'link', refused: `unsupported link ${link}` }
  }
  if (kind === 'other') throw new Unsupported(`unsupported file ${name}`)
  return aside(store, 'artifacts', (copy) => {
    const from = path.join(cell, name)
    // The copy goes past each link, so what is counted in it is the files.
    const links: string[] = []
    if (kind === 'file') fs.copyFileSync(from, copy)
    else copyFolder(cell, from, copy, (at) => void links.push(fromTop(cell, at)))
    const digest = digestAt(copy, kind)
    const [link] = links.sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')))
    if (link !== undefined) return { ...missing(name), kind, files: digest.files, bytes: digest.bytes, refused: `unsupported link ${link}` }
    const place = path.join(store.dir, 'artifacts', kind, digest.sha256, 'content')
    put(store, copy, place, kind, digest.sha256)
    return { path: name, kind, ...digest, kept: inStore(store, place), afterCheck: null }
  })
}

/** What became of an artifact in its cell since it was kept. */
export function artifactSince(cell: string, was: Artifact): 'same' | 'changed' | 'gone' {
  const kind = kindAt(cell, was.path)
  if (kind === 'missing') return 'gone'
  if (kind !== was.kind) return 'changed'
  const place = path.join(cell, was.path)
  try {
    return (kind === 'file' ? fileDigest(place) : digestOf(contentsOf(place, place, true))).sha256 === was.sha256 ? 'same' : 'changed'
  } catch {
    return 'changed' // it cannot be read, so nothing says it is the same
  }
}
