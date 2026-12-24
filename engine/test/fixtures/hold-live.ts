// `room --hold codex` as the engine runs it, with a stand-in for the one thing it reads live: the app
// server is fake-app-server.mjs, which answers with a captured reply, or with "silent" never does.
// No Codex is looked for or started.

import path from 'node:path'
import { roomCommand, seams } from '../../src/main.ts'
import { readCodexLiveAsync } from '../../src/seats/codexlive.ts'

seams.codexLive = () => readCodexLiveAsync(process.execPath, 30_000, [path.join(import.meta.dirname, 'fake-app-server.mjs'), ...process.argv.slice(2)])
process.exitCode = await roomCommand(['--hold', 'codex'])
