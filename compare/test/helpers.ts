// Shared by the tests: temp repositories with made up files, a data folder of their own outside
// them, check scripts, and a picture of a folder to hold "nothing changed" to.

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after } from 'node:test'
import { MACHINE } from '../src/capture.ts'
import type { Machine } from '../src/capture.ts'
import type { RunRecord } from '../src/compare.ts'
import { gitLine, git as gitOn } from '../src/git.ts'
import type { Store } from '../src/git.ts'

const made: string[] = []

/** A new empty folder, removed when the test file ends. */
export function tmp(label = 'compare'): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `${label}-`)))
  made.push(dir)
  return dir
}

after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const QUIET = ['-c', 'core.hooksPath=no-hooks', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'user.name=t', '-c', 'user.email=t@localhost']

/** git in a test's own repository. Never takes the optional lock, so reading status writes nothing. */
export function git(dir: string, ...args: string[]): string {
  return execFileSync('git', ['--no-optional-locks', ...QUIET, ...args], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] })
}

export function write(dir: string, name: string, body: string | Buffer): void {
  const file = path.join(dir, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, body)
}

export const read = (dir: string, name: string): string => fs.readFileSync(path.join(dir, name), 'utf8')

export const lines = (...l: string[]): string => l.map((s) => `${s}\n`).join('')

/** A repository with these files committed, and a data folder beside it, not inside it. */
export function world(files: Record<string, string | Buffer> = { 'a.txt': 'one\n' }, label = 'compare-repo'): { root: string; data: string } {
  const root = tmp(label)
  const data = tmp('compare-data')
  git(root, 'init', '-q')
  git(root, 'config', 'core.autocrlf', 'false')
  for (const [name, body] of Object.entries(files)) write(root, name, body)
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '--allow-empty', '-m', 'start')
  return { root, data }
}

/** The folder compare keeps for the one worktree this data folder has seen. */
export function storeDir(data: string): string {
  const [key, ...more] = fs.readdirSync(path.join(data, 'compare-2'))
  assert.ok(key !== undefined && !more.length)
  return path.join(data, 'compare-2', key)
}

/** Runs a job with this text as git's global configuration. The developer's own is never touched. */
export async function withGlobal<T>(config: string, job: () => T | Promise<T>): Promise<T> {
  const file = path.join(tmp('compare-config'), 'config')
  fs.writeFileSync(file, config)
  const before = process.env.GIT_CONFIG_GLOBAL
  process.env.GIT_CONFIG_GLOBAL = file
  try {
    return await job()
  } finally {
    if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL
    else process.env.GIT_CONFIG_GLOBAL = before
  }
}

/** What a command says when the shell a developer has here runs it: PowerShell on Windows, sh elsewhere. */
export function inShell(command: string, over: { cwd: string; env?: NodeJS.ProcessEnv }): string {
  // As base64, so nothing on the way to PowerShell reads its quotes.
  const encoded = Buffer.from(`$ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; ${command}`, 'utf16le').toString('base64')
  const [program, args] = process.platform === 'win32' ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded]] : ['sh', ['-c', command]]
  const r = spawnSync(program as string, args as string[], { ...over, encoding: 'utf8', windowsHide: true, timeout: 50_000 })
  assert.equal(r.status, 0, `${command}\n${r.stdout}\n${r.stderr}`)
  return r.stdout
}

/** A check script in a folder of its own, and a recipe that runs it. */
export function recipe(script: string, over: Record<string, unknown> = {}): string {
  const dir = tmp('compare-recipe')
  write(dir, 'check.mjs', script)
  write(dir, 'recipe.json', JSON.stringify({ check: ['node', path.join(dir, 'check.mjs')], timeoutMs: 30_000, ...over }))
  return path.join(dir, 'recipe.json')
}

/** A check's last lines: what it says, and the exit code that goes with it. */
export const says = (verdict: 'pass' | 'fail', extra = '{}'): string => `process.stdout.write(JSON.stringify({ verdict: '${verdict}', ...${extra} }) + '\\n')
process.exitCode = ${verdict === 'pass' ? 0 : 1}
`

export const PASS = says('pass')

/** A check that says, as its trace, the bytes of each of these files in its cell. null: not there. */
export function bytesCheck(names: string[]): string {
  return `import fs from 'node:fs'
const files = {}
for (const name of ${JSON.stringify(names)}) files[name] = fs.existsSync(name) ? fs.readFileSync(name).toString('base64') : null
${says('pass', '{ files }')}`
}

/** The bytes of those files in the named cell of a run, from the trace its check wrote. */
export function bytesIn(r: RunRecord, cell: string): Record<string, string | null> {
  const found = r.cells.find((c) => c.name === cell)
  assert.equal(found?.outcome, 'pass', found?.note ?? '')
  const trace = JSON.parse(fs.readFileSync(found?.trace ?? '', 'utf8')) as { files: Record<string, string | null> }
  return Object.fromEntries(Object.entries(trace.files).map(([name, body]) => [name, body === null ? null : Buffer.from(body, 'base64').toString('utf8')]))
}

