// The wire's command line: the developer's hand on the wire, the way the MCP server is started and
// the way it is installed. Run it as `npm run wire -- <command>`. Nothing here decides anything
// about the wire; wire.ts does, and install.ts does what touches a vendor's config.
//
// Exit codes: 0 done, 2 refused or wrong usage (the reason on stderr), 3 the thing is held.
//
// `run` takes its input and output as arguments so a test can call it without a process.

import os from 'node:os'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { Readable } from 'node:stream'
import { open } from '../../records/src/db.ts'
import { envVar } from '../../records/src/env.ts'
import { dataFolder, ROOT } from '../../records/src/where.ts'
import { oneLine } from './hands.ts'
import { confirmed, installer, lineFrom, startProgram } from './install.ts'
import type { Install, Start, Vendor } from './install.ts'
import { readRows } from './log.ts'
import type { LogRow } from './log.ts'
import { serve } from './mcp.ts'
import { answerFromPage, keyFromPage, pageState, pair, pairRefusal, readInput } from './page.ts'
import { answer, ask, claim, hear, release, render, renderAsks, renderClaims, renderEnds, say, state as stateOf, who } from './wire.ts'
import type { Call, Result } from './wire.ts'

const USAGE = `wire: who is on this machine, what each holds, and what they say to each other

  who
  claims
  claim <thing>... --for <minutes> [--why <text>] [--in <dir>]
  release <thing>... [--in <dir>] | --all [--force]
  say <to> <text> [--re <id>] [--done | --refused] [--blocking] [--file <path>]... [--in <dir>]
                           to a handle, all, or project:<name>
  hear [--again | --sent]  --again adds what was heard before; --sent is what you sent
  ask <text>
  asks
  answer <id> <text>
  log [--since <id>]
  state [--page]           everything, as JSON; --page: what the inbox page is given
  pair                     a new key for the inbox page, shown once
  answer --page            the inbox page's answer: { key, ask, text } on standard input
  key --page               whether a browser's key is the right one: { key } on standard input
  mcp                      the MCP server, on standard input and output
  print | status | install | uninstall [--vendor claude|codex]
                           register the MCP server with Claude Code and Codex

--as <name> says which person you are (default: you). --json prints a result as JSON.
--db <file> and --data <dir> name the records file and the data folder; else CENTIMANUS_RECORDS
and CENTIMANUS_DATA, else the machine's own. --force releases another hand's claim.
--in <dir> is the folder relative paths are read against, else the one you are in.
A claim from here has no process to keep it, so it needs --for. say, answer and release --force
are yours, as install, uninstall and pair are: they are refused unless standard input and standard output
are both terminals. answer --page asks for the key pair made instead. Without both, no command shows you new messages or marks them heard. install, uninstall and pair are refused in a Claude Code session's shell, and each asks you
to type the command's name. --claude-settings <file> and --codex-config <file> name other config
files; with --claude-settings, claude is not started.`

// ---------- the arguments ----------

const VALUE_FLAGS = new Set(['as', 'db', 'data', 'why', 'for', 'since', 'in', 're', 'file', 'vendor', 'claude-settings', 'codex-config'])
const BOOL_FLAGS = new Set(['json', 'all', 'force', 'help', 'done', 'refused', 'blocking', 'again', 'sent', 'page'])
const EVERY = ['as', 'db', 'data', 'json']
const INSTALL = ['vendor', 'claude-settings', 'codex-config']
const INSTALLER = new Set(['print', 'status', 'install', 'uninstall'])

