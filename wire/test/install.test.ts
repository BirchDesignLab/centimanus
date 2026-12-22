// The installer, on temp folders only: a made-up home, a made-up checkout, and a stand-in for the
// `claude` program, taken as an argument. Nothing here reads or writes the machine's own settings
// or starts a vendor's program.
//
// What the stand-in says is what Claude Code 2.1.331 said on Windows, as
// scripts/probes/wire-install-probe.mjs printed it (run 12-22-26). Tests that lean on a vendor's
// wording lean on that run.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { mk, tmp } from '../../records/test/helpers.ts'
import { startProgram } from '../src/install.ts'
import type { Start } from '../src/install.ts'
import { run } from '../src/main.ts'
import type { Io } from '../src/main.ts'

const windows = process.platform === 'win32'
const slash = (p: string): string => p.split(path.sep).join('/')
const NODE = windows ? 'C:\\Program Files\\nodejs\\node.exe' : '/opt/node files/bin/node'
const FLAG = '--disable-warning=ExperimentalWarning'
const ENTRY = 'mcp__centimanus'
const ABSENT = 'No MCP server named "centimanus". Configured servers: a, b\n'
const ABSENT_USER = 'No MCP server named "centimanus" in user scope\n'
const EXISTS = 'MCP server centimanus already exists in user config\n'
const DAMAGED = 'Claude configuration file at /x/.claude.json is corrupted: JSON Parse error\n'
const SCOPE = { User: 'User config (available in all your projects)', Local: 'Local config (private to you in this project)' }

type Server = { scope: 'User' | 'Local'; command: string; args: string[] }
type Ran = { code: number; out: string; err: string }
type Said = { code: number | null; out: string; err: string }
type Verb = 'get' | 'add' | 'remove'
const said = (code: number | null, out: string, err = ''): Said => ({ code, out, err })
const timedOut = (): Said => said(null, '', 'spawnSync claude ETIMEDOUT')

function desk() {
  const dir = tmp('wire-install')
  const home = mk(dir, 'home')
  const claudeDir = mk(home, '.claude')
  const codexDir = mk(home, '.codex')
  const settings = path.join(claudeDir, 'settings.json')
  const config = path.join(codexDir, 'config.toml')
  const bin = mk(dir, 'bin')
  const claude = path.join(bin, windows ? 'claude.exe' : 'claude')
  fs.writeFileSync(claude, '')
  if (!windows) fs.chmodSync(claude, 0o755)
  const main = mk(dir, 'main')
  mk(main, '.git')
  const script = `${slash(main)}/wire/src/main.ts`
  const node = slash(NODE)

  // What the stand-in holds, and every start it was asked for. `on` answers in its place when it
  // returns something.
  const held: { server: Server | null; down: boolean } = { server: null, down: false }
  const calls: string[][] = []
  const on: Partial<Record<Verb, () => Said | void>> = {}
  const last: { ran: Ran } = { ran: { code: 0, out: '', err: '' } }
  const start: Start = (file, args) => {
    calls.push([file, ...args])
    assert.equal(file, claude, 'only the stand-in is started')
    const verb = args[1] as Verb
    const forced = on[verb]?.()
    if (forced) return forced
    const s = held.server
    if (verb === 'get') {
      if (!s) return said(1, '', ABSENT)
      const status = held.down ? '✘ Failed to connect\n  Issue: CONNECTION_CLOSED: Connection closed' : '✔ Connected'
      return said(0, `centimanus:\n  Scope: ${SCOPE[s.scope]}\n  Status: ${status}\n  Type: stdio\n  Command: ${s.command}\n  Args: ${s.args.join(' ')}\n  Environment:\n\nTo remove this server, run: claude mcp remove centimanus -s user\n`)
    }
    if (verb === 'remove') {
      if (!s || s.scope !== 'User') return said(1, '', ABSENT_USER)
      held.server = null
      return said(0, 'Removed MCP server centimanus from user config\n')
    }
    if (verb === 'add') {
      if (held.server?.scope === 'User') return said(1, '', EXISTS)
      const at = args.indexOf('--')
      held.server = { scope: 'User', command: args[at + 1] as string, args: args.slice(at + 2) }
      return said(0, 'Added stdio MCP server centimanus to user config\n')
    }
    return said(1, '', 'unknown')
  }

  // `typed` is the line at the terminal: the command's own name unless a test says otherwise, and
  // null for input that ends with nothing typed.
  type Extra = { checkout?: string; tty?: Io['tty']; env?: Io['env']; start?: Start; typed?: string | null; input?: PassThrough }
  const wire = async (words: string[], extra: Extra = {}): Promise<Ran> => {
    const ran = { code: 0, out: '', err: '' }
    last.ran = ran
    const input = extra.input ?? new PassThrough()
    if (!extra.input) input.end(extra.typed === null ? '' : `${extra.typed ?? words[0]}\n`)
    const io: Io = {
      cwd: dir,
      home,
      now: () => 0,
      env: extra.env ?? { PATH: bin },
      pid: 100,
      input,
      tty: extra.tty ?? { input: true, output: true },
      out: (t) => (ran.out += t),
      err: (t) => (ran.err += t),
      start: extra.start ?? start,
      checkout: extra.checkout ?? main,
      node: NODE,
    }
    ran.code = await run(words, io)
    return ran
  }
  const ours = (): Server => ({ scope: 'User', command: node, args: [FLAG, script, 'mcp'] })

  const read = (file: string): string => fs.readFileSync(file, 'utf8')
  const copies = (file: string): string[] =>
    fs
      .readdirSync(path.dirname(file))
      .filter((f) => f.startsWith(`${path.basename(file)}.before-wire-`))
      .sort()
      .map((f) => path.join(path.dirname(file), f))
  const leftovers = (): string[] => [claudeDir, codexDir].flatMap((d) => fs.readdirSync(d).filter((f) => f.includes('.wire-tmp')))
  const block = (eol = '\n', at = script): string =>
    ['[mcp_servers.centimanus]', `command = "${node}"`, `args = ["${FLAG}", "${at}", "mcp"]`, 'default_tools_approval_mode = "approve"'].join(eol)

  return { dir, home, claudeDir, codexDir, settings, config, bin, claude, main, script, node, held, calls, on, last, ours, wire, read, copies, leftovers, block }
}

/** A linked worktree of `main`, as git lays one out. */
function worktree(dir: string, main: string, relative: boolean): string {
  const tree = mk(dir, 'tree')
  const gitDir = mk(main, '.git', 'worktrees', 'tree')
  fs.writeFileSync(path.join(gitDir, 'commondir'), '../..\n')
  fs.writeFileSync(path.join(tree, '.git'), `gitdir: ${slash(relative ? path.relative(tree, gitDir) : gitDir)}\n`)
  return tree
}

// ---------- print ----------

