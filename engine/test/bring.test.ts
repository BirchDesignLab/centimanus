// What goes along into a step's folder besides what git tracks. Git is the real one, in temporary folders.
// A link that `folder` makes is a true symlink; the junctions here are made by hand.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { MAX_BYTES, MAX_FILES, linksIn, targetOf } from '../src/bring.ts'
import type { Brought } from '../src/bring.ts'
import { folderCommand } from '../src/folder.ts'
import type { Folder } from '../src/folder.ts'
import { sh, tmp } from './helpers.ts'

type Place = { dir: string; repo: string; step: string }
const write = (root: string, files: Record<string, string>): void => {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
    fs.writeFileSync(path.join(root, name), text)
  }
}
// A junction on Windows, a symlink elsewhere.
const junction = (to: string, at: string): void => fs.symlinkSync(to, at, 'junction')
const WINDOWS = process.platform === 'win32'
// Why a test that needs a symlink to be made is left out; false: they can be made here.
const noLinks = ((): string | false => {
  const at = tmp('engine-can-')
  try {
    fs.symlinkSync(at, path.join(at, 'link'), 'dir')
    return false
  } catch (e) {
    return `no symlink can be made here: ${(e as NodeJS.ErrnoException).code}`
  }
})()
const dirs = (...names: string[]): string => JSON.stringify({ worktree: { symlinkDirectories: names } })
const read = (...at: string[]): string => fs.readFileSync(path.join(...at), 'utf8')
const isLink = (...at: string[]): boolean => fs.lstatSync(path.join(...at)).isSymbolicLink()

// `tracked` is committed on main; `loose` is written after that, so git knows of it only by its rules.
function place(tracked: Record<string, string>, loose: Record<string, string>): Place {
  const dir = tmp('engine-bring-')
  const repo = path.join(dir, 'app')
  fs.mkdirSync(repo)
  sh(repo, 'init', '-q', '-b', 'main', '.')
  sh(repo, 'config', 'core.autocrlf', 'false')
  write(repo, { 'a.txt': 'one\n', ...tracked })
  sh(repo, 'add', '-f', '.')
  sh(repo, 'commit', '-q', '-m', 'one')
  write(repo, loose)
  return { dir, repo, step: path.join(dir, 'app-step') }
}
type Symlink = NonNullable<Parameters<typeof folderCommand>[1]['symlink']>
function folder(p: Place, symlink?: Symlink): Folder {
  const out: string[] = []
  assert.equal(folderCommand(['--repo', p.repo, '--branch', 'step', '--base', 'main', '--at', p.step], { print: (l) => out.push(l), err: () => {}, ...(symlink ? { symlink } : {}) }), 0)
  return JSON.parse(out.join('\n')) as Folder
}
const bring = (p: Place): Brought => folder(p).brought
const status = (at: string): string => sh(at, 'status', '--porcelain')
const noted = (b: { notes: string[] }, re: RegExp): void => assert.equal(b.notes.filter((n) => re.test(n)).length, 1, `${re} once in ${JSON.stringify(b.notes, null, 1)}`)
// On Windows a junction and a symlink look alike, so every link that was there already is warned of.
const warned = (...rels: string[]): string[] => (WINDOWS ? rels.map((rel) => `${rel} is a link that was there already, and whether it is a junction cannot be told: if it is one, git worktree remove deletes what is behind it, so take it off first`) : [])
const excluded = (repo: string): string[] => read(repo, '.git', 'info', 'exclude').split(/\r?\n/)

test('a project that names nothing gets what git tracks, and nothing is said', () => {
  const p = place({}, {})
  assert.deepEqual(bring(p), { copied: [], linked: [], left: [], leftLinks: [], notes: [] })
})

