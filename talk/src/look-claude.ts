// What a first message to Claude needs, as `look.ts` has it for Codex and by the same rules: it is free, it
// changes nothing, it is no promise, and it starts two fixed commands. They are `claude --version`, with the
// config folder of these conversations, and the engine's `room --json`.
//
// THE SIGN-IN IS NOT KNOWN HERE, EVER. It is one of its own, in that config folder, so the engine's word on the
// person's own is not it. The command that would say it, `claude auth status`, is nowhere said to ask nobody, and
// the vendor's changelog says that it may renew a sign-in as it runs. So nothing here starts it, and the words
// say how a person signs in, in a terminal of their own. Nothing here signs in, or reads or copies a sign-in.
//
// THE FIGURES ARE NEVER OF NOW. They are what the last call left. How old is too old, and what is said of it,
// is the engine's (`old`); such figures are not known here, and they do not stop a call.

import path from 'node:path'
import { claudeEnv, versionIn, VERSIONS } from './claude.ts'
import { after, AGAIN, bothAt, callItem, item, looker, MOST, roomEnv, roomOf, sentence, TIMES } from './look.ts'
import type { Item, Looker, LookOptions, Ran } from './look.ts'
import { CLAUDE_WORDS } from './words.ts'

/** What only a message can show. */
export const CLAUDE_UNSEEN = [
  'How it goes with the real model on that sign-in. This version of Claude Code was run with its limits, and went on with a conversation, against a made-up model only.',
]

const LEAVES = 'Each message leaves this machine, goes to Anthropic on the Claude sign-in of these conversations, and uses the allowance of that account.'
const WHOSE = 'They are of the account that Claude Code last used in an engine run or here, which may be another than the one signed in for these conversations.'

/** The one command that signs in for that folder, for a person to run. PowerShell takes a curly quote for a straight one. */
export function signInWith(home: string, platform = process.platform): string {
  return platform === 'win32' ? `$env:CLAUDE_CONFIG_DIR = '${home.replace(/['\u2018-\u201b]/g, '$&$&')}'; claude auth login`
    : `CLAUDE_CONFIG_DIR='${home.replaceAll("'", "'\\''")}' claude auth login`
}

function versionItem(ran: Ran): Item {
  const tested = VERSIONS.join(', ')
  const version = ran.ok ? versionIn(ran.text) : undefined
  if (!version) return item('version', 'not known', `Which version this Claude Code is could not be learned: ${ran.ok ? 'what it said is no version' : ran.why}.`, `See what "claude --version" says in a terminal. It has to be one that was tested: ${tested}.`)
  return VERSIONS.includes(version) ? item('version', 'ready', `This Claude Code is ${version}, which was tested.`)
    : item('version', 'missing', `This Claude Code is ${version}. This was tested with ${tested} and takes no other.`, `Install version ${VERSIONS.at(-1)} of Claude Code.`)
}

const signInItem = (home: string): Item => item('sign-in', 'not known',
  'These conversations have a sign-in of their own, in the folder talk/claude of the inbox\'s data. Whether there is one is not looked at, since asking Claude Code may go over the network. A message without one ends as not signed in.',
  `If you have not signed in for them yet, do it in a ${process.platform === 'win32' ? 'PowerShell window' : 'terminal'} that you close afterward: ${signInWith(home)}`)

/** The engine's answer as two items. */
function roomItems(ran: Ran): Item[] {
  const { of, why } = roomOf(ran, 'claude'), signIn = (of.signIn ?? {}) as { state?: unknown; step?: unknown }
  if (typeof signIn.state !== 'string') return [item('windows', 'not known', `How full Claude's windows are could not be learned from the engine: ${why}.`, AGAIN), after('one more call', 'the engine did not say')]

  const at = bothAt(of), old = sentence(of.old)
  const windows = old ? item('windows', 'not known', [old, ...(at ? [`By them, ${at}.`, WHOSE] : [])].join(' '))
    : of.old === null && at && Number.isFinite(of.ageMinutes) ? item('windows', 'ready', `The figures are ${String(of.ageMinutes)} minutes old, from the last call: ${at}. ${WHOSE}`)
      : item('windows', 'not known', 'The engine did not give the figures of both of Claude\'s windows.', AGAIN)

  // The engine says no for a sign-in as well, after it has found room. It means the one of its own runs.
  const may = (of.mayStart ?? {}) as { ok?: unknown; refusal?: unknown }
  const { step } = signIn
  const onlySignIn = signIn.state !== 'signed in' && may.ok === false && typeof step === 'string' && step !== '' && typeof may.refusal === 'string' && may.refusal.endsWith(step)
  return [windows, callItem(onlySignIn ? { ok: true } : { ...may }, null)]
}

/** The look at Claude. */
export function createClaudeLook(o: LookOptions): Looker {
  const times = { ...TIMES, ...o.times }, home = path.resolve(o.data, 'talk', 'claude')
  return looker('claude', CLAUDE_UNSEEN, async (run) => {
    const yes = o.yes ? item('second yes', 'ready', `The second yes is given. ${LEAVES}`)
      : item('second yes', 'missing', `The second yes is not given. ${o.odd ? `${o.odd} ` : ''}It is yours to give and nobody else's. ${LEAVES}`, 'Start the inbox with CENTIMANUS_TALK_LIVE=claude set as well, or with CENTIMANUS_TALK_LIVE=codex,claude for both.')
    const found = o.program()
    if (!found) {
      const why = 'Claude Code was not found'
      return [
        yes, item('program', 'missing', CLAUDE_WORDS['not found'], `Install version ${VERSIONS.at(-1)} of Claude Code, with its program in a folder on PATH (on Windows claude.exe, not a .cmd), and start the inbox again.`),
        after('version', why), after('sign-in', why), after('windows', why), after('one more call', why),
      ]
    }
    const [version, room] = await Promise.all([run(found, claudeEnv(o.env, home), times.version, MOST.version), run(o.room, roomEnv(o), times.room, MOST.room)])
    return [yes, item('program', 'ready', 'Claude Code is on this machine.'), versionItem(version), signInItem(home), ...roomItems(room)]
  })
}