test('print shows the exact command and lines, writes nothing and starts nothing', async () => {
  const d = desk()
  const never: Start = () => assert.fail('print starts nothing')
  const got = (await d.wire(['print'], { start: never }))
  assert.equal(got.code, 0, got.err)
  assert.equal(
    got.out,
    [
      'Claude Code',
      `  command  claude mcp add --scope user centimanus -- "${d.node}" ${FLAG} ${d.script} mcp`,
      `  claude   ${d.claude}`,
      '           (a centimanus already there with this command and args is left; any other at user scope is shown, then replaced)',
      `  file     ${d.settings}`,
      `  entry    "${ENTRY}" in permissions.allow`,
      '  rewrite  a changed settings file is written again as JSON: every key is kept, spacing may change',
      '  copy     a changed file is copied beside it first, as <file>.before-wire-<time>; a copy can hold keys and tokens',
      "  means    every Claude Code session on this machine can call the wire's six tools without asking",
      'Codex',
      `  file     ${d.config}`,
      '  lines, at the end of the file:',
      ...d.block().split('\n').map((l) => `    ${l}`),
      '  replaces a [mcp_servers.centimanus] table already there, and every table under it',
      '  copy     a changed file is copied beside it first, as <file>.before-wire-<time>; a copy can hold keys and tokens',
      "  means    every Codex session on this machine can call the wire's six tools without asking",
      '',
    ].join('\n'),
  )
  assert.deepEqual(fs.readdirSync(d.claudeDir), [])
  assert.deepEqual(fs.readdirSync(d.codexDir), [])
  assert.deepEqual(d.calls, [])

  const one = (await d.wire(['print', '--vendor', 'codex'], { start: never }))
  assert.doesNotMatch(one.out, /Claude Code/)
  assert.match(one.out, /\[mcp_servers\.centimanus\]/)
  assert.doesNotMatch((await d.wire(['print', '--vendor=claude'], { start: never })).out, /Codex/)
})

test('the files are the arguments, else CODEX_HOME, else the home folder', async () => {
  const d = desk()
  const other = path.join(d.dir, 'other')
  const fromEnv = (await d.wire(['print'], { env: { CODEX_HOME: other } })).out
  assert.ok(fromEnv.includes(`file     ${path.join(other, 'config.toml')}\n`), fromEnv)
  const named = (await d.wire(['print', '--claude-settings', 'a.json', '--codex-config', 'b.toml'], { env: { CODEX_HOME: other } })).out
  assert.ok(named.includes(`file     ${path.join(d.dir, 'a.json')}\n`), named)
  assert.ok(named.includes(`file     ${path.join(d.dir, 'b.toml')}\n`), named)
})

test('wrong usage is exit 2 and does nothing', async () => {
  const d = desk()
  for (const words of [['install', '--vendor', 'gemini'], ['install', '--db', 'x'], ['install', 'now'], ['status', '--json'], ['who', '--vendor', 'codex']]) {
    const got = (await d.wire(words))
    assert.equal(got.code, 2, words.join(' '))
    assert.ok(got.err.length > 0)
  }
  assert.deepEqual(d.calls, [])
  assert.deepEqual(fs.readdirSync(d.codexDir), [])
})

// ---------- who may run it ----------

test('install and uninstall without a terminal are refused: nothing written, nothing started', async () => {
  const d = desk()
  fs.writeFileSync(d.config, 'model = "x"\n')
  for (const command of ['install', 'uninstall']) {
    for (const tty of [{ input: false, output: true }, { input: true, output: false }, { input: false, output: false }]) {
      const got = (await d.wire([command], { tty }))
      assert.equal(got.code, 2)
      assert.equal(got.out, '')
      assert.equal(got.err, `${command} is the developer's voice: run it in a terminal. Standard input and standard output both have to be one, and here they are not\n`)
    }
  }
  assert.deepEqual(d.calls, [])
  assert.deepEqual(fs.readdirSync(d.claudeDir), [])
  assert.equal(d.read(d.config), 'model = "x"\n')
  assert.deepEqual(d.copies(d.config), [])
})

test('from a linked worktree install is refused; print and status work and say so', async () => {
  for (const relative of [false, true]) {
    const d = desk()
    const tree = worktree(d.dir, d.main, relative)
    const got = (await d.wire(['install'], { checkout: tree }))
    assert.equal(got.code, 2)
    assert.match(got.err, /linked worktree.*run it from the main checkout/i)
    assert.deepEqual(d.calls, [])
    assert.deepEqual(fs.readdirSync(d.claudeDir), [])
    assert.deepEqual(fs.readdirSync(d.codexDir), [])

    const printed = (await d.wire(['print'], { checkout: tree }))
    assert.equal(printed.code, 0)
    assert.match(printed.out, /^This is a linked worktree/)
    assert.ok(printed.out.includes(`${d.script} mcp`), 'the main checkout is what is registered')
    assert.ok(!printed.out.includes(`${slash(tree)}/wire`))
    const status = (await d.wire(['status'], { checkout: tree }))
    assert.equal(status.code, 0, status.err)
    assert.match(status.out, /^This is a linked worktree/)
  }
})

// ---------- Claude Code ----------

test('install adds the server by the vendor command and the one entry, keeping everything else', async () => {
  const d = desk()
  const before = { model: 'x', permissions: { allow: ['Bash(ls)'], deny: ['Read(x)'] }, hooks: { Stop: [] } }
  const text = `${JSON.stringify(before, null, 2)}\n`
  fs.writeFileSync(d.settings, text)

  const got = (await d.wire(['install', '--vendor', 'claude']))
  assert.equal(got.code, 0, got.err)
  assert.deepEqual(d.calls, [
    [d.claude, 'mcp', 'get', 'centimanus'],
    [d.claude, 'mcp', 'add', '--scope', 'user', 'centimanus', '--', d.node, FLAG, d.script, 'mcp'],
  ])
  assert.equal(d.read(d.settings), `${JSON.stringify({ ...before, permissions: { allow: ['Bash(ls)', ENTRY], deny: ['Read(x)'] } }, null, 2)}\n`)
  const [copy] = d.copies(d.settings)
  assert.equal(d.read(copy as string), text)
  assert.match(got.out, /Sessions already open keep working without the wire; a new session has it\.\n$/)
  assert.deepEqual(fs.readdirSync(d.codexDir), [], 'one vendor only')
  assert.deepEqual(d.leftovers(), [])

  // Again: ours is there, so the server is left as it is, and so is the settings file.
  d.calls.length = 0
  const after = d.read(d.settings)
  const twice = await d.wire(['install', '--vendor', 'claude'])
  assert.equal(twice.code, 0, twice.err)
  assert.match(twice.out, /already registered at user scope/)
  assert.deepEqual(d.calls, [[d.claude, 'mcp', 'get', 'centimanus']])
  assert.equal(d.read(d.settings), after)
  assert.equal(d.copies(d.settings).length, 1)
})

test('a settings file keeps its line endings, indent and byte order mark; none at all is made', async () => {
  const d = desk()
  fs.writeFileSync(d.settings, '\uFEFF{\r\n\t"env": { "A": "é" }\r\n}')
  assert.equal((await d.wire(['install', '--vendor', 'claude'])).code, 0)
  assert.equal(d.read(d.settings), `\uFEFF{\r\n\t"env": {\r\n\t\t"A": "é"\r\n\t},\r\n\t"permissions": {\r\n\t\t"allow": [\r\n\t\t\t"${ENTRY}"\r\n\t\t]\r\n\t}\r\n}`)

  const fresh = desk()
  assert.equal((await fresh.wire(['install', '--vendor', 'claude'])).code, 0)
  assert.deepEqual(JSON.parse(fresh.read(fresh.settings)), { permissions: { allow: [ENTRY] } })
  assert.deepEqual(fresh.copies(fresh.settings), [])
})

