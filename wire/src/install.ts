// Registers the wire's MCP server with both vendors, says whether it is registered, and takes it
// out again. print | status | install | uninstall; main.ts reads the words and checks the terminal.
//
// Claude Code: the server is added and removed by the vendor's own command, never by editing
// ~/.claude.json, and one entry in permissions.allow of the settings file lets its tools run
// without a prompt. Codex: one table in config.toml, which this file writes itself.
//
// A bad write to either file breaks every session on the machine. So a file is read whole, a
// shape that is not understood is refused untouched, the file as it was is copied, and the new one
// is written beside it and renamed over it. Whatever is not the installer's is kept: every key of
// the JSON file, every byte of the TOML file.
//
// Nothing here names a real path or starts a real program on its own: the files, the checkout, the
// node and the program runner are given by the caller.

import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const NAME = 'centimanus'
const ENTRY = `mcp__${NAME}`
const FLAG = '--disable-warning=ExperimentalWarning'
const APPROVAL = 'default_tools_approval_mode'
const MEANS = (vendor: string): string => `every ${vendor} session on this machine can call the wire's six tools without asking`
const LATER = 'Sessions already open keep working without the wire; a new session has it.'
const ANSWER_MS = 60_000

export type Vendor = 'claude' | 'codex'
const LABEL: Record<Vendor, string> = { claude: 'Claude Code', codex: 'Codex' }

/** What a program came to. `code` is null when it could not be started or did not answer. */
export type Started = { code: number | null; out: string; err: string }
export type Start = (file: string, args: string[]) => Started

/** Starts a program without a shell and waits for it. */
export const startProgram: Start = (file, args) => {
  const r = spawnSync(file, args, { encoding: 'utf8', shell: false, windowsHide: true, timeout: ANSWER_MS, input: '' })
  if (r.error) return { code: null, out: r.stdout ?? '', err: r.error.message }
  if (r.status === null) return { code: null, out: r.stdout, err: `ended by ${r.signal}` }
  return { code: r.status, out: r.stdout, err: r.stderr }
}

export type Install = {
  command: 'print' | 'status' | 'install' | 'uninstall'
  vendors: Vendor[]
  claudeSettings: string
  codexConfig: string
  /** The checkout this code runs from, which may be a linked worktree. */
  checkout: string
  node: string
  env: Record<string, string | undefined>
  start: Start | undefined
  out: (text: string) => void
  err: (text: string) => void
}

class Refused extends Error {}
function refuse(message: string): never {
  throw new Refused(message)
}

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const slash = (p: string): string => p.split(path.sep).join('/')
const same = (p: string): string => (process.platform === 'win32' ? p.replaceAll('\\', '/').toLowerCase() : p)

// ---------- the checkout ----------

/**
 * Whether a checkout is a linked worktree, and the main checkout's folder, from its own `.git`
 * entry as records/src/where.ts reads it: a linked worktree's is a file "gitdir: <folder>", and
 * that folder's `commondir` names the main checkout's .git. A submodule has no `commondir`. What
 * cannot be read is taken as a worktree with no known main checkout, so nothing is installed.
 */
export function checkoutOf(root: string): { linked: boolean; main: string | null } {
  const self = { linked: false, main: root }
  const entry = path.join(root, '.git')
  try {
    if (!fs.existsSync(entry) || !fs.statSync(entry).isFile()) return self
    const said = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(entry, 'utf8'))
    if (!said) return { linked: true, main: null }
    const gitDir = path.resolve(root, said[1] as string)
    if (!fs.statSync(gitDir).isDirectory()) return { linked: true, main: null }
    const commondir = path.join(gitDir, 'commondir')
    if (!fs.existsSync(commondir)) return self
    const common = path.resolve(gitDir, fs.readFileSync(commondir, 'utf8').trim())
    return { linked: true, main: path.basename(common) === '.git' ? path.dirname(common) : null }
  } catch {
    return { linked: true, main: null }
  }
}

