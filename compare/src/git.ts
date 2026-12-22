// Every git command compare runs. Each one names the private store as its git folder, so the
// compared repository's `.git` is never the one a command works on, but for one that only lists
// what that repository tracks (`trackedPaths`). No shell, a timeout, and a
// working folder of the store's own: on Windows a bare program name is looked for in the working
// folder first, so git is never started from inside the compared worktree.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const TIMEOUT_MS = 120_000
const MAX_BYTES = 512 * 1024 * 1024
// What a caller's environment may still say to git. Everything else starting GIT_ could point a
// command at another repository, index or configuration.
const KEPT = new Set(['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM', 'GIT_EXEC_PATH'])

export class Refused extends Error {}

export type Store = { dir: string; git: string }
export type GitAsk = { workTree?: string; index?: string; input?: Buffer | string }

function environment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [name, value] of Object.entries(process.env)) if (!name.toUpperCase().startsWith('GIT_') || KEPT.has(name.toUpperCase())) env[name] = value
  return env
}

let starts = 0
/** How many git processes this program has started. A test holds a job to a number that does not grow with the files. */
export const gitStarts = (): number => starts

function start(cwd: string, args: string[], env: NodeJS.ProcessEnv, input: Buffer | string = ''): Buffer {
  starts++
  try {
    return execFileSync('git', args, { cwd, env, input, timeout: TIMEOUT_MS, maxBuffer: MAX_BYTES, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  } catch (e) {
    const said = (e as { stderr?: Buffer }).stderr?.toString('utf8').trim()
    throw new Error(`git ${args.find((a) => /^[a-z]/.test(a) && !a.includes('=') && !a.includes(path.sep))} failed: ${said || (e as Error).message}`)
  }
}

/** Runs git on the store and gives its standard output as bytes. */
export function git(store: Store, args: string[], ask: GitAsk = {}): Buffer {
  const env = environment()
  env.GIT_DIR = store.git
  if (ask.workTree) env.GIT_WORK_TREE = ask.workTree
  if (ask.index) env.GIT_INDEX_FILE = ask.index
  env.GIT_AUTHOR_NAME = env.GIT_COMMITTER_NAME = 'compare'
  env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = 'compare@localhost'
  return start(store.dir, args, env, ask.input)
}

/**
 * The paths the compared repository tracks: the one command that reads that repository. It only
 * reads: no optional lock, so its index is never refreshed, and no file system monitor is started.
 */
export function trackedPaths(store: Store, root: string): string[] {
  const env = environment()
  env.GIT_OPTIONAL_LOCKS = '0'
  const out = start(store.dir, ['-C', root, '-c', 'core.fsmonitor=false', 'ls-files', '-z'], env)
  return out.toString('latin1').split('\0').filter(Boolean)
}

export const gitLine = (store: Store, args: string[], ask: GitAsk = {}): string => git(store, args, ask).toString('utf8').trim()

/** A scratch index of its own for one job, removed afterwards. */
export function withScratch<T>(store: Store, job: (index: string) => T): T {
  const dir = fs.mkdtempSync(path.join(store.dir, 'scratch-'))
  try {
    return job(path.join(dir, 'index'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

/** The private bare repository under `dir`, made on first use. */
export function openStore(dir: string): Store {
  const store: Store = { dir, git: path.join(dir, 'store.git') }
  const ready = path.join(store.git, 'compare-ready')
  if (fs.existsSync(ready)) return store
  fs.mkdirSync(dir, { recursive: true })
  git(store, ['init', '-q', '--bare', '--template=', store.git])
  // The repository's own settings win over the machine's: none of these may change bytes, run a
  // hook, leave a program running or repack behind our back.
  const hooks = path.join(store.git, 'no-hooks').split(path.sep).join('/')
  fs.appendFileSync(
    path.join(store.git, 'config'),
    [
      '[core]',
      '\tautocrlf = false',
      '\tsafecrlf = false',
      '\tlongpaths = true',
      '\tquotepath = false',
      '\tfsmonitor = false',
      '\tuntrackedCache = false',
      `\thooksPath = ${JSON.stringify(hooks)}`,
      '[gc]',
      '\tauto = 0',
      '[apply]',
      '\twhitespace = nowarn',
      '\tignoreWhitespace = no',
      '',
    ].join('\n'),
  )
  fs.mkdirSync(path.join(store.git, 'info'), { recursive: true })
  // Outranks the tree's own .gitattributes: the bytes on disk go in and come out as they are.
  fs.writeFileSync(path.join(store.git, 'info', 'attributes'), '* -text -filter -ident -working-tree-encoding\n')
  fs.writeFileSync(ready, '')
  return store
}
