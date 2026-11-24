// Runs `npm test` with the temporary folder named by its Windows short (8.3) name, as GitHub's
// Windows runner names it (C:\Users\RUNNER~1\AppData\Local\Temp). Git and the disk name the same
// folders in full, so any code that keys or compares paths by how they are spelled shows here.
//
// It makes a long-named folder under the temporary folder, finds its short name, and runs the
// suite with TEMP and TMP set to it. It exits with the suite's code. Off Windows it runs the suite
// as it is. On a disk that keeps no short names it says so and fails: nothing would be shown.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const run = (env) => spawnSync('npm test', { cwd: root, env, stdio: 'inherit', shell: true }).status ?? 1

if (process.platform !== 'win32') {
  console.log('not Windows: no short names, running the suite as it is')
  process.exit(run(process.env))
}

const long = path.join(os.tmpdir(), 'onetool-short-temp-folder')
fs.rmSync(long, { recursive: true, force: true })
fs.mkdirSync(long, { recursive: true })

const out = spawnSync('cmd.exe', ['/d', '/s', '/c', `"for %I in ("${long}") do @echo %~sI"`], { windowsVerbatimArguments: true, encoding: 'utf8', timeout: 10_000 })
const short = (out.stdout ?? '').trim()
if (!short || path.basename(short).toLowerCase() === path.basename(long).toLowerCase()) {
  console.error(`this disk keeps no short name for ${long}: nothing to show`)
  process.exit(1)
}

console.log(`TEMP and TMP: ${short} (the short name of ${long})`)
process.exit(run({ ...process.env, TEMP: short, TMP: short }))