// What gets registered: the command and its words.
type Server = { command: string; args: string[]; script: string }
function serverOf(checkout: string, node: string): Server {
  const script = `${slash(checkout)}/wire/src/main.ts`
  return { command: slash(node), args: [FLAG, script, 'mcp'], script }
}

const addArgs = (s: Server): string[] => ['mcp', 'add', '--scope', 'user', NAME, '--', s.command, ...s.args]
const GET = ['mcp', 'get', NAME]
const REMOVE = ['mcp', 'remove', '--scope', 'user', NAME]

// A command line as a person reads it.
const shown = (words: string[]): string => words.map((w) => (/[\s"]/.test(w) ? JSON.stringify(w) : w)).join(' ')

// ---------- finding claude ----------

// An executable on an absolute folder of PATH. A .cmd or .ps1 shim needs a shell, so it does not count.
function findClaude(env: Install['env']): { file: string | null; shim: string | null } {
  const windows = process.platform === 'win32'
  let shim: string | null = null
  for (const raw of (env.PATH ?? env.Path ?? '').split(path.delimiter)) {
    const dir = raw.replace(/^"(.*)"$/, '$1')
    if (!path.isAbsolute(dir)) continue
    const file = path.join(dir, windows ? 'claude.exe' : 'claude')
    try {
      if (fs.statSync(file).isFile()) {
        if (!windows) fs.accessSync(file, fs.constants.X_OK)
        return { file, shim: null }
      }
    } catch {
      // not here
    }
    if (windows && !shim && fs.existsSync(path.join(dir, 'claude.cmd'))) shim = path.join(dir, 'claude.cmd')
  }
  return { file: null, shim }
}

const notFound = (shim: string | null): string => `claude was not found on PATH as a program${shim ? ` (${shim} is a shim, which needs a shell)` : ''}`

const hasFolder = (file: string): boolean => {
  try {
    return fs.statSync(path.dirname(file)).isDirectory()
  } catch {
    return false
  }
}

// ---------- reading and writing a config file ----------

// A file as it was read. `bytes` is null when there is none. `target` is what a link points at.
type Was = { file: string; target: string; bytes: Buffer | null; text: string; mode: number | null }

function readConfig(file: string): Was {
  const none: Was = { file, target: file, bytes: null, text: '', mode: null }
  let target: string
  try {
    fs.lstatSync(file)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return none
    return refuse(`${file} could not be read: ${reason(e)}`)
  }
  let bytes: Buffer
  let mode: number
  try {
    target = fs.realpathSync(file)
    mode = fs.statSync(target).mode & 0o777
    bytes = fs.readFileSync(target)
  } catch (e) {
    return refuse(`${file} could not be read: ${reason(e)}`)
  }
  const text = bytes.toString('utf8')
  if (!Buffer.from(text, 'utf8').equals(bytes)) return refuse(`${file} is not UTF-8 text`)
  return { file, target, bytes, text, mode }
}

const pause = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

// A copy of the file as it was, under a name nothing else has.
function keep(was: Was, bytes: Buffer): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  for (let n = 1; ; n++) {
    const copy = `${was.file}.before-wire-${stamp}${n > 1 ? `-${n}` : ''}`
    try {
      fs.writeFileSync(copy, bytes, { flag: 'wx', ...(was.mode === null ? {} : { mode: was.mode }) })
      return copy
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
  }
}

function unchanged(was: Was): boolean {
  try {
    const now = fs.readFileSync(was.target)
    return was.bytes !== null && now.equals(was.bytes)
  } catch (e) {
    return was.bytes === null && (e as NodeJS.ErrnoException).code === 'ENOENT'
  }
}

/** Keeps a copy, writes a temp file beside the target and renames it over. Returns the copy's path. */
function writeConfig(was: Was, text: string): string | null {
  if (!unchanged(was)) refuse(`${was.file} changed while it was being edited: run the command again`)
  const temp = `${was.target}.wire-tmp-${crypto.randomBytes(4).toString('hex')}`
  try {
    const copy = was.bytes === null ? null : keep(was, was.bytes)
    fs.writeFileSync(temp, text, { flag: 'wx', ...(was.mode === null ? {} : { mode: was.mode }) })
    // The mode given above is cut by the umask.
    if (was.mode !== null) fs.chmodSync(temp, was.mode)
    for (let i = 0; ; i++) {
      try {
        fs.renameSync(temp, was.target)
        return copy
      } catch (e) {
        // What Windows answers for a moment while another program holds the file.
        if (i >= 8 || !['EPERM', 'EACCES', 'EBUSY'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e
        pause(5 + 5 * i)
      }
    }
  } catch (e) {
    try {
      // A read only mode would keep the temp file from being removed on Windows.
      fs.chmodSync(temp, 0o600)
      fs.rmSync(temp)
    } catch {
      // never made
    }
    return refuse(`${was.file} could not be written, and is as it was: ${reason(e)}`)
  }
}

const kept = (copy: string | null): string[] => (copy ? [`kept a copy of the file as it was: ${copy}`] : [])

// ---------- Claude Code's settings file ----------

type Json = Record<string, unknown>
type Settings = { was: Was; value: Json; allow: unknown[] }

const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v)

function readSettings(file: string): Settings {
  const was = readConfig(file)
  if (was.bytes === null) return { was, value: {}, allow: [] }
  let value: unknown
  let inexact = false
  try {
    value = JSON.parse(was.text.replace(/^\uFEFF/, ''), (_, v: unknown) => {
      if (typeof v === 'number' && (!Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v)))) inexact = true
      return v
    })
  } catch (e) {
    return refuse(`${file} is not plain JSON (${reason(e)})`)
  }
  if (!isObject(value)) return refuse(`${file} is not a JSON object`)
  if (inexact) return refuse(`${file} holds a number that cannot be written back exactly`)
  const permissions = value.permissions === undefined ? {} : value.permissions
  if (!isObject(permissions)) return refuse(`${file}: permissions is not an object`)
  const allow = permissions.allow === undefined ? [] : permissions.allow
  if (!Array.isArray(allow)) return refuse(`${file}: permissions.allow is not a list`)
  return { was, value, allow }
}

// The file with this allow list, in the indent, line endings and byte order mark it had.
function writeSettings({ was, value }: Settings, allow: unknown[]): string | null {
  const next = { ...value, permissions: { ...((value.permissions as Json | undefined) ?? {}), allow } }
  let text = JSON.stringify(next, null, /\n([ \t]+)\S/.exec(was.text)?.[1] ?? 2)
  if (was.bytes === null || was.text.endsWith('\n')) text += '\n'
  if (was.text.includes('\r\n')) text = text.replaceAll('\n', '\r\n')
  if (was.text.startsWith('\uFEFF')) text = `\uFEFF${text}`
  return writeConfig(was, text)
}

// ---------- Claude Code ----------

const firstLine = (got: Started): string => (got.err.trim() || got.out.trim() || `exit ${got.code}`).split(/\r?\n/)[0] as string

type Held = { scope: string | null; command: string | null; args: string | null }
function held(got: Started): Held {
  const line = (name: string): string | null => new RegExp(`^[ \\t]*${name}:[ \\t]*(.*?)[ \\t\\r]*$`, 'm').exec(got.out)?.[1] ?? null
  return { scope: line('Scope'), command: line('Command'), args: line('Args') }
}
const otherScope = (h: Held): boolean => h.scope !== null && !/^user\b/i.test(h.scope)

type Done = { lines: string[]; skipped?: true }
const skip = (why: string): Done => ({ lines: [`skipped: ${why}. Nothing was changed.`], skipped: true })

function claude(o: Install, server: Server): Done {
  if (!hasFolder(o.claudeSettings)) return skip(`no config folder ${path.dirname(o.claudeSettings)}`)
  const { file, shim } = findClaude(o.env)
  const start = o.start ?? (() => ({ code: null, out: '', err: 'no way to start a program was given' }))

  if (o.command === 'status') {
    const settings = readSettings(o.claudeSettings)
    const lines = [`settings  ${o.claudeSettings}`]
    if (!file) lines.push(`server    not looked up: ${notFound(shim)}`)
    else {
      const got = start(file, GET)
      if (got.code === null) refuse(`claude did not answer: ${got.err}`)
      lines.push(`server    ${got.code === 0 ? claudeServer(held(got), server) : `not there (claude: ${firstLine(got)})`}`)
    }
    lines.push(`entry     "${ENTRY}" is ${settings.allow.includes(ENTRY) ? '' : 'not '}in permissions.allow`)
    return { lines }
  }

  if (!file) return skip(notFound(shim))
  // Read first: a settings file that is refused leaves the server alone too.
  const settings = readSettings(o.claudeSettings)
  const got = start(file, GET)
  if (got.code === null) refuse(`claude did not answer: ${got.err}. Nothing was changed`)

  if (o.command === 'install') {
    const removed = got.code === 0 && start(file, REMOVE).code === 0
    const added = start(file, addArgs(server))
    if (added.code !== 0) {
      refuse(`claude mcp add failed: ${added.code === null ? added.err : firstLine(added)}. ${removed ? `The server is not registered now: the old entry was removed. ` : ''}The settings file was not changed`)
    }
    const lines = [`${removed ? 'replaced' : 'added'} the server ${NAME} at user scope: ${shown(['claude', ...addArgs(server)])}`]
    if (settings.allow.includes(ENTRY)) lines.push(`"${ENTRY}" was already in permissions.allow of ${o.claudeSettings}`)
    else {
      try {
        const copy = writeSettings(settings, [...settings.allow, ENTRY])
        lines.push(`added "${ENTRY}" to permissions.allow of ${o.claudeSettings}`, ...kept(copy))
      } catch (e) {
        if (!(e instanceof Refused)) throw e
        refuse(`the server was added, but not the entry "${ENTRY}": ${e.message}`)
      }
    }
    return { lines }
  }

  const lines: string[] = []
  if (got.code !== 0) lines.push(`no server ${NAME} to remove (claude: ${firstLine(got)})`)
  else {
    const removed = start(file, REMOVE)
    if (removed.code === 0) lines.push(`removed the server ${NAME} from user scope`)
    else if (otherScope(held(got))) lines.push(`no server ${NAME} at user scope; the one in another scope (${held(got).scope}) was left`)
    else refuse(`claude mcp remove failed: ${removed.code === null ? removed.err : firstLine(removed)}. The settings file was not changed`)
  }
  if (!settings.allow.includes(ENTRY)) lines.push(`no "${ENTRY}" in permissions.allow of ${o.claudeSettings}`)
  else {
    const copy = writeSettings(
      settings,
      settings.allow.filter((entry) => entry !== ENTRY),
    )
    lines.push(`took "${ENTRY}" out of permissions.allow of ${o.claudeSettings}`, ...kept(copy))
  }
  return { lines }
}

function claudeServer(h: Held, server: Server): string {
  if (h.command === null || h.args === null) return 'there, but claude did not say what it starts'
  if (otherScope(h)) return `there in another scope (${h.scope}), not the one install writes: ${h.command} ${h.args}`
  if (!same(h.args).endsWith(same(`${server.script} mcp`))) return `there, pointing elsewhere: ${h.command} ${h.args}`
  return `there, pointing at this checkout${same(h.command) === same(server.command) ? '' : `, with another node: ${h.command}`}`
}

// ---------- Codex's config.toml ----------

// Not a TOML parser. It follows strings, comments and brackets far enough to know which lines are
// table headers and which are keys, and reads nothing else of a value but the strings in it.

type Line = { body: string; end: string; quiet: boolean }
type Header = { at: number; path: string[]; array: boolean }
type Key = { table: string[]; path: string[]; strings: string[] }
type Toml = { lines: Line[]; headers: Header[]; keys: Key[] }

const BARE = /[A-Za-z0-9_-]+/y
const BASIC = /"(?:[^"\\]|\\.)*"/y
const LITERAL = /'[^']*'/y

