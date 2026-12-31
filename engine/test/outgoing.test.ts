// What goes out is looked through first: what counts as going out, what is found in it and what is not, the
// person's list, and the command. The names are made up. The checkouts and their origins are folders of this
// test, and nothing is pushed anywhere else.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { atLaunch, gitIn, heldBack, hushed, lookThrough, noteOf, outgoingCommand, pushArgs, readList, repoOf, seenLine, whatThen } from '../src/outgoing.ts'
import type { Looked } from '../src/outgoing.ts'
import { sh, tmp } from './helpers.ts'
import { lane } from './review-shape.ts'

const HOME = 'C:\\Users\\mira'
beforeEach(() => {
  process.env.USERPROFILE = HOME
  process.env.HOME = HOME
})

type Lane = ReturnType<typeof lane>
const listed = (r: { data: string }, list: unknown): void => fs.writeFileSync(path.join(r.data, 'outgoing.json'), typeof list === 'string' ? list : JSON.stringify(list))
const names = (...texts: string[]): unknown => ({ names: texts.map((text) => ({ text })) })
// A lane whose list has one name, `big fish` unless another is given.
function world(list: unknown = names('big fish')): Lane {
  const r = lane()
  listed(r, list)
  return r
}
const put = (r: Lane, file: string, what: string | Buffer): void => {
  fs.mkdirSync(path.dirname(path.join(r.dir, file)), { recursive: true })
  fs.writeFileSync(path.join(r.dir, file), what)
}
// One commit of the files given; its first twelve characters.
function commit(r: Lane, files: Record<string, string | Buffer>, message = 'work'): string {
  for (const [file, what] of Object.entries(files)) put(r, file, what)
  sh(r.dir, 'add', '-A')
  sh(r.dir, 'commit', '-q', '--allow-empty', '-m', message)
  return sh(r.dir, 'rev-parse', 'HEAD').slice(0, 12)
}
const look = (r: Lane, branch = 'lane'): Looked => lookThrough({ repo: r.dir, sha: sh(r.dir, 'rev-parse', 'HEAD'), branch, data: r.data, then: 'push' })
const places = (l: Looked): string[] => (l.is === 'found' ? l.places.map((p) => `${p.at}: ${p.want.says}`) : [`${l.is}${l.is === 'not known' ? `: ${l.why}` : ''}`])
const FISH = '"big fish"'

// ---------- what is looked through ----------
test('each commit that origin does not have, by itself: its message, the lines it adds, the names of its files; and the branch', () => {
  const r = world()
  const one = commit(r, { 'a.txt': 'x\nthe Big Fish\n' }, 'work\n\nfor big-fish')
  const two = commit(r, { 'a.txt': 'x\n' }, 'and out again')
  const three = commit(r, { 'docs/BigFish.md': 'x\n' })
  assert.deepEqual(places(look(r, 'a/big_fish')), [`commit ${one}, its message: ${FISH}`, `commit ${one}, a.txt line 2: ${FISH}`, `commit ${three}, the name of docs/BigFish.md: ${FISH}`, `the branch's name: ${FISH}`])
  assert.ok(!places(look(r)).some((p) => p.includes(two)), 'a line that is taken out is no line that is added')
})

test('what origin is known to have is not looked through again, also on another branch of it, and a line that was there stays unsaid', () => {
  const r = world()
  commit(r, { 'a.txt': 'big fish\nx\n' })
  sh(r.dir, 'push', '-q', 'origin', 'HEAD:refs/heads/other')
  const l = look(r)
  assert.deepEqual([l.is, l.commits], ['clean', 0])
  // Changed beside it, moved to another file, written again with other line ends.
  commit(r, { 'a.txt': 'big fish\ny\n' })
  sh(r.dir, 'mv', 'a.txt', 'b.txt')
  commit(r, {})
  commit(r, { 'b.txt': 'big fish\r\ny\r\n' })
  assert.deepEqual([look(r).is, look(r).commits], ['clean', 3])
  const again = commit(r, { 'b.txt': 'big fish\ny\nbig fish\n' })
  assert.deepEqual(places(look(r)), [`commit ${again}, b.txt line 3: ${FISH}`])
})

test("of a pull request each commit that is not in its base is looked through, also one that is on origin already: gh tells its words anew", () => {
  const r = world()
  const c = commit(r, { 'a.txt': 'x\n' }, 'for big fish')
  sh(r.dir, 'push', '-q', 'origin', 'HEAD:refs/heads/lane', 'main:refs/heads/next')
  const at = (then: 'push' | 'pr' | null, onto?: string): Looked => lookThrough({ repo: r.dir, sha: sh(r.dir, 'rev-parse', 'HEAD'), branch: 'lane', data: r.data, then, ...(onto ? { onto } : {}) })
  assert.equal(at('push').is, 'clean')
  // With no base named it is origin's default branch, and the free look takes that one too.
  for (const l of [at('pr'), at('pr', 'next'), at(null)]) assert.deepEqual(places(l), [`commit ${c}, its message: ${FISH}`])
  sh(r.dir, 'push', '-q', 'origin', 'HEAD:refs/heads/next')
  assert.equal(at('pr', 'next').is, 'clean')
  assert.match(places(at('pr', 'gone')).join(), /not known: the branch a pull request goes into is not known here/)
  sh(r.dir, 'remote', 'set-head', 'origin', '--delete')
  assert.match(places(at('pr')).join(), /not known: the branch a pull request goes into is not known here\. Ask origin: git -C ".+" remote set-head origin --auto/)
  assert.equal(at(null).is, 'clean', 'as a push alone')
})

test('of a merge, what the merge itself adds; the commits it merges are looked through as any', () => {
  const r = world()
  const at = sh(r.dir, 'rev-parse', 'HEAD')
  commit(r, { 'a.txt': '1\n2\n' })
  sh(r.dir, 'checkout', '-q', '-b', 'side', at)
  commit(r, { 'b.txt': 'side\n' })
  sh(r.dir, 'checkout', '-q', 'lane')
  sh(r.dir, 'merge', '-q', '--no-ff', '-m', 'merged', 'side')
  put(r, 'a.txt', '1\nbig fish\n2\n')
  put(r, 'big-fish.txt', 'x\n')
  sh(r.dir, 'add', '-A')
  sh(r.dir, 'commit', '-q', '--amend', '--no-edit')
  const merge = sh(r.dir, 'rev-parse', 'HEAD').slice(0, 12)
  assert.deepEqual(places(look(r)).sort(), [`commit ${merge}, a.txt line 2: ${FISH}`, `commit ${merge}, the name of big-fish.txt: ${FISH}`])
})

