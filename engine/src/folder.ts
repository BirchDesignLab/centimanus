// `folder`: the worktree a step is worked in, made beside its repository, for nothing. One that is there
// on the right branch is left as it is; anything else in its place is refused. It never removes, resets,
// moves or cleans anything, and it never waits for a prompt. What the project says goes along besides what
// git tracks is brought by bring.ts, and `--unlink` takes the links of that off again.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { bring, unlink } from './bring.ts'
import type { Brought } from './bring.ts'
import { landing, realOf } from './paths.ts'

export const FOLDER_USAGE = 'usage: npm run engine -- folder --repo <dir> --branch <b> --base <b> --at <folder>\n       npm run engine -- folder --unlink <folder>'

export type FolderOptions = { repo: string; branch: string; base: string; at: string }
// `from`: what the folder was started from: `origin/<base>`, the local base of a repository with no
// remote, or the branch itself when it was there already. Null when nothing was made.
export type Folder = { folder: string; made: boolean; branch: string; head: string; from: string | null; brought: Brought }

export function parseFolder(argv: string[]): FolderOptions {
  const got: Partial<FolderOptions> = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    if (a !== '--repo' && a !== '--branch' && a !== '--base' && a !== '--at') throw new Error(`${a.startsWith('--') ? 'unknown option' : 'unexpected argument'} ${a}`)
    const v = argv[++i]
    if (v === undefined || !v.trim()) throw new Error(`${a} needs a value`)
    got[a.slice(2) as keyof FolderOptions] = v
  }
  const { repo, branch, base, at } = got
  if (repo === undefined || branch === undefined || base === undefined || at === undefined) throw new Error(FOLDER_USAGE)
  return { repo: path.resolve(repo), branch, base, at: path.resolve(at) }
}

// How long origin may take to answer, and the checkout to be made (a hook of the repository's runs then).
const ASK_MS = 60_000
const MAKE_MS = 300_000

// Git with nobody there to answer it: no terminal, no window, no ssh question. Variables that would send
// it to another repository are not passed on.
function env(repo: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never', GCM_INTERACTIVE: 'never' }
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete out[k]
  // The person's own ssh command is left as it is.
  const own = out.GIT_SSH_COMMAND || out.GIT_SSH || spawnSync('git', ['config', 'core.sshCommand'], { cwd: repo, env: out, encoding: 'utf8', windowsHide: true }).stdout
  if (!own) out.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes'
  return out
}

type Git = (cwd: string, args: string[], timeoutMs?: number) => { ok: boolean; out: string }

const same = (a: string, b: string): boolean => {
  const [x, y] = [realOf(a), realOf(b)]
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y
}

