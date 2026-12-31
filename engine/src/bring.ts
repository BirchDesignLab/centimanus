// What goes along into a step's folder besides what git tracks (#52, #53), and taking its links off again.
// A project says it in Claude Code's own two places, and it holds for Codex alike: `.worktreeinclude` names
// what is copied, `worktree.symlinkDirectories` in `.claude/settings.json` and `.claude/settings.local.json`
// names the folders that are linked. Both are read in the main checkout and nowhere else.
//
// Nothing here is worth the folder: what could not be brought is a note. Nothing that is there is written
// over, nothing outside the two folders is read or written, and no link is gone through on either side.
// Git goes through a junction on Windows as if it were a folder, in a listing and in `git worktree remove`,
// so each path is looked at here, and each link made is written down in the worktree's own git folder.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { realOf, within } from './paths.ts'
import { excludeRun } from './preflight.ts'

// Paths are from the top, with forward slashes. `left`: named, and there already.
export type Brought = { copied: string[]; linked: string[]; left: string[]; notes: string[] }
export type Unlinked = { folder: string; unlinked: string[]; left: string[]; notes: string[] }

export const MAX_FILES = 2000
export const MAX_BYTES = 200 * 1024 * 1024
export const LISTED = 50
export const INCLUDE_FILE = '.worktreeinclude'
// In the worktree's own git folder, which is in no tree and goes when the worktree does.
export const LINKS_FILE = 'centimanus-links.json'
const SETTINGS = ['.claude/settings.json', '.claude/settings.local.json']
const RULES = ['CLAUDE.md', 'AGENTS.md', '.claude/CLAUDE.md']
const OWN_WORKTREES = '.claude/worktrees'
// How long one question to git may take. The server's limit for the whole command counts on it.
const GIT_MS = 30_000

const WINDOWS = process.platform === 'win32'
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const fold = (p: string): string => (WINDOWS ? p.toLowerCase() : p)
const slashes = (p: string): string => p.split(path.sep).join('/')
// `inner` is `outer` or under it; both are paths from the top.
const under = (outer: string, inner: string): boolean => fold(inner) === fold(outer) || fold(inner).startsWith(`${fold(outer)}/`)
const isGit = (rel: string): boolean => rel.split('/').some((part) => part.toLowerCase() === '.git')
const upOf = (rel: string): string => path.posix.dirname(rel)
const nul = (out: string): string[] => out.split('\0').filter(Boolean)
const there = (p: string): fs.Stats | undefined => fs.lstatSync(p, { throwIfNoEntry: false })

// The first link on the way from a folder down to a path in it, the path itself included; null: none.
function linkOn(root: string, rel: string, known = new Map<string, boolean>()): string | null {
  const parts = rel.split('/').filter((part) => part && part !== '.')
  for (let i = 1; i <= parts.length; i++) {
    const at = parts.slice(0, i).join('/')
    let link = known.get(at)
    if (link === undefined) {
      link = there(path.join(root, at))?.isSymbolicLink() ?? false
      known.set(at, link)
    }
    if (link) return at
  }
  return null
}
const leads = (main: string, link: string): string => (within(main, realOf(path.join(main, link))) ? '' : ' that leads outside the main checkout')

// ---------- git ----------

type Git = (cwd: string, args: string[], input?: string) => { ok: boolean; code: number | null; out: string; err: string }
const asker = (env: NodeJS.ProcessEnv): Git => (cwd, args, input = '') => {
  const got = spawnSync('git', ['--no-optional-locks', ...args], { cwd, env, input, encoding: 'utf8', timeout: GIT_MS, maxBuffer: 256 * 1024 * 1024, windowsHide: true })
  return { ok: got.status === 0, code: got.status, out: got.stdout ?? '', err: (got.stderr || got.error?.message || 'it said nothing').trim() }
}
function answer(got: ReturnType<Git>, what: string): string {
  if (!got.ok) throw new Error(`git could not say ${what}: ${got.err}`)
  return got.out
}
// Which of these git ignores by its own rules; a tracked one never is. `./` keeps a name that starts with
// a colon from being read as git's own notation. Code 1 is git's way to say none.
function ignoredOf(git: Git, top: string, paths: string[]): string[] {
  if (!paths.length) return []
  const got = git(top, ['check-ignore', '-z', '--stdin'], paths.map((p) => `./${p}\0`).join(''))
  return got.code === 1 ? [] : nul(answer(got, 'what it ignores')).map((p) => p.slice(2))
}
const trackedIn = (git: Git, at: string): string[] => nul(answer(git(at, ['ls-files', '-z']), 'what it tracks'))

// ---------- the links this command made ----------

type Link = { path: string; target: string }
const linksFile = (git: Git, at: string): string => path.join(answer(git(at, ['rev-parse', '--absolute-git-dir']), 'where its folder is').trim(), LINKS_FILE)

