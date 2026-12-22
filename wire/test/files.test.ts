// Files by version: what is recorded when a message is sent, what the receiver is shown when it is
// read, and how much is ever read. Every file is made up and lives in the test's own folder.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { MAX_FILE, MAX_FILES } from '../src/files.ts'
import { hear, render, say } from '../src/wire.ts'
import type { Result } from '../src/wire.ts'
import { A, B, world } from './helpers.ts'

const sha = (body: string | Buffer): string => crypto.createHash('sha256').update(body).digest('hex').slice(0, 12)
const slashes = (p: string): string => p.replace(/\\/g, '/')
const refused = (r: Result): string => (r.did === 'refused' ? r.refused : `not refused: ${r.did}`)

function desk() {
  const w = world()
  hear(w.call(A))
  hear(w.call(B))
  const put = (name: string, body: string | Buffer): string => {
    const file = path.join(w.lab, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, body)
    return slashes(file)
  }
  /** What the last message recorded. */
  const recorded = () => {
    const e = w.events().findLast((e) => e.t === 'say')
    assert.ok(e?.t === 'say')
    return e.files ?? []
  }
  return { ...w, put, recorded }
}

/** Every open and stat made of a file under `dir`, or of a network path. */
function watch(t: TestContext, dir: string) {
  const seen = { opened: [] as string[], statted: [] as string[] }
  const under = (p: unknown): boolean => typeof p === 'string' && (slashes(p).startsWith(slashes(dir) + '/') || slashes(p).startsWith('//'))
  const open = fs.openSync
  t.mock.method(fs, 'openSync', ((p: fs.PathLike, ...rest: [fs.OpenMode?]) => {
    if (under(p)) seen.opened.push(slashes(String(p)))
    return open(p, rest[0] ?? 'r')
  }) as typeof fs.openSync)
  for (const name of ['statSync', 'lstatSync'] as const) {
    const real = fs[name] as (p: fs.PathLike, o?: fs.StatSyncOptions) => fs.Stats
    t.mock.method(fs, name, ((p: fs.PathLike, o?: fs.StatSyncOptions) => {
      if (under(p) && !String(p).endsWith('.git')) seen.statted.push(slashes(String(p)))
      return real(p, o)
    }) as never)
  }
  return seen
}

test('a file is recorded with its size and hash as it was when sent, and shown as same', () => {
  const d = desk()
  const body = 'x'.repeat(7214)
  const file = d.put('docs/contract.md', body)
  const r = say(d.call(A), { to: B, text: 'read this', files: ['docs/contract.md'] })
  assert.deepEqual(d.recorded(), [{ path: file, bytes: 7214, hash: sha(body) }])
  assert.ok(render(r).includes(`\n  file: ${file} @ ${sha(body)} (7,214 bytes)`), render(r))
  const got = render(hear(d.call(B)))
  assert.ok(got.includes(`\n  file: ${file} @ ${sha(body)} (7,214 bytes): same`), got)
})

test('a file changed, of the same length or another, or gone since it was sent is said so', () => {
  const d = desk()
  const names = ['same-size.md', 'longer.md', 'removed.md', 'folder.md']
  for (const n of names) d.put(n, 'aaaa')
  say(d.call(A), { to: B, text: 'look', files: names })
  d.put('same-size.md', 'bbbb')
  d.put('longer.md', 'aaaaaa')
  fs.rmSync(path.join(d.lab, 'removed.md'))
  fs.rmSync(path.join(d.lab, 'folder.md'))
  fs.mkdirSync(path.join(d.lab, 'folder.md'))
  const got = render(hear(d.call(B)))
  assert.match(got, /same-size\.md @ .*: changed since it was sent/)
  assert.match(got, /longer\.md @ .*: changed since it was sent/)
  assert.match(got, /removed\.md @ .*: gone/)
  assert.match(got, /folder\.md @ .*: gone/)
  d.put('same-size.md', 'aaaa')
  assert.match(render(hear(d.call(B), { again: true })), /same-size\.md @ .*: same/, 'looked at again each time it is shown')
})

test('a file over 2 MB, missing or not a file is recorded with why, and the message is sent', (t) => {
  const d = desk()
  d.put('whole.bin', Buffer.alloc(MAX_FILE))
  const big = d.put('big.bin', Buffer.alloc(MAX_FILE + 1))
  fs.mkdirSync(path.join(d.lab, 'sub'))
  const seen = watch(t, d.lab)
  const r = say(d.call(A), { to: B, text: 'here', files: ['whole.bin', 'big.bin', './nothing.md', 'sub'] })
  assert.equal(r.did, 'said')
  assert.deepEqual(d.recorded().map((f) => ('why' in f ? f.why : f.bytes)), [MAX_FILE, 'over 2 MB', 'missing', 'not a file'])
  assert.equal(seen.opened.includes(big), false, 'a large file is asked about once and never opened')
  assert.equal(seen.statted.filter((p) => p === big).length, 1)
  const got = render(hear(d.call(B)))
  assert.match(got, /big\.bin: not hashed, over 2 MB/)
  assert.match(got, /nothing\.md: not hashed, missing/)
})