test('a settings file it does not understand is refused untouched, and claude is not started', async () => {
  const d = desk()
  const bad: (string | Buffer)[] = [
    '{ // comment\n}',
    '{"a":1,}',
    '',
    '[]',
    'null',
    '{"permissions": []}',
    '{"permissions": {"allow": "Bash"}}',
    '{"big": 12345678901234567890}',
    Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]),
  ]
  for (const body of bad) {
    fs.writeFileSync(d.settings, body)
    for (const command of ['install', 'uninstall', 'status']) {
      const got = (await d.wire([command, '--vendor', 'claude']))
      assert.equal(got.code, 2, `${command} ${String(body)}`)
      assert.match(got.out + got.err, /Refused: .*settings\.json/)
    }
    assert.deepEqual(fs.readFileSync(d.settings), Buffer.from(body))
    assert.deepEqual(d.copies(d.settings), [])
  }
  assert.deepEqual(d.calls.filter((c) => c[2] !== 'get'), [])
})

test('uninstall removes the server and takes the entry out and nothing else', async () => {
  const d = desk()
  const before = { permissions: { allow: ['Bash(ls)', 'mcp__centimanus__who'] }, env: { A: '1' } }
  fs.writeFileSync(d.settings, `${JSON.stringify(before, null, 2)}\n`)
  assert.equal((await d.wire(['install', '--vendor', 'claude'])).code, 0)
  d.calls.length = 0
  const got = (await d.wire(['uninstall', '--vendor', 'claude']))
  assert.equal(got.code, 0, got.err)
  assert.deepEqual(d.calls, [
    [d.claude, 'mcp', 'get', 'centimanus'],
    [d.claude, 'mcp', 'remove', '--scope', 'user', 'centimanus'],
  ])
  assert.equal(d.held.server, null)
  assert.equal(d.read(d.settings), `${JSON.stringify(before, null, 2)}\n`)
  assert.equal(d.copies(d.settings).length, 2)

  d.calls.length = 0
  const again = (await d.wire(['uninstall', '--vendor', 'claude']))
  assert.equal(again.code, 0, again.err)
  assert.deepEqual(d.calls.map((c) => c[2]), ['get'])
  assert.equal(d.copies(d.settings).length, 2)
})

test('a server of that name in another scope is left alone', async () => {
  const d = desk()
  d.held.server = { scope: 'Local', command: 'x', args: ['y'] }
  const got = (await d.wire(['uninstall', '--vendor', 'claude']))
  assert.equal(got.code, 0, got.err)
  assert.equal(d.held.server?.scope, 'Local')
  assert.match(got.out, /another scope/)
})

test('claude failing to add is said, with what it said, and the settings file is not changed', async () => {
  const d = desk()
  fs.writeFileSync(d.settings, '{}\n')
  d.held.server = { scope: 'User', command: 'old', args: ['old'] }
  d.on.add = () => said(1, '', 'the stand-in says no\n')
  const got = (await d.wire(['install']))
  assert.equal(got.code, 2)
  assert.match(got.err, /the stand-in says no/)
  assert.match(got.err, /the old entry was removed/)
  assert.equal(d.read(d.settings), '{}\n')
  assert.ok(d.read(d.config).includes('[mcp_servers.centimanus]'), 'the other vendor is still done')
})

test('claude not answering is a failure and changes nothing', async () => {
  const d = desk()
  fs.writeFileSync(d.settings, '{}\n')
  const mute: Start = () => ({ code: null, out: '', err: 'it did not answer' })
  for (const command of ['install', 'uninstall']) {
    const got = (await d.wire([command, '--vendor', 'claude'], { start: mute }))
    assert.equal(got.code, 2)
    assert.match(got.err, /it did not answer/)
  }
  assert.equal(d.read(d.settings), '{}\n')
})

test('a settings file changed while claude ran is not written over', async () => {
  const d = desk()
  fs.writeFileSync(d.settings, '{}\n')
  d.on.add = () => void fs.writeFileSync(d.settings, '{"model":"newer"}\n')
  const got = (await d.wire(['install', '--vendor', 'claude']))
  assert.equal(got.code, 2)
  assert.match(got.err, /changed while/)
  assert.equal(d.read(d.settings), '{"model":"newer"}\n')
  assert.deepEqual(d.leftovers(), [])
})

test('a write that fails leaves the file as it was, with no temp file behind', { skip: !windows && 'a read only file is renamed over outside Windows' }, async () => {
  const d = desk()
  fs.writeFileSync(d.config, 'model = "x"\n')
  fs.chmodSync(d.config, 0o444)
  try {
    const got = (await d.wire(['install', '--vendor', 'codex']))
    assert.equal(got.code, 2)
    assert.match(got.err, /could not be written/)
    assert.equal(d.read(d.config), 'model = "x"\n')
    assert.deepEqual(d.leftovers(), [])
  } finally {
    for (const file of [d.config, ...d.copies(d.config)]) fs.chmodSync(file, 0o666)
  }
})

// ---------- Codex ----------

// Header look-alikes inside strings and lists are not tables.
const OTHERS = [
  '# my settings',
  'model = "gpt-x" # pinned',
  'note = """',
  '[mcp_servers.centimanus]',
  'this is text, not a table',
  '"""',
  "lit = '''",
  "[mcp_servers.centimanus.env]'''",
  'grid = [',
  '  [1, 2],',
  '  [3, 4]',
  ']',
  '',
  "[projects.'C:\\work\\shop']",
  'trust_level = "trusted"',
  '',
  '[mcp_servers.other]',
  'command = "other"',
  'args = ["[mcp_servers.centimanus]"]',
  '',
  '[mcp_servers.centimanus-two]',
  'command = "x"',
]

test('codex: the table goes at the end, everything else byte for byte, and uninstall gives the file back', async () => {
  const shapes: Record<string, string> = {
    crlf: `${OTHERS.join('\r\n')}\r\n`,
    lf: `${OTHERS.join('\n')}\n`,
    'no last newline': OTHERS.join('\r\n'),
    'byte order mark, blank end': `\uFEFF${OTHERS.join('\n')}\n\n\n`,
    'only a comment': '# é',
  }
  for (const [name, text] of Object.entries(shapes)) {
    const d = desk()
    const eol = text.includes('\r\n') ? '\r\n' : '\n'
    fs.writeFileSync(d.config, text)
    const got = (await d.wire(['install', '--vendor', 'codex']))
    assert.equal(got.code, 0, got.err)
    // A file with no last newline gets one, and the header says so, so that uninstall may take it.
    const marked = d.block(eol).replace('[mcp_servers.centimanus]', '[mcp_servers.centimanus] # wire added the newline before this line')
    const want = text.endsWith('\n') ? `${text}${d.block(eol)}${eol}` : `${text}${eol}${marked}`
    assert.deepEqual(fs.readFileSync(d.config), Buffer.from(want), name)
    assert.equal(d.read(d.copies(d.config)[0] as string), text)
    assert.deepEqual(d.calls, [], 'nothing is started for Codex')

    const twice = (await d.wire(['install', '--vendor', 'codex']))
    assert.equal(twice.code, 0, twice.err)
    assert.deepEqual(fs.readFileSync(d.config), Buffer.from(want), `${name}: again`)
    assert.equal(d.copies(d.config).length, 1)

    const out = (await d.wire(['uninstall', '--vendor', 'codex']))
    assert.equal(out.code, 0, out.err)
    assert.deepEqual(fs.readFileSync(d.config), Buffer.from(text), `${name}: uninstall`)
    assert.equal(d.copies(d.config).length, 2)
    assert.deepEqual(d.leftovers(), [])

    assert.equal((await d.wire(['uninstall', '--vendor', 'codex'])).code, 0)
    assert.equal(d.copies(d.config).length, 2)
  }
})

