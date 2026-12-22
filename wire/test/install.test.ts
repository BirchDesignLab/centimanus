// The installer, on temp folders only: a made-up home, a made-up checkout, and a stand-in for the
// `claude` program, taken as an argument. Nothing here reads or writes the machine's own settings
// or starts a vendor's program.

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

type Server = { scope: 'User' | 'Local'; command: string; args: string[] }
type Ran = { code: number; out: string; err: string }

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

  // What the stand-in holds, and every start it was asked for.
  const held: { server: Server | null } = { server: null }
  const calls: string[][] = []
  const fail: { add?: boolean; during?: () => void } = {}
  const start: Start = (file, args) => {
    calls.push([file, ...args])
    assert.equal(file, claude, 'only the stand-in is started')
    const said = (code: number, out: string, err = ''): { code: number; out: string; err: string } => ({ code, out, err })
    const s = held.server
    if (args[1] === 'get') {
      if (!s) return said(1, '', 'No MCP server found with name: centimanus\n')
      return said(0, `centimanus:\n  Scope: ${s.scope} config\n  Status: Connected\n  Type: stdio\n  Command: ${s.command}\n  Args: ${s.args.join(' ')}\n  Environment:\n`)
    }
    if (args[1] === 'remove') {
      if (!s || s.scope !== 'User') return said(1, '', 'No user-scoped MCP server found with name: centimanus\n')
      held.server = null
      return said(0, 'Removed\n')
    }
    if (args[1] === 'add') {
      fail.during?.()
      if (fail.add) return said(1, '', 'the stand-in says no\n')
      if (held.server?.scope === 'User') return said(1, '', 'MCP server centimanus already exists in user config\n')
      const at = args.indexOf('--')
      held.server = { scope: 'User', command: args[at + 1] as string, args: args.slice(at + 2) }
      return said(0, 'Added\n')
    }
    return said(1, '', 'unknown')
  }

  type Extra = { checkout?: string; tty?: Io['tty']; env?: Io['env']; start?: Start }
  const wire = (words: string[], extra: Extra = {}): Ran => {
    const ran = { code: 0, out: '', err: '' }
    const io: Io = {
      cwd: dir,
      home,
      now: () => 0,
      env: extra.env ?? { PATH: bin },
      pid: 100,
      input: new PassThrough(),
      tty: extra.tty ?? { input: true, output: true },
      out: (t) => (ran.out += t),
      err: (t) => (ran.err += t),
      start: extra.start ?? start,
      checkout: extra.checkout ?? main,
      node: NODE,
    }
    ran.code = run(words, io)
    return ran
  }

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

  return { dir, home, claudeDir, codexDir, settings, config, bin, claude, main, script, node, held, calls, fail, wire, read, copies, leftovers, block }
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

test('print shows the exact command and lines, writes nothing and starts nothing', () => {
  const d = desk()
  const never: Start = () => assert.fail('print starts nothing')
  const got = d.wire(['print'], { start: never })
  assert.equal(got.code, 0, got.err)
  assert.equal(
    got.out,
    [
      'Claude Code',
      `  command  claude mcp add --scope user centimanus -- "${d.node}" ${FLAG} ${d.script} mcp`,
      '           (a centimanus already at user scope is removed first)',
      `  file     ${d.settings}`,
      `  entry    "${ENTRY}" in permissions.allow`,
      "  means    every Claude Code session on this machine can call the wire's six tools without asking",
      'Codex',
      `  file     ${d.config}`,
      '  lines, at the end of the file:',
      ...d.block().split('\n').map((l) => `    ${l}`),
      "  means    every Codex session on this machine can call the wire's six tools without asking",
      '',
    ].join('\n'),
  )
  assert.deepEqual(fs.readdirSync(d.claudeDir), [])
  assert.deepEqual(fs.readdirSync(d.codexDir), [])
  assert.deepEqual(d.calls, [])

  const one = d.wire(['print', '--vendor', 'codex'], { start: never })
  assert.doesNotMatch(one.out, /Claude Code/)
  assert.match(one.out, /\[mcp_servers\.centimanus\]/)
  assert.doesNotMatch(d.wire(['print', '--vendor=claude'], { start: never }).out, /Codex/)
})