function at(pattern: RegExp, text: string, i: number): string | null {
  pattern.lastIndex = i
  return pattern.exec(text)?.[0] ?? null
}
const spaces = (text: string, i: number): number => {
  while (text[i] === ' ' || text[i] === '\t') i++
  return i
}

// A basic string's text; null for an escape that JSON does not share.
function unquoted(literal: string): string | null {
  try {
    return JSON.parse(literal) as string
  } catch {
    return null
  }
}

// A dotted key from `i`: its parts and where it ends.
function dotted(text: string, i: number): { path: string[]; end: number } | null {
  const parts: string[] = []
  for (;;) {
    i = spaces(text, i)
    const bare = at(BARE, text, i)
    const basic = bare === null ? at(BASIC, text, i) : null
    const literal = bare === null && basic === null ? at(LITERAL, text, i) : null
    const part = bare ?? (basic !== null ? unquoted(basic) : literal?.slice(1, -1))
    if (part === null || part === undefined) return null
    parts.push(part)
    i = spaces(text, i + (bare ?? basic ?? (literal as string)).length)
    if (text[i] !== '.') return { path: parts, end: i }
    i++
  }
}

function scanToml(file: string, text: string): Toml {
  const toml: Toml = { lines: [], headers: [], keys: [] }
  let open: '"""' | "'''" | null = null
  let depth = 0
  let table: string[] = []
  let key: Key | null = null
  for (const whole of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const end = /\r?\n$/.exec(whole)?.[0] ?? ''
    const line: Line = { body: whole.slice(0, whole.length - end.length), end, quiet: false }
    const n = toml.lines.push(line)
    const bad = (): never => refuse(`${file}: line ${n} is not TOML this installer reads`)
    const body = n === 1 ? line.body.replace(/^\uFEFF/, '') : line.body
    let i = 0

    if (open === null && depth === 0) {
      i = spaces(body, 0)
      if (i === body.length || body[i] === '#') {
        line.quiet = true
        continue
      }
      if (body[i] === '[') {
        const array = body[i + 1] === '['
        const name = dotted(body, i + (array ? 2 : 1)) ?? bad()
        const close = array ? ']]' : ']'
        if (!body.startsWith(close, name.end)) bad()
        const after = spaces(body, name.end + close.length)
        if (after !== body.length && body[after] !== '#') bad()
        table = name.path
        toml.headers.push({ at: n - 1, path: name.path, array })
        continue
      }
      const name = dotted(body, i) ?? bad()
      if (body[name.end] !== '=') bad()
      key = { table, path: name.path, strings: [] }
      toml.keys.push(key)
      i = name.end + 1
    }

    while (i < body.length) {
      const c = body[i] as string
      if (open !== null) {
        if (open === '"""' && c === '\\') i += 2
        else if (body.startsWith(open, i)) {
          // Up to two quotes of the content may stand right before the closing three.
          while (body[i] === open[0]) i++
          open = null
        } else i++
      } else if (c === '#') break
      else if (body.startsWith('"""', i) || body.startsWith("'''", i)) {
        open = body.slice(i, i + 3) as '"""' | "'''"
        i += 3
      } else if (c === '"' || c === "'") {
        const literal = at(c === '"' ? BASIC : LITERAL, body, i) ?? bad()
        key?.strings.push(c === '"' ? (unquoted(literal) ?? literal.slice(1, -1)) : literal.slice(1, -1))
        i += literal.length
      } else {
        if (c === '[' || c === '{') depth++
        else if (c === ']' || c === '}') depth--
        if (depth < 0) bad()
        i++
      }
    }
  }
  if (open !== null || depth !== 0) refuse(`${file}: a string or a list is not closed`)
  return toml
}