test('codex: an old table and its sub-tables are replaced, and a comment above the next table stays', async () => {
  const head = 'model = "x"\n\n'
  const old = [
    '[mcp_servers."centimanus"] # by hand',
    'command = "old"',
    'args = [',
    '  "a",',
    '  "[b]"',
    ']',
    '[mcp_servers.centimanus.tools.claim]',
    'approval_mode = "approve"',
    '',
    '',
  ].join('\n')
  const middle = '# the shop server\n[mcp_servers.shop]\ncommand = "shop"\n'
  const late = '[ mcp_servers . centimanus . env ]\nA = "1"\n\n# the last word\n'

  const d = desk()
  fs.writeFileSync(d.config, head + old + middle + late)
  assert.equal((await d.wire(['install', '--vendor', 'codex'])).code, 0)
  // The tail of the last table of ours holds a comment, so that tail is kept.
  assert.equal(d.read(d.config), `${head}\n${middle}\n# the last word\n${d.block()}\n`)

  const u = desk()
  fs.writeFileSync(u.config, head + old + middle + late)
  assert.equal((await u.wire(['uninstall', '--vendor', 'codex'])).code, 0)
  assert.equal(u.read(u.config), `${head}\n${middle}\n# the last word\n`)
})

test('codex: no file at all is created with just the table', async () => {
  const d = desk()
  const got = (await d.wire(['install', '--vendor', 'codex']))
  assert.equal(got.code, 0, got.err)
  assert.equal(d.read(d.config), `${d.block()}\n`)
  assert.deepEqual(d.copies(d.config), [])
  assert.equal((await d.wire(['uninstall', '--vendor', 'codex'])).code, 0)
  assert.equal(d.read(d.config), '')
})

test('codex: shapes it does not understand are refused untouched, with the reason', async () => {
  const bad: [string | Buffer, RegExp][] = [
    ['[mcp_servers.centimanus]\ncommand = "a"\n[mcp_servers.centimanus]\ncommand = "b"\n', /twice/],
    ['[mcp_servers.centimanus.env]\n[mcp_servers."centimanus".env]\n', /twice/],
    ['mcp_servers.centimanus = { command = "a" }\n', /inline table or a dotted key/],
    ['mcp_servers.centimanus.command = "a"\n', /inline table or a dotted key/],
    ['[mcp_servers]\ncentimanus = { command = "a" }\n', /inline table or a dotted key/],
    ['[mcp_servers]\n"centimanus".command = "a"\n', /inline table or a dotted key/],
    ['mcp_servers = { other = { command = "a" } }\n', /inline/],
    ['[[mcp_servers.centimanus]]\n', /array of tables/],
    ['[[mcp_servers]]\n', /array of tables/],
    ['a = """\nnever closed\n', /not closed/],
    ['a = [\n1,\n', /not closed/],
    ['a = "open\n', /line 1/],
    ['[half\n', /line 1/],
    ['just words\n', /line 1/],
    [Buffer.from([0x61, 0x3d, 0x22, 0xff, 0x22]), /UTF-8/],
  ]
  for (const [body, why] of bad) {
    const d = desk()
    fs.writeFileSync(d.config, body)
    for (const command of ['install', 'uninstall', 'status']) {
      const got = (await d.wire([command, '--vendor', 'codex']))
      assert.equal(got.code, 2, `${command} ${String(body)}`)
      assert.match(got.out + got.err, /Refused: .*config\.toml/)
      assert.match(got.out + got.err, why, String(body))
    }
    assert.deepEqual(fs.readFileSync(d.config), Buffer.from(body))
    assert.deepEqual(d.copies(d.config), [])
  }
})

// ---------- status ----------

test('status, Claude Code: not there, pointing here, pointing elsewhere, without the entry', async () => {
  const d = desk()
  const status = async (): Promise<string> => {
    const got = (await d.wire(['status', '--vendor', 'claude']))
    assert.equal(got.code, 0, got.err)
    assert.deepEqual(fs.readdirSync(d.claudeDir).filter((f) => f !== 'settings.json'), [])
    return got.out
  }
  let out = await status()
  assert.match(out, /server +not there/)
  assert.match(out, /entry +"mcp__centimanus" is not in permissions\.allow/)
  assert.deepEqual(d.calls.at(-1), [d.claude, 'mcp', 'get', 'centimanus'])

  d.held.server = { scope: 'User', command: d.node, args: [FLAG, d.script, 'mcp'] }
  fs.writeFileSync(d.settings, JSON.stringify({ permissions: { allow: [ENTRY] } }))
  out = await status()
  assert.match(out, /server +there, pointing at this checkout\n/)
  assert.match(out, /entry +"mcp__centimanus" is in permissions\.allow/)

  d.held.server = { scope: 'User', command: '/elsewhere/node', args: [FLAG, d.script, 'mcp'] }
  assert.match(await status(), /pointing at this checkout, with another node: \/elsewhere\/node/)

  d.held.server = { scope: 'User', command: d.node, args: [FLAG, '/other/wire/src/main.ts', 'mcp'] }
  assert.match(await status(), /server +there, pointing elsewhere: .*\/other\/wire\/src\/main\.ts mcp/)

  d.held.server = { scope: 'Local', command: d.node, args: [FLAG, d.script, 'mcp'] }
  assert.match(await status(), /another scope/)

  d.held.server = { scope: 'User', command: d.node, args: [FLAG, d.script, 'mcp'] }
  fs.writeFileSync(d.settings, '{}')
  out = await status()
  assert.match(out, /pointing at this checkout\n/)
  assert.match(out, /is not in permissions\.allow/)
})

