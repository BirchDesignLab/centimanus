// `room --json` as the engine runs it, with a stand-in for each thing it reads from outside: the sign-in
// checks say yes, and the app server is fake-app-server.mjs, as in hold-live.ts. No CLI is looked for or
// started, and no account is read.

import path from 'node:path'
import { roomCommand, seams } from '../../src/main.ts'
import { readCodexLiveAsync } from '../../src/seats/codexlive.ts'

const live = await readCodexLiveAsync(process.execPath, 30_000, [path.join(import.meta.dirname, 'fake-app-server.mjs')])
seams.cli = () => process.execPath
seams.signIn = { env: {}, proc: (_bin, args) => Promise.resolve({ code: 0, stdout: args[0] === 'auth' ? '{"loggedIn":true}' : '', stderr: '', timedOut: false, started: true, ms: 1 }) }
seams.codexLimits = () => live
process.exitCode = await roomCommand(['--json'])