// How many words each command takes after its name, and the options that are its own.
const COMMANDS: Record<string, { shape: string; min: number; max: number; own: string[] }> = {
  who: { shape: '', min: 0, max: 0, own: [] },
  claims: { shape: '', min: 0, max: 0, own: [] },
  claim: { shape: '<thing>... --for <minutes> [--why <text>] [--in <dir>]', min: 1, max: Infinity, own: ['why', 'for', 'in'] },
  release: { shape: '<thing>... [--in <dir>] | --all [--force]', min: 0, max: Infinity, own: ['all', 'force', 'in'] },
  say: { shape: '<to> <text> [--re <id>] [--done | --refused] [--blocking] [--file <path>]...', min: 2, max: Infinity, own: ['re', 'done', 'refused', 'blocking', 'file', 'in'] },
  hear: { shape: '[--again | --sent]', min: 0, max: 0, own: ['again', 'sent'] },
  ask: { shape: '<text>', min: 1, max: Infinity, own: [] },
  asks: { shape: '', min: 0, max: 0, own: [] },
  answer: { shape: '<id> <text>', min: 2, max: Infinity, own: ['page'] },
  log: { shape: '[--since <id>]', min: 0, max: 0, own: ['since'] },
  state: { shape: '[--page]', min: 0, max: 0, own: ['page'] },
  pair: { shape: '', min: 0, max: 0, own: [] },
  key: { shape: '--page', min: 0, max: 0, own: ['page'] },
  mcp: { shape: '', min: 0, max: 0, own: [] },
  print: { shape: '[--vendor claude|codex]', min: 0, max: 0, own: INSTALL },
  status: { shape: '[--vendor claude|codex]', min: 0, max: 0, own: INSTALL },
  install: { shape: '[--vendor claude|codex]', min: 0, max: 0, own: INSTALL },
  uninstall: { shape: '[--vendor claude|codex]', min: 0, max: 0, own: INSTALL },
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/

class Usage extends Error {}
function refuse(message: string): never {
  throw new Usage(message)
}

// `files`: every --file, which may be given more than once.
type Parsed = { command: string | null; pos: string[]; value: Record<string, string>; flag: Set<string>; files: string[] }

function parse(argv: string[]): Parsed {
  const pos: string[] = []
  const value: Record<string, string> = {}
  const flag = new Set<string>()
  const files: string[] = []
  let rest = false
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    if (!rest && a === '--') rest = true
    else if (rest || !a.startsWith('--')) pos.push(a)
    else {
      const eq = a.indexOf('=')
      const key = a.slice(2, eq < 0 ? undefined : eq)
      if (BOOL_FLAGS.has(key)) {
        if (eq >= 0) refuse(`--${key} takes no value`)
        flag.add(key)
      } else if (VALUE_FLAGS.has(key)) {
        value[key] = (eq >= 0 ? a.slice(eq + 1) : argv[++i]) ?? refuse(`--${key} needs a value`)
        if (key === 'file') files.push(value[key] as string)
      } else refuse(`unknown option --${key}`)
    }
  }
  const command = pos.shift() ?? null
  return { command, pos, value, flag, files }
}

// ---------- what the command line is given ----------

export type Io = {
  cwd: string
  home: string
  now: () => number
  env: Record<string, string | undefined>
  pid: number
  // Read by `mcp`, and by install, uninstall and pair for the typed word.
  input: Readable
  // Whether standard input and standard output are terminals.
  tty: { input: boolean; output: boolean }
  out: (text: string) => void
  err: (text: string) => void
  // For the installer. `start` runs the vendor's program: without it none is started. The
  // checkout and node that get registered are this code's and this process's unless given.
  start?: Start
  checkout?: string
  node?: string
}

// --data moves the records file with it, as CENTIMANUS_DATA does, unless a file is named.
function places(p: Parsed, io: Io): { file: string; data: string } {
  const data = p.value.data ? path.resolve(io.cwd, p.value.data) : dataFolder(undefined, io.env).dir
  const named = p.value.db || envVar('CENTIMANUS_RECORDS', io.env)
  return { data, file: named ? path.resolve(io.cwd, named) : path.join(data, 'records.db') }
}