function readLinks(file: string): Link[] {
  if (!there(file)) return []
  let said: unknown = null
  try {
    said = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    // Said below.
  }
  const good = (l: unknown): l is Link => {
    const { path: p, target } = (l ?? {}) as Partial<Link>
    return typeof p === 'string' && typeof target === 'string' && p !== '' && !path.isAbsolute(p) && !p.split(/[\\/]/).includes('..')
  }
  if (!Array.isArray(said) || !said.every(good)) throw new Error(`the list of links cannot be read: ${file}`)
  return said
}
function writeLinks(file: string, links: Link[]): void {
  fs.writeFileSync(`${file}.new`, `${JSON.stringify(links, null, 2)}\n`)
  fs.renameSync(`${file}.new`, file)
}

// Windows can give a link's target in its long form, and with a slash at the end.
const bare = (target: string): string => fold(path.resolve(target.replace(/^\\\\\?\\(?=[a-z]:)/i, '')))
// Still the link that was made: a link, in a real folder, to that very place.
function isOurs(at: string, link: Link): boolean {
  const file = path.join(at, link.path)
  return linkOn(at, upOf(link.path)) === null && (there(file)?.isSymbolicLink() ?? false) && bare(fs.readlinkSync(file)) === bare(link.target)
}

// ---------- what the project says ----------

// A file of the main checkout's as text; null when it is not there. One that is reached through a link is
// not read: it could be anywhere, the home folder's own settings too.
function own(main: string, rel: string, notes: string[]): string | null {
  const stat = there(path.join(main, rel))
  if (!stat) return null
  const link = linkOn(main, rel)
  if (link !== null || !stat.isFile()) {
    notes.push(`${rel} is not read: ${link === null ? 'it is not a file' : `${link} is a link`}`)
    return null
  }
  return fs.readFileSync(path.join(main, rel), 'utf8').replace(/^\uFEFF/, '')
}

function namedLinks(main: string, notes: string[]): string[] {
  const all: string[] = []
  for (const file of SETTINGS) {
    try {
      const text = own(main, file, notes)
      if (text === null) continue
      const said = (JSON.parse(text) as { worktree?: { symlinkDirectories?: unknown } } | null)?.worktree?.symlinkDirectories
      if (said === undefined) continue
      if (!Array.isArray(said) || !said.every((s) => typeof s === 'string')) notes.push(`${file}: worktree.symlinkDirectories is not a list of names, so none of it is linked`)
      else all.push(...(said as string[]))
    } catch (e) {
      // A parser's message can quote the file, and settings can hold keys.
      notes.push(`${file} could not be read: ${e instanceof SyntaxError ? 'it is not JSON' : message(e)}`)
    }
  }
  return [...new Set(all)]
}

// ---------- bringing ----------

// `inner`: the repository's worktrees that are inside the main checkout, from its top.
type Place = { main: string; at: string; inner: string[]; git: Git }

// A named folder as the disk spells it, from the main checkout's top. It throws with why it is not linked.
function linkable({ main, inner, git }: Place, name: string): string {
  const parts = name.split(WINDOWS ? /[\\/]+/ : /\/+/).filter((part) => part && part !== '.')
  if (path.isAbsolute(name) || (WINDOWS && /^[a-z]:/i.test(name)) || parts.includes('..')) throw new Error('it leads outside the main checkout')
  if (!parts.length) throw new Error('it names no folder in the main checkout')
  const spelled = parts.join('/')
  const link = linkOn(main, spelled)
  if (link !== null) throw new Error(`${link} is itself a link${leads(main, link)}`)
  const stat = there(path.join(main, spelled))
  if (!stat) throw new Error('it is not in the main checkout')
  if (!stat.isDirectory()) throw new Error('it is not a folder')
  const rel = slashes(path.relative(main, realOf(path.join(main, spelled))))
  if (isGit(rel)) throw new Error("git's own folder never goes along")
  const worktree = [OWN_WORKTREES, ...inner].find((w) => under(w, rel) || (under(rel, w) && there(path.join(main, w))))
  if (worktree !== undefined) throw new Error(`other worktrees are in ${worktree}`)
  if (!ignoredOf(git, main, [rel]).length) throw new Error('git does not ignore it')
  return rel
}