const ours = (parts: string[]): boolean => parts[0] === 'mcp_servers' && parts[1] === NAME

// The config file read and checked: every table of ours is one this can take out whole.
function readToml(file: string): { was: Was; toml: Toml } {
  const was = readConfig(file)
  const toml = scanToml(file, was.text)
  const seen = new Set<string>()
  for (const h of toml.headers) {
    if (h.path[0] !== 'mcp_servers') continue
    if (h.array && (h.path.length === 1 || (h.path.length === 2 && ours(h.path)))) refuse(`${file}: ${h.path.join('.')} is written as an array of tables`)
    if (!ours(h.path) || h.array) continue
    const name = JSON.stringify(h.path)
    if (seen.has(name)) refuse(`${file}: the table [${h.path.join('.')}] is there twice`)
    seen.add(name)
  }
  for (const k of toml.keys) {
    const full = [...k.table, ...k.path]
    if (full[0] !== 'mcp_servers') continue
    if (full.length === 1) refuse(`${file}: mcp_servers is written as an inline value, which no table can be added to`)
    if (ours(full) && !ours(k.table)) refuse(`${file}: mcp_servers.${NAME} is written as an inline table or a dotted key`)
  }
  return { was, toml }
}

const block = (s: Server): string[] => [
  `[mcp_servers.${NAME}]`,
  `command = ${JSON.stringify(s.command)}`,
  `args = [${s.args.map((a) => JSON.stringify(a)).join(', ')}]`,
  `${APPROVAL} = "approve"`,
]