// A result printed, and the exit code it comes to.
function printed(io: Io, r: Result, json: boolean): number {
  const code = r.did === 'refused' ? 2 : r.did === 'held' ? 3 : 0
  if (json) io.out(`${JSON.stringify(r, null, 2)}\n`)
  else if (r.did !== 'refused') io.out(`${render(r)}\n`)
  else {
    // The reason on stderr. Messages that came with it, and the lines a result ends with, are not
    // part of the reason.
    const { notHeard, blocking, unseen, ...own } = r
    io.err(`${render({ ...own, mail: [], more: 0 })}\n`)
    const mail = r.mail.length || r.more || unseen ? render({ did: 'heard', mail: r.mail, more: r.more ?? 0, ...(unseen ? { unseen } : {}), now: r.now }) : ''
    const rest = [mail, renderEnds({ notHeard, blocking })].filter(Boolean).join('\n\n')
    if (rest) io.out(`${rest}\n`)
  }
  return code
}

// The installer opens no records file and no data folder. install and uninstall answer once a line
// has been typed.
function install(p: Parsed, io: Io, command: Install['command']): number | Promise<number> {
  const vendor = p.value.vendor
  if (vendor !== undefined && vendor !== 'claude' && vendor !== 'codex') refuse('--vendor takes claude or codex')
  const vendors: Vendor[] = vendor === undefined ? ['claude', 'codex'] : [vendor]
  const file = (named: string | undefined, otherwise: string): string => (named === undefined ? otherwise : path.resolve(io.cwd, named))
  const options: Install = {
    command,
    vendors,
    claudeSettings: file(p.value['claude-settings'], path.join(io.env.CLAUDE_CONFIG_DIR || path.join(io.home, '.claude'), 'settings.json')),
    settingsNamed: p.value['claude-settings'] !== undefined,
    codexConfig: file(p.value['codex-config'], path.join(io.env.CODEX_HOME || path.join(io.home, '.codex'), 'config.toml')),
    checkout: io.checkout ?? ROOT,
    node: io.node ?? process.execPath,
    env: io.env,
    start: io.start,
    out: io.out,
    err: io.err,
  }
  if (command === 'print' || command === 'status') return installer(options)
  return confirmed(options, io.input).then((yes) => (yes ? installer(options) : 2))
}

// A new key for the inbox page, to paste into it. No address holds it: a browser keeps every address
// it is given in its history. Nothing is written until the word has been typed, after it is said what
// that ends.
function paired(p: Parsed, io: Io): Promise<number> {
  const why = pairRefusal(io.tty, io.env)
  if (why) return refuse(why)
  const { data } = places(p, io)
  io.out('pair makes a new key for the inbox page and ends the one in use, in every browser that has it.\nType pair to go on, anything else stops: ')
  return lineFrom(io.input).then((line) => {
    if (line !== 'pair') {
      io.err('Refused: "pair" was not typed. Nothing was changed.\n')
      return 2
    }
    let key: string
    try {
      key = pair(data, io.now())
    } catch (e) {
      io.err(`the key file could not be written: ${e instanceof Error ? e.message : String(e)}\n`)
      return 2
    }
    const n = Number(envVar('CENTIMANUS_PORT', io.env) ?? 7717)
    const port = Number.isInteger(n) && n > 0 && n < 65536 ? n : 7717
    io.out(`A new key for the inbox page, shown once:\n\n  ${key}\n\nTo pair a browser, open http://127.0.0.1:${port}/#/wire and paste the key into the pairing field.\n\nPairing again ends this key, in every browser that has it.\n`)
    return 0
  })
}

/**
 * Runs one command line. Returns the exit code, or for install, uninstall and pair a promise of it;
 * `mcp` returns 0 at once and serves until its input ends.
 */