test('status, Codex: not there, pointing here, pointing elsewhere, without the approval line', async () => {
  const d = desk()
  const status = async (text: string | null): Promise<string> => {
    if (text !== null) fs.writeFileSync(d.config, text)
    const got = (await d.wire(['status', '--vendor', 'codex']))
    assert.equal(got.code, 0, got.err)
    return got.out
  }
  assert.match(await status(null), /server +not there/)
  assert.match(await status('model = "x"\n'), /server +not there/)
  const here = await status(`${d.block()}\n`)
  assert.match(here, /server +there, pointing at this checkout\n/)
  assert.match(here, /approval +default_tools_approval_mode = "approve"\n/)
  assert.match(await status(d.block('\r\n', '/other/wire/src/main.ts')), /server +there, pointing elsewhere: .*\/other\/wire\/src\/main\.ts/)
  const bare = await status(d.block().replace('\ndefault_tools_approval_mode = "approve"', ''))
  assert.match(bare, /pointing at this checkout\n/)
  assert.match(bare, /approval +missing: Codex asks for each tool, or refuses it under approval_policy = "never"/)
  // Written by hand with literal strings and a list over lines.
  const hand = `[mcp_servers.centimanus]\ncommand = '${d.node}'\nargs = [\n  '${FLAG}', # a ] in a comment "x"\n  '${d.script}',\n  'mcp',\n]\ndefault_tools_approval_mode = 'approve'\n`
  assert.match(await status(hand), /pointing at this checkout\n/)
  assert.deepEqual(d.copies(d.config), [])
  assert.deepEqual(d.calls, [])
})

// ---------- one vendor missing ----------

test('claude not on PATH: it is said, and Codex is still done', async () => {
  const d = desk()
  fs.rmSync(d.claude)
  if (windows) fs.writeFileSync(path.join(d.bin, 'claude.cmd'), '')
  const got = (await d.wire(['install']))
  assert.equal(got.code, 0, got.err)
  assert.match(got.out, /Claude Code\n {2}skipped: .*PATH/)
  if (windows) assert.match(got.out, /claude\.cmd is a shim/)
  assert.equal(d.read(d.config), `${d.block()}\n`)
  assert.deepEqual(fs.readdirSync(d.claudeDir), [])
  assert.deepEqual(d.calls, [])
  assert.equal((await d.wire(['install', '--vendor', 'claude'])).code, 2, 'nothing at all was done')
  const status = (await d.wire(['status']))
  assert.equal(status.code, 0, status.err)
  assert.match(status.out, /not found on PATH/)
})

test('no config folder: it is said, and the other vendor is still done', async () => {
  const d = desk()
  fs.rmSync(d.codexDir, { recursive: true })
  const got = (await d.wire(['install']))
  assert.equal(got.code, 0, got.err)
  assert.match(got.out, /Codex\n {2}skipped: no config folder/)
  assert.ok(!fs.existsSync(d.codexDir))
  assert.equal(d.held.server?.scope, 'User')

  const e = desk()
  fs.rmSync(e.claudeDir, { recursive: true })
  const other = (await e.wire(['install']))
  assert.equal(other.code, 0, other.err)
  assert.match(other.out, /Claude Code\n {2}skipped: no config folder/)
  assert.deepEqual(e.calls, [])
  assert.ok(!fs.existsSync(e.claudeDir))
  assert.equal(e.read(e.config), `${e.block()}\n`)
})

test('claude is looked for on the absolute folders of PATH only', async () => {
  const d = desk()
  // From a working folder on another drive there is no relative path to it: its bare name still is one.
  const there = path.relative(process.cwd(), d.bin)
  const relative = path.isAbsolute(there) ? path.basename(d.bin) : there
  assert.ok(!path.isAbsolute(relative))
  const got = await d.wire(['install', '--vendor', 'claude'], { env: { PATH: ['.', relative].join(path.delimiter) } })
  assert.equal(got.code, 2)
  assert.deepEqual(d.calls, [])
})

// ---------- the guards on install and uninstall ----------

test('install and uninstall in a Claude Code shell are refused before anything is read or started', async () => {
  const d = desk()
  fs.writeFileSync(d.config, 'model = "x"\n')
  for (const marker of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT']) {
    for (const command of ['install', 'uninstall']) {
      const got = await d.wire([command], { env: { PATH: d.bin, [marker]: '1' } })
      assert.equal(got.code, 2)
      assert.equal(got.out, '')
      assert.match(got.err, new RegExp(`Refused: ${command} is the developer's own.*${marker}.*Nothing was changed`))
    }
  }
  assert.deepEqual(d.calls, [])
  assert.deepEqual(fs.readdirSync(d.claudeDir), [])
  assert.equal(d.read(d.config), 'model = "x"\n')
  // print and status change nothing, so they answer there.
  for (const command of ['print', 'status']) assert.equal((await d.wire([command], { env: { PATH: d.bin, CLAUDECODE: '1' } })).code, 0)
})

test('install and uninstall show what will change and take only their own word, typed', async () => {
  const d = desk()
  fs.writeFileSync(d.config, 'model = "x"\n')
  for (const command of ['install', 'uninstall']) {
    for (const typed of ['yes', '', command.toUpperCase(), command === 'install' ? 'uninstall' : 'install', null]) {
      const got = await d.wire([command], { typed })
      assert.equal(got.code, 2, `${command} ${String(typed)}`)
      assert.match(got.out, /\[mcp_servers\.centimanus\]/)
      assert.ok(got.out.includes(`  claude   ${d.claude}\n`), 'the claude that would be started is named')
      assert.ok(got.out.endsWith(`Type ${command} to go on, anything else stops: `), got.out)
      assert.equal(got.err, `Refused: "${command}" was not typed. Nothing was changed.\n`)
    }
  }
  assert.match((await d.wire(['uninstall'], { typed: 'no' })).out, /^uninstall takes out what this shows/)
  assert.deepEqual(d.calls, [])
  assert.deepEqual(fs.readdirSync(d.claudeDir), [])
  assert.equal(d.read(d.config), 'model = "x"\n')
  const one = await d.wire(['install', '--vendor', 'codex'], { typed: 'no' })
  assert.doesNotMatch(one.out, /Claude Code/)
})

test('one line is read and the input is let go, so the command ends at a terminal left open', async () => {
  const d = desk()
  const input = new PassThrough()
  input.write('install\n')
  assert.equal((await d.wire(['install', '--vendor', 'codex'], { input })).code, 0)
  assert.ok(input.destroyed)
})

// ---------- what is said after something goes wrong ----------

test('uninstall: the server removed and the entry not: both are said', async () => {
  const d = desk()
  d.held.server = d.ours()
  fs.writeFileSync(d.settings, JSON.stringify({ permissions: { allow: [ENTRY] } }))
  d.on.remove = () => void fs.writeFileSync(d.settings, JSON.stringify({ model: 'n', permissions: { allow: [ENTRY] } }))
  const got = await d.wire(['uninstall', '--vendor', 'claude'])
  assert.equal(got.code, 2)
  assert.equal(d.held.server, null)
  assert.match(got.err, /the server was removed, but not the entry "mcp__centimanus": .*changed while/)
})

test('only "No MCP server named" means absent: any other failure of get changes nothing', async () => {
  for (const command of ['install', 'uninstall']) {
    for (const answer of [said(1, '', DAMAGED), said(1, '', 'Error: some other failure\n'), said(2, '', ABSENT)]) {
      const d = desk()
      d.held.server = d.ours()
      const text = JSON.stringify({ permissions: { allow: command === 'uninstall' ? [ENTRY] : [] } })
      fs.writeFileSync(d.settings, text)
      d.on.get = () => answer
      const got = await d.wire([command, '--vendor', 'claude'])
      assert.equal(got.code, 2, `${command} ${answer.err}`)
      assert.match(got.err, /claude mcp get failed: .*Nothing was changed/)
      assert.deepEqual(d.calls.map((c) => c[2]), ['get'])
      assert.equal(d.read(d.settings), text)
    }
  }
})