function makeLink({ main, at, git }: Place, rel: string, out: Brought): void {
  const [target, dest] = [path.join(main, rel), path.join(at, rel)]
  const link = linkOn(at, upOf(rel))
  if (link !== null) throw new Error(`${link} is a link in the step's folder`)
  const file = linksFile(git, at)
  const links = readLinks(file)
  const mine = links.find((l) => fold(l.path) === fold(rel))
  if (there(dest)) {
    out.left.push(rel)
    if (!mine || !isOurs(at, mine)) out.notes.push(`${rel} was in the step's folder already and is no link of this command's: it is left as it is`)
    return
  }
  if (trackedIn(git, at).some((f) => under(rel, f))) throw new Error("git tracks files in it on this branch, and they were taken out of the step's folder")
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  // Written down first: a link that nobody knows of would never be taken off.
  const others = links.filter((l) => l !== mine)
  writeLinks(file, [...others, { path: rel, target }])
  let made = false
  try {
    fs.symlinkSync(target, dest, WINDOWS ? 'junction' : 'dir')
    made = true
    // Where git takes a link for a file, a rule for a folder (`cache/`) does not match it, and this branch
    // may have no rule for it at all.
    const ignored = (): boolean => ignoredOf(git, at, [rel]).length > 0
    if (!ignored()) {
      const entry = excludeRun(at, rel, 'link')
      if (!ignored()) throw new Error('it would show as a change on this branch, so it was taken off again')
      if (entry) out.notes.push(`added ${entry} to git's info/exclude, so that the link does not show as a change`)
    }
  } catch (e) {
    if (made) fs.unlinkSync(dest)
    writeLinks(file, others)
    throw e
  }
  out.linked.push(rel)
}

function copyFiles({ main, at, inner, git }: Place, links: string[], out: Brought): void {
  if (own(main, INCLUDE_FILE, out.notes) === null) return
  // Git reads the patterns: first what is not tracked and matches this file alone, then which of those its
  // own rules ignore. One question cannot ask for both, since two sets of excludes add up.
  const listed = nul(answer(git(main, ['ls-files', '-z', '--others', '--ignored', `--exclude-from=${INCLUDE_FILE}`]), `what ${INCLUDE_FILE} names`))
  const found = ignoredOf(git, main, listed.filter((f) => !isGit(f) && !links.some((l) => under(l, f))))
  const known = new Map<string, boolean>()
  const saidLinks = new Set<string>()
  const files: string[] = []
  for (const f of found) {
    const link = linkOn(main, f, known)
    if (link !== null) {
      if (!saidLinks.has(link)) out.notes.push(`${link} is a link${leads(main, link)}: it is not followed and not copied`)
      saidLinks.add(link)
    } else if (f.endsWith('/')) {
      // Git names a repository in the checkout by its folder alone, and does not look into it.
      out.notes.push(`${f.slice(0, -1)} is a worktree or a repository of its own: it is not copied`)
    } else if (![OWN_WORKTREES, ...inner].some((w) => under(w, f))) files.push(f)
  }

  const tracked = new Set(files.length ? trackedIn(git, at).map(fold) : [])
  const knownAt = new Map<string, boolean>()
  const missing: string[] = []
  for (const f of files) {
    const link = linkOn(at, upOf(f), knownAt)
    if (link !== null) out.notes.push(`${f} is not copied: ${link} is a link in the step's folder`)
    else if (there(path.join(at, f))) out.left.push(f)
    else if (tracked.has(fold(f))) out.notes.push(`${f} is not copied: git tracks it on this branch, and it was taken out of the step's folder`)
    else missing.push(f)
  }
  const bytes = missing.length > MAX_FILES ? 0 : missing.reduce((sum, f) => sum + (there(path.join(main, f))?.size ?? 0), 0)
  if (missing.length > MAX_FILES || bytes > MAX_BYTES) {
    const much = missing.length > MAX_FILES ? `${missing.length.toLocaleString('en-US')} files` : `${Math.ceil(bytes / 1024 / 1024).toLocaleString('en-US')} MB`
    out.notes.push(`nothing was copied: ${INCLUDE_FILE} names ${much}, and the limit is ${MAX_FILES.toLocaleString('en-US')} files and ${MAX_BYTES / 1024 / 1024} MB. Name a large folder in worktree.symlinkDirectories in ${SETTINGS[0]}, so that it is linked`)
    return
  }

  let copied: string[] = []
  for (const f of missing) {
    try {
      if (!there(path.join(main, f))?.isFile()) throw new Error('it is not a plain file')
      fs.mkdirSync(path.dirname(path.join(at, f)), { recursive: true })
      fs.copyFileSync(path.join(main, f), path.join(at, f), fs.constants.COPYFILE_EXCL)
      copied.push(f)
    } catch (e) {
      out.notes.push(`${f} is not copied: ${message(e)}`)
    }
  }
  // Again after each taking away: a copied .gitignore has rules of its own.
  while (copied.length) {
    const got = git(at, ['status', '--porcelain', '-z', '--untracked-files=all'])
    if (!got.ok) {
      out.notes.push(`whether what was copied shows as a change could not be asked of git: ${got.err}`)
      break
    }
    const shown = new Set(nul(got.out).filter((l) => l.startsWith('?? ')).map((l) => l.slice(3)))
    const unclean = copied.filter((f) => shown.has(f))
    if (!unclean.length) break
    for (const f of unclean) {
      fs.rmSync(path.join(at, f))
      out.notes.push(`${f} would show as a change, since this branch does not ignore it: it was taken away again`)
    }
    copied = copied.filter((f) => !shown.has(f))
  }
  out.copied.push(...copied)
}

