import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { DesktopIndex } from '../src/desktop.ts'

// The shape of the desktop app's session records, as read on 11-21-26 (app 6.28899.2).
const LOCAL = 'local_56bffc71-6ca5-4674-8f10-1b5244285e0f'
let dir = ''
let file = ''

function write(over: Record<string, unknown> = {}, mtime?: Date): void {
  const record = {
    sessionId: LOCAL,
    cliSessionId: 'cli-now',
    priorCliSessionIds: ['cli-before'],
    cwd: 'C:\\src\\lab',
    title: 'Portal Stage 6 wave 3 launch',
    lastActivityAt: 2000,
    lastFocusedAt: 1500,
    isArchived: false,
    enabledMcpTools: { ignored: true },
    ...over,
  }
  fs.writeFileSync(file, JSON.stringify(record))
  if (mtime) fs.utimesSync(file, mtime, mtime)
}

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-desktop-'))
  const nested = path.join(dir, 'account', 'org')
  fs.mkdirSync(path.join(nested, 'backlog'), { recursive: true })
  fs.writeFileSync(path.join(nested, 'backlog', 'tasks.json'), '{"version":1,"items":[]}')
  fs.writeFileSync(path.join(nested, 'local_broken.json'), '{ not json')
  file = path.join(nested, `${LOCAL}.json`)
  write()
})

after(() => fs.rmSync(dir, { recursive: true, force: true }))

test('a session is found by its current and earlier Claude Code ids', () => {
  const index = new DesktopIndex(dir)
  assert.equal(index.known, false)
  assert.equal(index.refresh(Date.now()), true)
  assert.equal(index.known, true)

  const info = index.lookup('cli-now')
  assert.deepEqual(info, { localId: LOCAL, title: 'Portal Stage 6 wave 3 launch', cwd: 'C:\\src\\lab', focusedAt: 1500, archived: false, link: `claude://claude.ai/epitaxy/${LOCAL}` })
  assert.deepEqual(index.lookup('cli-before'), info)
  assert.equal(index.lookup('someone-else'), null)
})

test('a record that moved is read again, and says so', () => {
  const index = new DesktopIndex(dir)
  const t = Date.now()
  index.refresh(t)
  assert.equal(index.refresh(t + 10_000), false)
  // Looked at too soon: not even checked.
  write({ lastFocusedAt: 9000 }, new Date(t + 20_000))
  assert.equal(index.refresh(t + 10_500), false)
  assert.equal(index.refresh(t + 30_000), true)
  assert.equal(index.lookup('cli-now')?.focusedAt, 9000)

  write({ lastFocusedAt: 9000, isArchived: true }, new Date(t + 40_000))
  assert.equal(index.refresh(t + 50_000), true)
  assert.equal(index.lookup('cli-now')?.archived, true)
})

test('old records and unknown shapes are left out', () => {
  write({}, new Date(Date.now() - 40 * 86400_000))
  const old = new DesktopIndex(dir)
  old.refresh(Date.now())
  assert.equal(old.lookup('cli-now'), null)

  write({ sessionId: 'local_../../etc' })
  const odd = new DesktopIndex(dir)
  odd.refresh(Date.now())
  assert.equal(odd.lookup('cli-now'), null)
})

test('no folder at all means nothing known, not an error', () => {
  const none = new DesktopIndex(path.join(dir, 'missing'))
  assert.equal(none.refresh(Date.now()), false)
  assert.equal(none.known, false)
  assert.equal(new DesktopIndex(null).refresh(Date.now()), false)
})