test('a remove that fails for another reason is a refusal, whatever scope answered', async () => {
  for (const scope of ['User', 'Local'] as const) {
    const d = desk()
    d.held.server = { ...d.ours(), scope }
    fs.writeFileSync(d.settings, JSON.stringify({ permissions: { allow: [ENTRY] } }))
    d.on.remove = () => said(1, '', DAMAGED)
    const got = await d.wire(['uninstall', '--vendor', 'claude'])
    assert.equal(got.code, 2)
    assert.match(got.err, /claude mcp remove failed: .*corrupted/)
    assert.ok(d.read(d.settings).includes(ENTRY))
  }
})

test('an add that timed out after it registered is seen by asking again', async () => {
  const d = desk()
  d.on.add = () => {
    d.held.server = d.ours()
    return timedOut()
  }
  const got = await d.wire(['install', '--vendor', 'claude'])
  assert.equal(got.code, 0, got.err)
  assert.match(got.out, /claude mcp add did not answer.*the server is registered/)
  assert.doesNotMatch(got.out + got.err, /not registered/)
  assert.ok(d.read(d.settings).includes(ENTRY))
  assert.deepEqual(d.calls.map((c) => c[2]), ['get', 'add', 'get'])
})

test('a timed out add or remove says what is true, or that it is not known', async () => {
  const other: Server = { scope: 'User', command: 'C:/mine/server.exe', args: ['--mine'] }
  // The add that did nothing.
  const a = desk()
  a.on.add = timedOut
  let got = await a.wire(['install', '--vendor', 'claude'])
  assert.equal(got.code, 2)
  assert.match(got.err, /did not answer.*the server is not registered now/i)

  // A remove that took, in install: the loss is said, with what was removed.
  const b = desk()
  b.held.server = other
  b.on.remove = () => {
    b.held.server = null
    return timedOut()
  }
  got = await b.wire(['install', '--vendor', 'claude'])
  assert.equal(got.code, 2)
  assert.match(got.err, /claude mcp remove did not answer.*the server is not registered now/)
  assert.match(got.err, /C:\/mine\/server\.exe/)

  // In uninstall a remove that took is as good as done: the entry goes too.
  const c = desk()
  c.held.server = c.ours()
  fs.writeFileSync(c.settings, JSON.stringify({ permissions: { allow: [ENTRY] } }))
  c.on.remove = () => {
    c.held.server = null
    return timedOut()
  }
  got = await c.wire(['uninstall', '--vendor', 'claude'])
  assert.equal(got.code, 0, got.err)
  assert.match(got.out, /did not answer.*the server is gone/)
  assert.ok(!c.read(c.settings).includes(ENTRY))

  // And one that did not.
  const e = desk()
  e.held.server = e.ours()
  e.on.remove = timedOut
  got = await e.wire(['uninstall', '--vendor', 'claude'])
  assert.equal(got.code, 2)
  assert.match(got.err, /did not answer.*still registered at user scope/)

  // get fails too.
  for (const [command, verb] of [['install', 'add'], ['uninstall', 'remove']] as const) {
    const f = desk()
    if (command === 'uninstall') f.held.server = f.ours()
    f.on[verb] = () => {
      f.on.get = timedOut
      return timedOut()
    }
    got = await f.wire([command, '--vendor', 'claude'])
    assert.equal(got.code, 2)
    assert.match(got.err, /whether the server is registered is not known: run `claude mcp get centimanus`/)
  }
})

// ---------- replacing what is there ----------

test('a second install does nothing to the server, so a failing add cannot lose it', async () => {
  const d = desk()
  d.held.server = d.ours()
  d.on.add = () => said(1, '', 'no\n')
  const got = await d.wire(['install', '--vendor', 'claude'])
  assert.equal(got.code, 0, got.err)
  assert.deepEqual(d.held.server, d.ours())
  assert.ok(d.read(d.settings).includes(ENTRY), 'the entry is still put in')
})

test('another server of the name is shown before it is removed, and again if the add fails', async () => {
  const mine: Server = { scope: 'User', command: 'C:/mine/server.exe', args: ['--mine', 'two'] }
  const shown = /Scope: User config[^\n]*\n *Command: C:\/mine\/server\.exe\n *Args: --mine two\n/
  const d = desk()
  d.held.server = mine
  let before = ''
  d.on.remove = () => void (before = d.last.ran.out)
  const got = await d.wire(['install', '--vendor', 'claude'])
  assert.equal(got.code, 0, got.err)
  assert.match(before.slice(before.indexOf('Type install')), shown)

  const f = desk()
  f.held.server = mine
  f.on.add = () => said(1, '', 'no\n')
  const lost = await f.wire(['install', '--vendor', 'claude'])
  assert.equal(lost.code, 2)
  assert.match(lost.err, shown)
})