// The line ranges of our tables: each from its header to the line before the next header. A tail of
// blank lines and comments that holds a comment is taken as the next table's, and stays.
function ourRanges({ lines, headers }: Toml): [number, number][] {
  const ranges: [number, number][] = []
  headers.forEach((h, i) => {
    if (!ours(h.path)) return
    const next = headers[i + 1]?.at ?? lines.length
    let last = next
    while (last - 1 > h.at && (lines[last - 1] as Line).quiet) last--
    const comment = lines.slice(last, next).some((l) => l.body.includes('#'))
    ranges.push([h.at, comment ? last : next])
  })
  return ranges
}

function without(text: string, toml: Toml): string {
  const ranges = ourRanges(toml)
  if (!ranges.length) return text
  const gone = (n: number): boolean => ranges.some(([from, to]) => n >= from && n < to)
  const left = toml.lines.filter((_, n) => !gone(n)).map((l) => l.body + l.end)
  // A table that ended the file with no last newline: the newline before it came with it.
  const bare = gone(toml.lines.length - 1) && toml.lines.at(-1)?.end === ''
  let out = left.join('')
  if (bare) out = out.replace(/\r?\n$/, '')
  if (text.startsWith('\uFEFF') && !out.startsWith('\uFEFF')) out = `\uFEFF${out}`
  return out
}

