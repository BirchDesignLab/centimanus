// A reporter for `node --test`: one JSON line for each test file that ran, { file, cases, skipped, ms }.
// check.mjs gives it to a shard beside the spec and junit reporters, and makes the shard's list from it.
//
// Node sums up each file it ran under the file's own name, whatever file its tests were written in,
// and a file whose suites are all empty too. A file with no test in it (or one that ended by itself
// before its sum) gets no sum: node reports the file as one test named by its path. It ran, so it is
// here with 0 cases.

import path from 'node:path'

const line = (file, cases, skipped, ms) => JSON.stringify({ file, cases, skipped, ms: Math.round(ms) }) + '\n'

export default async function* ranReporter(source) {
  const summed = new Set()
  const bare = new Map()
  for await (const { type, data } of source) {
    if (type === 'test:summary' && data.file) {
      const file = data.entryFile ?? data.file
      summed.add(file)
      yield line(file, data.counts.tests, data.counts.skipped, data.duration_ms)
    } else if ((type === 'test:pass' || type === 'test:fail') && data.nesting === 0 && data.file && path.resolve(data.name) === path.resolve(data.file)) {
      bare.set(data.file, data.details?.duration_ms ?? 0)
    }
  }
  for (const [file, ms] of bare) if (!summed.has(file)) yield line(file, 0, 0, ms)
}
