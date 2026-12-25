// What another process has written of a file of JSON lines so far. It imports nothing of the test runner, since
// the stand-ins read with it too.

import fs from 'node:fs'

/**
 * The whole lines of a file, or none where there is no file yet. A line without its end is still being
 * written, so it is not there yet. A whole one that is no JSON is damage, and is thrown.
 */
export function linesIn<T>(file: string): T[] {
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf8').split('\n').slice(0, -1).map((l) => JSON.parse(l) as T)
}