// A merge of a signed tag keeps the tag's words in the commit, in a header of its own (`mergetag`).
test("a merged tag's own words are looked through; who made the commit, and when, is not", () => {
  const r = world()
  const [tree, was] = [sh(r.dir, 'rev-parse', 'HEAD^{tree}'), sh(r.dir, 'rev-parse', 'HEAD')]
  const by = 'Big Fish <big@fish.invalid> 1798746833 +0000'
  const made = (tag: string): string => {
    put(r, 'sandbox/commit', `tree ${tree}\nparent ${was}\nauthor ${by}\ncommitter ${by}\nmergetag object ${was}\n type commit\n tag v1\n tagger ${by}\n \n ${tag}\n\nmerged\n`)
    return sh(r.dir, 'hash-object', '-t', 'commit', '-w', '--', path.join(r.dir, 'sandbox', 'commit'))
  }
  const at = (sha: string): string[] => places(lookThrough({ repo: r.dir, sha, branch: 'lane', data: r.data }))
  assert.deepEqual(at(made('one of ours')), ['clean'])
  const named = made('one of big fish')
  assert.deepEqual(at(named), [`commit ${named.slice(0, 12)}, its message: ${FISH}`])
})

test('a renamed file is named by its new name, and one that is taken away is not', () => {
  const r = world()
  commit(r, { 'plain.txt': 'one\ntwo\nthree\n', 'big fish.txt': 'four\nfive\nsix\n' })
  sh(r.dir, 'push', '-q', 'origin', 'HEAD:refs/heads/lane')
  sh(r.dir, 'mv', 'plain.txt', 'big_fish_\u00e9 "x".txt'.replace(/"/g, process.platform === 'win32' ? '\'' : '"'))
  sh(r.dir, 'rm', '-q', 'big fish.txt')
  const c = commit(r, {})
  assert.deepEqual(places(look(r)).map((p) => p.replace(/[é'"]/g, '')), [`commit ${c}, the name of big_fish_ x.txt: big fish`])
})

test('a file is told to be text by its bytes: UTF-16 is read, .gitattributes hides nothing, a line may be long; what is no text is counted', () => {
  const r = world()
  const wide = (t: string, bom = true): Buffer => Buffer.from(`${bom ? '\uFEFF' : ''}${t}`, 'utf16le')
  const long = `${'x '.repeat(600_000)}big fish${' y'.repeat(600_000)}`
  const c = commit(r, {
    '.gitattributes': '*.lock binary\n', 'a.lock': 'big fish\n', 'b.txt': wide('one\r\nbig fish\r\n'), 'c.txt': wide('big fish\n').swap16(), 'd.txt': wide('big fish\n', false),
    'e.txt': `one\n${long}\n`, 'f.txt': Buffer.from('caf\u00e9 big fish\r\n', 'latin1'), 'g.png': Buffer.from('\x89PNG\0\0big fish', 'latin1'), 'h.dat': 'version https://git-lfs.github.com/spec/v1\noid sha256:1\nsize 3\n',
  })
  assert.deepEqual(places(look(r)), ['a.lock line 1', 'b.txt line 2', 'c.txt line 1', 'd.txt line 1', 'e.txt line 2', 'f.txt line 1'].map((p) => `commit ${c}, ${p}: ${FISH}`))
  assert.equal(look(r).unread, 2)
  // Which of the two an old text is written in is not said anywhere, so it is read as both.
  listed(r, names('zo\u00eb'))
  const old = commit(r, { 'k.txt': Buffer.from('for Zo\u00eb\n', 'latin1') })
  assert.deepEqual(places(look(r)), [`commit ${old}, k.txt line 1: "zo\u00eb"`])
  listed(r, names('big fish'))
  // Few of its bytes are empty here, so only its first two tell what it is.
  const far = commit(r, { 'i.txt': wide(`${'\u0436'.repeat(300)} big fish\n`), 'j.txt': wide(`${'\u0436'.repeat(300)} big fish\n`).swap16() })
  assert.deepEqual(places(look(r)).filter((p) => p.includes(far)), ['i', 'j'].map((f) => `commit ${far}, ${f}.txt line 1: ${FISH}`))
  assert.match(heldBack(look(r), false)?.lines.at(-1) ?? '', /Not read, but for the name: 2 files with no text in it that can be read: g\.png, h\.dat$/)
  // Five are named at most, and none where what is said is kept.
  const t = world()
  commit(t, Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((f) => [`${f}.ts`, `const NUL = '${f}\0'\n`])))
  assert.match(seenLine(look(t), false), /7 files with no text in it that can be read: a\.ts, b\.ts, c\.ts, d\.ts, e\.ts and 2 more$/)
  assert.match(seenLine(look(t), true), /7 files with no text in it that can be read$/)
})

test('a file that is too large to read is not known, and one that is no text is only counted', () => {
  const r = world()
  const big = Buffer.alloc(21 * 1024 * 1024, 'a')
  const c = commit(r, { 'big.txt': big })
  const l = look(r)
  assert.deepEqual([l.is, l.is === 'not known' && l.why, l.is === 'not known' && l.detail], ['not known', 'a file is over 20 MB, which is too large to look through', `commit ${c}, big.txt`])
  const t = world()
  big[3] = 0
  commit(t, { 'big.bin': big })
  assert.deepEqual([look(t).is, look(t).unread], ['clean', 1])
})

test('a link is read for where it points, and a submodule is only named', () => {
  const r = world()
  const blob = sh(r.dir, 'hash-object', '-w', '--', path.join(r.dir, 'README.md'))
  assert.ok(blob)
  put(r, 'to', '/c/Users/mira/x')
  const to = sh(r.dir, 'hash-object', '-w', '--no-filters', '--', path.join(r.dir, 'to'))
  fs.rmSync(path.join(r.dir, 'to'))
  sh(r.dir, 'update-index', '--add', '--cacheinfo', `120000,${to},link`, '--cacheinfo', `160000,${'1'.repeat(40)},big-fish`)
  sh(r.dir, 'commit', '-q', '-m', 'both')
  assert.deepEqual(places(look(r)).map((p) => p.replace(/^commit \w+, /, '')), [`the name of big-fish: ${FISH}`, 'link line 1: the path of your home folder'])
})

test("what `git replace` shows in a commit's place is not what goes out", () => {
  const r = world()
  const c = commit(r, {}, 'for big fish')
  const clean = sh(r.dir, 'commit-tree', '-m', 'nothing', '-p', 'HEAD~1', 'HEAD^{tree}')
  sh(r.dir, 'replace', 'HEAD', clean)
  assert.deepEqual(places(look(r)), [`commit ${c}, its message: ${FISH}`])
})

test('where it cannot be told what origin has, or git or the list fails, it is not clean', () => {
  const cases: Array<[(r: Lane) => void, RegExp]> = [
    [(r) => sh(r.dir, 'remote', 'remove', 'origin'), /no remote named origin/],
    [(r) => {
      const gone = sh(r.dir, 'rev-parse', 'HEAD~1')
      fs.rmSync(path.join(r.dir, '.git', 'objects', gone.slice(0, 2), gone.slice(2)), { force: true })
    }, /git rev-list failed/],
    [(r) => listed(r, '{'), /the list .* cannot be read, so nothing is pushed: it is not JSON/],
    [(r) => fs.rmSync(path.join(r.dir, '.git', 'objects', sh(r.dir, 'rev-parse', 'HEAD:a.txt').replace(/^(..)/, '$1/')), { force: true }), /not in this checkout/],
  ]
  for (const [spoil, why] of cases) {
    const r = world()
    commit(r, { 'a.txt': 'one of its own\n' })
    assert.equal(look(r).is, 'clean')
    spoil(r)
    assert.match(places(look(r)).join(), why)
  }
  const r = world()
  assert.equal(lookThrough({ repo: r.dir, sha: '--all', branch: 'lane', data: r.data }).is, 'not known')
  assert.equal(lookThrough({ repo: path.join(r.dir, 'none'), sha: r.head, branch: 'lane', data: r.data }).is, 'not known')
})

test('where nothing is known here of what origin has, as before a first push, the whole history is looked through; there is no branch for a pull request', () => {
  const r = world()
  sh(r.dir, 'checkout', '-q', 'main')
  const old = commit(r, { 'a.txt': 'big fish\n' }, 'long ago')
  sh(r.dir, 'checkout', '-q', '-B', 'lane')
  commit(r, { 'a.txt': 'x\n' })
  sh(r.dir, 'remote', 'remove', 'origin')
  sh(r.dir, 'init', '-q', '--bare', '-b', 'main', path.join(r.dir, 'sandbox', 'new.git'))
  sh(r.dir, 'remote', 'add', 'origin', path.join(r.dir, 'sandbox', 'new.git'))
  const l = look(r)
  assert.deepEqual([places(l), l.commits], [[`commit ${old}, a.txt line 1: ${FISH}`], 3])
  assert.match(seenLine(l, false), /3 commits of its whole history, since what is there already cannot be told/)
  const go = (): number => outgoingCommand(['--repo', r.dir], r.data, () => {})
  assert.equal(go(), 3)
  listed(r, names('red door'))
  assert.deepEqual([look(r).is, go()], ['clean', 0])
  const pr = lookThrough({ repo: r.dir, sha: sh(r.dir, 'rev-parse', 'HEAD'), branch: 'lane', data: r.data, then: 'pr' })
  assert.match(places(pr).join(), /^not known: no branch of origin is known here to open a pull request into\. Ask origin: git -C ".+" fetch origin\. Where it has none yet, push the one it is to go into first$/)
})

// What origin has is asked for right before a push. Another hand's changes there are made with a clone.
const asked = (r: Lane, then: 'push' | 'pr' = 'push'): Looked => lookThrough({ repo: r.dir, sha: sh(r.dir, 'rev-parse', 'HEAD'), branch: 'lane', data: r.data, then, ask: true })
const refs = (r: Lane): string => sh(r.dir, 'for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/remotes/origin/')
function moveOn(r: Lane, ...how: string[]): string {
  const other = path.join(tmp('engine-other-'), 'c')
  sh(r.dir, 'clone', '-q', r.origin, other)
  sh(other, 'commit', '-q', '--allow-empty', ...how)
  sh(other, 'push', '-q', '-f', 'origin', 'main')
  return sh(other, 'rev-parse', 'HEAD')
}

test('asked, a branch that is known here counts only where origin has it at that commit: not at another address, and not where it was deleted', () => {
  for (const spoil of [
    (r: Lane) => sh(r.origin, 'update-ref', '-d', 'refs/heads/old'),
    (r: Lane) => {
      const to = path.join(tmp('engine-pub-'), 'pub.git')
      sh(r.dir, 'init', '-q', '--bare', '-b', 'main', to)
      sh(r.dir, 'remote', 'set-url', 'origin', to)
    },
  ]) {
    const r = world()
    const c = commit(r, { 'a.txt': 'big fish\n' })
    sh(r.dir, 'push', '-q', 'origin', 'HEAD:refs/heads/old')
    sh(r.dir, 'config', 'fetch.prune', 'true')
    assert.deepEqual([asked(r).is, asked(r).commits], ['clean', 0])
    const was = refs(r)
    spoil(r)
    assert.equal(look(r).is, 'clean', 'by what is known here')
    assert.deepEqual(places(asked(r)), [`commit ${c}, a.txt line 1: ${FISH}`])
    assert.equal(refs(r), was, 'nothing here is taken away')
  }
})

test('asked, a branch that has moved on there is fetched once, and none that is known here is taken away or written over', () => {
  const r = world()
  sh(r.dir, 'push', '-q', 'origin', 'HEAD:refs/heads/old')
  sh(r.origin, 'update-ref', '-d', 'refs/heads/old')
  sh(r.dir, 'config', 'fetch.prune', 'true')
  const now = moveOn(r, '-m', 'theirs')
  commit(r, { 'b.txt': 'x\n' })
  const ran: string[] = []
  const l = lookThrough({ repo: r.dir, sha: sh(r.dir, 'rev-parse', 'HEAD'), branch: 'lane', data: r.data, then: 'push', ask: true, git: (args, input) => (ran.push(args[0] as string), gitIn(r.dir)(args, input)) })
  assert.deepEqual([l.is, l.commits, l.of, ran.filter((x) => x === 'fetch').length], ['clean', 2, 'that origin does not have', 1])
  assert.equal(sh(r.dir, 'rev-parse', 'refs/remotes/origin/main'), now)
  assert.match(refs(r), /^origin\/old /m)
  assert.deepEqual([asked(r, 'pr').is, asked(r, 'pr').commits], ['clean', 2])
  // Written anew there: what was there before may be nowhere else, so it stays here, and does not count.
  const was = refs(r)
  moveOn(r, '--amend', '-m', 'another')
  assert.deepEqual([asked(r).is, asked(r).commits], ['clean', 3])
  assert.match(places(asked(r, 'pr')).join(), /^not known: the branch a pull request goes into is not known here as origin has it now/)
  assert.equal(refs(r), was)
})

test('where origin does not answer, more is looked through, and what a pull request holds is not known', () => {
  const r = world()
  sh(r.dir, 'checkout', '-q', 'main')
  const old = commit(r, { 'a.txt': 'big fish\n' })
  sh(r.dir, 'push', '-q', 'origin', 'main')
  sh(r.dir, 'checkout', '-q', '-B', 'lane')
  commit(r, { 'b.txt': 'x\n' })
  assert.deepEqual([asked(r).is, asked(r, 'pr').is], ['clean', 'clean'])
  sh(r.origin, 'update-ref', '-d', 'refs/heads/main')
  assert.match(places(asked(r, 'pr')).join(), /^not known: the branch a pull request goes into is not known here as origin has it now/)
  fs.rmSync(r.origin, { recursive: true, force: true })
  assert.deepEqual(places(asked(r)), [`commit ${old}, a.txt line 1: ${FISH}`])
  const pr = asked(r, 'pr')
  assert.match(places(pr).join(), /^not known: origin did not say what it has now, so what a pull request would hold is not known/)
  assert.ok(pr.is === 'not known' && pr.detail, 'with what git said of it')
})

test('what git says that is cut short is never taken for clean', () => {
  const r = world(names('red door'))
  commit(r, { 'a.txt': 'x\n', 'b.txt': 'y\n' })
  const o = { repo: r.dir, sha: sh(r.dir, 'rev-parse', 'HEAD'), branch: 'lane', data: r.data }
  for (const [what, cut] of [['rev-list', 5], ['diff-tree', 1], ['diff-tree', 8], ['--batch-check', 60], ['--batch', 1], ['--batch', 30]] as const) {
    let ran = 0
    const l = lookThrough({ ...o, git: (args, input) => {
      const all = gitIn(r.dir)(args, input)
      if (!args.includes(what)) return all
      ran++
      return all.subarray(0, all.length - cut)
    } })
    assert.deepEqual([l.is, ran > 0], ['not known', true], `${what}, ${cut} bytes short`)
  }
  assert.equal(lookThrough(o).is, 'clean')
})

// An answer that ends early between two whole parts, or lacks one, looks like a whole one.
test('an answer of git that lacks whole records is not known: each cut between two, each one gone, an empty one; also at a commit with no change and at a merge', () => {
  const r = world(names('red door'))
  const from = sh(r.dir, 'rev-parse', 'HEAD')
  commit(r, { 'a.txt': 'x\n', 'b.txt': 'y\n' })
  commit(r, {}, 'nothing in it')
  sh(r.dir, 'checkout', '-q', '-b', 'side', from)
  commit(r, { 'c.txt': 'z\n' })
  sh(r.dir, 'checkout', '-q', 'lane')
  sh(r.dir, 'merge', '-q', '--no-ff', '-m', 'merged', 'side')
  put(r, 'd.txt', 'of the merge alone\n')
  put(r, 'e.txt', 'and this\n')
  sh(r.dir, 'add', '-A')
  sh(r.dir, 'commit', '-q', '--amend', '--no-edit')
  const o = { repo: r.dir, data: r.data, branch: 'lane', then: 'push' as const }
  const all = gitIn(r.dir)
  const kept = new Map<string, Buffer>()
  // What git says is asked for once, and then answered from here.
  const once = (args: string[], input?: string[]): Buffer => {
    const key = JSON.stringify([args, input])
    if (!kept.has(key)) kept.set(key, all(args, input))
    return kept.get(key) as Buffer
  }
  const not = (sha: string, what: string, change: (b: Buffer, args: string[]) => Buffer, says: string): void => {
    let ran = 0
    const l = lookThrough({ ...o, sha, git: (args, input) => {
      const b = once(args, input)
      return args.includes(what) ? (ran++, change(b, args)) : b
    } })
    assert.deepEqual([l.is, ran > 0], ['not known', true], says)
  }
  // The merge last, a commit with no change last, one that changes two files, and one alone.
  for (const sha of ['HEAD', 'HEAD~1', 'HEAD~2', 'HEAD~3'].map((x) => sh(r.dir, 'rev-parse', x))) {
    assert.equal(lookThrough({ ...o, sha }).is, 'clean')
    let said: string[] = []
    not(sha, 'diff-tree', (b) => {
      said = b.toString('latin1').split('\0').slice(0, -1)
      return Buffer.alloc(0)
    }, 'an empty diff-tree')
    const joined = (parts: string[]): Buffer => Buffer.from(parts.map((p) => `${p}\0`).join(''), 'latin1')
    for (let n = 1; n < said.length; n++) not(sha, 'diff-tree', () => joined(said.slice(0, n)), `diff-tree, ${n} of ${said.length} parts`)
    for (const [i, s] of said.entries()) if (s.startsWith(':')) not(sha, 'diff-tree', () => joined([...said.slice(0, i), ...said.slice(i + 2)]), `diff-tree without part ${i}`)
    const lines = (b: Buffer): string[] => b.toString('utf8').split('\n').slice(0, -1)
    for (const both of [true, false]) not(sha, 'rev-list', (b, args) => (args.includes('--count') && !both ? b : Buffer.alloc(0)), 'an empty rev-list')
    not(sha, 'rev-list', (b, args) => (args.includes('--count') ? b : Buffer.from(lines(b).slice(0, -1).map((l) => `${l}\n`).join(''))), 'rev-list without its last')
    not(sha, 'rev-list', (b, args) => (args.includes('--count') ? b : Buffer.from(lines(b).slice(1).map((l) => `${l}\n`).join(''))), 'rev-list without its first')
    not(sha, '--count', () => Buffer.alloc(0), 'no count')
  }
  // Of a merge each record has a part for each parent.
  not(sh(r.dir, 'rev-parse', 'HEAD'), 'diff-tree', (b) => Buffer.from(b.toString('latin1').replaceAll('::000000 000000 100644', ':000000 100644').replaceAll(/( 0{40})( 0{40} [0-9a-f]{40}) AA/g, '$2 A'), 'latin1'), 'a merge told as one parent')
  // What is really empty is clean.
  sh(r.dir, 'push', '-q', 'origin', 'HEAD:refs/heads/lane')
  const l = lookThrough({ ...o, sha: sh(r.dir, 'rev-parse', 'HEAD') })
  assert.deepEqual([l.is, l.commits], ['clean', 0])
})

test('an address, a folder or a branch that git tells in part is not taken for a whole one', () => {
  const r = world({ names: [{ text: 'big fish' }], private: ['some/where'] })
  commit(r, { 'a.txt': 'big fish\n' })
  sh(r.dir, 'remote', 'set-url', 'origin', 'https://github.com/some/where-else')
  const at = (change: (b: Buffer, args: string[]) => Buffer): string => lookThrough({ repo: r.dir, sha: sh(r.dir, 'rev-parse', 'HEAD'), branch: 'lane', data: r.data, then: 'push', git: (args, input) => change(gitIn(r.dir)(args, input), args) }).is
  assert.equal(at((b) => b), 'found')
  assert.equal(at((b, args) => (args[1] === 'get-url' ? b.subarray(0, b.length - 6) : b)), 'not known')
  assert.equal(at((b, args) => (args[0] === 'worktree' ? b.subarray(0, 14) : b)), 'not known')
  // Pushed to two places, of which one is private, and the other is left out.
  sh(r.dir, 'remote', 'set-url', '--push', 'origin', 'https://github.com/some/where')
  sh(r.dir, 'remote', 'set-url', '--add', '--push', 'origin', 'https://github.com/some/other')
  assert.equal(at((b) => b), 'found')
  assert.equal(at((b, args) => (args.includes('--all') ? b.subarray(0, b.indexOf(10) + 1) : b)), 'not known')
})

// ---------- what is looked for ----------
test('a name is found whatever its case and what is between its words, but not inside a longer word', () => {
  const r = lane()
  for (const [name, yes, no] of [
    ['big fish', ['big fish', 'BIG-FISH', 'bigfish', 'big_fish', 'BigFish', 'myBigFishTank', 'big\u00a0fish', 'big\u2011fish', 'bigfish2', 'HTTPBigFish', 'BIGFISHes', 'x/bigfish.md'], ['bigfishes', 'abigfish', 'big fishing', 'big.fish', 'MYBIGFISHTANK']],
    ['BigFish', ['big fish', 'big-fish', 'bigfish'], ['bigfishes']],
    ['art', ['art', 'my-art', 'ART', 'modernArt', 'artRoom', 'art3'], ['start', 'Start', 'artist', 'STARTS', 'party']],
    ['ACME', ['acme', 'ACMETools', 'ACMEtools', 'acme_x'], ['acmes', 'lacme']],
    ['area 51', ['area51', 'Area-51x'], ['area 512']],
    ['zo\u00eb', ['Zoe\u0308', 'ZO\u00cb'], ['zoe']],
    ['a.b (c)', ['A.B (C)'], ['axb (c)']],
    ['\u5c71\u7530', ['\u5c71\u7530\u3055\u3093'], ['\u5c71']],
  ] as const) {
    // Each on a line of its own, those that are to be found first.
    listed(r, names(name))
    const c = commit(r, { [`${name.length}.txt`]: `${[...yes, ...no].join('\n')}\n` })
    assert.deepEqual(places(look(r)).filter((p) => p.includes(c)), yes.map((_, i) => `commit ${c}, ${name.length}.txt line ${i + 1}: ${JSON.stringify(name)}`))
  }
})

test("a name that a line's end parts is found, in a message and in a file", () => {
  const r = world()
  const c = commit(r, { 'a.txt': 'one\nof the big\r\n  fish here\n' }, 'work\n\nmade for the big\nfish')
  assert.deepEqual(places(look(r)), [`commit ${c}, its message: ${FISH}`, `commit ${c}, a.txt line 2: ${FISH}`])
})

test('a name is found where a comment is wrapped inside it, and right after an escape in a string', () => {
  const r = world()
  const yes = [
    '// made for the people of big\n// fish, who asked', '# made for the big\n# fish people', ' * made for the big\r\n * fish people', '> made for the big\n> fish people', '; the big\n\t;; fish', '> // the big\n> // fish',
    "const t = 'dear\\nbig fish\\n'", "const t = 'one\\tbig-fish'", 'const re = /\\bbigfish\\b/', '{"body":"Dear all,\\nbig fish wants it\\n"}', 'https://x.invalid/?r=https%3A%2F%2Fx.invalid%2Fbig-fish', 'https://x.invalid/Big%20Fish/a.pdf',
  ]
  const files = Object.fromEntries(yes.map((body, i) => [`${String(i).padStart(2, '0')}.txt`, `${body}\n`]))
  const c = commit(r, files)
  assert.deepEqual(places(look(r)), Object.keys(files).map((f) => `commit ${c}, ${f} line 1: ${FISH}`))
  const said = commit(r, {}, 'work\n\n> made for the big\n> fish')
  assert.ok(places(look(r)).includes(`commit ${said}, its message: ${FISH}`))
  // A mark inside a line parts two words, and an escape is not a word's own letters.
  const n = commit(r, { 'no.txt': 'big / fish\nbig # fish\nabig fish\n\\nabig fish\n' })
  assert.ok(!places(look(r)).some((p) => p.includes(n)), places(look(r)).join('\n'))
  // A long run of what may stand between is read once, and not anew from each place in it.
  const long = commit(r, { 'long.txt': `big\n${'/'.repeat(400_000)}\nbig\n${' #'.repeat(200_000)}x\n` })
  const from = Date.now()
  assert.ok(!places(look(r)).some((p) => p.includes(long)))
  assert.ok(Date.now() - from < 15_000)
})

test("a folder's path is found as Claude Code names the folder it keeps for it", () => {
  for (const [home, at] of [[HOME, 'C--Users-mira-site'], ['C:\\Users\\mira.of the\\big_x', 'c--Users-mira-of-the-big-x']] as const) {
    process.env.USERPROFILE = process.env.HOME = home
    const r = lane()
    const c = commit(r, { 'a.txt': `~/.claude/projects/${at}/a.jsonl\nC--Users-miranda\nC-Users-mira\n` })
    assert.deepEqual(places(look(r)), [`commit ${c}, a.txt line 1: the path of your home folder`])
  }
})

test("the home folder's path is found after an escape", () => {
  const r = lane()
  const c = commit(r, { 'a.txt': "'x\\nc:/users/mira'\n" })
  assert.deepEqual(places(look(r)), [`commit ${c}, a.txt line 1: the path of your home folder`])
})

test('with no list the paths of the home folder and of the main checkout are looked for, in each way they are written; the user name alone is not', () => {
  const r = lane(true)
  const main = path.dirname(fs.realpathSync.native(path.resolve(r.dir, sh(r.dir, 'rev-parse', '--git-common-dir'))))
  const ways = (p: string): string[] => [p, p.replaceAll('\\', '/'), p.replace(/^(\w):/, '/$1').replaceAll('\\', '/'), p.replaceAll('\\', '\\\\'), p.toUpperCase(), `file:///${p.replaceAll('\\', '/').replace(':', '%3A')}/x`]
  const c = commit(r, { 'home.txt': ways(HOME).join('\n'), 'main.txt': ways(main).join('\n'), 'not.txt': 'mira\nC:\\Users\\miranda\nC:/Users\n/home/mira\n' })
  const want = (file: string, says: string): string[] => ways('').map((_, i) => `commit ${c}, ${file} line ${i + 1}: ${says}`)
  assert.deepEqual(places(look(r)), [...want('home.txt', 'the path of your home folder'), ...want('main.txt', "the path of this checkout's main folder")])
  // An empty list is no list.
  for (const list of [{}, { names: [] }, { names: [], private: [] }]) {
    listed(r, list)
    assert.equal(places(look(r)).length, 12)
  }
})

test("a checkout under the home folder is found by the home folder's path alone, once", () => {
  const r = lane()
  process.env.USERPROFILE = process.env.HOME = path.dirname(r.dir)
  commit(r, { 'a.txt': `${r.dir}\n` })
  assert.deepEqual(places(look(r)).map((p) => p.replace(/^commit \w+, /, '')), ['a.txt line 1: the path of your home folder'])
})

// ---------- which repository ----------
test('which repository it is comes from its address, https or ssh', () => {
  for (const url of ['https://github.com/Some/Where.git', 'https://github.com/some/where', 'https://me:t@github.com/some/where/', 'git@github.com:some/where.git', 'ssh://git@github.com/some/where.git', 'ssh://git@github.com:22/some/where', 'work:some/where.git']) assert.equal(repoOf(url), 'some/where', url)
  for (const url of ['C:/some/where', 'C:\\some\\where', '/some/where', '../some/where', 'file:///some/where', 'https://example.invalid/a/b/c', 'https://example.invalid/where', '']) assert.equal(repoOf(url), null, url)
})

test('a name is not looked for in a repository it is excepted in, and nothing in a private one', () => {
  const r = world({ names: [{ text: 'big fish', except: ['Some/Where'] }, { text: 'red door' }] })
  commit(r, { 'a.txt': 'big fish\nred door\nC:/Users/mira\n' })
  assert.equal(places(look(r)).length, 3, 'its origin is a folder, which has no such name')
  sh(r.dir, 'remote', 'set-url', 'origin', 'git@github.com:some/where.git')
  assert.deepEqual(places(look(r)).map((p) => p.replace(/^commit \w+, /, '')), ['a.txt line 2: "red door"', 'a.txt line 3: the path of your home folder'])
  listed(r, { names: [{ text: 'red door' }], private: ['SOME/where'] })
  assert.equal(look(r).is, 'private')
  assert.equal(heldBack(look(r), false), null)
  sh(r.dir, 'remote', 'set-url', 'origin', 'git@github.com:some/where-else.git')
  assert.equal(look(r).is, 'found')
  // It is where it is pushed that counts, and not where it is read from.
  sh(r.dir, 'remote', 'set-url', '--push', 'origin', 'https://github.com/some/where')
  assert.equal(look(r).is, 'private')
  sh(r.dir, 'remote', 'set-url', '--add', '--push', 'origin', 'https://github.com/some/other')
  assert.equal(look(r).is, 'found', 'with two addresses it is no private one')
  sh(r.dir, 'remote', 'set-url', '--delete', '--push', 'origin', 'https://github.com/some/.*')
  // A damaged list says of no repository that it is private.
  listed(r, '{ "private": ["some/where-else"], "name": [] }')
  assert.equal(look(r).is, 'not known')
})

test("the checkout's own folder may be named where the person says so, and nothing else is let through by it", () => {
  const r = world()
  sh(r.dir, 'remote', 'set-url', 'origin', 'https://github.com/some/where')
  const main = fs.realpathSync.native(r.dir)
  commit(r, { 'a.txt': `${main}\n` })
  const l = look(r)
  assert.deepEqual(places(l).map((p) => p.replace(/^commit \w+, /, '')), ["a.txt line 1: the path of this checkout's main folder"])
  for (const quiet of [false, true]) assert.match(whatThen(l, quiet, () => []).join('\n'), /^where this checkout's folder may be named:\n {2}in some\/where: npm run engine -- outgoing --folder-ok some\/where$/m)
  const go = (...argv: string[]): number => outgoingCommand(argv, r.data, () => {})
  assert.equal(go('--folder-ok', 'Some/Where'), 0)
  assert.equal(look(r).is, 'clean')
  assert.match(noteOf(r.data, r.dir), /for 1 name of your list and the path of your home folder:/)
  const c = commit(r, { 'b.txt': `${HOME}\nbig fish\n${main}\n` })
  assert.deepEqual(places(look(r)), [`commit ${c}, b.txt line 2: ${FISH}`, `commit ${c}, b.txt line 1: the path of your home folder`])
  assert.doesNotMatch(whatThen(look(r), false, () => []).join('\n'), /folder-ok/, 'the home folder has none')
  // Of that repository alone, and until it is taken back.
  sh(r.dir, 'remote', 'set-url', 'origin', 'https://github.com/some/other')
  assert.equal(places(look(r)).length, 4)
  sh(r.dir, 'remote', 'set-url', 'origin', 'https://github.com/some/where')
  assert.equal(go('--not-folder-ok', 'some/where'), 0)
  assert.equal(places(look(r)).length, 4)
})

test('pushed to another place than it is read from, or to two, nothing is known of what is there: the whole history is looked through', () => {
  const r = world()
  sh(r.dir, 'checkout', '-q', 'main')
  const old = commit(r, { 'a.txt': 'big fish\n' }, 'long ago')
  sh(r.dir, 'push', '-q', 'origin', 'main')
  sh(r.dir, 'checkout', '-q', '-B', 'lane')
  commit(r, { 'b.txt': 'x\n' })
  assert.deepEqual(places(look(r)), ['clean'])
  sh(r.dir, 'remote', 'set-url', '--push', 'origin', 'git@example.invalid:some/where.git')
  const l = look(r)
  assert.deepEqual([places(l), l.commits], [[`commit ${old}, a.txt line 1: ${FISH}`], 3])
  assert.match(seenLine(l, false), /3 commits of its whole history, since what is there already cannot be told/)
  listed(r, { names: [{ text: 'big fish', except: ['some/where'] }] })
  assert.deepEqual(places(look(r)), ['clean'], 'the exception is of the place it goes to')
  sh(r.dir, 'remote', 'set-url', '--add', '--push', 'origin', 'git@example.invalid:some/where-else.git')
  assert.equal(look(r).is, 'found')
  // The same place on another machine is another place.
  sh(r.dir, 'config', '--unset-all', 'remote.origin.pushurl')
  sh(r.dir, 'remote', 'set-url', 'origin', 'https://one.invalid/some/where')
  sh(r.dir, 'remote', 'set-url', '--push', 'origin', 'https://two.invalid/some/where')
  assert.equal(look(r).commits, 3)
  sh(r.dir, 'remote', 'set-url', '--push', 'origin', 'git@one.invalid:Some/where.git')
  assert.equal(look(r).commits, 1)
})

// ---------- the list ----------
test('a list that is damaged is said to be, without a word of what is in it; a text that would be found everywhere is damage', () => {
  const data = tmp('engine-list-')
  assert.deepEqual(readList(data), { file: path.join(data, 'outgoing.json'), exists: false, list: { names: [], private: [], folder: [] }, problem: null })
  for (const bad of ['big fish', '{"names":[{"text":"big fish"}', '[]', '"big fish"', '{"name":[{"text":"big fish"}]}', '{"names":["big fish"]}', '{"names":{"text":"big fish"}}', '{"names":[{"text":""}]}', '{"names":[{"text":" - "}]}', '{"names":[{"text":"big fish","except":"a/b"}]}', '{"names":[{"text":"big fish","except":["big fish"]}]}', '{"names":[{"text":"big fish","but":[]}]}', '{"private":"a/b"}', '{"private":["big fish"]}', '{"folder":["big fish"]}', '{"folder":"a/b"}', '{"names":null}']) {
    listed({ data }, bad)
    const { problem } = readList(data)
    assert.match(problem ?? '', /^the list of what may not go out cannot be read, so nothing is pushed: /, bad)
    assert.doesNotMatch(problem ?? '', /fish/i, bad)
  }
  // As an editor on Windows writes it.
  listed({ data }, '\uFEFF{"names":[{"text":"big fish"}]}')
  assert.equal(readList(data).list.names.length, 1)
})

test('the command adds, excepts, drops and hides, whole or not at all, and lists what is looked for', () => {
  const data = path.join(tmp('engine-list-'), 'data')
  const said: string[] = []
  const go = (...argv: string[]): number => outgoingCommand(argv, data, (l) => said.push(l))
  const file = (): unknown => JSON.parse(fs.readFileSync(path.join(data, 'outgoing.json'), 'utf8'))
  assert.equal(go('--add', 'big fish'), 0)
  assert.equal(go('--add', 'red door', '--except', 'a/b', '--except', 'c/d'), 0)
  assert.equal(go('--add', 'Big-Fish', '--except', 'a/b'), 0)
  assert.equal(go('--private', 'e/f'), 0)
  assert.equal(go('--folder-ok', 'g/h'), 0)
  assert.deepEqual(file(), { names: [{ text: 'big fish', except: ['a/b'] }, { text: 'red door', except: ['a/b', 'c/d'] }], private: ['e/f'], folder: ['g/h'] })
  said.length = 0
  assert.equal(go(), 0)
  assert.match(said.join('\n'), /name 1: "big fish", but not in a\/b\n {2}name 2: "red door", but not in a\/b, c\/d\n {2}the path of your home folder: C:\\Users\\mira\n[^]*private .*: e\/f\n.*own folder may be named: g\/h\n/)
  assert.equal(go('--drop', 'BIG FISH'), 0)
  assert.equal(go('--not-private', 'E/F'), 0)
  assert.equal(go('--not-folder-ok', 'G/H'), 0)
  assert.deepEqual(file(), { names: [{ text: 'red door', except: ['a/b', 'c/d'] }], private: [], folder: [] })
  for (const [argv, why] of [[['--drop', 'big fish'], /not on the list/], [['--add', ''], /needs a value/], [['--add', '--'], /a letter or a digit/], [['--add'], /needs a value/], [['--private', 'e'], /owner\/repo/], [['--folder-ok', 'e'], /owner\/repo/], [['--except', 'a/b'], /goes with --add/], [['--add', 'x', '--except', 'b'], /owner\/repo/], [['--add', 'x', '--drop', 'red door'], /one thing at a time/], [['x', 'y'], /unexpected argument/]] as Array<[string[], RegExp]>) assert.throws(() => go(...argv), why)
  assert.deepEqual(fs.readdirSync(data), ['outgoing.json'])
  // What cannot be read is left as it is.
  listed({ data }, '{"names":')
  assert.throws(() => go('--add', 'x'), /it is not JSON/)
  assert.equal(fs.readFileSync(path.join(data, 'outgoing.json'), 'utf8'), '{"names":')
})

test('a name added as one word is said to be found as one word alone', () => {
  const data = path.join(tmp('engine-list-'), 'data')
  const added = (text: string): string => {
    const said: string[] = []
    outgoingCommand(['--add', text], data, (l) => said.push(l))
    return said.join('\n')
  }
  assert.match(added('bigfish'), /^it is found as one word alone: if it is also written in two, add it with its space$/m)
  for (const two of ['big fish', 'BigFish', 'red-door']) assert.doesNotMatch(added(two), /one word/, two)
})

test('the list is not written where git could take it into a commit, and one that cannot be put in its place leaves the old one whole', () => {
  const r = lane()
  const go = (data: string, ...argv: string[]): number => outgoingCommand(argv, data, () => {})
  const data = path.join(r.dir, 'data')
  assert.throws(() => go(data, '--add', 'big fish'), /is in a checkout that does not ignore it, so a commit could take it in: nothing was written\. Add it to .*\.gitignore/)
  assert.ok(!fs.existsSync(data))
  // The file that is written first is ignored too, or neither is written.
  put(r, '.gitignore', 'sandbox/\ndata/outgoing.json\n')
  assert.throws(() => go(data, '--private', 'a/b'), /does not ignore it/)
  put(r, '.gitignore', 'sandbox/\ndata/\n')
  assert.equal(go(data, '--add', 'big fish'), 0)
  assert.equal(sh(r.dir, 'status', '--porcelain', '-uall', '--', 'data'), '')
  // One that git has already is not ignored, whatever .gitignore says.
  sh(r.dir, 'add', '-f', 'data/outgoing.json')
  assert.throws(() => go(data, '--add', 'red door'), /does not ignore it/)
  sh(r.dir, 'rm', '-q', '--cached', 'data/outgoing.json')
  // Interrupted before it is in its place.
  const tmpFile = path.join(data, `outgoing.json.${process.pid}.tmp`)
  fs.mkdirSync(tmpFile)
  assert.throws(() => go(data, '--add', 'red door'))
  assert.deepEqual(readList(data).list.names.map((n) => n.text), ['big fish'])
})

test('--repo looks through the branch that is checked out: 0 when it is clean, 3 when something is found, 2 when it cannot be told', () => {
  const r = world()
  const said: string[] = []
  const go = (): number => {
    said.length = 0
    return outgoingCommand(['--repo', r.dir], r.data, (l) => said.push(l))
  }
  assert.equal(go(), 0)
  assert.match(said.join('\n'), /1 commit that origin\/main does not have, and the branch's name\nnothing was found\norigin was not asked: this goes by what is known here of it/)
  commit(r, { 'a.txt': 'big fish\n' })
  assert.equal(go(), 3)
  assert.match(said.join('\n'), /, a\.txt line 1: "big fish"/)
  assert.match(said.join('\n'), /^to take it out, rewrite the commits[^]*^ {2}everywhere: npm run engine -- outgoing --drop "big fish"$/m)
  sh(r.dir, 'checkout', '-q', '--detach')
  assert.equal(go(), 2)
  sh(r.dir, 'checkout', '-q', 'lane')
  listed(r, { private: ['a/b'] })
  sh(r.dir, 'remote', 'set-url', 'origin', 'https://github.com/a/b')
  assert.equal(go(), 0)
  assert.match(said.join('\n'), /on your private list/)
})

// ---------- what is said ----------
test('at most twenty places are said and how many more, what to do, and the commands; said quietly there is no name in any of it', () => {
  const r = world(names('red door', 'big fish'))
  sh(r.dir, 'remote', 'set-url', 'origin', 'https://github.com/some/where')
  const c = commit(r, { 'a.txt': 'big fish\n'.repeat(23), 'x/big-fish.txt': 'red door\n' }, 'x')
  const l = look(r, 'big-fish')
  const byHand = (branch: string): string[] => [`git push origin x:refs/heads/${branch}`]
  const loud = heldBack(l, false)
  assert.match(loud?.why ?? '', /in 26 places$/)
  assert.deepEqual([loud?.lines[0], loud?.lines[19], loud?.lines[20]], [`  commit ${c}, a.txt line 1: ${FISH}`, `  commit ${c}, a.txt line 20: ${FISH}`, '  and 6 more'])
  const then = whatThen(l, false, byHand)
  assert.match(then[0] ?? '', /^the work is done and committed here, and was not sent\. This is kept nowhere but above\. To look through the branch as it is by then, which is free and asks origin nothing, so it may say other than this: npm run engine -- outgoing --repo "/)
  assert.deepEqual(then.slice(3), [
    'where "big fish" may be public:', '  in some/where: npm run engine -- outgoing --add "big fish" --except some/where', '  everywhere: npm run engine -- outgoing --drop "big fish"',
    `if it may go out as it is, push it by hand, which is free. In ${r.dir}:`, '  git push origin x:refs/heads/big-fish',
  ])
  assert.match(then[1] ?? '', /rewrite the commits/)
  assert.match(then[2] ?? '', /give it another name/)
  // Few enough that each kind of place is said.
  const t = world(names('red door', 'big fish'))
  commit(t, { 'x/big-fish.txt': 'red door\n' }, 'for big fish')
  const q = look(t, 'big-fish')
  const quiet = [heldBack(q, true)?.why, ...(heldBack(q, true)?.lines ?? []), ...whatThen(q, true, byHand)].join('\n')
  assert.doesNotMatch(quiet, /fish|red|door/i)
  for (const words of ['its message: name 2 of your list', 'the name of a file: name 2 of your list', 'that file line 1: name 1 of your list', "the branch's name: name 2 of your list", '--drop <name 2>', 'refs/heads/<the branch>']) assert.ok(quiet.includes(words), `${words}\n${quiet}`)
})

test("where the checkout's folder, its address or its base has a listed name, a quiet text has what stands for it, and says where each is told", () => {
  const r = lane()
  listed(r, names('red door', 'big fish'))
  const dir = path.join(tmp('engine-named-'), 'big-fish')
  sh(r.dir, 'worktree', 'add', '-q', '-b', 'work', dir)
  const IS = '<the checkout> is the folder that this start names as its repo'
  assert.deepEqual(hushed(dir, r.data).lines([`free: npm run engine -- outgoing --repo "${dir}"`, `In ${dir}:`]), ['free: npm run engine -- outgoing --repo "<the checkout>"', 'In <the checkout>:', IS])
  // The launch's refusal is kept too.
  assert.deepEqual(atLaunch(dir, r.data, 'push'), [])
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'the red door')
  const said = atLaunch(dir, r.data, 'push').join('\n')
  assert.ok(said.endsWith(`--repo "<the checkout>". A start without --then goes. ${IS}`), said)
  assert.doesNotMatch(said, /big.?fish|red.?door/i)
  // Its base, and an address that has no owner/repo.
  sh(dir, 'update-ref', 'refs/remotes/origin/big-fish', 'HEAD~1')
  sh(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/big-fish')
  sh(dir, 'remote', 'set-url', 'origin', '/srv/Big-Fish/x.git')
  assert.deepEqual(hushed(dir, r.data).lines(['1 commit that origin/big-fish does not have', 'gh pr create --base big-fish --head work', 'to /srv/big-fish/x.git']).slice(0, 3), ['1 commit that origin/<the base> does not have', 'gh pr create --base <the base> --head work', 'to <this repository>'])
  // Nothing is hidden where no name is in it, and all of it where the list cannot be read.
  listed(r, names('red door'))
  assert.deepEqual(hushed(dir, r.data).lines([dir]), [dir])
  listed(r, '{')
  assert.equal(hushed(dir, r.data).text(dir), '<the checkout>')
})

test('a name that is no plain text is not put into a command, and no file name moves the cursor', () => {
  const r = world(names('big "$fish"'))
  const l = look(r, 'x big "$fish"')
  assert.deepEqual(places(l), [`the branch's name: ${JSON.stringify('big "$fish"')}`])
  assert.ok(whatThen(l, false, () => []).includes('  everywhere: npm run engine -- outgoing --drop <name 1>'))
})

test('the note of a look counts the names and gives none', () => {
  const r = world({ names: [{ text: 'big fish', except: ['some/where'] }, { text: 'red door' }] })
  assert.match(noteOf(r.data, r.dir), /for 2 names of your list and the paths of your home folder and of this checkout's main folder.*There origin was not asked: this goes by what is known here of it/)
  sh(r.dir, 'remote', 'set-url', 'origin', 'https://github.com/some/where')
  assert.match(noteOf(r.data, r.dir), /for 1 name of your list and/)
  assert.doesNotMatch(noteOf(r.data, r.dir), /fish|door/)
  listed(r, { private: ['some/where'] })
  assert.match(noteOf(r.data, r.dir), /is not looked through .*on your private list/)
  fs.rmSync(path.join(r.data, 'outgoing.json'))
  assert.match(noteOf(r.data, r.dir), /for the paths of .*You have no list of names, so only these paths are looked for: npm run engine -- outgoing --add/)
})

// ---------- the push itself ----------
test('the push takes the one commit, and no tag of it, whatever git is set to', () => {
  const r = world()
  const c = commit(r, {}, 'x')
  sh(r.dir, 'tag', '-a', 'big-fish', '-m', 'for big fish')
  sh(r.dir, 'config', 'push.followTags', 'true')
  sh(r.dir, ...pushArgs(sh(r.dir, 'rev-parse', 'HEAD'), 'lane'))
  assert.equal(sh(r.origin, 'for-each-ref', '--format=%(refname)'), 'refs/heads/lane\nrefs/heads/main')
  assert.ok(sh(r.origin, 'rev-parse', 'lane').startsWith(c))
})
