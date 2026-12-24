// A reporter for `node --test`, which check.mjs gives a shard beside the spec and junit reporters. It
// writes one JSON line for the run, { temp }, and one for each test file that ran, { file, cases,
// skipped, failed, whole, ms }. check.mjs makes the shard's list from them.
//
// Node sums up each file under the file's own name, whatever file its tests were written in. It sums
// up no file that held no test or ended its own process: `whole` is false then, and the cases are the
// ones that were seen before that.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Where TEMP is in this run: on a Windows short name or not, and whether the tests were told to rely on it. */
export function tempNow(given = os.tmpdir()) {
  let full = given
  try {
    full = fs.realpathSync.native(given)
  } catch {}
  return { short: /~\d/.test(given) && full.toLowerCase() !== path.resolve(given).toLowerCase(), required: process.env.CENTIMANUS_REQUIRE_SHORT_NAMES === '1' }
}

export default async function* ranReporter(source) {
  yield JSON.stringify({ temp: tempNow() }) + '\n'
  const files = new Map()
  const of = (file) => {
    if (!files.has(file)) files.set(file, { file, cases: 0, skipped: 0, failed: 0, whole: false, ms: 0 })
    return files.get(file)
  }
  for await (const { type, data } of source) {
    if (type === 'test:summary') {
      if (!data.file) continue
      const { tests: cases, skipped, failed, cancelled } = data.counts
      // A hook that failed after the cases is in no count: the file itself was reported as failed.
      const f = of(data.file)
      Object.assign(f, { cases, skipped, failed: failed + cancelled || f.failed, whole: true })
    } else if (data?.file && data.name && data.nesting === 0 && path.resolve(data.name) === path.resolve(data.file)) {
      // The file itself, which node runs as a test of its own.
      const f = of(data.file)
      if (type === 'test:complete') f.ms = Math.round(data.details?.duration_ms ?? 0)
      if (type === 'test:fail' && !f.failed) f.failed = 1
    } else if (data?.entryFile) {
      // A case, or a suite, that a file reported: entryFile is the file node ran, and file is where
      // the case was written.
      if ((type !== 'test:pass' && type !== 'test:fail') || data.details?.type === 'suite') continue
      const f = of(data.entryFile)
      if (f.whole) continue
      f.cases += 1
      if (data.skip !== undefined) f.skipped += 1
      if (type === 'test:fail') f.failed += 1
    }
  }
  for (const f of files.values()) yield JSON.stringify(f) + '\n'
}