export function run(argv: string[], io: Io): number | Promise<number> {
  let db: DatabaseSync | null = null
  try {
    const p = parse(argv)
    if (p.flag.has('help')) {
      io.out(`${USAGE}\n`)
      return 0
    }
    const command = p.command
    if (!command) {
      io.err(`${USAGE}\n`)
      return 2
    }
    const shape = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined
    if (!shape) return refuse(`unknown command ${command}. Commands: ${Object.keys(COMMANDS).join(', ')}`)
    // The page's answer has its three fields on standard input, and no words here.
    const fromPage = command === 'answer' && p.flag.has('page')
    const allowed = command === 'mcp' ? ['db', 'data'] : command === 'pair' ? ['data'] : command === 'key' ? ['page', 'data'] : fromPage ? ['page', 'db', 'data'] : INSTALLER.has(command) ? shape.own : [...EVERY, ...shape.own]
    for (const key of [...Object.keys(p.value), ...p.flag]) if (!allowed.includes(key)) refuse(`${command} takes no --${key}`)
    const { min, max } = fromPage ? { min: 0, max: 0 } : shape
    if (p.pos.length < min || p.pos.length > max) refuse(`usage: wire ${command} ${fromPage ? '--page' : shape.shape}`.trimEnd())

    if (command === 'key' && !p.flag.has('page')) refuse('usage: wire key --page, with { key } on standard input')

    // Everything is checked before the file is opened: a wrong command line makes no file.
    const as = p.value.as ?? 'you'
    if (!NAME.test(as)) refuse('--as takes a short name: letters, digits, dots, dashes')
    const forMinutes = p.value.for === undefined ? undefined : Number(p.value.for)
    if (forMinutes !== undefined && !(Number.isFinite(forMinutes) && forMinutes > 0)) refuse('--for takes a number of minutes above 0')
    const since = Number(p.value.since ?? 0)
    if (!Number.isSafeInteger(since) || since < 0) refuse('--since takes a row id')
    const [first = '', ...others] = p.pos
    if (command === 'answer' && !fromPage && !/^[1-9][0-9]*$/.test(first)) refuse('answer takes the number of the ask, then the text')
    const { re, in: folder } = p.value
    if (re !== undefined && !/^[1-9][0-9]*$/.test(re)) refuse('--re takes the number of a message')
    if (p.flag.has('done') && p.flag.has('refused')) refuse('a reply is --done or --refused, not both')
    const state = p.flag.has('done') ? 'done' : p.flag.has('refused') ? 'refused' : undefined
    const at = folder === undefined ? {} : { in: folder }
    // One word is `what`, more are a set.
    const things = p.pos.length > 1 ? { things: p.pos } : p.pos.length ? { what: first } : {}
    // What goes out as the developer's own is typed at a terminal, and so is what changes what
    // every session on the machine may do.
    const voice = fromPage ? null : ['say', 'answer', 'install', 'uninstall'].includes(command) ? command : p.flag.has('force') ? 'release --force' : null
    if (voice && !(io.tty.input && io.tty.output)) refuse(`${voice} is the developer's voice: run it in a terminal. Standard input and standard output both have to be one, and here they are not`)

    if (INSTALLER.has(command)) return install(p, io, command as Install['command'])
    if (command === 'pair') return paired(p, io)

    const { file, data } = places(p, io)
    if (command === 'key') {
      return readInput(io.input).then((input) => {
        const said = keyFromPage(input, data)
        io.out(`${JSON.stringify(said)}\n`)
        return said.ok ? 0 : 2
      })
    }
    // Nothing is opened here: the key is checked before the records file is.
    if (fromPage) {
      return readInput(io.input).then((input) => {
        const said = answerFromPage(input, { data, file, home: io.home, cwd: io.cwd, pid: io.pid, now: io.now })
        io.out(`${JSON.stringify(said)}\n`)
        return said.ok ? 0 : 2
      })
    }
    if (command === 'mcp') {
      serve({ input: io.input, out: io.out, file, data, env: io.env, cwd: io.cwd, home: io.home, pid: io.pid })
      return 0
    }
    try {
      db = open(file)
    } catch (e) {
      return refuse(`the records file could not be opened: ${e instanceof Error ? e.message : String(e)}`)
    }
    const json = p.flag.has('json')
    const now = io.now()
    const terminal = io.tty.input && io.tty.output
    const call: Call = { db, data, home: io.home, now, clock: io.now, caller: { hand: `human:${as}`, vendor: 'human', session: as, pid: io.pid, cwd: io.cwd, terminal } }
    const print = (r: Result): number => printed(io, r, json)

    switch (command) {
      case 'who':
        return print(who(call))
      case 'claim':
        return print(claim(call, { ...things, ...at, ...(p.value.why === undefined ? {} : { why: p.value.why }), ...(forMinutes === undefined ? {} : { forMinutes }) }))
      case 'release':
        return print(release(call, { ...things, ...at, all: p.flag.has('all'), force: p.flag.has('force') }))
      case 'say':
        return print(
          say(call, {
            to: first,
            text: others.join(' '),
            ...at,
            ...(re === undefined ? {} : { re: Number(re) }),
            ...(state === undefined ? {} : { state }),
            ...(p.flag.has('blocking') ? { blocking: true } : {}),
            ...(p.files.length ? { files: p.files } : {}),
          }),
        )
      case 'hear':
        return print(hear(call, { again: p.flag.has('again'), sent: p.flag.has('sent') }))
      case 'ask':
        return print(ask(call, { text: p.pos.join(' ') }))
      case 'answer':
        return print(answer(call, { ask: Number(first), text: others.join(' ') }))
      case 'log': {
        let rows: LogRow[]
        try {
          rows = readRows(db).filter((r) => r.id > since)
        } catch (e) {
          return refuse(`the wire log could not be read: ${e instanceof Error ? e.message : String(e)}`)
        }
        if (json) io.out(`${JSON.stringify(rows.map((r) => ({ id: r.id, at: r.at, body: r.body })), null, 2)}\n`)
        else if (!rows.length) io.out('Nothing in the log.\n')
        else for (const r of rows) io.out(`${r.id}  ${new Date(r.at).toISOString().replace(/\.\d+Z$/, 'Z')}  ${oneLine(r.body, Infinity)}\n`)
        return 0
      }
      default: {
        // claims, asks and state read only: no hand is marked and no mail is taken.
        if (command === 'state' && p.flag.has('page')) {
          // On one line: it is read by the inbox server, and kept small.
          const page = pageState({ db, data, now })
          io.out(`${JSON.stringify(page)}\n`)
          return page.ok ? 0 : 2
        }
        const s = stateOf({ db, data, now })
        if (command === 'state') {
          io.out(`${JSON.stringify(s, null, 2)}\n`)
          return s.ok ? 0 : 2
        }
        if (!s.ok) return refuse(s.refused)
        if (json) io.out(`${JSON.stringify(command === 'claims' ? s.claims : s.asks, null, 2)}\n`)
        else io.out(`${command === 'claims' ? renderClaims(s.claims, now) : renderAsks(s.asks, now)}\n`)
        return 0
      }
    }
  } catch (e) {
    if (e instanceof Usage) {
      io.err(`${e.message}\n`)
      return 2
    }
    throw e
  } finally {
    db?.close()
  }
}

if (import.meta.main) {
  // A reader that has gone is not an error: the MCP server ends when its input does.
  process.stdout.on('error', () => {})
  process.stderr.on('error', () => {})
  const ran = run(process.argv.slice(2), {
    cwd: process.cwd(),
    home: os.homedir(),
    now: Date.now,
    env: process.env,
    pid: process.pid,
    input: process.stdin,
    start: startProgram,
    tty: { input: process.stdin.isTTY === true, output: process.stdout.isTTY === true },
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
  })
  // Left to end by itself so what was written to a pipe is not cut off.
  void Promise.resolve(ran).then((code) => {
    process.exitCode = code
  })
}
