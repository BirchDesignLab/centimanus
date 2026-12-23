// Folders that can hold links: where a link points, copying one folder into another, moving one, making
// a link, and taking a folder away. A junction on Windows is a link like any other. None of these ever goes
// through a link: what it points at can be the developer's own.

import fs from 'node:fs'
import path from 'node:path'
import { inside } from './where.ts'

/** Something in a folder that compare gives no digest of and copies nowhere, with its path from the top. */
export class Unsupported extends Error {
  /** The same without the reason: what a line says was refused. */
  readonly refused: string
  constructor(message: string, refused: string = message) {
    super(message)
    this.refused = refused
  }
}

const TRIES = 40
const WAIT_MS = 50

const slashes = (file: string): string => file.split(path.sep).join('/')

/** A path from the top of a project, with slashes. */
export const fromTop = (root: string, file: string): string => slashes(path.relative(root, file))

/** What a link points at, one step on, as a full path. The folder the link is in has to be a real one. */
export function targetOf(link: string): string {
  let to = fs.readlinkSync(link)
  // Windows can give the long form of a path. Only one that names a drive or a share is shortened: any
  // other (a volume by its id) stays as it is, and so is a place outside every project.
  if (process.platform === 'win32') to = to.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\(?=[a-z]:)/i, '')
  return path.resolve(path.dirname(link), to)
}

/** Where in the project a link points, from the top; null: outside it. */
export function targetIn(root: string, link: string): string | null {
  const to = targetOf(link)
  return inside(root, to) ? fromTop(root, to) : null
}

export type Kind = 'file' | 'folder' | 'link' | 'missing' | 'other'

/** What stands at a path from the top. A link on the way there is told as one, and not gone through. */
export function kindAt(root: string, name: string): Kind {
  let at = root
  const parts = name.split('/')
  for (const [i, part] of parts.entries()) {
    at = path.join(at, part)
    const stat = fs.lstatSync(at, { throwIfNoEntry: false })
    if (!stat) return 'missing'
    if (stat.isSymbolicLink()) return 'link'
    const last = i === parts.length - 1
    if (stat.isDirectory()) {
      if (last) return 'folder'
    } else return !last ? 'missing' : stat.isFile() ? 'file' : 'other'
  }
  return 'folder'
}

/**
 * Copies the bytes of a folder to a place that does not exist yet. Each link in it is handed to
 * `link`, with where it is and where it would be; nothing is made for it here.
 */
export function copyFolder(root: string, from: string, to: string, link: (at: string, made: string) => void): void {
  fs.mkdirSync(to)
  for (const d of fs.readdirSync(from, { withFileTypes: true })) {
    const [at, made] = [path.join(from, d.name), path.join(to, d.name)]
    if (d.isSymbolicLink()) link(at, made)
    else if (d.isDirectory()) copyFolder(root, at, made, link)
    // Never a hard link: one file under two names is one file.
    else if (d.isFile()) fs.copyFileSync(at, made, fs.constants.COPYFILE_EXCL)
    else throw new Unsupported(`unsupported file ${fromTop(root, at)}`)
  }
}

/** Whether a folder is at a place, through a link or not. null: nothing is there, or nothing that can be told. */
export function isFolder(place: string): boolean | null {
  try {
    return fs.statSync(place).isDirectory()
  } catch {
    return null
  }
}

/** Moves a file or a folder. Windows refuses to while another program (a virus scanner, say) looks into it, so it is asked again for a while. */
export function move(from: string, to: string): void {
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

/** Makes a link inside `folder` to another place inside it. Any other is never made. */
export function linkInside(folder: string, made: string, target: string, toFolder: boolean): void {
  if (!inside(folder, made) || !inside(folder, target)) throw new Error(`no link is made from ${made} to ${target}: it would leave ${folder}`)
  try {
    if (process.platform === 'win32') fs.symlinkSync(target, made, toFolder ? 'junction' : 'file')
    else fs.symlinkSync(path.relative(path.dirname(made), target) || '.', made)
  } catch (e) {
    // Windows lets not everyone make a link to a file.
    if ((e as NodeJS.ErrnoException).code === 'EPERM') {
      const what = `unsupported link ${fromTop(folder, made)}`
      throw new Unsupported(`${what}: this system does not let you make it`, what)
    }
    throw e
  }
}

/** Takes every link in a folder off, each by itself. What a link points at is not touched. */
export function takeLinksOff(folder: string): void {
  const off = (link: string): void => {
    try {
      fs.unlinkSync(link)
    } catch {
      // A folder mounted from elsewhere, which is not a link to every call. This takes off the mount alone,
      // and fails on a folder that holds anything itself.
      fs.rmdirSync(link)
    }
  }
  const top = fs.lstatSync(folder, { throwIfNoEntry: false })
  if (top?.isSymbolicLink()) off(folder)
  if (!top?.isDirectory()) return
  for (const d of fs.readdirSync(folder, { withFileTypes: true })) {
    if (d.isSymbolicLink()) off(path.join(folder, d.name))
    else if (d.isDirectory()) takeLinksOff(path.join(folder, d.name))
  }
}

export type Remover = (folder: string, options: fs.RmOptions) => void

/**
 * Removes a folder and all in it, and nothing a link in it points at. The links go first, by
 * themselves; while one is left the folder is not removed. Every folder compare removes goes this way.
 * `last` is for a test: what removes the folder once no link is in it.
 */
export function removeFolder(folder: string, last: Remover = fs.rmSync): void {
  takeLinksOff(folder)
  // A program can hold a file in it for a moment.
  last(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}

/** Removes a folder, and gives whether it is gone. A program that was left behind can hold a file in it. */
export function removed(folder: string): boolean {
  try {
    removeFolder(folder)
    return true
  } catch {
    return false
  }
}

/**
 * Puts folders of one project into another, at the same paths from the top: moved where the system
 * lets them be, copied where it does not (to another drive). Each link is made again to the same place
 * in the other project, since Windows writes down the full path a junction points at. A link out of the
 * project throws, before anything is moved.
 */
export function bring(from: string, to: string, names: string[]): void {
  const links: { at: string; target: string; toFolder: boolean }[] = []
  const look = (dir: string): void => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = path.join(dir, d.name)
      if (d.isDirectory()) look(at)
      if (!d.isSymbolicLink()) continue
      const target = targetIn(from, at)
      const what = `unsupported link ${fromTop(from, at)}`
      if (target === null) throw new Unsupported(`${what}: it points outside`, what)
      links.push({ at: fromTop(from, at), target, toFolder: isFolder(path.join(from, target)) ?? true })
    }
  }
  for (const name of names) look(path.join(from, name))
  for (const name of names) {
    const [source, place] = [path.join(from, name), path.join(to, name)]
    takeLinksOff(source)
    fs.mkdirSync(path.dirname(place), { recursive: true })
    try {
      move(source, place)
    } catch {
      copyFolder(from, source, place, () => {})
    }
  }
  for (const { at, target, toFolder } of links) linkInside(to, path.join(to, at), path.join(to, target), toFolder)
}