// The text with our table after it, in the file's line endings. A file with no last newline is
// left with none, so that taking the table out again gives the file back.
function appended(text: string, lines: string[]): string {
  const eol = /\r?\n(?=[^\n]*$)/.exec(text)?.[0] ?? '\n'
  const table = lines.join(eol)
  if (text === '' || text === '\uFEFF' || text.endsWith('\n')) return `${text}${table}${eol}`
  return `${text}${eol}${table}`
}

// Whether the file already holds our table as it would be written, and nothing more of ours.
function written(toml: Toml, lines: string[]): boolean {
  const mine = toml.headers.filter((h) => ours(h.path))
  if (mine.length !== 1 || mine[0]?.path.length !== 2) return false
  const [from, to] = ourRanges(toml)[0] as [number, number]
  const there = toml.lines.slice(from, to)
  while (there.at(-1)?.quiet) there.pop()
  return there.map((l) => l.body.replace(/^\uFEFF/, '')).join('\n') === lines.join('\n')
}

function codexStatus(toml: Toml, server: Server): string[] {
  if (!toml.headers.some((h) => ours(h.path))) return ['server    not there']
  const value = (name: string): string[] => toml.keys.find((k) => ours(k.table) && k.table.length === 2 && k.path.length === 1 && k.path[0] === name)?.strings ?? []
  const command = value('command')[0] ?? ''
  const args = value('args')
  const here = same(args.at(-2) ?? '') === same(server.script) && args.at(-1) === 'mcp'
  const node = same(command) === same(server.command) ? '' : `, with another node: ${command}`
  return [
    `server    ${here ? `there, pointing at this checkout${node}` : `there, pointing elsewhere: ${[command, ...args].join(' ')}`}`,
    `approval  ${value(APPROVAL)[0] === 'approve' ? `${APPROVAL} = "approve"` : 'missing: Codex asks for each tool, or refuses it under approval_policy = "never"'}`,
  ]
}

