// Naming a thing: two spellings of one thing come out the same, and what clashes is said.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clashes, covers, MAX_THING, pathOf, thingOf } from '../src/things.ts'

const CWD = 'C:\\Git\\Lab\\Web'

test('a path is resolved against the folder, slashed, trimmed of its last slash, and lower-cased on Windows', () => {
  const table: [string, string, string][] = [
    ['C:\\Git\\Lab', 'c:/git/lab', 'C:/Git/Lab'],
    ['c:/git/lab/', 'c:/git/lab', 'c:/git/lab'],
    ['  C:/Git/Lab/Web  ', 'c:/git/lab/web', 'C:/Git/Lab/Web'],
    ['\\\\Box\\Share\\Web', '//box/share/web', '//Box/Share/Web'],
    ['//box/share/web/', '//box/share/web', '//box/share/web'],
    ['\\Temp\\x', 'c:/temp/x', 'C:/Temp/x'],
    ['.', 'c:/git/lab/web', 'C:/Git/Lab/Web'],
    ['..', 'c:/git/lab', 'C:/Git/Lab'],
    ['./Src/App.tsx', 'c:/git/lab/web/src/app.tsx', 'C:/Git/Lab/Web/Src/App.tsx'],
    ['.\\src', 'c:/git/lab/web/src', 'C:/Git/Lab/Web/src'],
    ['../api', 'c:/git/lab/api', 'C:/Git/Lab/api'],
    ['..\\api\\', 'c:/git/lab/api', 'C:/Git/Lab/api'],
    ['src/app.tsx', 'c:/git/lab/web/src/app.tsx', 'C:/Git/Lab/Web/src/app.tsx'],
    ['src\\app.tsx', 'c:/git/lab/web/src/app.tsx', 'C:/Git/Lab/Web/src/app.tsx'],
    ['C:\\', 'c:', 'C:'],
  ]
  for (const [what, thing, show] of table) assert.deepEqual(thingOf(what, CWD, 'win32'), { ok: true, thing, show }, what)
})

test('on Windows a Git Bash path and a WSL path name what the Windows path names', () => {
  const table: [string, string, string][] = [
    ['/c/work/x', 'c:/work/x', 'C:/work/x'],
    ['/C/Work/X', 'c:/work/x', 'C:/Work/X'],
    ['/mnt/c/work/x', 'c:/work/x', 'C:/work/x'],
    ['/mnt/d/work/x/', 'd:/work/x', 'D:/work/x'],
    ['/c', 'c:', 'C:'],
    ['/mnt/c/', 'c:', 'C:'],
    // More than one letter is no drive: these stay rooted on the hand's own.
    ['/mnt/data/x', 'c:/mnt/data/x', 'C:/mnt/data/x'],
    ['/cd/x', 'c:/cd/x', 'C:/cd/x'],
  ]
  for (const [what, thing, show] of table) assert.deepEqual(thingOf(what, CWD, 'win32'), { ok: true, thing, show }, what)
  assert.deepEqual(thingOf('/c/work/x', '/home/me', 'linux'), { ok: true, thing: '/c/work/x', show: '/c/work/x' })
})

test('a leading ~ is the home folder that was passed in', () => {
  const home = 'C:\\Users\\Me'
  const table: [string, string][] = [
    ['~', 'c:/users/me'],
    ['~/', 'c:/users/me'],
    ['~\\', 'c:/users/me'],
    ['~/.claude/settings.json', 'c:/users/me/.claude/settings.json'],
    ['~\\Work\\x', 'c:/users/me/work/x'],
    // Not at the start, or not followed by a slash: not the home folder.
    ['./~/x', 'c:/git/lab/web/~/x'],
    ['~other', '~other'],
    ['host:box:~/web', 'host:box:~/web'],
  ]
  for (const [what, thing] of table) {
    const got = thingOf(what, CWD, 'win32', home)
    assert.equal(got.ok && got.thing, thing, what)
  }
  assert.deepEqual(thingOf('~/x', '/srv/lab', 'linux', '/home/me'), { ok: true, thing: '/home/me/x', show: '/home/me/x' })
  for (const none of [undefined, '', 'relative']) assert.equal(thingOf('~/x', CWD, 'win32', none).ok, false, String(none))
})

test('off Windows a path keeps its case', () => {
  assert.deepEqual(thingOf('./Src', '/home/me/Lab', 'linux'), { ok: true, thing: '/home/me/Lab/Src', show: '/home/me/Lab/Src' })
  assert.deepEqual(thingOf('/', '/home/me', 'linux'), { ok: true, thing: '/', show: '/' })
})

test('anything else is a name: a bare word, a port, a folder on another machine', () => {
  const table: [string, string][] = [
    ['gpu', 'gpu'],
    ['  GPU ', 'gpu'],
    ['App.tsx', 'app.tsx'],
    ['port:9443', 'port:9443'],
    ['host:box:~/media/web', 'host:box:~/media/web'],
    ['host:box:~/media/web/', 'host:box:~/media/web'],
    ['host:box:~\\media\\web', 'host:box:~/media/web'],
    // A capital must not turn another machine's folder into one under the hand's own.
    ['Host:box:~/Web', 'host:box:~/web'],
  ]
  for (const [what, thing] of table) {
    const got = thingOf(what, CWD, 'win32')
    assert.equal(got.ok && got.thing, thing, what)
  }
})

test('nothing, too much, a control character and a path with no full folder to read it in are refused', () => {
  for (const what of ['', '   ', 'x'.repeat(MAX_THING + 1), 'gpu\u0007', 'a\nb', 'a\u2028b']) {
    assert.equal(thingOf(what, CWD, 'win32').ok, false, JSON.stringify(what))
  }
  assert.equal(thingOf('x'.repeat(MAX_THING), CWD, 'win32').ok, true)
  assert.equal(thingOf('./x', 'relative', 'win32').ok, false)
})

test('a folder covers what is under it, and two things clash when either covers the other', () => {
  assert.equal(covers('c:/git/lab', 'c:/git/lab'), true)
  assert.equal(covers('c:/git/lab', 'c:/git/lab/web/a.ts'), true)
  assert.equal(covers('c:/git/lab/web/a.ts', 'c:/git/lab'), false)
  assert.equal(covers('c:/git/lab', 'c:/git/laboratory'), false)
  assert.equal(covers('/', '/home'), true)
  assert.equal(covers('host:box:~/web', 'host:box:~/web/index.html'), true)
  assert.equal(clashes('c:/git/lab/web/a.ts', 'c:/git/lab'), true)
  assert.equal(clashes('c:/git/lab', 'c:/git/lab/web/a.ts'), true)
  assert.equal(clashes('c:/git/lab/web', 'c:/git/lab/api'), false)
  assert.equal(clashes('gpu', 'port:9443'), false)
})

test('a drive root stays a full path for a folder to read against', () => {
  for (const root of ['C:/', 'C:\\', '/c', '/mnt/c']) {
    assert.deepEqual(pathOf(root, 'D:/work', 'win32'), { ok: true, path: 'C:/' }, root)
    assert.deepEqual(thingOf('./x', 'C:/', 'win32'), { ok: true, thing: 'c:/x', show: 'C:/x' })
  }
})
