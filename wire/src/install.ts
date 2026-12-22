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
import readline from 'node:readline'
import type { Readable } from 'node:stream'

export const NAME = 'centimanus'
const ENTRY = `mcp__${NAME}`
const FLAG = '--disable-warning=ExperimentalWarning'
const APPROVAL = 'default_tools_approval_mode'
const MEANS = (vendor: string): string => `every ${vendor} session on this machine can call the wire's six tools without asking`
const LATER = 'Sessions already open keep working without the wire; a new session has it.'
const ANSWER_MS = 60_000
// What a Claude Code session sets in the shells it starts. No capture proves one for Codex.
const MARKERS = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT']
const UNASKED = 'the server itself was not asked about or changed (--claude-settings names the file)'
const COPY = 'copy     a changed file is copied beside it first, as <file>.before-wire-<time>; a copy can hold keys and tokens'
// Install gives a config.toml with no last newline one, and says so on our header, so that
// uninstall takes that newline back and never one of the developer's.
const MARK = ' # wire added the newline before this line'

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
  /** --claude-settings named the file: only it is read or written, and `claude` is not started. */
  settingsNamed?: boolean
  codexConfig: string
  /** The checkout this code runs from, which may be a linked worktree. */
  checkout: string
  node: string
  env: Record<string, string | undefined>
  start: Start | undefined
  out: (text: string) => void
  err: (text: string) => void
}

