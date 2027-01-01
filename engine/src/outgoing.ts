// What is looked for in what the engine is about to push, and the look itself. A name of the person's own
// list, or a path of this machine, cannot be taken back once it is pushed. So each push of the engine is
// asked here right before it goes (wave.ts, review.ts), and one that cannot be looked through does not go.
//
// It sees text: each commit's message, the lines it adds, the names of its files, and the branch's name. It
// does not see pictures, packed files, files kept by git LFS, or a name that is written another way.
//
// The names stay on this machine: they are in the person's file and in what a terminal prints, and nowhere
// else. A start of the page's is told their numbers (`quiet`), since what it prints is kept.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { landing, realOf, within } from './paths.ts'
import type { Then } from './wave.ts'

export const OUTGOING_FILE = 'outgoing.json'
export const OUTGOING_USAGE = 'usage: npm run engine -- outgoing [--add <text> [--except owner/repo]... | --drop <text> | --private owner/repo | --not-private owner/repo | --folder-ok owner/repo | --not-folder-ok owner/repo | --repo <dir>]'
const COMMAND = 'npm run engine -- outgoing'

// ---------- the person's own list ----------
// `private`: repositories that are looked through for nothing. `folder`: those where the checkout's own folder may be named.
export type Listed = { names: Array<{ text: string; except: string[] }>; private: string[]; folder: string[] }
export type ListRead = { file: string; exists: boolean; list: Listed; problem: string | null }

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const isRepo = (v: unknown): v is string => typeof v === 'string' && /^[\w.-]+\/[\w.-]+$/.test(v)
const isName = (v: unknown): v is string => typeof v === 'string' && /[\p{L}\p{N}]/u.test(v)
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

// Why a file's content is no list. It never says what is in it. A key that is not known is refused too: a
// misspelled one would hold names that nobody looks for.
function wrong(v: unknown): string | null {
  if (!isObject(v)) return 'it is not an object'
  if (Object.keys(v).some((k) => !['names', 'private', 'folder'].includes(k))) return 'it has a key that is not names, private or folder'
  for (const k of ['private', 'folder']) {
    const all = v[k]
    if (all !== undefined && !(Array.isArray(all) && all.every(isRepo))) return `${k} is not a list of repositories as owner/repo`
  }
  if (v.names === undefined) return null
  if (!Array.isArray(v.names)) return 'names is not a list'
  for (const [i, n] of (v.names as unknown[]).entries()) {
    if (!isObject(n) || !isName(n.text)) return `name ${i + 1} has no text with a letter or a digit in it`
    if (Object.keys(n).some((k) => k !== 'text' && k !== 'except')) return `name ${i + 1} has a key that is neither text nor except`
    if (n.except !== undefined && !(Array.isArray(n.except) && n.except.every(isRepo))) return `the except of name ${i + 1} is not a list of repositories as owner/repo`
  }
  return null
}

export function readList(data: string): ListRead {
  const file = path.join(data, OUTGOING_FILE)
  const none: Listed = { names: [], private: [], folder: [] }
  const damaged = (why: string): ListRead => ({ file, exists: true, list: none, problem: `the list of what may not go out cannot be read, so nothing is pushed: ${why}. Mend ${file}` })
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  } catch (e) {
    const { code } = e as { code?: string }
    return code === 'ENOENT' ? { file, exists: false, list: none, problem: null } : damaged(`the file cannot be opened (${code ?? 'no reason'})`)
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    // Node's own words for this have a piece of the file in them.
    return damaged('it is not JSON')
  }
  const why = wrong(json)
  if (why) return damaged(why)
  const { names = [], private: hidden = [], folder = [] } = json as { names?: Array<{ text: string; except?: string[] }>; private?: string[]; folder?: string[] }
  return { file, exists: true, list: { names: names.map((n) => ({ text: n.text, except: n.except ?? [] })), private: hidden, folder }, problem: null }
}

// ---------- how a name and a path are found ----------
// `name`: its number in the list, null for a path. `says`: what it is, as a terminal prints it. The home folder's path
// is let through nowhere.
type Want = { name: number | null; says: string; re: RegExp }
const [HOME, MAIN] = ['the path of your home folder', "the path of this checkout's main folder"]

const escaped = (s: string): string => s.replace(/[^\p{L}\p{N}\p{M}]/gu, (c) => `\\u{${(c.codePointAt(0) as number).toString(16)}}`)

// The words of a name, as they are parted by a space, a dash, an underscore or a new capital.
const wordsIn = (text: string): string[] => text.normalize('NFC').split(/[\s_\p{Pd}]+|(?<=[\p{Ll}\p{N}])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/u).filter(Boolean)
// What may stand between two of them: also the marks a comment or a quote begins its next line with. A line's end is
// in one of these ways alone, so a long run of them is read once.
const BETWEEN = '(?:[^\\S\\n]|[_\\p{Pd}]|%20|\\n(?:[ \\t]*[>*#/;])*)*'
const nameRe = (text: string): RegExp => new RegExp(wordsIn(text).map(escaped).join(BETWEEN), 'giu')

// A folder's path in each way it is written: either slash, doubled or not, a drive as `C:`, `/c` or `c%3A`. And as
// Claude Code names the folder it keeps for it: the drive, two dashes, and a dash for all but letters and digits.
// Null for one that is a root alone, which is in every path.
function pathRe(dirs: string[]): RegExp | null {
  const SLASH = '(?:[\\\\/]|%5c|%2f)+'
  const ways = dirs.flatMap((dir) => {
    const parts = dir.normalize('NFC').split(/[\\/]+/).filter(Boolean)
    const drive = /^([a-z]):$/i.exec(parts[0] ?? '')?.[1]
    const rest = parts.slice(drive ? 1 : 0).map((p) => escaped(p).replaceAll('\\u{20}', '(?: |%20)')).join(SLASH)
    const dashed = parts.slice(1).map((p) => p.replace(/[^a-z0-9]/giu, (c) => `(?:${escaped(c)}|-)`)).join('-')
    return rest ? [`${drive ? `${drive}(?::|%3a)?` : ''}${SLASH}${rest}`, ...(drive ? [`${drive}--${dashed}`] : [])] : []
  })
  return ways.length ? new RegExp(ways.join('|'), 'giu') : null
}

