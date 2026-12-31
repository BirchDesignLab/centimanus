// The shells a printed command is pasted into: PowerShell and Git Bash on Windows, pwsh and bash
// elsewhere. A command is run as it is printed, through the real `npm run`, in a folder of its own
// whose package.json has one script, `standin`, that prints the arguments it got. The script's name is
// not `engine`, so that nothing here can start the engine even if npm were to find another package.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export type Shell = { name: string; file: string; kind: 'powershell' | 'bash' }
export type Found = { name: string; shell: Shell } | { name: string; why: string }

const ENGINE = 'npm run engine -- '
const STANDIN = 'npm run standin -- '

// ASCII only, so that no code page between the script and here can change a letter.
const ECHO = `const s = JSON.stringify(process.argv.slice(2)).replace(/[\\u007f-\\uffff]/g, (c) => '\\\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
process.stdout.write('\\nARGS ' + s + '\\n')
`

function folder(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conduct-shells-'))
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'standin', private: true, scripts: { standin: 'node echo.mjs' } }))
  fs.writeFileSync(path.join(dir, 'echo.mjs'), ECHO)
  return dir
}

// What an outer `npm test` leaves in the environment would tell the inner npm where to look, and a
// PSModulePath of PowerShell 7 keeps Windows PowerShell from its own commands.
function env(): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) if (!/^(npm_|psmodulepath$)/i.test(k)) e[k] = v
  e.npm_config_update_notifier = 'false'
  return e
}

function exec(shell: Shell, script: string, cwd: string): string {
  const got =
    shell.kind === 'powershell'
      ? spawnSync(shell.file, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(`$ProgressPreference = 'SilentlyContinue'\n${script}`, 'utf16le').toString('base64')], { cwd, env: env(), encoding: 'utf8', timeout: 50_000 })
      : // Read from standard input, so that no quoting of this process's own comes between.
        spawnSync(shell.file, ['-s'], { cwd, env: env(), input: script, encoding: 'utf8', timeout: 50_000 })
  return got.stdout ?? ''
}

// Git's own bash: the `bash` on a Windows PATH may be the one that starts WSL.
function gitBash(): string | null {
  const exe = spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout?.trim()
  const near = exe ? path.resolve(exe, '../../../bin/bash.exe') : ''
  return [near, 'C:/Program Files/Git/bin/bash.exe'].find((f) => f !== '' && fs.existsSync(f)) ?? null
}

// Each shell by name, with why it cannot be used when it cannot: it is not there, or npm does not run in it.
export function shells(): Found[] {
  const win = process.platform === 'win32'
  const want: { name: string; kind: Shell['kind']; file: string | null }[] = [
    ...(win ? [{ name: 'PowerShell 5.1', kind: 'powershell' as const, file: 'powershell' }] : []),
    { name: 'PowerShell 7', kind: 'powershell', file: 'pwsh' },
    { name: win ? 'Git Bash' : 'bash', kind: 'bash', file: win ? gitBash() : 'bash' },
  ]
  const dir = folder()
  try {
    return want.map(({ name, kind, file }) => {
      if (file === null) return { name, why: `${name} is not on this machine` }
      const shell: Shell = { name, kind, file }
      return /^\d+\.\d+/m.test(exec(shell, 'npm --version\n', dir)) ? { name, shell } : { name, why: `${name} is not here, or npm does not run in it` }
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * The arguments the script in the engine's place got for each command, run in one shell, one after the
 * other; null where the shell did not get that far. Each command starts `npm run engine -- `.
 */
export function received(shell: Shell, commands: string[]): (string[] | null)[] {
  const lines = commands.map((c, i) => {
    if (!c.startsWith(ENGINE) || /[\r\n]/.test(c)) throw new Error(`not one engine command: ${c}`)
    return `echo "@@${i}"\n${STANDIN}${c.slice(ENGINE.length)}\n`
  })
  const dir = folder()
  try {
    const out: (string[] | null)[] = commands.map(() => null)
    let at = -1
    for (const l of exec(shell, lines.join(''), dir).split(/\r?\n/)) {
      if (l.startsWith('@@')) at = Number(l.slice(2))
      else if (l.startsWith('ARGS ') && at >= 0) out[at] = JSON.parse(l.slice(5)) as string[]
    }
    return out
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
