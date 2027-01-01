// What goes along into a step's folder besides what git tracks (#52, #53), named in Claude Code's own two
// places in the main checkout: `.worktreeinclude` (copied) and `worktree.symlinkDirectories` (linked).
// What could not be brought is a note. Nothing that is there is written over, and no link is gone through.
// A link made here is a true symlink, never a junction: `git worktree remove` deletes what is behind a
// junction (scripts/probes/worktree-links.mjs).

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { realOf, within } from './paths.ts'
import { excludeRun } from './preflight.ts'

// Paths are from the top, with forward slashes. `left`: files named to be copied that are there already;
// `leftLinks`: the same of folders named to be linked. In `copied` and `left` one line can stand for a
// folder: `cache/ (60 files)`.
export type Brought = { copied: string[]; linked: string[]; left: string[]; leftLinks: string[]; notes: string[] }
// The call that makes a link; a test puts its own in its place.
export type Symlink = (target: string, path: string, type: 'dir') => void

export const MAX_FILES = 2000
export const MAX_BYTES = 200 * 1024 * 1024
export const LISTED = 50
export const FOLD = 5
export const INCLUDE_FILE = '.worktreeinclude'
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
export function linkOn(root: string, rel: string, known = new Map<string, boolean>()): string | null {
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
/** What a link leads to, one step on. */
export const targetOf = (link: string): string => path.resolve(path.dirname(link), fs.readlinkSync(link).replace(/^\\\\\?\\(?=[a-z]:)/i, ''))
/** Which link this is, of all there ever were at its place: its own file id and when it was made. Null for no link. */
export function linkId(link: string): string | null {
  const stat = fs.lstatSync(link, { bigint: true, throwIfNoEntry: false })
  return stat?.isSymbolicLink() ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}` : null
}
/** Every link in a folder but for git's own, as paths from its top. None is gone through. */
export function linksIn(root: string, rel = ''): string[] {
  return fs.readdirSync(path.join(root, rel), { withFileTypes: true }).filter((e) => e.name !== '.git').flatMap((e) => {
    const at = rel ? `${rel}/${e.name}` : e.name
    return e.isSymbolicLink() ? [at] : e.isDirectory() ? linksIn(root, at) : []
  })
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

export function namedLinks(main: string, notes: string[]): string[] {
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
type Place = { main: string; at: string; inner: string[]; env: NodeJS.ProcessEnv; git: Git; symlink: Symlink }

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

function makeLink({ main, at, env, git, symlink }: Place, rel: string, out: Brought): void {
  const [target, dest] = [path.join(main, rel), path.join(at, rel)]
  const link = linkOn(at, upOf(rel))
  if (link !== null) throw new Error(`${link} is a link in the step's folder`)
  const found = there(dest)
  if (found) {
    out.leftLinks.push(rel)
    const isLink = found.isSymbolicLink()
    if (!isLink || fold(realOf(dest)) !== fold(realOf(target))) out.notes.push(`${rel} was in the step's folder already and is no link to it: it is left as it is`)
    // Node shows a junction and a symlink alike.
    if (isLink && WINDOWS) out.notes.push(`${rel} is a link that was there already, and whether it is a junction cannot be told: if it is one, git worktree remove deletes what is behind it, so take it off first`)
    return
  }
  if (trackedIn(git, at).some((f) => under(rel, f))) throw new Error("git tracks files in it on this branch, and they were taken out of the step's folder")
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  symlink(target, dest, 'dir')
  try {
    // Git takes a symlink for a file, so a rule for a folder (`cache/`) does not match it, and this branch
    // may have no rule for it at all.
    const ignored = (): boolean => ignoredOf(git, at, [rel]).length > 0
    if (!ignored()) {
      const entry = excludeRun(at, rel, 'link', env)
      const stays = entry ? `. ${entry} was added to git's info/exclude and stays there` : ''
      if (!ignored()) throw new Error(`it would show as a change on this branch, so it was taken off again${stays}`)
      if (entry) out.notes.push(`added ${entry} to git's info/exclude, so that the link does not show as a change`)
    }
  } catch (e) {
    fs.unlinkSync(dest)
    throw e
  }
  out.linked.push(rel)
}

// Git reads the patterns: what is not tracked and matches this file alone.
const NAMED = ['ls-files', '-z', '--others', '--ignored', `--exclude-from=${INCLUDE_FILE}`]

// More than FOLD files of one folder that is named as a whole are one line with their number. Every other
// file keeps its own, so that a secret that went along is said by name. With `--directory` git gives a
// folder that is named as a whole with nothing under it, and one whose files are named by a pattern with
// them. When git cannot say, every file is listed.
function folded({ main, git }: Place, files: string[]): string[] {
  if (files.length <= FOLD) return files
  const got = git(main, [...NAMED, '--directory'])
  if (!got.ok) return files
  const all = nul(got.out).sort()
  const whole = all.filter((d, i) => d.endsWith('/') && !all[i + 1]?.startsWith(d))
  const groups = new Map<string, string[]>()
  for (const f of files) {
    const key = whole.find((d) => f.startsWith(d)) ?? f
    const group = groups.get(key)
    if (group) group.push(f)
    else groups.set(key, [f])
  }
  return [...groups].flatMap(([key, group]) => (group.length > FOLD ? [`${key} (${group.length} files)`] : group))
}