// Whether a word may begin or end right before t[i]. A new capital begins one, and so does what follows
// capitals (`ACMEtools`). Letters with no case (`\p{Lo}`) are in no longer word here: many of their scripts
// put no space between words. An escape (`\n`, `%2F`) is over where it ends: its letter is of no word.
const [WORD, UPPER, LOWER, DIGIT] = [/[\p{Lu}\p{Ll}\p{Lt}\p{Lm}\p{M}\p{N}]/u, /[\p{Lu}\p{Lt}]/u, /\p{Ll}/u, /\p{N}/u]
function edge(t: string, i: number): boolean {
  if (/(?:\\[a-z]|%[0-9a-f]{2})$/i.test(t.slice(Math.max(0, i - 3), i))) return true
  const [a, b] = [t[i - 1] ?? '', t[i] ?? '']
  if (!WORD.test(a) || !WORD.test(b) || DIGIT.test(a) !== DIGIT.test(b)) return true
  return UPPER.test(b) ? !UPPER.test(a) || LOWER.test(t[i + 1] ?? '') : UPPER.test(a) && UPPER.test(t[i - 2] ?? '')
}

// One for each want and line. `span`: the whole lines it stands on.
type Hit = { want: Want; line: number; span: string }
function hitsIn(texts: string[], wants: Want[]): Hit[] {
  const out: Hit[] = []
  const all = texts.map((x) => x.normalize('NFC'))
  for (const want of wants) {
    const lines = new Set<number>()
    for (const t of all) {
      let [line, at, next] = [1, 0, t.indexOf('\n')]
      want.re.lastIndex = 0
      for (let m = want.re.exec(t); m; m = want.re.exec(t)) {
        const [from, to] = [m.index, m.index + m[0].length]
        want.re.lastIndex = from + 1
        if (!edge(t, from) || !edge(t, to)) continue
        for (; next >= 0 && next < from; next = t.indexOf('\n', at)) [line, at] = [line + 1, next + 1]
        if (lines.has(line)) continue
        lines.add(line)
        const end = t.indexOf('\n', to)
        out.push({ want, line, span: t.slice(at, end < 0 ? t.length : end).replaceAll('\r', '') })
      }
    }
  }
  return out
}

// The hits that stand on lines a commit adds: a line that a parent has as often is not one.
function added(now: Hit[], before: Hit[][]): Hit[] {
  const key = (h: Hit): string => `${h.want.re.source}\n${h.span}`
  const had = before.map((hits) => {
    const n = new Map<string, number>()
    for (const h of hits) n.set(key(h), (n.get(key(h)) ?? 0) + 1)
    return n
  })
  return now.filter((h) => {
    const old = had.filter((n) => (n.get(key(h)) ?? 0) > 0)
    for (const n of old) n.set(key(h), (n.get(key(h)) as number) - 1)
    return !old.length
  })
}

// ---------- git ----------
// What stops the look: `message` is fixed words and the checkout's folder, and `detail` may hold a name.
class NotKnown extends Error {
  detail: string
  constructor(why: string, detail = '') {
    super(why)
    this.detail = detail
  }
}

export type Git = (args: string[], input?: string[]) => Buffer
// Objects as they are pushed, whatever `git replace` shows in their place, and none is fetched for the look.
export const gitIn = (cwd: string): Git => (args, input) => {
  const got = spawnSync('git', ['--no-replace-objects', ...args], { cwd, input: input ? `${input.join('\n')}\n` : '', env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, maxBuffer: Infinity, timeout: 300_000, windowsHide: true })
  if (got.status !== 0) throw new NotKnown(`git ${args[0]} failed`, String(got.error?.message ?? got.stderr).trim())
  return got.stdout
}
const UNREAD = 'what git said cannot be read, or is not all of it'
// Each line that git says ends as a line does: one that is cut short is none.
function linesOf(b: Buffer): string[] {
  if (b.length && b.at(-1) !== 10) throw new NotKnown(UNREAD)
  return b.toString('utf8').split(/\r?\n/).filter(Boolean)
}

