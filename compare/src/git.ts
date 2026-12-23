// Every git command compare runs. Each one names the private store as its git folder, so the
// compared repository's `.git` is never the one a command works on, but for one that only lists
// what that repository tracks (`trackedPaths`). No shell, a timeout, and a
// working folder of the store's own: on Windows a bare program name is looked for in the working
// folder first, so git is never started from inside the compared worktree.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { removeFolder } from './folder.ts'

const TIMEOUT_MS = 120_000
const MAX_BYTES = 512 * 1024 * 1024
// What a caller's environment may still say to git. Everything else starting GIT_ could point a
// command at another repository, index or configuration.
const KEPT = new Set(['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM', 'GIT_EXEC_PATH'])

export class Refused extends Error {}

// `scratch`: where scratch folders are made, when that is not `dir`. The cells of a run have it: they go
// on while captures land, and write nothing beside the store. A store that has it is only read.
export type Store = { dir: string; git: string; scratch?: string }
// `past`: the command goes past what it cannot do, so its exit 1 is an answer, with the reason on
// standard error.
export type GitAsk = { workTree?: string; index?: string; input?: Buffer | string; past?: boolean }

function environment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [name, value] of Object.entries(process.env)) if (!name.toUpperCase().startsWith('GIT_') || KEPT.has(name.toUpperCase())) env[name] = value
  // Git's own words, not a translation: one of its warnings is read.
  env.LC_ALL = 'C'
  return env
}

let starts = 0
/** How many git processes this program has started. A test holds a job to a number that does not grow with the files. */
export const gitStarts = (): number => starts

// A folder that is never made.
const noHooks = (dir: string): string => path.join(dir, 'store.git', 'no-hooks').split(path.sep).join('/')

type Said = { out: Buffer; err: Buffer }

function start(cwd: string, args: string[], env: NodeJS.ProcessEnv, input: Buffer | string = '', into: number | 'pipe' = 'pipe', past = false): Said {
  starts++
  // No hook of anyone's runs, whatever the machine's settings say, the making of the store included.
  const quiet = ['-c', `core.hooksPath=${noHooks(cwd)}`]
  const r = spawnSync('git', [...quiet, ...args], { cwd, env, input, timeout: TIMEOUT_MS, maxBuffer: MAX_BYTES, windowsHide: true, stdio: ['pipe', into, 'pipe'] })
  if (r.error || (r.status !== 0 && !(past && r.status === 1))) {
    const said = r.stderr?.toString('utf8').trim()
    throw new Error(`git ${args.find((a) => /^[a-z]/.test(a) && !a.includes('=') && !a.includes(path.sep))} failed: ${said || r.error?.message || `it ended with ${r.status ?? r.signal}`}`)
  }
  return { out: r.stdout, err: r.stderr }
}

/** Runs git on the store and gives what it wrote, as bytes: its output, and its warnings. */
export function gitSaid(store: Store, args: string[], ask: GitAsk = {}, into?: number): Said {
  const env = environment()
  env.GIT_DIR = store.git
  if (ask.workTree) env.GIT_WORK_TREE = ask.workTree
  if (ask.index) env.GIT_INDEX_FILE = ask.index
  env.GIT_AUTHOR_NAME = env.GIT_COMMITTER_NAME = 'compare'
  env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = 'compare@localhost'
  return start(store.dir, args, env, ask.input, into, ask.past)
}

/** Runs git on the store and gives its standard output as bytes. */
export const git = (store: Store, args: string[], ask: GitAsk = {}): Buffer => gitSaid(store, args, ask).out

/** Runs git on the store with its output going to a file: it may be more than is good to hold at once. */
export function gitInto(store: Store, args: string[], file: string, ask: GitAsk = {}): void {
  const fd = fs.openSync(file, 'w')
  try {
    gitSaid(store, args, ask, fd)
  } finally {
    fs.closeSync(fd)
  }
}

/**
 * The paths the compared repository tracks: the one command that reads that repository. It only
 * reads: no optional lock, so its index is never refreshed, no file system monitor is started, and a
 * partial clone fetches nothing into itself.
 */
export function trackedPaths(store: Store, root: string): string[] {
  const env = environment()
  env.GIT_OPTIONAL_LOCKS = '0'
  env.GIT_NO_LAZY_FETCH = '1'
  const { out } = start(store.dir, ['-C', root, '-c', 'core.fsmonitor=false', 'ls-files', '-z'], env)
  return out.toString('latin1').split('\0').filter(Boolean)
}

export const gitLine = (store: Store, args: string[], ask: GitAsk = {}): string => git(store, args, ask).toString('utf8').trim()

/** A scratch folder of its own for one job, removed afterwards. */
export function withFolder<T>(store: Store, job: (folder: string) => T): T {
  const dir = fs.mkdtempSync(path.join(store.scratch ?? store.dir, 'scratch-'))
  try {
    return job(dir)
  } finally {
    removeFolder(dir)
  }
}

/** A scratch index for one job, in such a folder. */
export const withScratch = <T>(store: Store, job: (index: string) => T): T => withFolder(store, (dir) => job(path.join(dir, 'index')))

// The settings a store must have. Raise the number when they change: a store marked with another
// gets them again, and the last word on a setting is the one that counts.
const SETTINGS = '3'

function settings(store: Store): string {
  return [
    '[core]',
    '\tautocrlf = false',
    '\tsafecrlf = false',
    '\tlongpaths = true',
    '\tquotepath = false',
    '\tfsmonitor = false',
    '\tuntrackedCache = false',
    // An index in two files whose hash was not written reads back as empty.
    '\tsplitIndex = false',
    // Git's own default. A lower one makes text files binary.
    '\tbigFileThreshold = 512m',
    `\thooksPath = ${JSON.stringify(noHooks(store.dir))}`,
    '[index]',
    '\tskipHash = false',
    '[gc]',
    '\tauto = 0',
    '',
  ].join('\n')
}

function marked(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/** The private bare repository under `dir`, made on first use. */
export function openStore(dir: string): Store {
  const store: Store = { dir, git: path.join(dir, 'store.git') }
  const ready = path.join(store.git, 'compare-ready')
  const mark = marked(ready)
  if (mark === SETTINGS) return store
  fs.mkdirSync(dir, { recursive: true })
  if (mark === null) git(store, ['init', '-q', '--bare', '--template=', store.git])
  // The repository's own settings win over the machine's: none of these may change bytes, run a
  // hook, leave a program running or repack behind our back.
  fs.appendFileSync(path.join(store.git, 'config'), settings(store))
  fs.mkdirSync(path.join(store.git, 'info'), { recursive: true })
  // Outranks the tree's own .gitattributes and the machine's: the bytes on disk go in and come out as
  // they are, and git judges by its own look whether a file is text.
  fs.writeFileSync(path.join(store.git, 'info', 'attributes'), '* -text -filter -ident -working-tree-encoding !diff\n')
  fs.writeFileSync(ready, SETTINGS)
  return store
}