// The repository's worktrees, its own checkout first. `branch`: null when none is checked out.
function worktrees(git: Git, repo: string): Array<{ dir: string; branch: string | null }> {
  const got = git(repo, ['worktree', 'list', '--porcelain'])
  if (!got.ok) throw new Error(`--repo is not a git checkout: ${repo}`)
  return got.out.split('\n\n').map((part) => {
    const said = (key: string): string | null => part.split('\n').find((l) => l.startsWith(`${key} `))?.slice(key.length + 1) ?? null
    return { dir: path.resolve(said('worktree') ?? ''), branch: said('branch')?.replace(/^refs\/heads\//, '') ?? null }
  })
}

// What is in the folder's place, when it is no worktree of this repository.
function whatIs(git: Git, at: string): string {
  if (!fs.statSync(at).isDirectory()) return 'a file'
  if (!fs.readdirSync(at).length) return 'an empty folder'
  return git(at, ['rev-parse', '--git-dir']).ok ? 'a checkout of another repository' : 'a folder that is not a checkout'
}

export function folderCommand(argv: string[], d: { print: (line: string) => void; err: (line: string) => void; timeoutMs?: number }): number {
  if (argv.includes('--unlink')) {
    if (argv.length !== 2 || argv[0] !== '--unlink' || !argv[1]?.trim()) throw new Error(FOLDER_USAGE)
    const at = path.resolve(argv[1])
    const got = unlink(at, env(process.cwd()))
    d.print(JSON.stringify(got.answer, null, 2))
    return got.ok ? 0 : 1
  }
  const o = parseFolder(argv)
  if (!fs.existsSync(o.repo)) throw new Error(`--repo is not there: ${o.repo}`)
  const vars = env(o.repo)
  const git: Git = (cwd, args, timeoutMs = MAKE_MS) => {
    const got = spawnSync('git', args, { cwd, env: vars, encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    const late = (got.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT'
    const out = got.status === 0 ? got.stdout : late ? `it took longer than ${timeoutMs / 1000} seconds` : got.stderr || String(got.error?.message ?? got.stdout)
    // A sign-in that is written into a remote's address is not said.
    return { ok: got.status === 0, out: out.replace(/\r\n/g, '\n').trim().replace(/\/\/[^/@\s]*@/g, '//') }
  }
  for (const which of ['branch', 'base'] as const) {
    const name = o[which]
    if (name.startsWith('-') || name === 'HEAD' || !git(o.repo, ['check-ref-format', `refs/heads/${name}`]).ok) throw new Error(`--${which} is not a branch name that git takes: ${JSON.stringify(name)}`)
  }
  const done = (made: boolean, from: string | null): number => {
    const head = git(o.at, ['rev-parse', 'HEAD'])
    if (!head.ok) throw new Error(`${o.at} is there and its HEAD cannot be read: ${head.out}`)
    const out: Folder = { folder: o.at, made, branch: o.branch, head: head.out, from, brought: bring({ main, at: o.at, worktrees: all.map((w) => w.dir), env: vars }) }
    d.print(JSON.stringify(out, null, 2))
    return 0
  }

  // ---------- its place ----------
  const all = worktrees(git, o.repo)
  const main = (all[0] as { dir: string }).dir
  const parent = path.dirname(landing(o.at))
  if (same(o.at, main) || !same(parent, path.dirname(realOf(main)))) throw new Error(`--at must be beside the repository, in ${path.dirname(realOf(main))}: ${o.at}`)
  if (git(parent, ['rev-parse', '--git-dir']).ok) throw new Error(`--at is inside another repository: ${o.at}`)

  // ---------- it is there ----------
  if (fs.lstatSync(o.at, { throwIfNoEntry: false })) {
    const mine = all.find((w) => same(w.dir, o.at))
    if (mine?.branch === o.branch) return done(false, null)
    throw new Error(`${o.at} is ${mine ? `a worktree of this repository on ${mine.branch === null ? 'no branch' : `branch ${mine.branch}`}, not ${o.branch}` : whatIs(git, o.at)}. It is left as it is: name another folder, or put it right by hand`)
  }

  // ---------- it is not ----------
  const ask = d.timeoutMs ?? ASK_MS
  const remotes = git(o.repo, ['remote']).out.split('\n').filter(Boolean)
  let start: string
  let from: string
  if (remotes.includes('origin')) {
    const got = git(o.repo, ['fetch', '--quiet', '--no-tags', '--no-prune', '--no-recurse-submodules', '--no-auto-maintenance', '--no-write-fetch-head', 'origin', `+refs/heads/${o.base}:refs/remotes/origin/${o.base}`], ask)
    if (!got.ok) throw new Error(`${o.base} could not be fetched from origin: ${got.out}. No folder was made: an old base may lack what the step needs`)
    start = `refs/remotes/origin/${o.base}`
    from = `origin/${o.base}`
  } else if (remotes.length) throw new Error(`${o.repo} has no remote named origin (it has ${remotes.join(', ')}), so where ${o.base} is to come from is not known`)
  else {
    start = `refs/heads/${o.base}`
    from = o.base
    d.err(`${o.repo} has no remote: the branch starts from its local ${o.base}`)
  }
  let how: string[]
  if (git(o.repo, ['show-ref', '--verify', '--quiet', `refs/heads/${o.branch}`]).ok) {
    const out = all.find((w) => w.branch === o.branch)
    if (out) throw new Error(`branch ${o.branch} is checked out in ${out.dir}, and git gives a branch to one folder at a time`)
    how = [o.at, o.branch]
    from = o.branch
  } else {
    const commit = git(o.repo, ['rev-parse', '--verify', '--quiet', `${start}^{commit}`])
    if (!commit.ok) throw new Error(`${o.repo} has no branch ${o.base} to start from`)
    if (remotes.length) {
      const there = git(o.repo, ['ls-remote', 'origin', `refs/heads/${o.branch}`], ask)
      if (!there.ok) throw new Error(`whether origin has a branch ${o.branch} could not be asked: ${there.out}. No folder was made`)
      if (there.out.split('\n').some((l) => l.split('\t')[1] === `refs/heads/${o.branch}`)) throw new Error(`branch ${o.branch} is on origin and not here. To go on with it: git -C "${o.repo}" fetch origin ${o.branch}:${o.branch}, then this command again; else name another branch`)
    }
    // From the commit and not from origin's branch by name, so the new branch tracks nothing.
    how = ['-b', o.branch, o.at, commit.out]
  }
  const added = git(o.repo, ['worktree', 'add', '--quiet', ...how])
  if (!added.ok) throw new Error(`git worktree add failed: ${added.out}${fs.existsSync(o.at) ? `. What it left in ${o.at} is not removed` : ''}`)
  return done(true, from)
}