test('another scope answering: the user scope is not seen, and nothing unseen is removed', async () => {
  const local: Server = { scope: 'Local', command: 'x', args: ['y'] }
  const d = desk()
  d.held.server = local
  const status = await d.wire(['status', '--vendor', 'claude'])
  assert.match(status.out, /another scope answers in this folder \(Local config.*user-scope centimanus cannot be seen from here/)

  // None at user scope: it is added.
  const added = await d.wire(['install', '--vendor', 'claude'])
  assert.equal(added.code, 0, added.err)
  assert.deepEqual(d.calls.map((c) => c[2]), ['get', 'get', 'add'])

  // One there already, which get cannot show: left, and said.
  const f = desk()
  f.held.server = local
  f.on.add = () => said(1, '', EXISTS)
  const got = await f.wire(['install', '--vendor', 'claude'])
  assert.equal(got.code, 2)
  assert.match(got.err, /a user-scope centimanus is there.*cannot be seen.*Nothing was changed/)
  assert.ok(!f.calls.some((c) => c[2] === 'remove'))
  assert.ok(!fs.existsSync(f.settings))
})

// ---------- what status tells ----------

test('status passes on what claude says of the server, and says when what is registered is not there', async () => {
  const d = desk()
  d.held.server = d.ours()
  d.held.down = true
  let got = await d.wire(['status', '--vendor', 'claude'])
  assert.equal(got.code, 0, got.err)
  assert.match(got.out, /status +✘ Failed to connect\n/)
  assert.match(got.out, /issue +CONNECTION_CLOSED: Connection closed\n/)
  assert.ok(got.out.includes(`the script registered does not exist: ${d.script}`), got.out)

  const node = slash(process.execPath)
  mk(d.main, 'wire', 'src')
  fs.writeFileSync(d.script, '')
  d.held.down = false
  d.held.server = { scope: 'User', command: node, args: [FLAG, d.script, 'mcp'] }
  got = await d.wire(['status', '--vendor', 'claude'])
  assert.match(got.out, /status +✔ Connected\n/)
  assert.doesNotMatch(got.out, /does not exist|issue/)

  const gone = slash(path.join(d.dir, 'no node', 'node.exe'))
  d.held.server = { scope: 'User', command: gone, args: [FLAG, '/no/where/wire/src/main.ts', 'mcp'] }
  got = await d.wire(['status', '--vendor', 'claude'])
  assert.ok(got.out.includes(`the node registered does not exist: ${gone}`), got.out)
  assert.ok(got.out.includes('the script registered does not exist: /no/where/wire/src/main.ts'), got.out)

  // A node named without its folder is found on PATH: nothing to say of it.
  d.held.server = { scope: 'User', command: 'node', args: [FLAG, d.script, 'mcp'] }
  assert.doesNotMatch((await d.wire(['status', '--vendor', 'claude'])).out, /does not exist/)

  fs.writeFileSync(d.config, `[mcp_servers.centimanus]\ncommand = "${gone}"\nargs = ["${FLAG}", "/no/where/wire/src/main.ts", "mcp"]\n`)
  got = await d.wire(['status', '--vendor', 'codex'])
  assert.ok(got.out.includes(`the node registered does not exist: ${gone}`), got.out)
  assert.ok(got.out.includes('the script registered does not exist: /no/where/wire/src/main.ts'), got.out)
})

test('status says it could not tell, and exits 2, when claude failed for another reason', async () => {
  for (const answer of [said(1, '', DAMAGED), timedOut()]) {
    const d = desk()
    d.on.get = () => answer
    const got = await d.wire(['status'])
    assert.equal(got.code, 2)
    assert.match(got.out, /server +could not tell \(claude: /)
    assert.doesNotMatch(got.out.split('Codex')[0] as string, /not there/)
    assert.match(got.out, /entry +"mcp__centimanus" is not in/)
    assert.match(got.out, /Codex\n/)
  }
})

test('status says what overrides the approval', async () => {
  const d = desk()
  d.held.server = d.ours()
  fs.writeFileSync(d.settings, JSON.stringify({ permissions: { allow: [ENTRY], deny: [ENTRY] } }))
  assert.match((await d.wire(['status', '--vendor', 'claude'])).out, /"mcp__centimanus" is also in permissions\.deny/)
  fs.writeFileSync(d.settings, JSON.stringify({ permissions: { allow: [ENTRY], deny: ['Read(x)'] } }))
  assert.doesNotMatch((await d.wire(['status', '--vendor', 'claude'])).out, /deny/)
  fs.writeFileSync(d.config, `${d.block()}\nenabled = false # off for now\n`)
  assert.match((await d.wire(['status', '--vendor', 'codex'])).out, /enabled = false: Codex does not start the server/)
  fs.writeFileSync(d.config, `${d.block()}\nenabled = true\n`)
  assert.doesNotMatch((await d.wire(['status', '--vendor', 'codex'])).out, /enabled = false/)
})

// ---------- which files, and which claude ----------

test('CLAUDE_CONFIG_DIR names the folder of the settings file', async () => {
  const d = desk()
  const other = mk(d.dir, 'other-claude')
  const settings = path.join(other, 'settings.json')
  const env = { PATH: d.bin, CLAUDE_CONFIG_DIR: other }
  assert.ok((await d.wire(['print'], { env })).out.includes(`file     ${settings}\n`))
  assert.ok((await d.wire(['status', '--vendor', 'claude'], { env })).out.includes(`settings  ${settings}\n`))
  assert.equal((await d.wire(['install', '--vendor', 'claude'], { env })).code, 0)
  assert.ok(d.read(settings).includes(ENTRY))
  assert.deepEqual(fs.readdirSync(d.claudeDir), [])
})

test('with --claude-settings no command starts claude, and each says the server was not touched', async () => {
  const d = desk()
  const named = path.join(d.dir, 'named.json')
  const never: Start = () => assert.fail('nothing is started')
  const line = /the server itself was not asked about or changed \(--claude-settings names the file\)/
  for (const command of ['install', 'status', 'uninstall']) {
    const got = await d.wire([command, '--vendor', 'claude', '--claude-settings', named], { start: never })
    assert.equal(got.code, 0, got.err)
    assert.match(got.out.slice(got.out.lastIndexOf('Claude Code\n')), line, command)
    assert.doesNotMatch(got.out, /a new session has it/)
    if (command === 'install') assert.ok(d.read(named).includes(ENTRY))
    if (command === 'status') assert.match(got.out, /is in permissions\.allow/)
  }
  assert.ok(!d.read(named).includes(ENTRY))
  assert.deepEqual(fs.readdirSync(d.claudeDir), [])
  // print says so too, and needs no claude.
  fs.rmSync(d.claude)
  const printed = await d.wire(['print', '--vendor', 'claude', '--claude-settings', named])
  assert.match(printed.out, line)
  assert.doesNotMatch(printed.out, /claude mcp add/)
  const bare = await d.wire(['install', '--vendor', 'claude', '--claude-settings', named])
  assert.equal(bare.code, 0, bare.err)
})

test('a claude under node_modules/.bin is passed over, and the one started is named in full', async () => {
  const d = desk()
  const planted = mk(d.dir, 'main', 'node_modules', '.bin')
  const file = path.join(planted, path.basename(d.claude))
  fs.writeFileSync(file, '')
  if (!windows) fs.chmodSync(file, 0o755)
  for (const dir of [planted, `${slash(planted)}/`]) {
    d.held.server = null
    const env = { PATH: [dir, d.bin].join(path.delimiter) }
    for (const command of ['print', 'install', 'uninstall']) {
      const got = await d.wire([command, '--vendor', 'claude'], { env })
      assert.equal(got.code, 0, got.err)
      assert.ok(got.out.includes(`  claude   ${d.claude}\n`), got.out)
    }
  }
  assert.ok(d.calls.length > 0)
})

// ---------- the settings file ----------

test('a key that is there twice is refused, and named', async () => {
  for (const [text, key] of [
    ['{"permissions":{"deny":["Read(secret)"]},"permissions":{"allow":["a"]}}', 'permissions'],
    ['{"env":{"A":"1","A":"2"}}', 'env.A'],
    ['{"hooks":{"Stop":[{"a":1},{"b":1,"\\u0062":2}]}}', 'hooks.Stop[1].b'],
  ] as const) {
    const d = desk()
    fs.writeFileSync(d.settings, text)
    for (const command of ['install', 'uninstall', 'status']) {
      const got = await d.wire([command, '--vendor', 'claude'])
      assert.equal(got.code, 2, text)
      assert.ok(got.err.includes(`has the key "${key}" twice`), got.err)
    }
    assert.equal(d.read(d.settings), text)
    assert.deepEqual(d.copies(d.settings), [])
  }
})

test('a number or a key order that a rewrite would change is refused, and named', async () => {
  for (const [text, key] of [
    ['{"x":1.0}', 'x'],
    ['{"x":1e3}', 'x'],
    ['{"x":-0}', 'x'],
    ['{"a":{"x":0.12345678901234567890123}}', 'a.x'],
    ['{"a":[1,1e400]}', 'a[1]'],
    ['{"b":1,"10":1,"2":1}', '2'],
    ['{"env":{"A":"x","7":"y"}}', 'env.7'],
  ] as const) {
    const d = desk()
    fs.writeFileSync(d.settings, text)
    const got = await d.wire(['install', '--vendor', 'claude'])
    assert.equal(got.code, 2, text)
    assert.match(got.err, /would be written back as|would not keep its place/)
    assert.ok(got.err.includes(`"${key}"`), `${text}: ${got.err}`)
    assert.equal(d.read(d.settings), text)
    assert.deepEqual(d.calls, [])
  }
  const d = desk()
  fs.writeFileSync(d.settings, '{"2":true,"10":null,"b":[0,-1,1.5,1e+21,"1.0",{"__proto__":1}],"c":"\\u00e9"}')
  const got = await d.wire(['install', '--vendor', 'claude'])
  assert.equal(got.code, 0, got.err)
})

test('uninstall gives {} back, and writes nothing when the entry is not there', async () => {
  const d = desk()
  fs.writeFileSync(d.settings, '{}\n')
  assert.equal((await d.wire(['uninstall', '--vendor', 'claude'])).code, 0)
  assert.equal(d.read(d.settings), '{}\n')
  assert.deepEqual(d.copies(d.settings), [])
  assert.equal((await d.wire(['install', '--vendor', 'claude'])).code, 0)
  assert.equal((await d.wire(['uninstall', '--vendor', 'claude'])).code, 0)
  assert.equal(d.read(d.settings), '{}\n')

  // Only what is left empty goes, and an entry written by hand before any install is taken out.
  fs.writeFileSync(d.settings, `{"permissions":{"allow":["${ENTRY}"],"deny":["a"]}}`)
  assert.equal((await d.wire(['uninstall', '--vendor', 'claude'])).code, 0)
  assert.deepEqual(JSON.parse(d.read(d.settings)), { permissions: { deny: ['a'] } })
})

// ---------- writing ----------

test('uninstall never takes the newline of a line that is not ours', async () => {
  for (const eol of ['\n', '\r\n']) {
    const d = desk()
    fs.writeFileSync(d.config, `model = "a"${eol}`)
    await d.wire(['install', '--vendor', 'codex'])
    // An editor takes the last newline off.
    fs.writeFileSync(d.config, d.read(d.config).trimEnd())
    assert.equal((await d.wire(['uninstall', '--vendor', 'codex'])).code, 0)
    assert.equal(d.read(d.config), `model = "a"${eol}`)

    // The newline install added is its own, also after an editor added a last one.
    const u = desk()
    fs.writeFileSync(u.config, `a = 1${eol}model = "a"`)
    await u.wire(['install', '--vendor', 'codex'])
    fs.appendFileSync(u.config, eol)
    assert.equal((await u.wire(['uninstall', '--vendor', 'codex'])).code, 0)
    assert.equal(u.read(u.config), `a = 1${eol}model = "a"`)

    // With a table after ours, the line before ours keeps its newline.
    const f = desk()
    fs.writeFileSync(f.config, `a = 1${eol}model = "a"`)
    await f.wire(['install', '--vendor', 'codex'])
    fs.appendFileSync(f.config, `${eol}[other]${eol}`)
    assert.equal((await f.wire(['uninstall', '--vendor', 'codex'])).code, 0)
    assert.equal(f.read(f.config), `a = 1${eol}model = "a"${eol}[other]${eol}`)
  }
})

test('a write by another program during the rename retry is not lost', async () => {
  const d = desk()
  fs.writeFileSync(d.config, 'model = "a"\n')
  const newer = 'model = "a"\nnewer = "from codex"\n'
  const real = fs.renameSync
  let tries = 0
  fs.renameSync = ((from: string, to: string) => {
    if (tries++ === 0) {
      fs.writeFileSync(d.config, newer)
      throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
    }
    return real(from, to)
  }) as typeof fs.renameSync
  try {
    const got = await d.wire(['install', '--vendor', 'codex'])
    assert.equal(got.code, 2)
    assert.match(got.err, /changed while/)
    assert.doesNotMatch(got.err, /is as it was/)
  } finally {
    fs.renameSync = real
  }
  assert.equal(d.read(d.config), newer)
  assert.deepEqual(d.copies(d.config), [])
  assert.deepEqual(d.leftovers(), [])
})

test('a file that cannot be read for a moment between tries is waited for, not taken as changed', async () => {
  const d = desk()
  fs.writeFileSync(d.config, 'model = "a"\n')
  const { readFileSync, renameSync } = fs
  const busy = (): never => {
    throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
  }
  let held = 0
  fs.renameSync = ((from: string, to: string) => {
    fs.renameSync = renameSync
    held = 1
    busy()
  }) as typeof fs.renameSync
  fs.readFileSync = ((file: string, ...rest: []) => (file === d.config && held-- > 0 ? busy() : readFileSync(file, ...rest))) as typeof fs.readFileSync
  try {
    const got = await d.wire(['install', '--vendor', 'codex'])
    assert.equal(got.code, 0, got.err)
  } finally {
    Object.assign(fs, { readFileSync, renameSync })
  }
  assert.equal(d.read(d.config), `model = "a"\n${d.block()}\n`)
})

test('a write that did not happen leaves no safety copy', async () => {
  const d = desk()
  fs.writeFileSync(d.config, 'model = "a"\n')
  const real = fs.renameSync
  fs.renameSync = () => {
    throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' })
  }
  try {
    for (let n = 0; n < 2; n++) assert.equal((await d.wire(['install', '--vendor', 'codex'])).code, 2)
    // A read only file, whose copy is read only too.
    fs.chmodSync(d.config, 0o444)
    assert.equal((await d.wire(['install', '--vendor', 'codex'])).code, 2)
  } finally {
    fs.renameSync = real
    fs.chmodSync(d.config, 0o666)
  }
  assert.deepEqual(fs.readdirSync(d.codexDir), ['config.toml'])
})

test('the temp file is flushed to disk before it is renamed over', async () => {
  const d = desk()
  fs.writeFileSync(d.config, 'model = "a"\n')
  const { fsyncSync, renameSync } = fs
  const did: string[] = []
  fs.fsyncSync = (fd) => {
    did.push('flush')
    fsyncSync(fd)
  }
  fs.renameSync = ((from: string, to: string) => {
    did.push('rename')
    renameSync(from, to)
  }) as typeof fs.renameSync
  try {
    assert.equal((await d.wire(['install', '--vendor', 'codex'])).code, 0)
  } finally {
    Object.assign(fs, { fsyncSync, renameSync })
  }
  assert.deepEqual(did, ['flush', 'rename'])
})

// ---------- the real runner, on node itself ----------

test('a program is started without a shell, and one that cannot be is no exit code', async () => {
  const got = startProgram(process.execPath, ['-e', 'process.stdout.write(process.argv[1]); process.exit(3)', 'a b&c'])
  assert.deepEqual([got.code, got.out], [3, 'a b&c'])
  const none = startProgram(path.join(tmp(), 'no-such-program'), [])
  assert.equal(none.code, null)
  assert.ok(none.err.length > 0)
})
