// What the wire's installer leans on: how Claude Code words `mcp add`, `get` and `remove`, and
// whether Codex reads the table the installer writes. Free: no model is asked anything.
//
//   node scripts/probes/wire-install-probe.mjs
//
// Both programs are started with CLAUDE_CONFIG_DIR, CODEX_HOME and the home folder set to
// throwaway folders under sandbox/wire-install-probe/, so the machine's own settings are neither
// read nor written. The folders are removed at the end. The folder prints as <dir>.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const DIR = path.join(ROOT, 'sandbox', 'wire-install-probe')
const slash = (p) => p.replaceAll('\\', '/')

// The executable on PATH, never a shim.
function exe(name) {
  for (const dir of (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter)) {
    const file = path.join(dir, process.platform === 'win32' ? `${name}.exe` : name)
    if (path.isAbsolute(dir) && fs.existsSync(file)) return file
  }
  return null
}

// The folder in every spelling a program prints it in.
const hidden = (text) =>
  [DIR.replaceAll('\\', '\\\\'), DIR, slash(DIR)].reduce((out, form) => out.replace(new RegExp(form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '<dir>'), text)

fs.rmSync(DIR, { recursive: true, force: true })
const made = Object.fromEntries(['claude', 'codex', 'home', 'work'].map((n) => [n, path.join(DIR, n)]))
for (const dir of Object.values(made)) fs.mkdirSync(dir, { recursive: true })

// Nothing of the session that runs this, and no key or token, reaches either program.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC|CODEX|OPENAI|CENTIMANUS)/i.test(k)))
Object.assign(env, { CLAUDE_CONFIG_DIR: made.claude, CODEX_HOME: made.codex, HOME: made.home, USERPROFILE: made.home, APPDATA: made.home, LOCALAPPDATA: made.home, XDG_CONFIG_HOME: made.home })

function go(label, file, args) {
  const r = spawnSync(file, args, { cwd: made.work, env, encoding: 'utf8', shell: false, windowsHide: true, timeout: 60_000, input: '' })
  console.log(`== ${label}: exit ${r.status}${r.error ? ` (${r.error.message})` : ''}`)
  for (const [stream, text] of [['out', r.stdout], ['err', r.stderr]]) {
    const lines = hidden(text ?? '')
      .replace(/\[project: [^\]]*\]/g, '[project: <project>]')
      .split(/\r?\n/)
      .filter((l) => l.trim())
    for (const line of lines.slice(0, 16)) console.log(`  ${stream}| ${line.slice(0, 240)}`)
  }
}

try {
  const claude = exe('claude')
  if (!claude) console.log('claude is not on PATH as a program')
  else {
    // A server that answers, and one whose script is not there.
    const stub = path.join(made.work, 'stub.mjs')
    fs.writeFileSync(
      stub,
      `let buf = ''
process.stdin.on('data', (d) => {
  buf += d
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const m = JSON.parse(buf.slice(0, nl))
    buf = buf.slice(nl + 1)
    if (m.id === undefined) continue
    const result = m.method === 'initialize' ? { protocolVersion: m.params.protocolVersion, capabilities: {}, serverInfo: { name: 'stub', version: '0' } } : {}
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n')
  }
})
`,
    )
    const gone = `${slash(made.work)}/absent/wire/src/main.ts`
    const add = (script) => ['mcp', 'add', '--scope', 'user', 'centimanus', '--', 'node', '--disable-warning=ExperimentalWarning', script, 'mcp']
    const get = ['mcp', 'get', 'centimanus']
    const remove = ['mcp', 'remove', '--scope', 'user', 'centimanus']
    go('claude --version', claude, ['--version'])
    go('get, nothing configured', claude, get)
    go('remove, nothing configured', claude, remove)
    go('add', claude, add(gone))
    go('add again', claude, add(gone))
    go('get, a server that cannot start', claude, get)
    go('add another', claude, ['mcp', 'add', '--scope', 'user', 'other', '--', 'node', slash(stub)])
    go('remove', claude, remove)
    go('remove again', claude, remove)
    go('get, absent', claude, get)
    go('add, a server that answers', claude, add(slash(stub)))
    go('get, a server that answers', claude, get)
    go('add at local scope', claude, ['mcp', 'add', '--scope', 'local', 'centimanus', '--', 'node', slash(stub)])
    go('get, local and user scope both', claude, get)
    console.log(`user scope is written to CLAUDE_CONFIG_DIR/.claude.json: ${fs.existsSync(path.join(made.claude, '.claude.json'))}`)
    fs.writeFileSync(path.join(made.claude, '.claude.json'), '{ damaged')
    go('get, damaged .claude.json', claude, get)
  }

  const codex = exe('codex')
  if (!codex) console.log('codex is not on PATH as a program')
  else {
    fs.writeFileSync(
      path.join(made.codex, 'config.toml'),
      `[mcp_servers.centimanus]\ncommand = "node"\nargs = ["--disable-warning=ExperimentalWarning", "${slash(made.work)}/wire/src/main.ts", "mcp"]\ndefault_tools_approval_mode = "approve"\n`,
    )
    go('codex --version', codex, ['--version'])
    go('codex mcp list', codex, ['mcp', 'list'])
  }
} finally {
  fs.rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  console.log(`removed <dir>: ${!fs.existsSync(DIR)}`)
}