function codex(o: Install, server: Server): Done {
  const file = o.codexConfig
  if (!hasFolder(file)) return skip(`no config folder ${path.dirname(file)}`)
  const { was, toml } = readToml(file)
  if (o.command === 'status') return { lines: [`file      ${file}`, ...codexStatus(toml, server)] }
  if (o.command === 'install') {
    const table = block(server)
    if (written(toml, table)) return { lines: [`[mcp_servers.${NAME}] is already as it should be in ${file}`] }
    const copy = writeConfig(was, appended(without(was.text, toml), table))
    return { lines: [`wrote [mcp_servers.${NAME}] at the end of ${file}`, ...kept(copy)] }
  }
  if (!ourRanges(toml).length) return { lines: [`no [mcp_servers.${NAME}] in ${file}`] }
  const copy = writeConfig(was, without(was.text, toml))
  return { lines: [`removed [mcp_servers.${NAME}] from ${file}`, ...kept(copy)] }
}

// ---------- the four commands ----------

function printed(o: Install, vendor: Vendor, server: Server): string[] {
  if (vendor === 'claude') {
    return [
      `command  ${shown(['claude', ...addArgs(server)])}`,
      `         (a ${NAME} already at user scope is removed first)`,
      `file     ${o.claudeSettings}`,
      `entry    "${ENTRY}" in permissions.allow`,
      `means    ${MEANS(LABEL.claude)}`,
    ]
  }
  return [`file     ${o.codexConfig}`, 'lines, at the end of the file:', ...block(server).map((l) => `  ${l}`), `means    ${MEANS(LABEL.codex)}`]
}

const section = (vendor: Vendor, lines: string[]): string => `${[LABEL[vendor], ...lines.map((l) => `  ${l}`)].join('\n')}\n`

/** Runs one of the four. Returns the exit code: 0 done, 2 refused. */
export function installer(o: Install): number {
  const checkout = checkoutOf(o.checkout)
  if (checkout.linked && o.command === 'install') {
    o.err(`Refused: this is a linked worktree, which goes away: run it from the main checkout${checkout.main ? ` (${checkout.main})` : ''}. Nothing was changed.\n`)
    return 2
  }
  const server = serverOf(checkout.main ?? o.checkout, o.node)
  if (checkout.linked && o.command !== 'uninstall') {
    o.out(`This is a linked worktree: what is registered is the main checkout's server, and install runs only from there${checkout.main ? '' : ' (which was not found: the paths below are this worktree)'}.\n`)
  }

  if (o.command === 'print') {
    for (const vendor of o.vendors) o.out(section(vendor, printed(o, vendor, server)))
    return 0
  }

  let failed = false
  let done = 0
  // Each vendor in turn: what goes wrong for one does not stop the other.
  for (const vendor of o.vendors) {
    try {
      const got = vendor === 'claude' ? claude(o, server) : codex(o, server)
      if (!got.skipped) done++
      o.out(section(vendor, got.lines))
    } catch (e) {
      failed = true
      o.err(section(vendor, [`Refused: ${reason(e)}.`]))
    }
  }
  if (o.command === 'status') return failed ? 2 : 0
  if (o.command === 'install' && done) o.out(`${LATER}\n`)
  return failed || !done ? 2 : 0
}
