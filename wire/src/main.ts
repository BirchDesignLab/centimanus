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
import { confirmed, installer, startProgram } from './install.ts'
import type { Install, Start, Vendor } from './install.ts'
import { readRows } from './log.ts'
import type { LogRow } from './log.ts'
import { serve } from './mcp.ts'
import { answer, ask, claim, hear, release, render, renderAsks, renderClaims, say, state, who } from './wire.ts'
import type { Call, Result } from './wire.ts'

const USAGE = `wire: who is on this machine, what each holds, and what they say to each other

  who
  claims
  claim <thing> --for <minutes> [--why <text>]
  release <thing> | --all [--force]
  say <to> <text>          to a handle, all, or project:<name>
  hear
  ask <text>
  asks
  answer <id> <text>
  log [--since <id>]
  state                    everything, as JSON
  mcp                      the MCP server, on standard input and output
  print | status | install | uninstall [--vendor claude|codex]
                           register the MCP server with Claude Code and Codex

--as <name> says which person you are (default: you). --json prints a result as JSON.
--db <file> and --data <dir> name the records file and the data folder; else CENTIMANUS_RECORDS
and CENTIMANUS_DATA, else the machine's own. --force releases another hand's claim.
A claim from here has no process to keep it, so it needs --for. say, answer and release --force
are yours, as install and uninstall are: they are refused unless standard input and standard output
are both terminals. install and uninstall are refused in a Claude Code session's shell, and ask you
to type the command's name. --claude-settings <file> and --codex-config <file> name other config
files; with --claude-settings, claude is not started.`

// ---------- the arguments ----------

const VALUE_FLAGS = new Set(['as', 'db', 'data', 'why', 'for', 'since', 'vendor', 'claude-settings', 'codex-config'])
const BOOL_FLAGS = new Set(['json', 'all', 'force', 'help'])
const EVERY = ['as', 'db', 'data', 'json']
const INSTALL = ['vendor', 'claude-settings', 'codex-config']
const INSTALLER = new Set(['print', 'status', 'install', 'uninstall'])

// How many words each command takes after its name, and the options that are its own.
const COMMANDS: Record<string, { shape: string; min: number; max: number; own: string[] }> = {
  who: { shape: '', min: 0, max: 0, own: [] },
  claims: { shape: '', min: 0, max: 0, own: [] },
  claim: { shape: '<thing> --for <minutes> [--why <text>]', min: 1, max: 1, own: ['why', 'for'] },
  release: { shape: '<thing> | --all [--force]', min: 0, max: 1, own: ['all', 'force'] },
  say: { shape: '<to> <text>', min: 2, max: Infinity, own: [] },
  hear: { shape: '', min: 0, max: 0, own: [] },
  ask: { shape: '<text>', min: 1, max: Infinity, own: [] },
  asks: { shape: '', min: 0, max: 0, own: [] },
  answer: { shape: '<id> <text>', min: 2, max: Infinity, own: [] },
  log: { shape: '[--since <id>]', min: 0, max: 0, own: ['since'] },
  state: { shape: '', min: 0, max: 0, own: [] },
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

type Parsed = { command: string | null; pos: string[]; value: Record<string, string>; flag: Set<string> }

function parse(argv: string[]): Parsed {
  const pos: string[] = []
  const value: Record<string, string> = {}
  const flag = new Set<string>()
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
      } else refuse(`unknown option --${key}`)
    }
  }
  const command = pos.shift() ?? null
  return { command, pos, value, flag }
}

// ---------- what the command line is given ----------

export type Io = {
  cwd: string
  home: string
  now: () => number
  env: Record<string, string | undefined>
  pid: number
  // Read by `mcp`, and by install and uninstall for the typed word.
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
    // The reason on stderr. Messages that came with it are not part of the reason.
    io.err(`${render({ ...r, mail: [], more: 0 })}\n`)
    if (r.mail.length) io.out(`${render({ did: 'heard', mail: r.mail, more: r.more ?? 0, now: r.now })}\n`)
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

/**
 * Runs one command line. Returns the exit code, or for install and uninstall a promise of it;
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
    const allowed = command === 'mcp' ? ['db', 'data'] : INSTALLER.has(command) ? shape.own : [...EVERY, ...shape.own]
    for (const key of [...Object.keys(p.value), ...p.flag]) if (!allowed.includes(key)) refuse(`${command} takes no --${key}`)
    if (p.pos.length < shape.min || p.pos.length > shape.max) refuse(`usage: wire ${command} ${shape.shape}`.trimEnd())

    // Everything is checked before the file is opened: a wrong command line makes no file.
    const as = p.value.as ?? 'you'
    if (!NAME.test(as)) refuse('--as takes a short name: letters, digits, dots, dashes')
    const forMinutes = p.value.for === undefined ? undefined : Number(p.value.for)
    if (forMinutes !== undefined && !(Number.isFinite(forMinutes) && forMinutes > 0)) refuse('--for takes a number of minutes above 0')
    const since = Number(p.value.since ?? 0)
    if (!Number.isSafeInteger(since) || since < 0) refuse('--since takes a row id')
    const [first = '', ...others] = p.pos
    if (command === 'answer' && !/^[1-9][0-9]*$/.test(first)) refuse('answer takes the number of the ask, then the text')
    // What goes out as the developer's own is typed at a terminal, and so is what changes what
    // every session on the machine may do.
    const voice = ['say', 'answer', 'install', 'uninstall'].includes(command) ? command : p.flag.has('force') ? 'release --force' : null
    if (voice && !(io.tty.input && io.tty.output)) refuse(`${voice} is the developer's voice: run it in a terminal. Standard input and standard output both have to be one, and here they are not`)

    if (INSTALLER.has(command)) return install(p, io, command as Install['command'])

    const { file, data } = places(p, io)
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
    const call: Call = { db, data, home: io.home, now, clock: io.now, caller: { hand: `human:${as}`, vendor: 'human', session: as, pid: io.pid, cwd: io.cwd } }
    const print = (r: Result): number => printed(io, r, json)

    switch (command) {
      case 'who':
        return print(who(call))
      case 'claim':
        return print(claim(call, { what: first, ...(p.value.why === undefined ? {} : { why: p.value.why }), ...(forMinutes === undefined ? {} : { forMinutes }) }))
      case 'release':
        return print(release(call, { ...(p.pos.length ? { what: first } : {}), all: p.flag.has('all'), force: p.flag.has('force') }))
      case 'say':
        return print(say(call, { to: first, text: others.join(' ') }))
      case 'hear':
        return print(hear(call))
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
        const s = state({ db, data, now })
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