test('the files are the arguments, else CODEX_HOME, else the home folder', () => {
  const d = desk()
  const other = path.join(d.dir, 'other')
  const fromEnv = d.wire(['print'], { env: { CODEX_HOME: other } }).out
  assert.ok(fromEnv.includes(`file     ${path.join(other, 'config.toml')}\n`), fromEnv)
  const named = d.wire(['print', '--claude-settings', 'a.json', '--codex-config', 'b.toml'], { env: { CODEX_HOME: other } }).out
  assert.ok(named.includes(`file     ${path.join(d.dir, 'a.json')}\n`), named)
  assert.ok(named.includes(`file     ${path.join(d.dir, 'b.toml')}\n`), named)
})

test('wrong usage is exit 2 and does nothing', () => {
  const d = desk()
  for (const words of [['install', '--vendor', 'gemini'], ['install', '--db', 'x'], ['install', 'now'], ['status', '--json'], ['who', '--vendor', 'codex']]) {
    const got = d.wire(words)
    assert.equal(got.code, 2, words.join(' '))
    assert.ok(got.err.length > 0)
  }
  assert.deepEqual(d.calls, [])
  assert.deepEqual(fs.readdirSync(d.codexDir), [])
})

// ---------- who may run it ----------

test('install and uninstall without a terminal are refused: nothing written, nothing started', () => {
  const d = desk()
  fs.writeFileSync(d.config, 'model = "x"\n')
  for (const command of ['install', 'uninstall']) {
    for (const tty of [{ input: false, output: true }, { input: true, output: false }, { input: false, output: false }]) {
      const got = d.wire([command], { tty })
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

test('from a linked worktree install is refused; print and status work and say so', () => {
  for (const relative of [false, true]) {
    const d = desk()
    const tree = worktree(d.dir, d.main, relative)
    const got = d.wire(['install'], { checkout: tree })
    assert.equal(got.code, 2)
    assert.match(got.err, /linked worktree.*run it from the main checkout/i)
    assert.deepEqual(d.calls, [])
    assert.deepEqual(fs.readdirSync(d.claudeDir), [])
    assert.deepEqual(fs.readdirSync(d.codexDir), [])

    const printed = d.wire(['print'], { checkout: tree })
    assert.equal(printed.code, 0)
    assert.match(printed.out, /^This is a linked worktree/)
    assert.ok(printed.out.includes(`${d.script} mcp`), 'the main checkout is what is registered')
    assert.ok(!printed.out.includes(`${slash(tree)}/wire`))
    const status = d.wire(['status'], { checkout: tree })
    assert.equal(status.code, 0, status.err)
    assert.match(status.out, /^This is a linked worktree/)
  }
})

// ---------- Claude Code ----------

test('install adds the server by the vendor command and the one entry, keeping everything else', () => {
  const d = desk()
  const before = { model: 'x', permissions: { allow: ['Bash(ls)'], deny: ['Read(x)'] }, hooks: { Stop: [] } }
  const text = `${JSON.stringify(before, null, 2)}\n`
  fs.writeFileSync(d.settings, text)

  const got = d.wire(['install', '--vendor', 'claude'])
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

  // Again: the one there is removed first, and the settings file is left alone.
  d.calls.length = 0
  const after = d.read(d.settings)
  assert.equal(d.wire(['install', '--vendor', 'claude']).code, 0)
  assert.deepEqual(d.calls, [
    [d.claude, 'mcp', 'get', 'centimanus'],
    [d.claude, 'mcp', 'remove', '--scope', 'user', 'centimanus'],
    [d.claude, 'mcp', 'add', '--scope', 'user', 'centimanus', '--', d.node, FLAG, d.script, 'mcp'],
  ])
  assert.equal(d.read(d.settings), after)
  assert.equal(d.copies(d.settings).length, 1)
})

test('a settings file keeps its line endings, indent and byte order mark; none at all is made', () => {
  const d = desk()
  fs.writeFileSync(d.settings, '\uFEFF{\r\n\t"env": { "A": "é" }\r\n}')
  assert.equal(d.wire(['install', '--vendor', 'claude']).code, 0)
  assert.equal(d.read(d.settings), `\uFEFF{\r\n\t"env": {\r\n\t\t"A": "é"\r\n\t},\r\n\t"permissions": {\r\n\t\t"allow": [\r\n\t\t\t"${ENTRY}"\r\n\t\t]\r\n\t}\r\n}`)

  const fresh = desk()
  assert.equal(fresh.wire(['install', '--vendor', 'claude']).code, 0)
  assert.deepEqual(JSON.parse(fresh.read(fresh.settings)), { permissions: { allow: [ENTRY] } })
  assert.deepEqual(fresh.copies(fresh.settings), [])
})

test('a settings file it does not understand is refused untouched, and claude is not started', () => {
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
      const got = d.wire([command, '--vendor', 'claude'])
      assert.equal(got.code, 2, `${command} ${String(body)}`)
      assert.match(got.out + got.err, /Refused: .*settings\.json/)
    }
    assert.deepEqual(fs.readFileSync(d.settings), Buffer.from(body))
    assert.deepEqual(d.copies(d.settings), [])
  }
  assert.deepEqual(d.calls.filter((c) => c[2] !== 'get'), [])
})

test('uninstall removes the server and takes the entry out and nothing else', () => {
  const d = desk()
  const before = { permissions: { allow: ['Bash(ls)', 'mcp__centimanus__who'] }, env: { A: '1' } }
  fs.writeFileSync(d.settings, `${JSON.stringify(before, null, 2)}\n`)
  assert.equal(d.wire(['install', '--vendor', 'claude']).code, 0)
  d.calls.length = 0
  const got = d.wire(['uninstall', '--vendor', 'claude'])
  assert.equal(got.code, 0, got.err)
  assert.deepEqual(d.calls, [
    [d.claude, 'mcp', 'get', 'centimanus'],
    [d.claude, 'mcp', 'remove', '--scope', 'user', 'centimanus'],
  ])
  assert.equal(d.held.server, null)
  assert.equal(d.read(d.settings), `${JSON.stringify(before, null, 2)}\n`)
  assert.equal(d.copies(d.settings).length, 2)

  d.calls.length = 0
  const again = d.wire(['uninstall', '--vendor', 'claude'])
  assert.equal(again.code, 0, again.err)
  assert.deepEqual(d.calls.map((c) => c[2]), ['get'])
  assert.equal(d.copies(d.settings).length, 2)
})

test('a server of that name in another scope is left alone', () => {
  const d = desk()
  d.held.server = { scope: 'Local', command: 'x', args: ['y'] }
  const got = d.wire(['uninstall', '--vendor', 'claude'])
  assert.equal(got.code, 0, got.err)
  assert.equal(d.held.server?.scope, 'Local')
  assert.match(got.out, /another scope/)
})

test('claude failing to add is said, with what it said, and the settings file is not changed', () => {
  const d = desk()
  fs.writeFileSync(d.settings, '{}\n')
  d.held.server = { scope: 'User', command: 'old', args: ['old'] }
  d.fail.add = true
  const got = d.wire(['install'])
  assert.equal(got.code, 2)
  assert.match(got.err, /the stand-in says no/)
  assert.match(got.err, /the old entry was removed/)
  assert.equal(d.read(d.settings), '{}\n')
  assert.ok(d.read(d.config).includes('[mcp_servers.centimanus]'), 'the other vendor is still done')
})

test('claude not answering is a failure and changes nothing', () => {
  const d = desk()
  fs.writeFileSync(d.settings, '{}\n')
  const mute: Start = () => ({ code: null, out: '', err: 'it did not answer' })
  for (const command of ['install', 'uninstall']) {
    const got = d.wire([command, '--vendor', 'claude'], { start: mute })
    assert.equal(got.code, 2)
    assert.match(got.err, /it did not answer/)
  }
  assert.equal(d.read(d.settings), '{}\n')
})

test('a settings file changed while claude ran is not written over', () => {
  const d = desk()
  fs.writeFileSync(d.settings, '{}\n')
  d.fail.during = () => fs.writeFileSync(d.settings, '{"model":"newer"}\n')
  const got = d.wire(['install', '--vendor', 'claude'])
  assert.equal(got.code, 2)
  assert.match(got.err, /changed while/)
  assert.equal(d.read(d.settings), '{"model":"newer"}\n')
  assert.deepEqual(d.leftovers(), [])
})

test('a write that fails leaves the file as it was, with no temp file behind', { skip: !windows && 'a read only file is renamed over outside Windows' }, () => {
  const d = desk()
  fs.writeFileSync(d.config, 'model = "x"\n')
  fs.chmodSync(d.config, 0o444)
  try {
    const got = d.wire(['install', '--vendor', 'codex'])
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

test('codex: the table goes at the end, everything else byte for byte, and uninstall gives the file back', () => {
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
    const got = d.wire(['install', '--vendor', 'codex'])
    assert.equal(got.code, 0, got.err)
    const want = text.endsWith('\n') ? `${text}${d.block(eol)}${eol}` : `${text}${eol}${d.block(eol)}`
    assert.deepEqual(fs.readFileSync(d.config), Buffer.from(want), name)
    assert.equal(d.read(d.copies(d.config)[0] as string), text)
    assert.deepEqual(d.calls, [], 'nothing is started for Codex')

    const twice = d.wire(['install', '--vendor', 'codex'])
    assert.equal(twice.code, 0, twice.err)
    assert.deepEqual(fs.readFileSync(d.config), Buffer.from(want), `${name}: again`)
    assert.equal(d.copies(d.config).length, 1)

    const out = d.wire(['uninstall', '--vendor', 'codex'])
    assert.equal(out.code, 0, out.err)
    assert.deepEqual(fs.readFileSync(d.config), Buffer.from(text), `${name}: uninstall`)
    assert.equal(d.copies(d.config).length, 2)
    assert.deepEqual(d.leftovers(), [])

    assert.equal(d.wire(['uninstall', '--vendor', 'codex']).code, 0)
    assert.equal(d.copies(d.config).length, 2)
  }
})

test('codex: an old table and its sub-tables are replaced, and a comment above the next table stays', () => {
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
  assert.equal(d.wire(['install', '--vendor', 'codex']).code, 0)
  // The tail of the last table of ours holds a comment, so that tail is kept.
  assert.equal(d.read(d.config), `${head}\n${middle}\n# the last word\n${d.block()}\n`)

  const u = desk()
  fs.writeFileSync(u.config, head + old + middle + late)
  assert.equal(u.wire(['uninstall', '--vendor', 'codex']).code, 0)
  assert.equal(u.read(u.config), `${head}\n${middle}\n# the last word\n`)
})

test('codex: no file at all is created with just the table', () => {
  const d = desk()
  const got = d.wire(['install', '--vendor', 'codex'])
  assert.equal(got.code, 0, got.err)
  assert.equal(d.read(d.config), `${d.block()}\n`)
  assert.deepEqual(d.copies(d.config), [])
  assert.equal(d.wire(['uninstall', '--vendor', 'codex']).code, 0)
  assert.equal(d.read(d.config), '')
})

test('codex: shapes it does not understand are refused untouched, with the reason', () => {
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
      const got = d.wire([command, '--vendor', 'codex'])
      assert.equal(got.code, 2, `${command} ${String(body)}`)
      assert.match(got.out + got.err, /Refused: .*config\.toml/)
      assert.match(got.out + got.err, why, String(body))
    }
    assert.deepEqual(fs.readFileSync(d.config), Buffer.from(body))
    assert.deepEqual(d.copies(d.config), [])
  }
})

// ---------- status ----------

test('status, Claude Code: not there, pointing here, pointing elsewhere, without the entry', () => {
  const d = desk()
  const status = (): string => {
    const got = d.wire(['status', '--vendor', 'claude'])
    assert.equal(got.code, 0, got.err)
    assert.deepEqual(fs.readdirSync(d.claudeDir).filter((f) => f !== 'settings.json'), [])
    return got.out
  }
  let out = status()
  assert.match(out, /server +not there/)
  assert.match(out, /entry +"mcp__centimanus" is not in permissions\.allow/)
  assert.deepEqual(d.calls.at(-1), [d.claude, 'mcp', 'get', 'centimanus'])

  d.held.server = { scope: 'User', command: d.node, args: [FLAG, d.script, 'mcp'] }
  fs.writeFileSync(d.settings, JSON.stringify({ permissions: { allow: [ENTRY] } }))
  out = status()
  assert.match(out, /server +there, pointing at this checkout\n/)
  assert.match(out, /entry +"mcp__centimanus" is in permissions\.allow/)

  d.held.server = { scope: 'User', command: '/elsewhere/node', args: [FLAG, d.script, 'mcp'] }
  assert.match(status(), /pointing at this checkout, with another node: \/elsewhere\/node/)

  d.held.server = { scope: 'User', command: d.node, args: [FLAG, '/other/wire/src/main.ts', 'mcp'] }
  assert.match(status(), /server +there, pointing elsewhere: .*\/other\/wire\/src\/main\.ts mcp/)

  d.held.server = { scope: 'Local', command: d.node, args: [FLAG, d.script, 'mcp'] }
  assert.match(status(), /another scope/)

  d.held.server = { scope: 'User', command: d.node, args: [FLAG, d.script, 'mcp'] }
  fs.writeFileSync(d.settings, '{}')
  out = status()
  assert.match(out, /pointing at this checkout\n/)
  assert.match(out, /is not in permissions\.allow/)
})

test('status, Codex: not there, pointing here, pointing elsewhere, without the approval line', () => {
  const d = desk()
  const status = (text: string | null): string => {
    if (text !== null) fs.writeFileSync(d.config, text)
    const got = d.wire(['status', '--vendor', 'codex'])
    assert.equal(got.code, 0, got.err)
    return got.out
  }
  assert.match(status(null), /server +not there/)
  assert.match(status('model = "x"\n'), /server +not there/)
  const here = status(`${d.block()}\n`)
  assert.match(here, /server +there, pointing at this checkout\n/)
  assert.match(here, /approval +default_tools_approval_mode = "approve"\n/)
  assert.match(status(d.block('\r\n', '/other/wire/src/main.ts')), /server +there, pointing elsewhere: .*\/other\/wire\/src\/main\.ts/)
  const bare = status(d.block().replace('\ndefault_tools_approval_mode = "approve"', ''))
  assert.match(bare, /pointing at this checkout\n/)
  assert.match(bare, /approval +missing: Codex asks for each tool, or refuses it under approval_policy = "never"/)
  // Written by hand with literal strings and a list over lines.
  const hand = `[mcp_servers.centimanus]\ncommand = '${d.node}'\nargs = [\n  '${FLAG}', # a ] in a comment "x"\n  '${d.script}',\n  'mcp',\n]\ndefault_tools_approval_mode = 'approve'\n`
  assert.match(status(hand), /pointing at this checkout\n/)
  assert.deepEqual(d.copies(d.config), [])
  assert.deepEqual(d.calls, [])
})

// ---------- one vendor missing ----------

test('claude not on PATH: it is said, and Codex is still done', () => {
  const d = desk()
  fs.rmSync(d.claude)
  if (windows) fs.writeFileSync(path.join(d.bin, 'claude.cmd'), '')
  const got = d.wire(['install'])
  assert.equal(got.code, 0, got.err)
  assert.match(got.out, /Claude Code\n {2}skipped: .*PATH/)
  if (windows) assert.match(got.out, /claude\.cmd is a shim/)
  assert.equal(d.read(d.config), `${d.block()}\n`)
  assert.deepEqual(fs.readdirSync(d.claudeDir), [])
  assert.deepEqual(d.calls, [])
  assert.equal(d.wire(['install', '--vendor', 'claude']).code, 2, 'nothing at all was done')
  const status = d.wire(['status'])
  assert.equal(status.code, 0, status.err)
  assert.match(status.out, /not found on PATH/)
})

test('no config folder: it is said, and the other vendor is still done', () => {
  const d = desk()
  fs.rmSync(d.codexDir, { recursive: true })
  const got = d.wire(['install'])
  assert.equal(got.code, 0, got.err)
  assert.match(got.out, /Codex\n {2}skipped: no config folder/)
  assert.ok(!fs.existsSync(d.codexDir))
  assert.equal(d.held.server?.scope, 'User')

  const e = desk()
  fs.rmSync(e.claudeDir, { recursive: true })
  const other = e.wire(['install'])
  assert.equal(other.code, 0, other.err)
  assert.match(other.out, /Claude Code\n {2}skipped: no config folder/)
  assert.deepEqual(e.calls, [])
  assert.ok(!fs.existsSync(e.claudeDir))
  assert.equal(e.read(e.config), `${e.block()}\n`)
})

test('claude is looked for on the absolute folders of PATH only', () => {
  const d = desk()
  const relative = path.relative(process.cwd(), d.bin)
  const got = d.wire(['install', '--vendor', 'claude'], { env: { PATH: ['.', relative].join(path.delimiter) } })
  assert.equal(got.code, 2)
  assert.deepEqual(d.calls, [])
})

// ---------- the real runner, on node itself ----------

test('a program is started without a shell, and one that cannot be is no exit code', () => {
  const got = startProgram(process.execPath, ['-e', 'process.stdout.write(process.argv[1]); process.exit(3)', 'a b&c'])
  assert.deepEqual([got.code, got.out], [3, 'a b&c'])
  const none = startProgram(path.join(tmp(), 'no-such-program'), [])
  assert.equal(none.code, null)
  assert.ok(none.err.length > 0)
})