test('a file that cannot be opened is recorded as unreadable, and one that becomes so is said', (t) => {
  const d = desk()
  d.put('held.md', 'abc')
  d.put('later.md', 'abc')
  say(d.call(A), { to: B, text: 'here', files: ['later.md'] })
  const open = fs.openSync
  t.mock.method(fs, 'openSync', ((p: fs.PathLike, flags: fs.OpenMode) => {
    if (/held\.md|later\.md/.test(String(p))) throw Object.assign(new Error('held by another program'), { code: 'EACCES' })
    return open(p, flags)
  }) as typeof fs.openSync)
  assert.equal(say(d.call(A), { to: B, text: 'and', files: ['held.md'] }).did, 'said')
  assert.deepEqual(d.recorded().map((f) => 'why' in f && f.why), ['unreadable'])
  assert.match(render(hear(d.call(B))), /later\.md @ .*: cannot be read now/)
})

test('a network or device path is never asked about', (t) => {
  const d = desk()
  const seen = watch(t, d.lab)
  const r = say(d.call(A), { to: B, text: 'there', files: ['\\\\nas\\share\\a.md', '//nas/share/b.md'] })
  assert.equal(r.did, 'said')
  assert.ok(d.recorded().every((f) => 'why' in f && /network or device/.test(f.why)))
  hear(d.call(B))
  assert.deepEqual([seen.opened, seen.statted], [[], []])
})

test('files are at most 8, paths only, and need a full folder to be read against', () => {
  const d = desk()
  const n = d.events().length
  const many = Array.from({ length: MAX_FILES + 1 }, (_, i) => `f${i}`)
  assert.equal(MAX_FILES, 8)
  assert.match(refused(say(d.call(A), { to: B, text: 'x', files: many })), /8 files at most/)
  assert.match(refused(say(d.call(A), { to: B, text: 'x', files: ['host:box:~/a.md'] })), /not a path on this machine/)
  assert.match(refused(say(d.call(A), { to: B, text: 'x', files: [''] })), /name the file/)
  assert.match(refused(say(d.call(A), { to: B, text: 'x', files: ['a.md'], in: 'host:box' })), /`in`/)
  assert.equal(d.events().length, n)
})

test("a relative file is read against `in`, itself read against the hand's folder", () => {
  const d = desk()
  const file = d.put('wt/docs/plan.md', 'plan')
  for (const at of ['wt', './wt', 'wt\\', path.join(d.lab, 'wt'), slashes(path.join(d.lab, 'wt'))]) {
    say(d.call(A), { to: B, text: 'x', files: ['docs\\plan.md'], in: at })
    assert.deepEqual(d.recorded(), [{ path: file, bytes: 4, hash: sha('plan') }], at)
  }
  say(d.call(A), { to: B, text: 'x', files: [file], in: 'elsewhere' })
  assert.deepEqual(d.recorded().map((f) => f.path), [file], 'a full path needs no folder')
})

test('files take the Git Bash and WSL spellings of a drive', { skip: process.platform !== 'win32' }, () => {
  const d = desk()
  const file = d.put('a.md', 'a')
  const drive = file.slice(0, 1).toLowerCase()
  for (const spelled of [`/${drive}${file.slice(2)}`, `/mnt/${drive}${file.slice(2)}`]) {
    say(d.call(A), { to: B, text: 'x', files: [spelled] })
    assert.deepEqual(d.recorded().map((f) => 'hash' in f && f.hash), [sha('a')], spelled)
    say(d.call(A), { to: B, text: 'x', files: ['a.md'], in: spelled.slice(0, -'/a.md'.length) })
    assert.deepEqual(d.recorded().map((f) => 'hash' in f && f.hash), [sha('a')], spelled)
  }
})

test('one call looks at 8 files at most, however many it shows', (t) => {
  const d = desk()
  const names = Array.from({ length: 8 }, (_, i) => `f${i}.md`)
  for (const n of names) d.put(n, n)
  for (let i = 0; i < 3; i++) say(d.call(A), { to: B, text: `m${i}`, files: names })
  const seen = watch(t, d.lab)
  const got = hear(d.call(B))
  assert.equal(got.mail.length, 3)
  assert.equal(seen.opened.length, MAX_FILES, 'each file once, though three messages name it')
  assert.equal(render(got).match(/: same/g)?.length, 24)

  for (let i = 0; i < 2; i++) {
    for (const n of names) d.put(`${i}/${n}`, n)
    say(d.call(A), { to: B, text: `n${i}`, files: names.map((n) => `${i}/${n}`) })
  }
  seen.opened.length = 0
  const more = render(hear(d.call(B)))
  assert.equal(seen.opened.length, MAX_FILES)
  assert.equal(more.match(/: same/g)?.length, 8)
  assert.equal(more.match(/: not looked at again in this result/g)?.length, 8)
})