function copyFiles({ main, at, inner, git }: Place, links: string[], out: Brought): void {
  if (own(main, INCLUDE_FILE, out.notes) === null) return
  // First what the file names, then which of those git's own rules ignore. One question cannot ask for
  // both, since two sets of excludes add up.
  const listed = nul(answer(git(main, NAMED), `what ${INCLUDE_FILE} names`))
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
  const held = new Set<string>()
  while (copied.length) {
    const got = git(at, ['status', '--porcelain', '-z', '--untracked-files=all'])
    if (!got.ok) {
      out.notes.push(`whether what was copied shows as a change could not be asked of git: ${got.err}`)
      break
    }
    const shown = new Set(nul(got.out).filter((l) => l.startsWith('?? ')).map((l) => l.slice(3)))
    const unclean = copied.filter((f) => shown.has(f) && !held.has(f))
    if (!unclean.length) break
    for (const f of unclean) {
      const shows = `${f} would show as a change, since this branch does not ignore it`
      try {
        fs.rmSync(path.join(at, f))
        out.notes.push(`${shows}: it was taken away again`)
      } catch (e) {
        held.add(f)
        out.notes.push(`${shows}, and could not be taken away again: ${message(e)}`)
      }
    }
    copied = copied.filter((f) => !unclean.includes(f) || held.has(f))
  }
  out.copied.push(...copied)
}

// The lists of links and the notes are no longer than LISTED, and what was left out is counted in a note.
// A list of files is never cut.
function short(out: Brought): Brought {
  const counts = (['linked', 'leftLinks'] as const).filter((k) => out[k].length > LISTED).map((k) => `${k === 'linked' ? k : 'links there already'}: ${out[k].length.toLocaleString('en-US')} in all, and ${LISTED} are listed`)
  const notes = [...counts, ...out.notes]
  const cut = notes.length > LISTED ? [...notes.slice(0, LISTED - 1), `${notes.length - LISTED + 1} more notes are not listed`] : notes
  return { ...out, linked: out.linked.slice(0, LISTED), leftLinks: out.leftLinks.slice(0, LISTED), notes: cut }
}

/** Brings what the project names from its main checkout into a worktree of it. It never throws. */
export function bring(o: { main: string; at: string; worktrees: string[]; env: NodeJS.ProcessEnv; symlink?: Symlink }): Brought {
  const out: Brought = { copied: [], linked: [], left: [], leftLinks: [], notes: [] }
  const attempt = (what: string, act: () => void): void => {
    try {
      act()
    } catch (e) {
      out.notes.push(`${what}: ${message(e)}`)
    }
  }
  const [main, at] = [realOf(o.main), realOf(o.at)]
  const inner = o.worktrees.map(realOf).filter((w) => fold(w) !== fold(main) && within(main, w)).map((w) => slashes(path.relative(main, w)))
  const p: Place = { main, at, inner, env: o.env, git: asker(o.env), symlink: o.symlink ?? fs.symlinkSync }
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
  // Without Developer Mode or an administrator's rights Windows refuses every link: that is said once.
  const refused: string[] = []
  for (const [i, rel] of links.entries()) {
    if (links.slice(0, i).some((l) => under(l, rel))) continue
    attempt(`${rel} is not linked`, () => {
      try {
        makeLink(p, rel, out)
      } catch (e) {
        if (!WINDOWS || (e as NodeJS.ErrnoException).code !== 'EPERM') throw e
        refused.push(rel)
      }
    })
  }
  if (refused.length) out.notes.push(`${refused.join(', ')} not linked: Windows makes links only with Developer Mode on (Settings, System, For developers) or as administrator. A junction is not made in its place, because git deletes what is behind one when it removes a worktree`)
  attempt('nothing more was copied', () => copyFiles(p, links, out))
  ;[out.copied, out.left] = [folded(p, out.copied), folded(p, out.left)]
  const before = out.notes.length
  attempt("whether the project's rules are in the folder is not known", () => {
    const gone = RULES.filter((f) => there(path.join(main, f)) && !fs.existsSync(path.join(at, f)))
    // Git cannot be asked about a path behind a link, and nothing is copied from there.
    for (const f of gone) {
      const link = linkOn(main, f)
      if (link !== null) out.notes.push(`${f} is not in the step's folder, so the agent works without it: ${link} is a link in the main checkout, and nothing is copied through one`)
    }
    for (const f of ignoredOf(p.git, main, gone.filter((g) => linkOn(main, g) === null))) out.notes.push(`${f} is ignored by git and is not in the step's folder, so the agent works without it. ${INCLUDE_FILE} at the top of the main checkout names what is copied`)
  })
  // First of all notes: the list of them is cut at its end.
  out.notes.unshift(...out.notes.splice(before))
  return short(out)
}