// No list is longer than LISTED; what was left out of one is counted in a note.
function short(out: Brought): Brought {
  const counts = (['copied', 'linked', 'left'] as const).filter((k) => out[k].length > LISTED).map((k) => `${k}: ${out[k].length.toLocaleString('en-US')} in all, and ${LISTED} are listed`)
  const notes = [...counts, ...out.notes]
  const cut = notes.length > LISTED ? [...notes.slice(0, LISTED - 1), `${notes.length - LISTED + 1} more notes are not listed`] : notes
  return { copied: out.copied.slice(0, LISTED), linked: out.linked.slice(0, LISTED), left: out.left.slice(0, LISTED), notes: cut }
}

/** Brings what the project names from its main checkout into a worktree of it. It never throws. */
export function bring(o: { main: string; at: string; worktrees: string[]; env: NodeJS.ProcessEnv }): Brought {
  const out: Brought = { copied: [], linked: [], left: [], notes: [] }
  const attempt = (what: string, act: () => void): void => {
    try {
      act()
    } catch (e) {
      out.notes.push(`${what}: ${message(e)}`)
    }
  }
  const [main, at] = [realOf(o.main), realOf(o.at)]
  const inner = o.worktrees.map(realOf).filter((w) => fold(w) !== fold(main) && within(main, w)).map((w) => slashes(path.relative(main, w)))
  const p: Place = { main, at, inner, git: asker(o.env) }
  if (p.git(main, ['rev-parse', '--is-inside-work-tree']).out.trim() !== 'true') return { ...out, notes: ['the repository has no main checkout, so nothing but what git tracks is in the folder'] }

  const links: string[] = []
  for (const name of namedLinks(main, out.notes)) {
    attempt(`${name} is not linked`, () => {
      const rel = linkable(p, name)
      if (!links.some((l) => fold(l) === fold(rel))) links.push(rel)
    })
  }
  // The outer one first: what is in it comes with it.
  links.sort((a, b) => a.length - b.length)
  for (const [i, rel] of links.entries()) {
    if (!links.slice(0, i).some((l) => under(l, rel))) attempt(`${rel} is not linked`, () => makeLink(p, rel, out))
  }
  if (WINDOWS && out.linked.length) out.notes.push('before the folder is removed, take its links off with "engine folder --unlink": git worktree remove deletes what is behind them')
  attempt('nothing more was copied', () => copyFiles(p, links, out))
  attempt("whether the project's rules are in the folder is not known", () => {
    const gone = RULES.filter((f) => linkOn(main, upOf(f)) === null && there(path.join(main, f)) && !fs.existsSync(path.join(at, f)))
    for (const f of ignoredOf(p.git, main, gone)) out.notes.push(`${f} is ignored by git and is not in the step's folder, so the agent works without it. ${INCLUDE_FILE} at the top of the main checkout names what is copied`)
  })
  return short(out)
}

// ---------- taking the links off ----------

/** Takes off the links that `bring` made in this folder, and touches nothing else. */
export function unlink(folder: string, env: NodeJS.ProcessEnv): { answer: Unlinked; ok: boolean } {
  const git = asker(env)
  if (!there(folder)) throw new Error(`the folder is not there: ${folder}`)
  const at = realOf(folder)
  const top = git(at, ['rev-parse', '--show-toplevel'])
  if (!top.ok || fold(realOf(top.out.trim())) !== fold(at)) throw new Error(`it is not the top folder of a checkout: ${folder}`)
  const file = linksFile(git, at)
  const links = readLinks(file)
  const out: Unlinked = { folder, unlinked: [], left: [], notes: [] }
  const kept: Link[] = []
  for (const l of links) {
    try {
      if (isOurs(at, l)) {
        // Takes the link alone, a junction too, and fails on a real folder.
        fs.unlinkSync(path.join(at, l.path))
        out.unlinked.push(l.path)
      } else if (there(path.join(at, l.path))) {
        out.left.push(l.path)
        out.notes.push(`${l.path} is no longer the link that was made: it is left as it is`)
      }
    } catch (e) {
      kept.push(l)
      out.left.push(l.path)
      out.notes.push(`${l.path} is still linked: ${message(e)}. Do not remove the folder yet`)
    }
  }
  if (links.length) writeLinks(file, kept)
  return { answer: out, ok: kept.length === 0 }
}
