// Whether a line of a file ran in a command, by what Node itself counted (NODE_V8_COVERAGE). Node writes one file
// for each of its processes into the folder that is named there, and says for each script how often each part of it
// ran. Nothing but Node writes it, and a program that was compiled or bundled names other files: then it cannot be
// told. What a test does to hide it (worker threads, a cleared environment) cannot be told either.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export type LineRan = 'ran' | 'did not run' | 'not told'
type Range = { startOffset: number; endOffset: number; count: number }
type Script = { url: string; functions: Array<{ ranges: Range[] }> }

const plain = (file: string): string => {
  let real = path.resolve(file)
  try {
    real = fs.realpathSync.native(file)
  } catch {
    // Gone by now: as it was named.
  }
  return process.platform === 'win32' ? real.toLowerCase() : real
}

// Each script of each process, by its file.
function scriptsIn(folder: string): Array<{ file: string; script: Script }> {
  const names = fs.existsSync(folder) ? fs.readdirSync(folder).filter((n) => n.endsWith('.json')) : []
  return names.flatMap((n) => {
    try {
      const { result } = JSON.parse(fs.readFileSync(path.join(folder, n), 'utf8')) as { result: Script[] }
      return result.filter((s) => s.url.startsWith('file:')).map((s) => ({ file: plain(fileURLToPath(s.url.replace(/[?#].*$/, ''))), script: s }))
    } catch {
      return [] // Half written, by a process that was ended.
    }
  })
}

/** Those of `files` that were loaded at all. */
export function loadedIn(folder: string, files: string[]): string[] {
  const all = new Set(scriptsIn(folder).map((s) => s.file))
  return files.filter((f) => all.has(plain(f)))
}

/** Those of `files` in which any function ran. What a file does as it is loaded is none: V8 has the whole script as the
 *  first of its functions. */
export function functionRan(folder: string, files: string[]): string[] {
  const all = new Set(scriptsIn(folder).filter((s) => s.script.functions.slice(1).some((f) => (f.ranges[0]?.count ?? 0) > 0)).map((s) => s.file))
  return files.filter((f) => all.has(plain(f)))
}

// How often the character at `at` ran: by the smallest part that holds it.
function countAt(s: Script, at: number): number {
  const ranges = s.functions.flatMap((f) => f.ranges).filter((r) => r.startOffset <= at && at < r.endOffset)
  return ranges.reduce<Range | null>((a, r) => (a === null || r.endOffset - r.startOffset <= a.endOffset - a.startOffset ? r : a), null)?.count ?? 0
}

/** Whether any of what is from `from` up to `to` in `file` (its text is `text`) ran. `before`: it was loaded when
 *  the same command ran on the file as it was, so that not being loaded now says that it did not run. */
export function lineRan(folder: string, o: { file: string; text: string; from: number; to: number; before: boolean }): LineRan {
  const mine = scriptsIn(folder).filter((s) => s.file === plain(o.file))
  if (!mine.length) return o.before ? 'did not run' : 'not told'
  const at = Array.from({ length: Math.max(0, o.to - o.from) }, (_, i) => o.from + i).filter((i) => /\S/.test(o.text[i] ?? ''))
  // What was taken out is looked for where it stood.
  return mine.some(({ script }) => (at.length ? at : [o.from]).some((i) => countAt(script, i) > 0)) ? 'ran' : 'did not run'
}