// The machine and the owner/repo of an https or ssh address, as they are written there. Null for any other address.
function partsOf(url: string): { host: string; repo: string } | null {
  const m = /^(?:https?|ssh):\/\/(?:[^/@]*@)?([^/:]+)(?::\d+)?\/+(.+)$/i.exec(url) ?? (url.includes('://') ? null : /^(?:[^/@:]*@)?([^/\\:@]{2,}):\/*(.+)$/.exec(url))
  const [host, repo] = [m?.[1], m?.[2]?.replace(/\/+$/, '').replace(/\.git$/i, '')]
  return host && isRepo(repo) ? { host, repo } : null
}
// The same in small letters, to be compared.
function placeIn(url: string): { host: string; repo: string } | null {
  const p = partsOf(url)
  return p && { host: p.host.toLowerCase(), repo: p.repo.toLowerCase() }
}
export const repoOf = (url: string): string | null => placeIn(url)?.repo ?? null

// Which repository a push of origin's goes to, by the address it is pushed to: null for more than one, or for
// one that names none, and then nothing is excepted. `read`: that is also where origin is read from, so what is
// known here of origin is of that place.
function originOf(git: Git): { origin: string | null; read: boolean } {
  const urls = (how: string[]): string[] => {
    let said: Buffer
    try {
      said = git(['remote', 'get-url', ...how, 'origin'])
    } catch {
      throw new NotKnown('there is no remote named origin')
    }
    return linesOf(said)
  }
  const [to, ...more] = urls(['--push', '--all'])
  // One address too few would be taken for the only one.
  if (linesOf(git(['remote', '-v'])).filter((l) => /^origin\t.* \(push\)$/.test(l)).length !== more.length + 1) throw new NotKnown(UNREAD)
  const from = urls([])[0]
  if (!to || !from || more.length) return { origin: null, read: false }
  const key = (url: string): string => {
    const p = placeIn(url)
    return p ? `${p.host} ${p.repo}` : url
  }
  return { origin: repoOf(to), read: key(to) === key(from) }
}

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
type Commit = { sha: string; parents: number }
// The commits to look through, and what they are, in words. For a pull request it is each one that is not in its
// base: gh tells their words, also of those that a push before this one put on origin. With no `then`, that where
// a base is known. Where nothing is known of the place it is pushed to, it is the whole history.
function commitsOf(git: Git, o: Going, read: boolean): { commits: Commit[]; of: string } {
  // How many they are is a question of its own, and the last one is the one that is pushed.
  const list = (...not: Ref[]): Commit[] => {
    const of = [o.sha, ...not.map((r) => `^${r.id}`)]
    const all = linesOf(git(['rev-list', '--reverse', '--topo-order', '--parents', '--stdin'], of)).map((l) => l.split(' '))
    if (String(all.length) !== linesOf(git(['rev-list', '--count', '--stdin'], of))[0] || all.some((ids) => !ids.every((id) => COMMIT.test(id))) || (all.length && all.at(-1)?.[0] !== o.sha)) throw new NotKnown(UNREAD)
    return all.map(([sha, ...parents]) => ({ sha: sha as string, parents: parents.length }))
  }
  const whole = (): { commits: Commit[]; of: string } => ({ commits: list(), of: 'of its whole history, since what is there already cannot be told' })
  if (!read) return whole()
  const known = refsOf(git)
  if (!known.length && o.then !== 'pr') return whole()
  const into = o.then === 'push' ? 'none' : baseOf(o.repo, known, o.onto)
  if (typeof into === 'string' && o.then === 'pr') throw new NotKnown(into)
  const base = typeof into === 'string' ? undefined : into
  const have = o.ask ? stillThere(git, base ? [base] : known, base !== undefined) : base ? [base] : known
  if (!base) return have.length ? { commits: list(...have), of: 'that origin does not have' } : whole()
  if (!have.length) throw new NotKnown(`the branch a pull request goes into is not known here as origin has it now. Ask origin: git -C "${o.repo}" fetch origin`)
  return { commits: list(...have), of: `that ${base.name.replace('refs/remotes/', '')} does not have` }
}

// A branch of origin as it is known here. `to`: the one that origin's HEAD stands for.
type Ref = { id: string; name: string; to: string | undefined }
const REMOTE = 'refs/remotes/origin/'
const refsOf = (git: Git): Ref[] =>
  linesOf(git(['for-each-ref', '--format=%(objectname) %(refname) %(symref)', REMOTE])).map((l) => {
    const [id, name, to] = l.split(' ') as [string, string, string | undefined]
    return { id, name, to }
  })

// The branch of origin that a pull request goes into, as it is known here, or in words that none is and what mends it.
function baseOf(repo: string, known: Ref[], onto?: string): Ref | string {
  const into = onto ? `${REMOTE}${onto}` : known.find((r) => r.name === `${REMOTE}HEAD`)?.to
  const ask = `Ask origin: git -C "${repo}"`
  if (!known.length) return `no branch of origin is known here to open a pull request into. ${ask} fetch origin. Where it has none yet, push the one it is to go into first`
  return known.find((r) => r.name === into) ?? `the branch a pull request goes into is not known here. ${ask} remote set-head origin --auto`
}

// Why no pull request can be opened, or null: asked for itself, since a repository of the private list, or one that is
// pushed elsewhere than it is read from, is looked through against no base. `branch`: the one that would be pushed for
// it, which is never the one it goes into (`own`): that push would be all of it. `git`: a test's own.
export function noBase(repo: string, branch: string, onto?: string, git: Git = gitIn(repo)): { why: string; own?: true } | null {
  try {
    const base = baseOf(repo, refsOf(git), onto)
    if (typeof base === 'string') return { why: base }
    return base.name === `${REMOTE}${branch}` ? { own: true, why: `the branch checked out is the one that a pull request would go into. Give the work a branch of its own: git -C "${repo}" switch -c <the branch>` } : null
  } catch {
    return { why: 'whether there is a branch to open a pull request into cannot be told: git does not say it' }
  }
}

// Those of `refs` that origin has now, at that very commit. One that has only moved on there is fetched, once. What is
// known here may be the last that holds somebody's work, so none is taken away, or written over by a branch that
// does not follow it. With no answer none counts, and with `must` it cannot be told.
function stillThere(git: Git, refs: Ref[], must: boolean): Ref[] {
  const there = (): Map<string, string> => new Map(linesOf(git(['ls-remote', '--heads', 'origin'])).map((l) => {
    const [id, name] = l.split('\t') as [string, string | undefined]
    return [String(name).replace('refs/heads/', REMOTE), id]
  }))
  try {
    const now = there()
    const moved = refs.filter((r) => now.has(r.name) && now.get(r.name) !== r.id).map((r) => `${r.name.replace(REMOTE, 'refs/heads/')}:${r.name}`)
    if (!moved.length) return refs.filter((r) => now.get(r.name) === r.id)
    try {
      git(['fetch', '--quiet', '--stdin', '--refmap=', '--no-tags', '--no-prune', '--no-recurse-submodules', '--no-auto-maintenance', '--no-write-fetch-head', 'origin'], moved)
    } catch {
      // So it ends too where one of them was not brought and the others were.
    }
    const then = there()
    return refsOf(git).filter((r) => refs.some((x) => x.name === r.name) && then.get(r.name) === r.id)
  } catch (e) {
    if (must) throw new NotKnown('origin did not say what it has now, so what a pull request would hold is not known', e instanceof NotKnown ? e.detail : '')
    return []
  }
}

// `blob`: null for a submodule, which holds no text of this repository. `olds`: the file in each parent.
type Change = { path: string; blob: string | null; olds: string[] }

// The files each commit changes; of a merge, those that are as in none of its parents. A renamed file is
// held against the one it was, whose lines are out already or are named with the commit that added them.
//
// Each commit is asked for twice in one question, also one that changes nothing: an answer that ends early, or that
// lacks a part between two others, is not the same twice.
function changesOf(git: Git, commits: Commit[]): Map<string, Change[]> {
  const all = new Map<string, Change[]>(commits.map((c) => [c.sha, []]))
  if (!commits.length) return all
  const twice = [...commits, ...commits]
  const said = git(['diff-tree', '--stdin', '--always', '-r', '-z', '-c', '-M', '--root', '--raw', '--no-abbrev', '--no-relative', '--ignore-submodules=none'], twice.map((c) => c.sha)).toString('utf8').split('\0')
  const half = (said.length - 1) / 2
  if (said.pop() !== '' || said.some((s, i) => s !== said[(i + half) % said.length])) throw new NotKnown(UNREAD)
  let [of, n]: [Change[] | undefined, number] = [undefined, 0]
  for (let i = 0; i < half; i++) {
    const s = said[i] as string
    if (!s.startsWith(':')) {
      if (s !== commits[n++]?.sha) throw new NotKnown(UNREAD)
      of = all.get(s)
      continue
    }
    // `:` for each parent, their modes, the mode now, their blobs, the blob now, and what became of it.
    const parents = /^:+/.exec(s)?.[0].length as number
    if (parents !== Math.max(1, commits[n - 1]?.parents ?? 0)) throw new NotKnown(UNREAD)
    const w = s.slice(parents).split(' ')
    const [mode, blob, status] = [w[parents], w[2 * parents + 1], w[2 * parents + 2]]
    if (parents === 1 && /^[RC]/.test(status ?? '')) i++
    const name = said[++i]
    if (!of || !mode || !blob || !status || !name) throw new NotKnown(UNREAD)
    if (mode === '000000') continue
    of.push({ path: name, blob: mode === '160000' ? null : blob, olds: w.slice(parents + 1, 2 * parents + 1).filter((o, k) => /[1-9a-f]/.test(o) && w[k] !== '160000') })
  }
  if (n !== commits.length) throw new NotKnown(UNREAD)
  return all
}

const LONGEST = 20 * 1024 * 1024
const AT_ONCE = 64 * 1024 * 1024
// Each object with what is in it, null for one that is too large to read.
function* objects(git: Git, oids: string[]): Generator<[string, Buffer | null]> {
  if (!oids.length) return
  const sizes = linesOf(git(['cat-file', '--batch-check'], oids)).map((l) => Number(/^[0-9a-f]+ \w+ (\d+)$/.exec(l)?.[1] ?? Number.NaN))
  if (sizes.length !== oids.length || sizes.some(Number.isNaN)) throw new NotKnown('a part of it is not in this checkout')
  let [some, sum]: [string[], number] = [[], 0]
  for (const [i, oid] of oids.entries()) {
    const size = sizes[i] as number
    if (size > LONGEST) yield [oid, null]
    else {
      some.push(oid)
      sum += size
    }
    if (!some.length || (sum < AT_ONCE && i < oids.length - 1)) continue
    const all = git(['cat-file', '--batch'], some)
    let at = 0
    for (const o of some) {
      const from = all.indexOf(10, at) + 1
      const long = Number(all.toString('latin1', at, from).trim().split(' ')[2])
      if (!from || !Number.isInteger(long) || from + long >= all.length) throw new NotKnown(UNREAD)
      yield [o, all.subarray(from, from + long)]
      at = from + long + 1
    }
    ;[some, sum] = [[], 0]
  }
}

// The first of a file, for one that is too large to read whole.
function firstOf(cwd: string, oid: string): Buffer {
  const got = spawnSync('git', ['--no-replace-objects', 'cat-file', 'blob', oid], { cwd, maxBuffer: 8192, timeout: 60_000, windowsHide: true })
  if (!got.stdout?.length) throw new NotKnown(UNREAD)
  return got.stdout
}

// ---------- what is text ----------
// Which of the two UTF-16 it is: by its first two bytes, or by every other byte being empty.
function wide(b: Buffer): 'utf-16le' | 'utf-16be' | null {
  const first = b.length > 1 ? b.readUInt16BE(0) : 0
  if (first === 0xfffe) return 'utf-16le'
  if (first === 0xfeff) return 'utf-16be'
  const head = b.subarray(0, 8000)
  let [even, odd] = [0, 0]
  for (const [i, x] of head.entries()) if (x === 0) i % 2 ? odd++ : even++
  return !even && odd > head.length / 4 ? 'utf-16le' : !odd && even > head.length / 4 ? 'utf-16be' : null
}

// A file's text, in both ways it may be meant where it is no whole UTF-8. Null for one that holds none: told
// as git tells it, by its bytes, and not by what .gitattributes calls it.
function textsOf(b: Buffer): string[] | null {
  const as = wide(b)
  if (as) {
    const t = new TextDecoder(as).decode(b)
    return t.includes('\0') ? null : [t]
  }
  if (b.subarray(0, 8000).includes(0) || b.toString('latin1', 0, 42).startsWith('version https://git-lfs.github.com/spec/')) return null
  const t = b.toString('utf8')
  return t.includes('\uFFFD') ? [t, b.toString('latin1')] : [t]
}

// What a commit itself says: its message, and any header but who made it and what it stands on. A merged
// tag's own words are in such a header.
function wordsOf(commit: Buffer): string[] {
  return (textsOf(commit) ?? [commit.toString('latin1')]).map((t) => {
    const end = t.indexOf('\n\n')
    const heads = t.slice(0, end < 0 ? t.length : end).split(/\n(?! )/).filter((h) => !/^(?:tree|parent|author|committer|gpgsig|gpgsig-sha256) /.test(h))
    return `${heads.join('\n').replace(/^ tagger .*$/m, '')}\n\n${end < 0 ? '' : t.slice(end + 2)}`
  })
}

// ---------- the look ----------
// `at`: where it is, as a terminal prints it, and `quiet` with no name in it.
type Place = { at: string; quiet: string; want: Want }
// `then`: what the push is for, null for a look alone. `onto`: the branch its pull request goes into, where that is
// not origin's default. `ask`: right before a push, which needs origin anyway: what it has now is asked for.
export type Going = { repo: string; sha: string; branch: string; then?: Then | null; onto?: string | undefined; ask?: boolean }
export type Looked = Going & { origin: string | null; commits: number; of: string; unread: number; unreadIn: string[] } & (
  | { is: 'clean' }
  | { is: 'private' }
  | { is: 'found'; places: Place[] }
  | { is: 'not known'; why: string; detail: string }
)
const BRANCH = "the branch's name"

// Nothing that a file's name holds moves the cursor of a terminal.
const plain = (s: string): string => s.replace(/\p{C}/gu, '?')

function wantsOf(git: Git, list: Listed, origin: string | null): Want[] {
  const names = list.names.flatMap((n, i): Want[] => (origin && n.except.some((e) => same(e, origin)) ? [] : [{ name: i + 1, says: JSON.stringify(plain(n.text)), re: nameRe(n.text) }]))
  const main = linesOf(git(['worktree', 'list', '--porcelain']))[0]?.replace(/^worktree /, '')
  if (!main) throw new NotKnown('the main folder of this checkout cannot be told')
  const home = os.homedir()
  const folders: Array<[string, string]> = [[HOME, home]]
  const named = origin !== null && list.folder.some((f) => same(f, origin))
  if (!named && !within(home, main) && !within(realOf(home), realOf(main))) folders.push([MAIN, main])
  return [...names, ...folders.flatMap(([says, dir]): Want[] => {
    const re = pathRe([...new Set([dir, realOf(dir)])])
    return re ? [{ name: null, says, re }] : []
  })]
}

// Looks through all that a push of `sha` as `branch` would put on origin, and its pull request with it: each
// commit by itself, since one that adds a name and one that takes it out again both go out. It
// never throws: what cannot be looked through is `not known`. `git`: a test's own.
export function lookThrough(o: Going & { data: string; git?: Git }): Looked {
  const got = { repo: o.repo, sha: o.sha, branch: o.branch, origin: null as string | null, commits: 0, of: '', unread: 0, unreadIn: [] as string[] }
  try {
    const git = o.git ?? gitIn(o.repo)
    const { list, problem } = readList(o.data)
    if (problem) throw new NotKnown(problem)
    if (!COMMIT.test(o.sha) || !o.branch) throw new NotKnown('the commit or its branch cannot be read')
    const { origin, read: isRead } = originOf(git)
    got.origin = origin
    if (list.private.some((p) => origin !== null && same(p, origin))) return { ...got, is: 'private' }
    const wants = wantsOf(git, list, origin)
    const { commits, of } = commitsOf(git, o, isRead)
    Object.assign(got, { commits: commits.length, of })

    const words = new Map<string, Hit[]>()
    for (const [sha, b] of objects(git, commits.map((c) => c.sha))) {
      if (!b) throw new NotKnown(`the message of commit ${sha.slice(0, 12)} is too large to look through`)
      words.set(sha, hitsIn(wordsOf(b), wants))
    }
    const changes = changesOf(git, commits)
    const all = [...changes].flatMap(([sha, cs]) => cs.map((c) => ({ ...c, sha })))
    const hits = new Map<string, Hit[]>()
    const unread = new Set<string>()
    const read = (oids: Array<string | null>, large: (oid: string) => void): void => {
      for (const [oid, b] of objects(git, [...new Set(oids)].filter((x): x is string => x !== null && !hits.has(x)))) {
        const texts = b && textsOf(b)
        if (!b) large(oid)
        else if (!texts) unread.add(oid)
        hits.set(oid, texts ? hitsIn(texts, wants) : [])
      }
    }
    read(all.map((c) => c.blob), (oid) => {
      const c = all.find((x) => x.blob === oid)
      if (textsOf(firstOf(o.repo, oid))) throw new NotKnown(`a file is over ${LONGEST / 1024 / 1024} MB, which is too large to look through`, `commit ${c?.sha.slice(0, 12)}, ${plain(String(c?.path))}`)
      unread.add(oid)
    })
    got.unread = unread.size
    got.unreadIn = [...new Set(all.filter((c) => c.blob && unread.has(c.blob)).map((c) => plain(c.path)))]
    // Of an old one that is too large nothing is known, so each line of the new one counts as added.
    read(all.filter((c) => c.blob && hits.get(c.blob)?.length).flatMap((c) => c.olds), () => {})

    const places: Place[] = []
    for (const { sha } of commits) {
      const at = `commit ${sha.slice(0, 12)}`
      for (const want of new Set(words.get(sha)?.map((h) => h.want))) places.push({ at: `${at}, its message`, quiet: `${at}, its message`, want })
      for (const c of changes.get(sha) ?? []) {
        const named = hitsIn([c.path], wants)
        const file = plain(c.path)
        for (const { want } of named) places.push({ at: `${at}, the name of ${file}`, quiet: `${at}, the name of a file`, want })
        if (!c.blob) continue
        for (const h of added(hits.get(c.blob) as Hit[], c.olds.map((old) => hits.get(old) ?? []))) places.push({ at: `${at}, ${file} line ${h.line}`, quiet: `${at}, ${named.length ? 'that file' : file} line ${h.line}`, want: h.want })
      }
    }
    for (const { want } of hitsIn([o.branch], wants)) places.push({ at: BRANCH, quiet: BRANCH, want })
    return places.length ? { ...got, is: 'found', places } : { ...got, is: 'clean' }
  } catch (e) {
    return { ...got, is: 'not known', ...(e instanceof NotKnown ? { why: e.message, detail: e.detail } : { why: 'the look itself failed', detail: String(e) }) }
  }
}

// ---------- what is said of it ----------
const MOST = 20
const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`
// Of a look that is not right before a push.
const NOT_ASKED = 'origin was not asked: this goes by what is known here of it, which git fetch origin brings up to date'
const wantSays = (w: Want, quiet: boolean): string => (quiet && w.name !== null ? `name ${w.name} of your list` : w.says)

// `quiet`: which files were not read is not said, only how many.
export function seenLine(l: Looked, quiet: boolean): string {
  if (l.is === 'private') return 'what goes out was not looked through: this repository is on your private list'
  const some = quiet ? [] : l.unreadIn.slice(0, 5)
  const files = some.length ? `: ${some.join(', ')}${l.unreadIn.length > some.length ? ` and ${l.unreadIn.length - some.length} more` : ''}` : ''
  return `looked through what goes out for your names and paths: ${count(l.commits, 'commit')} ${l.of}, and the branch's name${l.unread ? `. Not read, but for the name: ${count(l.unread, 'file')} with no text in it that can be read${files}` : ''}`
}

// What is kept of a start of the page's, and of a look, names no repository, folder or base that has a listed name in
// it: what stands for it is there instead, and where it is told. `text`: one line. `lines`: with that said behind them.
// Where the list cannot be read none of the three is said.
export function hushed(repo: string, data: string): { text: (s: string) => string; lines: (all: string[]) => string[] } {
  const { list, problem } = readList(data)
  const names = list.names.map((n, i): Want => ({ name: i + 1, says: '', re: nameRe(n.text) }))
  const listed = (s: string): boolean => problem !== null || hitsIn([s], names).length > 0
  const said = (args: string[]): string[] => {
    try {
      return linesOf(gitIn(repo)(args))
    } catch {
      return []
    }
  }
  const exact = (s: string): string => s.replace(/[^\p{L}\p{N}]/gu, '\\$&')
  const pairs: Array<[RegExp, string]> = []
  if (listed(repo)) pairs.push([new RegExp(exact(repo), 'gi'), '<the checkout>'])
  for (const url of new Set([...said(['remote', 'get-url', '--push', '--all', 'origin']), ...said(['remote', 'get-url', 'origin'])])) {
    // As it is written there, since a capital can be what parts a name from the rest.
    const p = partsOf(url)
    for (const name of p ? [p.repo, p.host] : [url]) if (listed(name)) pairs.push([new RegExp(exact(name), 'gi'), '<this repository>'])
  }
  const base = said(['symbolic-ref', '--short', `${REMOTE}HEAD`])[0]?.replace(/^origin\//, '')
  if (base && listed(base)) pairs.push([new RegExp(`(?<=origin/|--base ["']?)${exact(base)}(?![\\w/.-])`, 'g'), '<the base>'])
  const text = (s: string): string => pairs.reduce((t, [re, as]) => t.replace(re, () => as), s)
  const where: Array<[string, string]> = [
    ['<this repository>', `which repository that is: git -C "${text(repo)}" remote get-url --push origin`],
    ['<the base>', `which branch the base is: git -C "${text(repo)}" symbolic-ref ${REMOTE}HEAD`],
    ['<the checkout>', '<the checkout> is the folder that this start names as its repo'],
  ]
  return { text, lines: (all) => {
    const out = all.map(text)
    for (const [as, told] of where) if (out.some((l) => l.includes(as))) out.push(told)
    return out
  } }
}

// Why it does not go out, and each place. Null when it may. `quiet`: with no name.
export function heldBack(l: Looked, quiet: boolean): { why: string; lines: string[] } | null {
  if (l.is === 'clean' || l.is === 'private') return null
  if (l.is === 'not known') return { why: `what would go out could not be looked through: ${l.why}`, lines: l.detail && !quiet ? [`  ${l.detail}`] : [] }
  const more = l.places.length - MOST
  return {
    why: `what would go out holds what is not to leave this machine, in ${count(l.places.length, 'place')}`,
    lines: [...l.places.slice(0, MOST).map((p) => `  ${quiet ? p.quiet : p.at}: ${wantSays(p.want, quiet)}`), ...(more > 0 ? [`  and ${more} more`] : []), seenLine(l, quiet)],
  }
}

// What to do about it. `byHand`: the commands that push it, given the branch as it is to be printed. `none`: it is
// held back too since there is no branch to open its pull request into.
export function whatThen(l: Looked, quiet: boolean, byHand: (branch: string) => string[], none = false): string[] {
  if (!none && (l.is === 'clean' || l.is === 'private')) return []
  const places = l.is === 'found' ? l.places : []
  const again = `${COMMAND} --repo "${l.repo}"`
  const out = [`the work is done and committed here, and was not sent. This is kept ${quiet ? 'in what this start printed, which the inbox keeps for 14 days, and nowhere else' : 'nowhere but above'}. To look through the branch as it is by then, which is free and asks origin nothing, so it may say other than this: ${again}`]
  if (l.is === 'not known') out.push('to have it looked through, mend that first')
  out.push(...waysOn(l, quiet), `if it may go out as it is, push it by hand, which is free. In ${l.repo}:`, ...byHand(places.some((p) => p.at === BRANCH) && quiet ? '<the branch>' : l.branch).map((c) => `  ${c}`))
  return out
}

// How what was found is taken out, or let through.
function waysOn(l: Looked, quiet: boolean): string[] {
  const places = l.is === 'found' ? l.places : []
  const names = new Map(places.slice(0, MOST).map((p) => [p.want.name, p.want]))
  names.delete(null)
  const out: string[] = []
  if (places.some((p) => p.at !== BRANCH)) out.push('to take it out, rewrite the commits: each goes out as it is, so one more that removes it does not help')
  if (places.some((p) => p.at === BRANCH)) out.push('to take it out of the branch, give it another name')
  for (const w of names.values()) {
    // Only a plain text is put into a command that is to be copied.
    const text = quiet || !/^"[\p{L}\p{N} ._'+-]+"$/u.test(w.says) ? `<name ${w.name}>` : w.says
    out.push(`where ${wantSays(w, quiet)} may be public:`, ...(l.origin ? [`  in ${l.origin}: ${COMMAND} --add ${text} --except ${l.origin}`] : []), `  everywhere: ${COMMAND} --drop ${text}`)
  }
  if (quiet && names.size) out.push(`which name that is: ${COMMAND}`)
  if (l.origin && places.some((p) => p.want.says === MAIN)) out.push("where this checkout's folder may be named:", `  in ${l.origin}: ${COMMAND} --folder-ok ${l.origin}`)
  return out
}

const saidIn = (repo: string, args: string[]): string => {
  try {
    return linesOf(gitIn(repo)(args))[0] ?? ''
  } catch {
    return ''
  }
}
const branchIn = (repo: string): string => saidIn(repo, ['branch', '--show-current'])
// The branch that is checked out there now, as its push would be. It asks nobody.
function lookHere(repo: string, data: string, then: Then | null): Looked {
  return lookThrough({ repo, sha: saidIn(repo, ['rev-parse', '--verify', 'HEAD^{commit}']), branch: branchIn(repo), data, then })
}

// Why a launch with --then is not to start: there is no branch to open a pull request into, or from, or what is on it
// already could not go out, and the run would be paid for first. It is kept with the look and with the refusal, so no
// name is in it.
export function atLaunch(repo: string, data: string, then: Then): string[] {
  const hush = hushed(repo, data)
  const says = (why: string): string => hush.lines([`--then ${then} would push nothing: ${why}. A start without --then goes`]).join('. ')
  const none = then === 'pr' ? noBase(repo, branchIn(repo)) : null
  const l = lookHere(repo, data, none ? null : then)
  const held = heldBack(l, true)
  const out = none ? [says(none.why)] : []
  if (!held) return out
  const free = `which is free: ${COMMAND} --repo "${repo}"`
  let why = held.why
  if (l.is === 'found') {
    const some = l.places.slice(0, 3).map((p) => `${p.quiet}: ${wantSays(p.want, true)}`)
    if (l.places.length > some.length) some.push(`and ${l.places.length - some.length} more`)
    why = `what is on the branch already holds what is not to leave this machine, in ${count(l.places.length, 'place')} (${some.join('; ')}). By what is known here of origin, which was not asked. To see each and what to do about it, ${free}`
  } else if (l.is === 'not known' && l.detail) why += `. To see more of it, ${free}`
  return [...out, says(why)]
}

// What a look at a launch with --then says of it: how many names, never which.
export function noteOf(data: string, repo: string): string {
  const { list } = readList(data)
  let origin: string | null = null
  try {
    ;({ origin } = originOf(gitIn(repo)))
  } catch {
    // The push says so.
  }
  const here = (all: string[]): boolean => origin !== null && all.some((x) => same(x, origin))
  if (here(list.private)) return 'what goes out is not looked through before it is pushed: this repository is on your private list'
  const n = list.names.filter((x) => !here(x.except)).length
  const [names, none] = list.names.length ? [`${count(n, 'name')} of your list and `, ''] : ['', `. You have no list of names, so only these paths are looked for: ${COMMAND} --add <text>`]
  const paths = here(list.folder) ? HOME : "the paths of your home folder and of this checkout's main folder"
  return `what goes out is looked through before it is pushed, for ${names}${paths}: with one found, nothing is pushed. What is on the branch now is looked through already. There ${NOT_ASKED}${none}`
}

// The push of one commit and nothing beside it: no tag and no submodule goes along that nobody looked
// through, whatever git's own settings say.
export const pushArgs = (sha: string, branch: string): string[] => ['push', '--no-follow-tags', '--recurse-submodules=no', 'origin', `${sha}:refs/heads/${branch}`]

// ---------- the command ----------
type Asked = { do: 'list' } | { do: 'add'; text: string; except: string[] } | { do: 'drop'; text: string } | { do: 'repos'; of: 'private' | 'folder'; on: boolean; repo: string } | { do: 'look'; repo: string }

const REPOS: Record<string, { of: 'private' | 'folder'; on: boolean }> = {
  '--private': { of: 'private', on: true }, '--not-private': { of: 'private', on: false }, '--folder-ok': { of: 'folder', on: true }, '--not-folder-ok': { of: 'folder', on: false },
}

function parseOutgoing(argv: string[]): Asked {
  let what: Asked | null = null
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    const repos = REPOS[a]
    if (!repos && !['--add', '--except', '--drop', '--repo'].includes(a)) throw new Error(`${a.startsWith('--') ? 'unknown option' : 'unexpected argument'} ${a}; ${OUTGOING_USAGE}`)
    const v = argv[++i]
    if (v === undefined || !v.trim()) throw new Error(`${a} needs a value`)
    if ((repos || a === '--except') && !isRepo(v)) throw new Error(`${a} takes a repository as owner/repo`)
    if (a === '--except') {
      if (what?.do !== 'add') throw new Error('--except goes with --add, after its text')
      what.except.push(v)
      continue
    }
    if (what) throw new Error(`one thing at a time; ${OUTGOING_USAGE}`)
    if (a === '--add' && !isName(v)) throw new Error('--add takes a text with a letter or a digit in it: any other would be found everywhere')
    if (repos) what = { do: 'repos', ...repos, repo: v }
    else if (a === '--add') what = { do: 'add', text: v, except: [] }
    else if (a === '--drop') what = { do: 'drop', text: v }
    else what = { do: 'look', repo: path.resolve(v) }
  }
  return what ?? { do: 'list' }
}

// Throws where a commit could take one of these files in: they are in a checkout, and git does not ignore them.
function staysHere(files: string[]): void {
  for (const file of files.map(landing)) {
    let at = path.dirname(file)
    while (!fs.existsSync(path.join(at, '.git')) && path.dirname(at) !== at) at = path.dirname(at)
    if (!fs.existsSync(path.join(at, '.git'))) continue
    const got = spawnSync('git', ['check-ignore', '-q', '--', file], { cwd: at, timeout: 60_000, windowsHide: true })
    if (got.status !== 0) throw new Error(`${files[0]} is in a checkout that does not ignore it, so a commit could take it in: nothing was written. Add it to ${path.join(at, '.gitignore')} (its folder, as /${path.relative(at, path.dirname(file)).replaceAll('\\', '/')}/), or keep the data folder elsewhere (CENTIMANUS_DATA)`)
  }
}

// Exits 0, and for --repo 3 when something was found and 2 when it cannot be told.
export function outgoingCommand(argv: string[], data: string, say: (line: string) => void): number {
  const o = parseOutgoing(argv)
  if (o.do === 'look') {
    const l = lookHere(o.repo, data, null)
    const held = heldBack(l, false)
    for (const line of held ? [held.why, ...held.lines, ...waysOn(l, false)] : [seenLine(l, false), ...(l.is === 'clean' ? ['nothing was found'] : [])]) say(line)
    if (l.is !== 'private') say(NOT_ASKED)
    return l.is === 'found' ? 3 : l.is === 'not known' ? 2 : 0
  }
  const { file, list, exists, problem } = readList(data)
  // What is in a file that cannot be read may be the person's, and a write would lose it.
  if (problem) throw new Error(problem)
  const named = (n: Listed['names'][number]): string => `${JSON.stringify(plain(n.text))}${n.except.length ? `, but not in ${n.except.join(', ')}` : ''}`
  if (o.do === 'list') {
    say('looked for in what the engine pushes:')
    for (const [i, n] of list.names.entries()) say(`  name ${i + 1}: ${named(n)}`)
    if (!list.names.length) say('  no name yet')
    say(`  the path of your home folder: ${os.homedir()}`)
    say('  the path of the main folder of the checkout that is pushed from')
    say(`private repositories, looked through for nothing: ${list.private.join(', ') || 'none'}`)
    say(`repositories where the checkout's own folder may be named: ${list.folder.join(', ') || 'none'}`)
    say(`list: ${file}${exists ? '' : ' (not made yet)'}`)
    say(OUTGOING_USAGE)
    return 0
  }
  const alike = (a: string, b: string): boolean => same(wordsIn(a).join(' '), wordsIn(b).join(' '))
  const without = (all: string[], one: string): string[] => all.filter((x) => !same(x, one))
  let line: string
  if (o.do === 'add') {
    const had = list.names.find((n) => alike(n.text, o.text))
    const name = had ?? { text: o.text, except: [] }
    for (const e of o.except) name.except = [...without(name.except, e), e]
    if (!had) list.names.push(name)
    line = `looked for: ${named(name)}${wordsIn(name.text).length > 1 ? '' : '\nit is found as one word alone: if it is also written in two, add it with its space'}`
  } else if (o.do === 'drop') {
    const left = list.names.filter((n) => !alike(n.text, o.text))
    if (left.length === list.names.length) throw new Error(`${JSON.stringify(plain(o.text))} is not on the list`)
    list.names = left
    line = `no longer looked for: ${JSON.stringify(plain(o.text))}`
  } else {
    list[o.of] = [...without(list[o.of], o.repo), ...(o.on ? [o.repo] : [])]
    line = o.of === 'folder' ? `the checkout's own folder may ${o.on ? '' : 'not '}be named in ${o.repo}` : o.on ? `private: ${o.repo}. What goes out to it is looked through for nothing` : `not on the private list: ${o.repo}. What goes out to it is looked through`
  }
  const tmp = `${file}.${process.pid}.tmp`
  staysHere([file, tmp])
  fs.mkdirSync(path.dirname(file), { recursive: true })
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(list, null, 2)}\n`)
    fs.renameSync(tmp, file)
  } catch (e) {
    fs.rmSync(tmp, { force: true, recursive: true })
    throw e
  }
  say(line)
  say(`written to ${file}`)
  return 0
}