test('a call that sends files and takes mail with files reads 8 in all', (t) => {
  const d = desk()
  const names = Array.from({ length: 8 }, (_, i) => d.put(`f${i}.md`, `${i}`))
  const others = Array.from({ length: 8 }, (_, i) => d.put(`g${i}.md`, `${i}`))
  say(d.call(A), { to: B, text: 'first', files: names })
  const seen = watch(t, d.lab)
  const r = say(d.call(B), { to: A, text: 'back', files: others })
  assert.equal(r.mail.length, 1)
  assert.equal(seen.opened.length, MAX_FILES)
})

test('one path named by many messages is looked at once in a call', (t) => {
  const d = desk()
  const file = d.put('a', 'x')
  for (let i = 0; i < 20; i++) say(d.call(A), { to: B, text: 'x', files: Array(MAX_FILES).fill('a') })
  const seen = watch(t, d.lab)
  const got = hear(d.call(B))
  assert.ok(got.mail.length > 5, String(got.mail.length))
  assert.deepEqual(seen.statted, [file])
})

test('a stat is one of the 8 looks, whatever it finds', (t) => {
  const d = desk()
  const names = Array.from({ length: 24 }, (_, i) => `g${i}.md`)
  for (const n of names) d.put(n, n)
  for (let i = 0; i < 3; i++) say(d.call(A), { to: B, text: `m${i}`, files: names.slice(i * 8, i * 8 + 8) })
  // Gone, or of another size: a stat says it and nothing is read.
  for (const [i, n] of names.entries()) i % 2 ? fs.rmSync(path.join(d.lab, n)) : d.put(n, `${n} and more`)
  const seen = watch(t, d.lab)
  const got = render(hear(d.call(B)))
  assert.deepEqual([seen.statted.length, seen.opened.length], [MAX_FILES, 0])
  assert.equal(got.match(/: not looked at again in this result/g)?.length, 16)
  assert.equal(got.match(/: (gone|changed since it was sent)\n?/g)?.length, 8)
})

test('the files sent and the files of the mail taken share the 8 looks', (t) => {
  const d = desk()
  const names = Array.from({ length: 8 }, (_, i) => d.put(`f${i}.md`, `${i}`))
  say(d.call(A), { to: B, text: 'first', files: names })
  for (const n of names) fs.rmSync(n)
  const seen = watch(t, d.lab)
  say(d.call(B), { to: A, text: 'back', files: Array.from({ length: 8 }, (_, i) => `./none${i}`) })
  assert.equal(seen.statted.length, MAX_FILES)
})

const linkTo = (target: string, link: string, kind: 'file' | 'junction'): boolean => {
  try {
    fs.symlinkSync(target, link, kind)
    return true
  } catch (e) {
    // Windows lets only some accounts make a link to a file.
    if ((e as NodeJS.ErrnoException).code === 'EPERM') return false
    throw e
  }
}

test('a link to a folder is recorded as a link', (t) => {
  const d = desk()
  d.put('real/a.md', 'a')
  const link = path.join(d.lab, 'linked')
  assert.ok(linkTo(path.join(d.lab, 'real'), link, 'junction'))
  const seen = watch(t, d.lab)
  say(d.call(A), { to: B, text: 'x', files: ['./linked'] })
  assert.deepEqual(d.recorded(), [{ path: slashes(link), why: 'a link is not followed' }])
  assert.deepEqual(seen.statted, [slashes(link)])
})

test('a link to a file is not followed, to here or to a network path, when sent or when read', (t) => {
  const d = desk()
  const real = d.put('a.md', 'a')
  const swapped = d.put('b.md', 'a')
  const link = path.join(d.lab, 'link.md')
  if (!linkTo(real, link, 'file')) return t.skip('this account may not make a link to a file')
  const net = path.join(d.lab, 'net.md')
  linkTo('\\\\localhost\\nosuchshare\\x.md', net, 'file')
  say(d.call(A), { to: B, text: 'hashed', files: ['b.md'] })
  fs.rmSync(swapped)
  linkTo(real, swapped, 'file')
  const seen = watch(t, d.lab)
  say(d.call(A), { to: B, text: 'x', files: ['link.md', 'net.md'] })
  assert.deepEqual(d.recorded().map((f) => 'why' in f && f.why), ['a link is not followed', 'a link is not followed'])
  // Same bytes at the end of the link, and still not what was sent.
  assert.match(render(hear(d.call(B))), /b\.md @ .*: changed since it was sent/)
  assert.deepEqual(seen.opened, [])
})
