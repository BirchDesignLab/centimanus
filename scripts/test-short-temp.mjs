// Runs the suite of `npm test`, or the test files it is given, with the temporary folder named by its
// Windows short (8.3) name, as GitHub's Windows runner names it (C:\Users\RUNNER~1\AppData\Local\Temp).
// Git and the disk name the same folders in full, so any code that keys or compares paths by how they
// are spelled shows here.
//
// It makes a long-named folder of its own under the temporary folder (one per run, so two runs at
// once do not touch each other), finds its short name, and runs the suite with TEMP and TMP set to
// it. It removes only that folder afterwards and exits with the suite's code. Off Windows it runs
// the suite as it is. On a disk that keeps no short names, or where the probe fails, it says so and
// fails: nothing would be shown. The suite runs with CENTIMANUS_REQUIRE_SHORT_NAMES=1, so a test that
// finds no short name fails here instead of skipping.
//
//   node scripts/test-short-temp.mjs [flags for node --test] [test files]

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { suiteArgv } from './ci/shards.mjs'

const root = path.resolve(import.meta.dirname, '..')
const given = process.argv.slice(2)
const flags = given.filter((a) => a.startsWith('-'))
const files = given.filter((a) => !a.startsWith('-'))
// No shell: the arguments reach node as they are.
const run = (env) => {
  const [file, ...args] = suiteArgv({ flags, files: files.length ? files : undefined })
  return spawnSync(file, args, { cwd: root, env, stdio: 'inherit', windowsHide: true }).status ?? 1
}

// The whole short spelling of a folder, or a reason there is none. Only an ancestor need have an
// alias (RUNNER~1 is one), so the complete candidate is compared with the long path, and both must
// reach the same folder.
function shortOf(long) {
  const out = spawnSync('cmd.exe', ['/d', '/s', '/c', `"for %I in ("${long}") do @echo %~sI"`], { windowsVerbatimArguments: true, encoding: 'utf8', timeout: 10_000 })
  if (out.error) return { reason: `the short-name probe failed to run: ${out.error.message}` }
  if (out.status !== 0) return { reason: `the short-name probe exited with status ${out.status}: ${(out.stderr ?? '').trim()}` }
  const short = (out.stdout ?? '').trim()
  if (!short) return { reason: 'the short-name probe printed nothing' }
  const nativeLong = fs.realpathSync.native(long)
  let nativeShort
  try {
    nativeShort = fs.realpathSync.native(short)
  } catch (e) {
    return { reason: `the short name ${short} does not resolve: ${e.message}` }
  }
  if (nativeShort.toLowerCase() !== nativeLong.toLowerCase()) return { reason: `the short name ${short} reaches ${nativeShort}, not ${nativeLong}` }
  if (short.toLowerCase() === nativeLong.toLowerCase()) return { reason: `this disk keeps no short name for ${long}: nothing to show` }
  return { short }
}

if (process.platform !== 'win32') {
  console.log('not Windows: no short names, running the suite as it is')
  process.exit(run(process.env))
}

// The prefix alone is longer than 8.3 allows, so the folder gets an alias however the suffix falls.
const long = fs.mkdtempSync(path.join(os.tmpdir(), 'onetool-short-temp-'))
let code = 1
try {
  const found = shortOf(long)
  if (found.reason) {
    console.error(found.reason)
  } else {
    console.log(`TEMP and TMP: ${found.short} (the short name of ${long})`)
    code = run({ ...process.env, TEMP: found.short, TMP: found.short, CENTIMANUS_REQUIRE_SHORT_NAMES: '1' })
  }
} finally {
  fs.rmSync(long, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
process.exit(code)