/** Every file under a folder, its `.git` included, by name and content. Links are named, not followed. A lock's own file is not opened: on Linux and macOS closing it here could let the lock go. */
export function picture(root: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (dir: string): void => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, d.name)
      const name = path.relative(root, file).split(path.sep).join('/')
      if (d.isSymbolicLink()) out[name] = `-> ${fs.readlinkSync(file)}`
      else if (d.isDirectory()) walk(file)
      else if (/\.(hold|shown)$/.test(d.name)) out[name] = `${fs.statSync(file).size} bytes`
      else out[name] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
    }
  }
  walk(root)
  return out
}

/** Paths from the top of the worktree that refuse. `broken` fails to be read, for a reason that is no refusal. */
export type Refusals = { list?: string[]; look?: string[]; open?: string[]; broken?: string[] }

const entries = (out: Buffer): string[] => out.toString('latin1').split('\0').filter(Boolean)
const nulled = (items: string[]): Buffer => Buffer.from(items.map((i) => `${i}\0`).join(''), 'latin1')
const nameIn = (entry: string): string => entry.slice(entry.indexOf('\t') + 1)

/**
 * A machine on which these paths refuse, whoever runs the test and whatever the disk allows, each
 * answered as the system or git answers it. The lists are read at every call, so a test can let a
 * path go between two looks.
 */
export function refusing(root: string, refused: Refusals): Machine {
  const has = (list: string[] | undefined, name: string): boolean => list?.includes(name) === true
  return {
    ...MACHINE,
    lstat: (file) => {
      if (has(refused.look, path.relative(root, file).split(path.sep).join('/'))) throw Object.assign(new Error(`EPERM: operation not permitted, lstat '${file}'`), { code: 'EPERM' })
      return MACHINE.lstat(file)
    },
    said: (store, args, ask = {}) => {
      // The listing of what is untracked: git goes past a folder it may not list, and warns.
      if (args.includes('-o')) {
        const said = MACHINE.said(store, args, ask)
        const folders = refused.list ?? []
        const warned = folders.map((f) => `warning: could not open directory '${f}/': Permission denied\n`).join('')
        const out = nulled(entries(said.out).filter((n) => !folders.some((f) => n.startsWith(`${f}/`))))
        return { out, err: Buffer.concat([said.err, Buffer.from(warned)]) }
      }
      // `update-index` stops at the first file it may not open.
      if (args.includes('update-index') && args.includes('--add')) {
        const first = entries(ask.input as Buffer).find((n) => has(refused.open, n))
        if (first !== undefined) throw new Error(`git update-index failed: error: open("${first}"): Permission denied\nfatal: Unable to process path ${first}`)
      }
      // `add --ignore-errors` goes past each, names it, and leaves its entry as it was.
      if (args.includes('add')) {
        const kept = entries(MACHINE.said(store, ['ls-files', '-s', '-z'], ask).out).filter((e) => has(refused.open, nameIn(e)) || has(refused.broken, nameIn(e)))
        const said = MACHINE.said(store, args, ask)
        if (!kept.length) return said
        MACHINE.said(store, ['update-index', '-z', '--index-info'], { ...ask, input: nulled(kept) })
        const errors = kept
          .map(nameIn)
          .map((n) => (has(refused.open, n) ? `error: open("${n}"): Permission denied\nerror: unable to index file '${n}'\n` : `error: ${n}: failed to insert into database\n`))
        return { out: said.out, err: Buffer.concat([said.err, Buffer.from(errors.join(''))]) }
      }
      return MACHINE.said(store, args, ask)
    },
  }
}

/** Files as a tree has them: bytes, or a mode with them. */
export type Files = Record<string, string | Buffer | [mode: string, body: string | Buffer]>

/** Captures made straight in a store, each on the one before, with no worktree: so a mode can be set where the disk has no bit for it. */
export function capturesIn(store: Store, ...all: Files[]): { commit: string; tree: string }[] {
  let parent: string[] = []
  return all.map((files) => {
    const workTree = tmp('compare-none')
    const index = path.join(workTree, 'index')
    const list = Object.entries(files).map(([name, given], i) => {
      const [mode, body] = Array.isArray(given) ? given : ['100644', given]
      fs.writeFileSync(path.join(workTree, String(i)), body)
      return { name, mode, line: `${path.join(workTree, String(i))}\n` }
    })
    const oids = list.length ? gitLine(store, ['hash-object', '-w', '--no-filters', '--stdin-paths'], { input: list.map((f) => f.line).join('') }).split('\n') : []
    gitOn(store, ['update-index', '-z', '--index-info'], { index, workTree, input: list.map((f, i) => `${f.mode} ${oids[i]}\t${f.name}\0`).join('') })
    const tree = gitLine(store, ['write-tree'], { index })
    const commit = gitLine(store, ['commit-tree', tree, ...parent, '-m', 'capture'])
    parent = ['-p', commit]
    return { commit, tree }
  })
}
