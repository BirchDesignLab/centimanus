// What PowerShell and Git Bash give a program for each word of conductor/test/nasty.ts, printed as the
// conductor printed it before (up to 12-30-26) and as it prints it now. The word goes through the real
// `npm run`, with a script that prints its arguments in the engine's place (conductor/test/shells.ts),
// so nothing is started and nothing is paid for. A shell takes about 40 seconds.
//
//   node scripts/probes/conduct-quoting.mjs <before | after> <powershell | bash>

import { quote } from '../../conductor/src/main.ts'
import { NASTY } from '../../conductor/test/nasty.ts'
import { received, shells } from '../../conductor/test/shells.ts'

const [when, which] = process.argv.slice(2)
if (!['before', 'after'].includes(when) || !['powershell', 'bash'].includes(which)) {
  console.error('usage: node scripts/probes/conduct-quoting.mjs <before | after> <powershell | bash>')
  process.exit(2)
}

const before = (s) => (/^<[^<>]*>$/.test(s) ? s : s === '' || /[\s"']/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s)
const show = (v) => JSON.stringify(v).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`)

// Git Bash on Windows rewrites these two, so they are not in the table the tests hold on every system.
const words = [...NASTY.map(([v]) => v), '/foo', 'k=/v']

for (const f of shells()) {
  if (!('shell' in f) || f.shell.kind !== which) continue
  console.log(`== ${f.name}, ${when}`)
  for (const value of words) {
    const text = when === 'before' ? before(value) : quote(value)
    let got
    if (when === 'after' && text === '<write the value by hand>') got = 'placeholder'
    else if (/[\r\n]/.test(text)) got = 'not one line'
    else {
      const [args] = received(f.shell, [`npm run engine -- ${text} END`])
      // END is there so that a word that vanished is not taken for a run that failed.
      if (args === null) got = 'the shell refused the line'
      else got = args.length === 2 && args[0] === value ? 'whole' : `got ${show(args.slice(0, -1))}`
    }
    console.log(`${show(value)}\t${show(text)}\t${got}`)
  }
}