test('what .worktreeinclude names and git ignores is copied, bytes and all; a tracked or an unignored file is not', () => {
  const p = place(
    { '.gitignore': '.env*\ncache/\nCLAUDE.md\n/deep/*.key\n', '.env.example': 'shown\n' },
    { '.worktreeinclude': '# mine\n.env*\n!.env.local\ncache/\nCLAUDE.md\n*.key\na.txt\nloose.txt\n', '.env': 'A=1\r\nB=2', '.env.local': 'no', 'cache/x/y.bin': 'y', 'CLAUDE.md': 'rules', 'deep/b.key': 'k', 'loose.txt': 'not ignored', 'cache/ü n.txt': 'u' },
  )
  const bytes = Buffer.from([0, 255, 13, 10, 0, 200])
  fs.writeFileSync(path.join(p.repo, 'cache', 'z.bin'), bytes)
  const b = bring(p)
  assert.deepEqual([...b.copied].sort(), ['.env', 'CLAUDE.md', 'cache/x/y.bin', 'cache/z.bin', 'cache/ü n.txt', 'deep/b.key'].sort())
  assert.deepEqual([b.linked, b.left, b.notes], [[], [], []])
  assert.equal(read(p.step, '.env'), 'A=1\r\nB=2')
  assert.deepEqual(fs.readFileSync(path.join(p.step, 'cache', 'z.bin')), bytes)
  assert.equal(fs.statSync(path.join(p.step, '.env')).nlink, 1, 'a file of its own')
  assert.notEqual(fs.statSync(path.join(p.step, '.env')).ino, fs.statSync(path.join(p.repo, '.env')).ino)
  assert.ok(!fs.existsSync(path.join(p.step, 'loose.txt')) && !fs.existsSync(path.join(p.step, '.env.local')))
  assert.equal(status(p.step), '')
  assert.ok(!JSON.stringify(b).includes('A=1'), 'what is in a file is never printed')
})

test('a folder named as a whole that brings more than five files is one line; a file is never cut from a list, whatever the count', () => {
  const loose: Record<string, string> = { '.worktreeinclude': '.cache/\nfive/\n.env\nkeys/*.key\nall/*\n', '.env': 'e' }
  for (let i = 0; i < 60; i++) loose[`.cache/${i % 2 ? 'sub/' : ''}${i}`] = 'x'
  for (let i = 0; i < 5; i++) loose[`five/${i}`] = 'x'
  // Named by their kind, not by their folder, though they are all it holds.
  const keys = Array.from({ length: 55 }, (_, i) => `keys/${100 + i}.key`)
  for (const k of [...keys, ...[1, 2, 3, 4, 5, 6].map((i) => `all/${i}`)]) loose[k] = 'k'
  const p = place({ '.gitignore': '.cache/\nfive/\n.env\n*.key\nall/\n' }, loose)
  const every = ['.cache/ (60 files)', '.env', ...[1, 2, 3, 4, 5, 6].map((i) => `all/${i}`), ...[0, 1, 2, 3, 4].map((i) => `five/${i}`), ...keys].sort()
  const b = bring(p)
  assert.deepEqual([[...b.copied].sort(), b.notes], [every, []])
  const again = bring(p)
  assert.deepEqual([again.copied, [...again.left].sort(), again.leftLinks, again.notes], [[], every, [], []])
})

test('what is there is never written over; in a folder that was there what is missing is brought', () => {
  const p = place({ '.gitignore': '.env\nk/\n' }, { '.worktreeinclude': '.env\nk/\n', '.env': 'first', 'k/1': '1' })
  assert.deepEqual(bring(p).copied, ['.env', 'k/1'])
  write(p.step, { '.env': 'the agent changed it' })
  write(p.repo, { '.env': 'second', 'k/2': '2' })
  const again = folder(p)
  assert.equal(again.made, false)
  assert.deepEqual(again.brought, { copied: ['k/2'], linked: [], left: ['.env', 'k/1'], leftLinks: [], notes: [] })
  assert.equal(read(p.step, '.env'), 'the agent changed it')
})

test('a file that the branch tracks and somebody took out is not brought back', () => {
  const p = place({ '.gitignore': '*.cfg\n', 'x.cfg': 'tracked' }, { '.worktreeinclude': '*.cfg\n' })
  folder(p)
  fs.rmSync(path.join(p.step, 'x.cfg'))
  // Not tracked in the main checkout any more, and still there.
  sh(p.repo, 'rm', '-q', '--cached', 'x.cfg')
  sh(p.repo, 'commit', '-q', '-m', 'untracked')
  const b = bring(p)
  assert.deepEqual(b.copied, [])
  noted(b, /^x\.cfg is not copied: git tracks it on this branch/)
  assert.ok(!fs.existsSync(path.join(p.step, 'x.cfg')))
})

