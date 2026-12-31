// The engine as a start of the page's runs it, for outgoingpush.test.ts: `brief` through its own command, in a
// process of its own, with a seat that is a stand-in. Its commit has the text in PAGE_TEXT. Origin's address is made
// up, so what it has is asked of the folder in PAGE_ORIGIN, and a push is only answered, with PAGE_PUSH.

import fs from 'node:fs'
import path from 'node:path'
import { briefCommand, seams } from '../../src/main.ts'
import { gitIn } from '../../src/outgoing.ts'
import { runIn } from '../../src/review.ts'
import { fakeSeat } from '../../src/seats/fake.ts'
import { limits, sh, signedIn } from '../helpers.ts'

const argv = process.argv.slice(3)
const dir = argv[argv.indexOf('--repo') + 1] as string
const origin = process.env.PAGE_ORIGIN as string
Object.assign(seams, {
  seats: { claude: fakeSeat('claude', () => {
    fs.writeFileSync(path.join(dir, 'a.txt'), `of ${process.env.PAGE_TEXT}\n`)
    sh(dir, 'add', '-A')
    sh(dir, 'commit', '-q', '-m', 'the task')
    return { output: 'done' }
  }) },
  cli: (v: string) => `/bin/${v}`, signIn: signedIn, codexLimits: () => limits(Date.now(), 10, 10), codexLive: async () => null,
  git: (cwd: string) => (args: string[], input?: string[]) => gitIn(cwd)(args[0] === 'ls-remote' ? ['ls-remote', '--heads', origin] : args, input),
  push: (cmd: string, args: string[]) => (cmd === 'gh' || args[0] === 'push' ? { status: 1, out: process.env.PAGE_PUSH ?? 'no' } : runIn(dir)(cmd, args)),
})
try {
  process.exitCode = await briefCommand(argv)
} catch (e) {
  console.error((e as Error).message)
  process.exitCode = 1
}