class Refused extends Error {
  /** Lines to print under the reason. */
  readonly lines: string[]
  constructor(message: string, lines: string[] = []) {
    super(message)
    this.lines = lines
  }
}
function refuse(message: string, lines: string[] = []): never {
  throw new Refused(message, lines)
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

// `npm run` puts these first on PATH: a program there is some package's, not the developer's.
const PACKAGE_BIN = /node_modules[\\/]\.bin[\\/]*$/i

// An executable on an absolute folder of PATH. A .cmd or .ps1 shim needs a shell, so it does not count.
function findClaude(env: Install['env']): { file: string | null; shim: string | null } {
  const windows = process.platform === 'win32'
  let shim: string | null = null
  for (const raw of (env.PATH ?? env.Path ?? '').split(path.delimiter)) {
    const dir = raw.replace(/^"(.*)"$/, '$1')
    if (!path.isAbsolute(dir) || PACKAGE_BIN.test(dir)) continue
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

// A read only mode would keep a file from being removed on Windows. True when it is not there now.
function discard(file: string): boolean {
  try {
    fs.chmodSync(file, 0o600)
    fs.rmSync(file)
    return true
  } catch {
    return !fs.existsSync(file)
  }
}

// A copy of the file as it was, under a name nothing else has.
function keep(was: Was, bytes: Buffer): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  for (let n = 1; ; n++) {
    const copy = `${was.file}.before-wire-${stamp}${n > 1 ? `-${n}` : ''}`
    try {
      fs.writeFileSync(copy, bytes, { flag: 'wx', ...(was.mode === null ? {} : { mode: was.mode }) })
      return copy
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue
      discard(copy)
      throw e
    }
  }
}

// What Windows answers for a moment while another program holds a file.
const HELD = ['EPERM', 'EACCES', 'EBUSY']
const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? ''

// Throws when the file is held, which says nothing of whether it changed.
function unchanged(was: Was): boolean {
  try {
    const now = fs.readFileSync(was.target)
    return was.bytes !== null && now.equals(was.bytes)
  } catch (e) {
    if (HELD.includes(codeOf(e))) throw e
    return was.bytes === null && codeOf(e) === 'ENOENT'
  }
}

/**
 * Keeps a copy, writes a temp file beside the target, flushes it and renames it over. Returns the
 * copy's path. A write that does not happen leaves neither.
 */
function writeConfig(was: Was, text: string): string | null {
  const changed = `${was.file} changed while it was being edited: run the command again`
  if (!unchanged(was)) refuse(changed)
  const temp = `${was.target}.wire-tmp-${crypto.randomBytes(4).toString('hex')}`
  let copy: string | null = null
  try {
    if (was.bytes !== null) copy = keep(was, was.bytes)
    const fd = fs.openSync(temp, 'wx', was.mode ?? 0o666)
    try {
      fs.writeFileSync(fd, text)
      // On disk before it takes the file's place: a power cut must not leave an empty config.
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    // The mode given above is cut by the umask.
    if (was.mode !== null) fs.chmodSync(temp, was.mode)
    for (let i = 0; ; i++) {
      try {
        // Before every try: the wait is for a program that holds the file, and it may write it.
        if (!unchanged(was)) refuse(changed)
        fs.renameSync(temp, was.target)
        return copy
      } catch (e) {
        if (i >= 8 || !HELD.includes(codeOf(e))) throw e
        pause(5 + 5 * i)
      }
    }
  } catch (e) {
    discard(temp)
    const left = copy !== null && !discard(copy) ? `. A copy was left: ${copy}` : ''
    if (e instanceof Refused) return refuse(`${e.message}${left}`)
    return refuse(`${was.file} could not be written, and is as it was: ${reason(e)}${left}`)
  }
}

const kept = (copy: string | null): string[] => (copy ? [`kept a copy of the file as it was: ${copy}`] : [])

// ---------- Claude Code's settings file ----------

type Json = Record<string, unknown>
type Settings = { was: Was; value: Json; allow: unknown[]; denied: boolean }

const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v)

// What writing the file again would change besides spacing and escapes: of a key given twice one
// is dropped, a number comes back in its shortest form, and a key that is a whole number moves to
// the front. Each is refused, with the key. `text` is JSON that parses.
function rewritable(file: string, text: string): void {
  const tokens: string[] = text.match(/"[^"\\]*(?:\\.[^"\\]*)*"|[{}[\]:,]|[^\s{}[\]:,"]+/g) ?? []
  let i = 0
  const value = (at: string): void => {
    const token = tokens[i++] as string
    if (token === '{') {
      const keys: string[] = []
      const name = (key: string): string => (at ? `${at}.${key}` : key)
      while (tokens[i] !== '}') {
        const key = JSON.parse(tokens[i] as string) as string
        if (keys.includes(key)) refuse(`${file} has the key "${name(key)}" twice`)
        keys.push(key)
        i += 2
        value(name(key))
        if (tokens[i] === ',') i++
      }
      i++
      const moved = Object.keys(Object.fromEntries(keys.map((k) => [k, 0]))).find((k, n) => k !== keys[n])
      if (moved !== undefined) refuse(`${file}: the key "${name(moved)}" would not keep its place`)
    } else if (token === '[') {
      for (let n = 0; tokens[i] !== ']'; n++) {
        value(`${at}[${n}]`)
        if (tokens[i] === ',') i++
      }
      i++
    } else if (/^-?\d/.test(token) && JSON.stringify(Number(token)) !== token) {
      refuse(`${file}: the number at "${at}" would be written back as ${JSON.stringify(Number(token))}, not ${token}`)
    }
  }
  value('')
}

function readSettings(file: string): Settings {
  const was = readConfig(file)
  if (was.bytes === null) return { was, value: {}, allow: [], denied: false }
  const text = was.text.replace(/^\uFEFF/, '')
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (e) {
    return refuse(`${file} is not plain JSON (${reason(e)})`)
  }
  if (!isObject(value)) return refuse(`${file} is not a JSON object`)
  rewritable(file, text)
  const permissions = value.permissions === undefined ? {} : value.permissions
  if (!isObject(permissions)) return refuse(`${file}: permissions is not an object`)
  const allow = permissions.allow === undefined ? [] : permissions.allow
  if (!Array.isArray(allow)) return refuse(`${file}: permissions.allow is not a list`)
  return { was, value, allow, denied: Array.isArray(permissions.deny) && permissions.deny.includes(ENTRY) }
}

// The file with this allow list, in the indent, line endings and byte order mark it had.
function writeSettings({ was, value }: Settings, allow: unknown[]): string | null {
  const permissions: Json = { ...((value.permissions as Json | undefined) ?? {}), allow }
  const next: Json = { ...value, permissions }
  // Taking the entry out leaves nothing empty behind: a file that was {} is {} again.
  if (!allow.length) {
    delete permissions.allow
    if (!Object.keys(permissions).length) delete next.permissions
  }
  let text = JSON.stringify(next, null, /\n([ \t]+)\S/.exec(was.text)?.[1] ?? 2)
  if (was.bytes === null || was.text.endsWith('\n')) text += '\n'
  if (was.text.includes('\r\n')) text = text.replaceAll('\n', '\r\n')
  if (was.text.startsWith('\uFEFF')) text = `\uFEFF${text}`
  return writeConfig(was, text)
}

// The entry put in or taken out, and what to say of it. Nothing is written when it is as wanted.
function allowEntry(o: Install, settings: Settings): string[] {
  if (settings.allow.includes(ENTRY)) return [`"${ENTRY}" was already in permissions.allow of ${o.claudeSettings}`]
  const copy = writeSettings(settings, [...settings.allow, ENTRY])
  return [`added "${ENTRY}" to permissions.allow of ${o.claudeSettings}`, ...kept(copy)]
}

function takeEntry(o: Install, settings: Settings): string[] {
  if (!settings.allow.includes(ENTRY)) return [`no "${ENTRY}" in permissions.allow of ${o.claudeSettings}`]
  const copy = writeSettings(
    settings,
    settings.allow.filter((entry) => entry !== ENTRY),
  )
  return [`took "${ENTRY}" out of permissions.allow of ${o.claudeSettings}`, ...kept(copy)]
}

const entryStatus = (settings: Settings): string[] => [
  `entry     "${ENTRY}" is ${settings.allow.includes(ENTRY) ? '' : 'not '}in permissions.allow`,
  ...(settings.denied ? [`deny      "${ENTRY}" is also in permissions.deny, which overrides the allow`] : []),
]

// ---------- Claude Code ----------

const firstLine = (got: Started): string => (got.err.trim() || got.out.trim() || `exit ${got.code}`).split(/\r?\n/)[0] as string
const failure = (got: Started): string => (got.code === null ? got.err : firstLine(got))

// Claude Code's own "no such server", and nothing else: any other failure tells nothing.
const absent = (got: Started, where = ''): boolean => got.code === 1 && new RegExp(`^No MCP server named "${NAME}"${where}`, 'm').test(`${got.err}\n${got.out}`)

type Held = Record<'scope' | 'command' | 'args' | 'url' | 'status' | 'issue', string | null>
function held(got: Started): Held {
  const line = (name: string): string | null => new RegExp(`^[ \\t]*${name}:[ \\t]*(.*?)[ \\t\\r]*$`, 'm').exec(got.out)?.[1] ?? null
  return { scope: line('Scope'), command: line('Command'), args: line('Args'), url: line('URL'), status: line('Status'), issue: line('Issue') }
}
// What it starts, in one line. A server reached over http has a URL and no command.
const started = (h: Held): string => `${h.command ?? h.url ?? '(claude did not say)'}${h.args ? ` ${h.args}` : ''}`
const otherScope = (h: Held): boolean => h.scope !== null && !/^user\b/i.test(h.scope)
const isOurs = (h: Held, server: Server): boolean => !otherScope(h) && h.command !== null && same(h.command) === same(server.command) && same(h.args ?? '') === same(server.args.join(' '))

// What it takes to put a server back, as claude reports it.
const putBack = (h: Held): string[] =>
  [['Scope', h.scope] as const, ['Command', h.command] as const, ['Args', h.args] as const, ['URL', h.url] as const].flatMap(([name, value]) => (value === null ? [] : [`  ${name}: ${value}`]))

// What is true after an add or a remove that did not answer, from asking again.
function told(got: Started): string {
  if (absent(got)) return 'the server is not registered now'
  if (got.code !== 0) return `whether the server is registered is not known: run \`claude mcp get ${NAME}\` to see it`
  const h = held(got)
  if (otherScope(h)) return `another scope answers in this folder, so whether a user-scope one is registered is not known: run \`claude mcp get ${NAME}\` from another folder`
  return `a ${NAME} is still registered at user scope: ${started(h)}`
}

type Done = { lines: string[]; skipped?: true; serverless?: true; unknown?: true }
const skip = (why: string): Done => ({ lines: [`skipped: ${why}. Nothing was changed.`], skipped: true })

// Puts the server at user scope, unless ours is there. `got` is what get answered: there or absent.
function register(o: Install, server: Server, file: string, start: Start, got: Started): string[] {
  const h = got.code === 0 ? held(got) : null
  if (h && isOurs(h, server)) return [`the server ${NAME} is already registered at user scope with this command and these args: left as it is`]
  const other = h !== null && otherScope(h)
  // What was there, once it is gone: the lines that go under a refusal.
  let was: string[] = []
  if (h && !other) {
    if (h.command === null && h.url === null) refuse(`claude mcp get did not say what ${NAME} starts, so it could not be put back: see \`claude mcp get ${NAME}\`. Nothing was changed`)
    const old = putBack(h)
    // Said before the remove, so that it is on the screen whatever happens next.
    o.out(section('claude', [`another server holds the name ${NAME} and is replaced. To put it back:`, ...old]))
    const removed = start(file, REMOVE)
    if (removed.code === null) refuse(`claude mcp remove did not answer: ${removed.err}; ${told(start(file, GET))}. The settings file was not changed`, ['It was:', ...old])
    if (removed.code !== 0 && !absent(removed, ' in user scope')) refuse(`claude mcp remove failed: ${firstLine(removed)}. Nothing was changed`)
    if (removed.code === 0) was = ['It was:', ...old]
  }
  const line = `${was.length ? 'replaced' : 'added'} the server ${NAME} at user scope: ${shown(['claude', ...addArgs(server)])}`
  const added = start(file, addArgs(server))
  if (added.code === 0) return [line]
  const lost = ' The settings file was not changed'
  if (added.code === null) {
    const now = start(file, GET)
    if (now.code === 0 && isOurs(held(now), server)) return [`claude mcp add did not answer, but asked again the server is registered`, line]
    return refuse(`claude mcp add did not answer: ${added.err}; ${told(now)}.${lost}`, was)
  }
  if (other && /already exists in user config/.test(`${added.err}\n${added.out}`)) {
    refuse(`a user-scope ${NAME} is there and cannot be seen from this folder, where another scope answers (${h?.scope}): run install from another folder. Nothing was changed`)
  }
  return refuse(`claude mcp add failed: ${firstLine(added)}.${was.length ? ' The server is not registered now: the old entry was removed.' : ''}${lost}`, was)
}

// Takes the server out of user scope. `removed` says whether one is gone by this run.
function unregister(file: string, start: Start, got: Started): { line: string; removed: boolean } {
  if (absent(got)) return { line: `no server ${NAME} to remove (claude: ${firstLine(got)})`, removed: false }
  const h = held(got)
  const r = start(file, REMOVE)
  if (r.code === 0) return { line: `removed the server ${NAME} from user scope`, removed: true }
  if (r.code === null) {
    const now = start(file, GET)
    if (absent(now)) return { line: 'claude mcp remove did not answer, but asked again the server is gone', removed: true }
    return refuse(`claude mcp remove did not answer: ${r.err}; ${told(now)}. The settings file was not changed`)
  }
  if (absent(r, ' in user scope') && otherScope(h)) return { line: `no server ${NAME} at user scope; the one in another scope (${h.scope}) was left`, removed: false }
  return refuse(`claude mcp remove failed: ${firstLine(r)}. The settings file was not changed`)
}

// The node and the script a registration names that are not on this disk. A name with no folder is
// looked up by whoever starts it, so nothing is said of one.
const missing = (command: string | null, script: string | null): string[] =>
  [['node', command] as const, ['script', script] as const].flatMap(([what, file]) =>
    file && path.isAbsolute(file) && !fs.existsSync(file) ? [`missing   the ${what} registered does not exist: ${file}`] : [],
  )

function claudeStatus(h: Held, server: Server): string[] {
  return [
    `server    ${claudeServer(h, server)}`,
    ...(h.status === null ? [] : [`status    ${h.status}`]),
    ...(h.issue === null ? [] : [`issue     ${h.issue}`]),
    // claude prints the args joined by spaces: the script is what stands between the options and `mcp`.
    ...missing(h.command, /^(?:-\S+ )*(.+) mcp$/.exec(h.args ?? '')?.[1] ?? null),
  ]
}

function claudeServer(h: Held, server: Server): string {
  if (otherScope(h)) return `another scope answers in this folder (${h.scope}): ${started(h)}. A user-scope ${NAME} cannot be seen from here`
  if (h.command === null || h.args === null) return 'there, but claude did not say what it starts'
  if (!same(h.args).endsWith(same(`${server.script} mcp`))) return `there, pointing elsewhere: ${h.command} ${h.args}`
  return `there, pointing at this checkout${same(h.command) === same(server.command) ? '' : `, with another node: ${h.command}`}`
}

// The settings file alone, when it was named: a named file is not the developer's own, so the real
// server is neither asked about nor changed.
function claudeEntry(o: Install): Done {
  const settings = readSettings(o.claudeSettings)
  if (o.command === 'status') return { lines: [`settings  ${o.claudeSettings}`, UNASKED, ...entryStatus(settings)], serverless: true }
  return { lines: [...(o.command === 'install' ? allowEntry(o, settings) : takeEntry(o, settings)), UNASKED], serverless: true }
}

function claude(o: Install, server: Server): Done {
  if (!hasFolder(o.claudeSettings)) return skip(`no config folder ${path.dirname(o.claudeSettings)}`)
  if (o.settingsNamed) return claudeEntry(o)
  const { file, shim } = findClaude(o.env)
  const start = o.start ?? (() => ({ code: null, out: '', err: 'no way to start a program was given' }))

  if (o.command === 'status') {
    const settings = readSettings(o.claudeSettings)
    const lines = [`settings  ${o.claudeSettings}`]
    let unknown = false
    if (!file) lines.push(`server    not looked up: ${notFound(shim)}`)
    else {
      const got = start(file, GET)
      if (got.code === 0) lines.push(...claudeStatus(held(got), server))
      else if (absent(got)) lines.push(`server    not there (claude: ${firstLine(got)})`)
      else {
        unknown = true
        lines.push(`server    could not tell (claude: ${failure(got)}): run \`claude mcp get ${NAME}\``)
      }
    }
    lines.push(...entryStatus(settings))
    return unknown ? { lines, unknown } : { lines }
  }

  if (!file) return skip(notFound(shim))
  // Read first: a settings file that is refused leaves the server alone too.
  const settings = readSettings(o.claudeSettings)
  const got = start(file, GET)
  if (got.code === null) refuse(`claude did not answer: ${got.err}. Nothing was changed`)
  if (got.code !== 0 && !absent(got)) refuse(`claude mcp get failed: ${firstLine(got)}. Nothing was changed`)

  if (o.command === 'install') {
    const lines = register(o, server, file, start, got)
    try {
      return { lines: [...lines, ...allowEntry(o, settings)] }
    } catch (e) {
      if (!(e instanceof Refused)) throw e
      return refuse(`the server is registered, but not the entry "${ENTRY}": ${e.message}`)
    }
  }

  const { line, removed } = unregister(file, start, got)
  try {
    return { lines: [line, ...takeEntry(o, settings)] }
  } catch (e) {
    if (!(e instanceof Refused) || !removed) throw e
    return refuse(`the server was removed, but not the entry "${ENTRY}": ${e.message}`)
  }
}

// ---------- Codex's config.toml ----------

// Not a TOML parser. It follows strings, comments and brackets far enough to know which lines are
// table headers and which are keys, and reads nothing else of a value but the strings in it.

type Line = { body: string; end: string; quiet: boolean }
type Header = { at: number; path: string[]; array: boolean }
type Key = { table: string[]; path: string[]; strings: string[]; raw: string }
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
      key = { table, path: name.path, strings: [], raw: body.slice(name.end + 1) }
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
  let out = toml.lines
    .filter((_, n) => !gone(n))
    .map((l) => l.body + l.end)
    .join('')
  // The newline install added goes when ours is all that follows it. No other newline does.
  const added = ranges.find(([from]) => toml.lines[from]?.body.endsWith(MARK))
  if (added && toml.lines.every((_, n) => n < added[0] || gone(n))) out = out.replace(/\r?\n$/, '')
  if (text.startsWith('\uFEFF') && !out.startsWith('\uFEFF')) out = `\uFEFF${out}`
  return out
}

// The text with our table after it, in the file's line endings. A file with no last newline is
// given one and left with none at the end, so that taking the table out gives the file back.
function appended(text: string, lines: string[]): string {
  const eol = /\r?\n(?=[^\n]*$)/.exec(text)?.[0] ?? '\n'
  if (text === '' || text === '\uFEFF' || text.endsWith('\n')) return `${text}${lines.join(eol)}${eol}`
  return `${text}${eol}${[`${lines[0]}${MARK}`, ...lines.slice(1)].join(eol)}`
}

// Whether the file already holds our table as it would be written, and nothing more of ours.
function written(toml: Toml, lines: string[]): boolean {
  const mine = toml.headers.filter((h) => ours(h.path))
  if (mine.length !== 1 || mine[0]?.path.length !== 2) return false
  const [from, to] = ourRanges(toml)[0] as [number, number]
  const there = toml.lines.slice(from, to)
  while (there.at(-1)?.quiet) there.pop()
  return there.map((l) => l.body.replace(/^\uFEFF/, '').replace(MARK, '')).join('\n') === lines.join('\n')
}

function codexStatus(toml: Toml, server: Server): string[] {
  if (!toml.headers.some((h) => ours(h.path))) return ['server    not there']
  const key = (name: string): Key | undefined => toml.keys.find((k) => ours(k.table) && k.table.length === 2 && k.path.length === 1 && k.path[0] === name)
  const value = (name: string): string[] => key(name)?.strings ?? []
  const command = value('command')[0] ?? ''
  const args = value('args')
  const here = same(args.at(-2) ?? '') === same(server.script) && args.at(-1) === 'mcp'
  const node = same(command) === same(server.command) ? '' : `, with another node: ${command}`
  const off = /^\s*false\s*(#.*)?$/.test(key('enabled')?.raw ?? '')
  return [
    `server    ${here ? `there, pointing at this checkout${node}` : `there, pointing elsewhere: ${[command, ...args].join(' ')}`}`,
    ...missing(command, args.find((a) => !a.startsWith('-')) ?? null),
    ...(off ? ['off       enabled = false: Codex does not start the server'] : []),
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
    const entry = [
      `file     ${o.claudeSettings}`,
      `entry    "${ENTRY}" in permissions.allow`,
      'rewrite  a changed settings file is written again as JSON: every key is kept, spacing may change',
      COPY,
      `means    ${MEANS(LABEL.claude)}`,
    ]
    if (o.settingsNamed) return [UNASKED, ...entry]
    const { file, shim } = findClaude(o.env)
    return [
      `command  ${shown(['claude', ...addArgs(server)])}`,
      `claude   ${file ?? notFound(shim)}`,
      `         (a ${NAME} already there with this command and args is left; any other at user scope is shown, then replaced)`,
      ...entry,
    ]
  }
  return [
    `file     ${o.codexConfig}`,
    'lines, at the end of the file:',
    ...block(server).map((l) => `  ${l}`),
    `replaces a [mcp_servers.${NAME}] table already there, and every table under it`,
    COPY,
    `means    ${MEANS(LABEL.codex)}`,
  ]
}

const section = (vendor: Vendor, lines: string[]): string => `${[LABEL[vendor], ...lines.map((l) => `  ${l}`)].join('\n')}\n`

// A linked worktree goes away, so nothing of it is installed. Says so when that is why.
function refusedHere(o: Install): boolean {
  const checkout = checkoutOf(o.checkout)
  if (!checkout.linked || o.command !== 'install') return false
  o.err(`Refused: this is a linked worktree, which goes away: run it from the main checkout${checkout.main ? ` (${checkout.main})` : ''}. Nothing was changed.\n`)
  return true
}

/** One line typed, or null when the input ends first. `pair` asks for its word through it too. */
export const lineFrom = (input: Readable): Promise<string | null> =>
  new Promise((done) => {
    const reader = readline.createInterface({ input, terminal: false })
    reader.once('line', (line) => {
      done(line)
      reader.close()
      // One line is all that is read. A pipe left open would keep the process from ending.
      input.destroy()
    })
    reader.once('close', () => done(null))
  })

/**
 * The guards on install and uninstall, before anything of a vendor's is read or started: not from
 * an agent's shell, and only on the command's own word, typed after what will change was shown.
 * A session that sets out to get around them can; they stop the plain case.
 */
export async function confirmed(o: Install, input: Readable): Promise<boolean> {
  const marker = MARKERS.find((name) => o.env[name] !== undefined)
  if (marker) {
    o.err(`Refused: ${o.command} is the developer's own, and ${marker} says this shell is a Claude Code session's. Nothing was changed.\n`)
    return false
  }
  if (refusedHere(o)) return false
  if (o.command === 'uninstall') o.out('uninstall takes out what this shows:\n')
  installer({ ...o, command: 'print' })
  o.out(`Type ${o.command} to go on, anything else stops: `)
  if ((await lineFrom(input)) === o.command) return true
  o.err(`Refused: "${o.command}" was not typed. Nothing was changed.\n`)
  return false
}

/** Runs one of the four. Returns the exit code: 0 done, 2 refused. `confirmed` comes first. */
export function installer(o: Install): number {
  if (refusedHere(o)) return 2
  const checkout = checkoutOf(o.checkout)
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
  let registered = false
  // Each vendor in turn: what goes wrong for one does not stop the other.
  for (const vendor of o.vendors) {
    try {
      const got = vendor === 'claude' ? claude(o, server) : codex(o, server)
      if (!got.skipped) done++
      if (!got.skipped && !got.serverless) registered = true
      if (got.unknown) failed = true
      o.out(section(vendor, got.lines))
    } catch (e) {
      failed = true
      o.err(section(vendor, [`Refused: ${reason(e)}.`, ...(e instanceof Refused ? e.lines : [])]))
    }
  }
  if (o.command === 'status') return failed ? 2 : 0
  if (o.command === 'install' && registered) o.out(`${LATER}\n`)
  return failed || !done ? 2 : 0
}