test('no link among the files is followed, in the main checkout or in the step\'s folder', () => {
  const p = place({ '.gitignore': 'cache/\nout\nkeep/\n' }, { '.worktreeinclude': 'cache/\nout\nkeep/\n', 'cache/a': 'a', 'keep/k': 'k' })
  write(p.dir, { 'away/secret': 's', 'else/e': 'e' })
  junction(path.join(p.dir, 'away'), path.join(p.repo, 'cache', 'j'))
  junction(path.join(p.repo, 'keep'), path.join(p.repo, 'out'))
  const b = bring(p)
  assert.deepEqual([...b.copied].sort(), ['cache/a', 'keep/k'])
  noted(b, /^cache\/j is a link that leads outside the main checkout: it is not followed/)
  noted(b, /^out is a link: it is not followed/)
  assert.ok(!fs.existsSync(path.join(p.step, 'cache', 'j')) && !fs.existsSync(path.join(p.step, 'out')))
  // A link in the step's folder: nothing is written through it.
  fs.rmSync(path.join(p.step, 'keep'), { recursive: true })
  junction(path.join(p.dir, 'else'), path.join(p.step, 'keep'))
  const again = bring(p)
  noted(again, /^keep\/k is not copied: keep is a link in the step's folder/)
  assert.deepEqual(fs.readdirSync(path.join(p.dir, 'else')), ['e'])
})

test('git\'s own folder, another worktree and .claude/worktrees never go along', () => {
  const p = place({ '.gitignore': 'wt/\n.claude/\nvendor/\n' }, { '.worktreeinclude': 'wt/\n.claude/\nvendor/\n.git/\n', '.claude/worktrees/one/f': 'x', '.claude/settings.local.json': dirs('.git', '.git/hooks', '.claude/worktrees', '.claude', 'wt', 'wt/inner', 'vendor/own'), 'vendor/v': 'v', 'vendor/own/f': 'f' })
  sh(p.repo, 'worktree', 'add', '-q', '-b', 'inner', path.join(p.repo, 'wt', 'inner'))
  write(p.repo, { 'wt/note': 'n' })
  sh(path.join(p.repo, 'vendor', 'own'), 'init', '-q', '.')
  // The last one is taken from the list of links: as a file to copy it is a repository of its own.
  write(p.repo, { '.claude/settings.local.json': dirs('.git', '.git/hooks', '.claude/worktrees', '.claude', 'wt', 'wt/inner') })
  const b = bring(p)
  assert.deepEqual([...b.copied].sort(), ['.claude/settings.local.json', 'vendor/v', 'wt/note'])
  assert.deepEqual(b.linked, [])
  noted(b, /^\.git is not linked: git's own folder/)
  noted(b, /^\.git\/hooks is not linked: git's own folder/)
  noted(b, /^\.claude\/worktrees is not linked: other worktrees/)
  noted(b, /^\.claude is not linked: other worktrees/)
  noted(b, /^wt is not linked: other worktrees/)
  noted(b, /^wt\/inner is not linked: other worktrees/)
  noted(b, /^wt\/inner is a worktree or a repository of its own/)
  noted(b, /^vendor\/own is a worktree or a repository of its own/)
  assert.deepEqual([fs.readdirSync(path.join(p.step, 'wt')), fs.readdirSync(path.join(p.step, '.claude')), fs.readdirSync(path.join(p.step, 'vendor'))], [['note'], ['settings.local.json'], ['v']])
})

test('over the limit of files or of bytes nothing is copied, and it says to link the folder', () => {
  const p = place({ '.gitignore': 'cache/\nbig\n' }, { '.worktreeinclude': 'cache/\n' })
  fs.mkdirSync(path.join(p.repo, 'cache'))
  for (let i = 0; i <= MAX_FILES; i++) fs.writeFileSync(path.join(p.repo, 'cache', String(i)), '')
  const many = bring(p)
  assert.deepEqual(many.copied, [])
  noted(many, /^nothing was copied: \.worktreeinclude names 2,001 files, .*2,000 files and 200 MB.*worktree\.symlinkDirectories/)
  assert.ok(!fs.existsSync(path.join(p.step, 'cache')))
  // One less is in it, and the folder is one line.
  fs.rmSync(path.join(p.repo, 'cache', '0'))
  assert.deepEqual(bring(p).copied, ['cache/ (2000 files)'])
  assert.equal(fs.readdirSync(path.join(p.step, 'cache')).length, MAX_FILES)
  // Empty as far as the disk goes, and long enough.
  write(p.repo, { '.worktreeinclude': 'big\n', big: '' })
  fs.truncateSync(path.join(p.repo, 'big'), MAX_BYTES + 1)
  const large = bring(p)
  assert.deepEqual(large.copied, [])
  noted(large, /^nothing was copied: \.worktreeinclude names 201 MB/)
  assert.ok(!fs.existsSync(path.join(p.step, 'big')))
})

test('the folders that both settings files name are linked, and nothing under one is copied', { skip: noLinks }, () => {
  const p = place({ '.gitignore': 'node_modules/\n.cache/\nsub/data/\n.claude/settings.local.json\n', '.claude/settings.json': dirs('node_modules', './sub/data/', 'node_modules/p') }, { '.claude/settings.local.json': dirs('.cache', 'node_modules'), '.worktreeinclude': 'node_modules/\n', 'node_modules/p/i.js': 'i', '.cache/c': 'c', 'sub/data/d': 'd' })
  const b = bring(p)
  assert.deepEqual([b.copied, [...b.linked].sort(), b.left, b.leftLinks], [[], ['.cache', 'node_modules', 'sub/data'], [], []])
  for (const rel of ['node_modules', '.cache', 'sub/data']) {
    assert.ok(isLink(p.step, rel), rel)
    assert.equal(fs.realpathSync.native(path.join(p.step, rel)), fs.realpathSync.native(path.join(p.repo, rel)))
  }
  // A rule for a folder does not match a symlink, so each exact path is excluded.
  for (const rel of ['node_modules', '.cache', 'sub/data']) {
    noted(b, new RegExp(`^added /${rel.replace('.', '\\.')} to git's info/exclude`))
    assert.ok(excluded(p.repo).includes(`/${rel}`), rel)
  }
  assert.equal(status(p.step), '')
  const again = bring(p)
  assert.deepEqual([again.linked, again.left, [...again.leftLinks].sort()], [[], [], ['.cache', 'node_modules', 'sub/data']])
  assert.deepEqual([...again.notes].sort(), warned('.cache', 'node_modules', 'sub/data'))
})

test('a folder is linked only when it is there, is one, is ignored and is inside the main checkout', () => {
  const away = tmp('engine-away-')
  const p = place({ '.gitignore': 'file\nj\nup/\n.claude/\n', 'src/a': 'a' }, { file: 'f', 'up/u': 'u', '.claude/settings.json': dirs('gone', 'file', 'src', '../app-other', 'up/../../x', away, 'j', 'j/in', '.', '') })
  fs.mkdirSync(path.join(away, 'in'))
  junction(away, path.join(p.repo, 'j'))
  const b = bring(p)
  assert.deepEqual(b.linked, [])
  noted(b, /^gone is not linked: it is not in the main checkout/)
  noted(b, /^file is not linked: it is not a folder/)
  noted(b, /^src is not linked: git does not ignore it/)
  noted(b, /^\.\.\/app-other is not linked: it leads outside/)
  noted(b, /^up\/\.\.\/\.\.\/x is not linked: it leads outside/)
  assert.ok(b.notes.includes(`${away} is not linked: it leads outside the main checkout`))
  noted(b, /^j is not linked: j is itself a link that leads outside/)
  noted(b, /^j\/in is not linked: j is itself a link that leads outside/)
  noted(b, /^\. is not linked: it names no folder/)
  assert.deepEqual(fs.readdirSync(p.step).sort(), ['.git', '.gitignore', 'a.txt', 'src'])
})

test('something else in a link\'s place is left and said, and no link is made through another one', () => {
  const p = place({ '.gitignore': 'cache/\nsub/\n' }, { 'cache/c': 'c', 'sub/data/d': 'd' })
  folder(p)
  write(p.repo, { '.claude/settings.json': dirs('cache', 'sub/data') })
  write(p.step, { 'cache/own': 'o' })
  write(p.dir, { 'else/e': 'e' })
  junction(path.join(p.dir, 'else'), path.join(p.step, 'sub'))
  const b = bring(p)
  assert.deepEqual([b.linked, b.left, b.leftLinks], [[], [], ['cache']])
  noted(b, /^cache was in the step's folder already and is no link to it: it is left as it is$/)
  noted(b, /^sub\/data is not linked: sub is a link in the step's folder/)
  assert.deepEqual([fs.readdirSync(path.join(p.step, 'cache')), fs.readdirSync(path.join(p.dir, 'else'))], [['own'], ['e']])
})

test('a link that is there already is left, whatever made it, and one to somewhere else is said', { skip: noLinks }, () => {
  const p = place({ '.gitignore': 'one\ntwo\nthree\n.claude/\n' }, { 'one/1': '1', 'two/2': '2', 'three/3': '3' })
  folder(p)
  write(p.repo, { '.claude/settings.json': dirs('one', 'two', 'three') })
  write(p.dir, { 'else/e': 'e' })
  junction(path.join(p.repo, 'one'), path.join(p.step, 'one'))
  fs.symlinkSync(path.join(p.repo, 'two'), path.join(p.step, 'two'), 'dir')
  junction(path.join(p.dir, 'else'), path.join(p.step, 'three'))
  const b = bring(p)
  assert.deepEqual([b.linked, b.left, [...b.leftLinks].sort()], [[], [], ['one', 'three', 'two']])
  const elsewhere = "three was in the step's folder already and is no link to it: it is left as it is"
  assert.deepEqual([...b.notes].sort(), [...warned('one', 'three', 'two'), elsewhere].sort())
  for (const rel of ['one', 'two', 'three']) assert.ok(isLink(p.step, rel), rel)
  assert.deepEqual([read(p.step, 'one', '1'), read(p.step, 'two', '2'), read(p.step, 'three', 'e')], ['1', '2', 'e'])
})

test('a link this branch has no rule for goes into info/exclude; one that would show all the same is taken off', { skip: noLinks }, () => {
  const p = place({ '.gitignore': '!deny\n' }, { '.gitignore': 'cache[1]/\ncache1/\ndeny/\n', 'cache1/c': 'c', 'deny/d': 'd', '.claude/settings.json': dirs('cache1', 'deny') })
  const b = bring(p)
  assert.deepEqual(b.linked, ['cache1'])
  noted(b, /^added \/cache1 to git's info\/exclude/)
  noted(b, /^deny is not linked: it would show as a change on this branch, so it was taken off again\. \/deny was added to git's info\/exclude and stays there$/)
  assert.ok(read(p.repo, '.git', 'info', 'exclude').split(/\r?\n/).includes('/cache1'))
  assert.ok(!fs.existsSync(path.join(p.step, 'deny')))
  assert.equal(read(p.repo, 'deny', 'd'), 'd')
  assert.equal(status(p.step), '')
})

test('a copied file that would make the tree unclean is taken away again', () => {
  const p = place({ '.gitignore': '.env\n' }, { '.gitignore': '.env\n*.key\nd/\n', '.worktreeinclude': '.env\n*.key\nd/\n', '.env': 'e', 'my.key': 'k', 'd/one': '1' })
  write(p.dir, { x: '' })
  const b = bring(p)
  assert.deepEqual(b.copied, ['.env'])
  noted(b, /^my\.key would show as a change.*taken away again/)
  noted(b, /^d\/one would show as a change/)
  assert.ok(!fs.existsSync(path.join(p.step, 'my.key')) && fs.existsSync(path.join(p.repo, 'my.key')))
  assert.equal(status(p.step), '')
  // What somebody has at work in it is not this command's to take.
  write(p.step, { 'mine.key': 'm' })
  bring(p)
  assert.equal(read(p.step, 'mine.key'), 'm')
})

test('a copied file that cannot be taken away again is still said to be copied', (t) => {
  const p = place({ '.gitignore': '.env\n' }, { '.gitignore': '.env\n*.key\n', '.worktreeinclude': '.env\n*.key\n', '.env': 'e', 'a.key': 'k', 'b.key': 'k' })
  // A scanner can hold a new file open on Windows.
  const rm = fs.rmSync
  t.mock.method(fs, 'rmSync', (file: string, o?: fs.RmOptions) => {
    if (file.endsWith('a.key')) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
    rm(file, o)
  })
  const b = bring(p)
  assert.deepEqual([...b.copied].sort(), ['.env', 'a.key'])
  noted(b, /^a\.key would show as a change, since this branch does not ignore it, and could not be taken away again: EBUSY: resource busy or locked$/)
  noted(b, /^b\.key would show as a change.*it was taken away again$/)
  assert.equal(b.notes.length, 2)
  assert.deepEqual(['.env', 'a.key', 'b.key'].map((f) => fs.existsSync(path.join(p.step, f))), [true, true, false])
})

test('settings and an include file that cannot be read are said, never what is in them, and the folder is made', () => {
  const p = place({ '.gitignore': '.env\n' }, { '.worktreeinclude/x': 'a folder', '.env': 'e', '.claude/settings.json': '{ "key": "hush-hush", ', '.claude/settings.local.json': JSON.stringify({ worktree: { symlinkDirectories: 'cache' } }) })
  const f = folder(p)
  assert.equal(f.made, true)
  assert.deepEqual([f.brought.copied, f.brought.linked], [[], []])
  noted(f.brought, /^\.claude\/settings\.json could not be read: it is not JSON$/)
  noted(f.brought, /^\.claude\/settings\.local\.json: worktree\.symlinkDirectories is not a list/)
  noted(f.brought, /^\.worktreeinclude is not read: it is not a file/)
  assert.ok(!JSON.stringify(f).includes('hush'))
  // Settings reached through a link could be the home folder's.
  fs.rmSync(path.join(p.repo, '.claude'), { recursive: true })
  write(p.dir, { 'home/settings.json': dirs('cache') })
  junction(path.join(p.dir, 'home'), path.join(p.repo, '.claude'))
  noted(bring(p), /^\.claude\/settings\.json is not read: \.claude is a link/)
})

test('rules that git ignores and that are not in the folder are said, each with the file that brings them', () => {
  const p = place({ '.gitignore': '/CLAUDE.md\nAGENTS.md\n.claude/CLAUDE.md\n' }, { 'CLAUDE.md': 'c', 'AGENTS.md': 'a', '.claude/CLAUDE.md': 'x' })
  const b = bring(p)
  for (const f of ['CLAUDE.md', 'AGENTS.md', '.claude/CLAUDE.md']) assert.equal(b.notes.filter((n) => n.startsWith(`${f} is ignored by git and is not in the step's folder`) && n.includes('.worktreeinclude')).length, 1, f)
  write(p.repo, { '.worktreeinclude': 'CLAUDE.md\nAGENTS.md\n' })
  assert.deepEqual(bring(p), { copied: ['.claude/CLAUDE.md', 'AGENTS.md', 'CLAUDE.md'], linked: [], left: [], leftLinks: [], notes: [] })
  // Tracked, or known to git as not ignored: nothing is said.
  assert.deepEqual(bring(place({ 'CLAUDE.md': 'c' }, { 'AGENTS.md': 'new' })).notes, [])
})

test('the note on missing rules comes first, so no number of other notes can cut it off', () => {
  const loose: Record<string, string> = { '.gitignore': 'gen/\nCLAUDE.md\n', '.worktreeinclude': 'gen/\n', 'CLAUDE.md': 'r' }
  for (let i = 0; i < 60; i++) loose[`gen/${i}`] = 'x'
  const b = bring(place({ '.gitignore': 'CLAUDE.md\n' }, loose))
  assert.equal(b.notes.length, 50)
  assert.match(b.notes[0] as string, /^CLAUDE\.md is ignored by git and is not in the step's folder/)
  assert.equal(b.notes[49], '12 more notes are not listed')
})

test('rules behind a link in the main checkout are said to be missing: nothing is copied through one', () => {
  for (const rule of ['.claude', '.claude\n.claude/']) {
    const p = place({ '.gitignore': `${rule}\n` }, {})
    write(p.dir, { 'home/CLAUDE.md': 'r' })
    junction(path.join(p.dir, 'home'), path.join(p.repo, '.claude'))
    assert.deepEqual(bring(p).notes, [".claude/CLAUDE.md is not in the step's folder, so the agent works without it: .claude is a link in the main checkout, and nothing is copied through one"])
  }
})

test('GIT_DIR in the environment does not send a line into another repository\'s info/exclude', { skip: noLinks }, (t) => {
  const other = place({}, {})
  const p = place({ '.gitignore': 'cache/\n.claude/\n' }, { 'cache/c': 'c', '.claude/settings.json': dirs('cache') })
  const before = excluded(other.repo)
  const was = process.env.GIT_DIR
  t.after(() => {
    if (was === undefined) delete process.env.GIT_DIR
    else process.env.GIT_DIR = was
  })
  // As a shell or a git hook sets it.
  process.env.GIT_DIR = path.join(other.repo, '.git')
  const b = bring(p)
  delete process.env.GIT_DIR
  assert.deepEqual(b.linked, ['cache'])
  assert.deepEqual(excluded(other.repo), before)
  assert.ok(excluded(p.repo).includes('/cache'))
})

test('git worktree remove takes a folder with links away and leaves what is behind them', { skip: noLinks }, () => {
  const p = place({ '.gitignore': 'node_modules/\nsub/data/\n.claude/\n' }, { 'node_modules/p/i.js': 'i', 'sub/data/d': 'd', '.claude/settings.json': dirs('node_modules', 'sub/data') })
  assert.deepEqual(bring(p).linked.sort(), ['node_modules', 'sub/data'])
  // Plain, so it also shows that the links leave nothing in the folder that git would stop at.
  sh(p.repo, 'worktree', 'remove', p.step)
  assert.ok(!fs.existsSync(p.step))
  assert.deepEqual([read(p.repo, 'node_modules', 'p', 'i.js'), read(p.repo, 'sub', 'data', 'd')], ['i', 'd'])
})

test('every link is asked for as a symlink to a folder, and no code makes a junction', () => {
  const p = place({ '.gitignore': 'one/\ntwo/\n.claude/\n' }, { 'one/1': '1', 'two/2': '2', '.claude/settings.json': dirs('one', 'two') })
  const asked: unknown[] = []
  // Nothing is made: what was asked for is the point.
  folder(p, (target, dest, type) => asked.push([target, dest, type]))
  assert.deepEqual(asked, ['one', 'two'].map((rel) => [path.join(fs.realpathSync.native(p.repo), rel), path.join(fs.realpathSync.native(p.step), rel), 'dir']))
  const src = path.join(import.meta.dirname, '..', 'src')
  for (const file of fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'))) {
    assert.doesNotMatch(read(src, file), /['"`]junction['"`]/, file)
  }
})

test('where Windows lets no symlink be made nothing is linked, and one note says why', { skip: !WINDOWS && 'the words are about Windows' }, () => {
  const p = place({ '.gitignore': 'one/\ntwo/\n.env\n.claude/\n' }, { 'one/1': '1', 'two/2': '2', '.env': 'e', '.worktreeinclude': '.env\n', '.claude/settings.json': dirs('one', 'two') })
  const b = folder(p, () => {
    throw Object.assign(new Error('EPERM: operation not permitted, symlink'), { code: 'EPERM' })
  }).brought
  assert.deepEqual([b.copied, b.linked, b.left], [['.env'], [], []])
  assert.deepEqual(b.notes, ['one, two not linked: Windows makes links only with Developer Mode on (Settings, System, For developers) or as administrator. A junction is not made in its place, because git deletes what is behind one when it removes a worktree'])
  assert.deepEqual(fs.readdirSync(p.step).filter((f) => f === 'one' || f === 'two'), [])
  assert.ok(!excluded(p.repo).some((l) => l === '/one' || l === '/two'))
})

test('there is no --unlink', () => {
  assert.throws(() => folderCommand(['--unlink', 'x'], { print: () => {}, err: () => {} }), /unknown option --unlink/)
})

test('a repository with no main checkout says so, and its folder is made', () => {
  const p = place({}, {})
  const bareRepo = path.join(p.dir, 'bare.git')
  sh(p.dir, 'clone', '-q', '--bare', p.repo, bareRepo)
  sh(bareRepo, 'remote', 'remove', 'origin')
  const f = folder({ ...p, repo: bareRepo })
  assert.equal(f.made, true)
  noted(f.brought, /no main checkout/)
})

test('the links in a folder are found without going through one, and what each leads to is its own place', () => {
  const [dir, other] = [tmp('engine-links-'), tmp('engine-outside-')]
  fs.mkdirSync(path.join(dir, 'a', 'b'), { recursive: true })
  fs.mkdirSync(path.join(dir, '.git'))
  for (const at of ['.git/x', 'a/b/c', 'd']) fs.symlinkSync(other, path.join(dir, at), 'junction')
  fs.symlinkSync(dir, path.join(other, 'back'), 'junction') // one that goes through it never ends
  assert.deepEqual(linksIn(dir).sort(), ['a/b/c', 'd'])
  assert.equal(fs.realpathSync.native(targetOf(path.join(dir, 'd'))), fs.realpathSync.native(other))
})
