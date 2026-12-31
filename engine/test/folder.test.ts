// `folder`: the worktree a step is worked in. Git is the real one, in temporary folders, with a bare
// repository as `origin`; a server that takes the call and never answers stands in for a slow one.

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { folderCommand, parseFolder } from '../src/folder.ts'
import type { Folder } from '../src/folder.ts'
import { sh, tmp } from './helpers.ts'

type Place = { dir: string; repo: string; bare: string; other: string; at: (name: string) => string }
// `repo` with one commit on main, a bare origin, and `other`, somebody else's clone.
function place(o: { remote?: boolean } = {}): Place {
  const dir = tmp('engine-folder-')
  const [repo, bare, other] = [path.join(dir, 'app'), path.join(dir, 'app.git'), path.join(dir, 'other')]
  fs.mkdirSync(repo)
  sh(repo, 'init', '-q', '-b', 'main', '.')
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n')
  sh(repo, 'add', '.')
  sh(repo, 'commit', '-q', '-m', 'one')
  if (o.remote !== false) {
    sh(dir, 'clone', '-q', '--bare', repo, bare)
    sh(repo, 'remote', 'add', 'origin', bare)
    sh(dir, 'clone', '-q', bare, other)
  }
  return { dir, repo, bare, other, at: (name) => path.join(dir, name) }
}
// A commit of somebody else's on origin, which the repository has not heard of.
function pushed(p: Place, branch = 'main'): string {
  if (branch !== 'main') sh(p.other, 'switch', '-q', '-c', branch)
  fs.writeFileSync(path.join(p.other, `${branch.replaceAll('/', '-')}.txt`), 'x\n')
  sh(p.other, 'add', '.')
  sh(p.other, 'commit', '-q', '-m', `on ${branch}`)
  sh(p.other, 'push', '-q', 'origin', branch)
  return sh(p.other, 'rev-parse', 'HEAD')
}

function folder(p: Place, more: { branch?: string; base?: string; at?: string; timeoutMs?: number } = {}): { got: Folder | null; why: string; err: string } {
  const out: string[] = []
  const err: string[] = []
  const argv = ['--repo', p.repo, '--branch', more.branch ?? 'step/one', '--base', more.base ?? 'main', '--at', more.at ?? p.at('app-step-one')]
  try {
    assert.equal(folderCommand(argv, { print: (l) => out.push(l), err: (l) => err.push(l), ...(more.timeoutMs ? { timeoutMs: more.timeoutMs } : {}) }), 0)
  } catch (e) {
    assert.deepEqual(out, [], 'a refusal prints no object')
    return { got: null, why: (e as Error).message, err: err.join('\n') }
  }
  assert.equal(out.length, 1)
  return { got: JSON.parse(out[0] as string) as Folder, why: '', err: err.join('\n') }
}
// What goes along besides what git tracks is bring.test.ts's.
const NOTHING = { copied: [], linked: [], left: [], leftLinks: [], notes: [] }
const refs = (repo: string): string => sh(repo, 'for-each-ref', '--format=%(refname) %(objectname)')

test('it is not there: a new branch from what origin has now, tracking nothing; asked again it is left as it is', () => {
  const p = place()
  const head = pushed(p)
  const main = sh(p.repo, 'rev-parse', 'main')
  const { got } = folder(p)
  assert.deepEqual(got, { folder: p.at('app-step-one'), made: true, branch: 'step/one', head, from: 'origin/main', brought: NOTHING })
  assert.equal(sh(p.at('app-step-one'), 'rev-parse', 'HEAD'), head)
  assert.equal(sh(p.at('app-step-one'), 'branch', '--show-current'), 'step/one')
  assert.equal(sh(p.repo, 'for-each-ref', '--format=%(upstream)', 'refs/heads/step/one'), '')
  assert.equal(sh(p.repo, 'rev-parse', 'main'), main, 'the local base is not moved')
  // Work in it, a dirty tree included, is left alone.
  fs.writeFileSync(path.join(p.at('app-step-one'), 'a.txt'), 'mine\n')
  const before = refs(p.repo)
  assert.deepEqual(folder(p).got, { folder: p.at('app-step-one'), made: false, branch: 'step/one', head, from: null, brought: NOTHING })
  assert.equal(fs.readFileSync(path.join(p.at('app-step-one'), 'a.txt'), 'utf8'), 'mine\n')
  assert.equal(refs(p.repo), before, 'nothing is fetched for one that is there')
})

test('a local branch of that name is used as it is; one that is checked out somewhere, or is on origin only, is refused with what to do', () => {
  const p = place()
  sh(p.repo, 'branch', 'step/one')
  const was = sh(p.repo, 'rev-parse', 'step/one')
  pushed(p)
  assert.deepEqual(folder(p).got, { folder: p.at('app-step-one'), made: true, branch: 'step/one', head: was, from: 'step/one', brought: NOTHING })
  const twice = folder(p, { at: p.at('app-again') })
  assert.match(twice.why, /branch step\/one is checked out in .*app-step-one/)
  assert.ok(!fs.existsSync(p.at('app-again')))

  pushed(p, 'step/two')
  const there = folder(p, { branch: 'step/two', at: p.at('app-step-two') })
  assert.match(there.why, /branch step\/two is on origin and not here\. .*git -C ".*app" fetch origin step\/two:step\/two/)
  assert.ok(!fs.existsSync(p.at('app-step-two')))
  assert.equal(sh(p.repo, 'branch', '--list', 'step/two'), '')
  // The command it gives is the one that helps.
  sh(p.repo, 'fetch', '-q', 'origin', 'step/two:step/two')
  assert.equal(folder(p, { branch: 'step/two', at: p.at('app-step-two') }).got?.from, 'step/two')
})

test('a repository without a remote starts from its local base, and says so', () => {
  const p = place({ remote: false })
  const { got, err } = folder(p)
  assert.deepEqual(got, { folder: p.at('app-step-one'), made: true, branch: 'step/one', head: sh(p.repo, 'rev-parse', 'main'), from: 'main', brought: NOTHING })
  assert.match(err, /has no remote.*its local main/)
  assert.match(folder(p, { base: 'none', branch: 'x', at: p.at('app-x') }).why, /has no branch none/)
  // Remotes and none of them origin: which one the base is on is not guessed.
  sh(p.repo, 'remote', 'add', 'upstream', p.repo)
  assert.match(folder(p, { branch: 'y', at: p.at('app-y') }).why, /has no remote named origin \(it has upstream\)/)
})

test('a fetch that fails, or takes too long, refuses: an old base is not started from', () => {
  const p = place()
  assert.match(folder(p, { base: 'gone' }).why, /gone could not be fetched from origin/)
  sh(p.repo, 'remote', 'set-url', 'origin', p.at('nowhere.git'))
  const { why } = folder(p)
  assert.match(why, /main could not be fetched from origin.*an old base may lack what the step needs/s)
  assert.ok(!fs.existsSync(p.at('app-step-one')))
  assert.equal(sh(p.repo, 'branch', '--list', 'step/one'), '')
})

test('a remote that takes the call and never answers is given up on within the limit', async () => {
  const p = place()
  // In a process of its own: git is waited for without the test's own loop.
  const server = spawn(process.execPath, ['-e', "require('net').createServer((c) => c.on('error', () => {})).listen(0, '127.0.0.1', function () { console.log(this.address().port) })"], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
  try {
    const port = await new Promise<string>((done) => server.stdout.once('data', (d) => done(String(d).trim())))
    sh(p.repo, 'remote', 'set-url', 'origin', `git://127.0.0.1:${port}/app.git`)
    const at = Date.now()
    assert.match(folder(p, { timeoutMs: 1500 }).why, /could not be fetched from origin: it took longer than 1\.5 seconds/)
    assert.ok(Date.now() - at < 10_000)
  } finally {
    server.kill()
  }
})

test('anything else in its place is refused with what it is, and left as it is', () => {
  const p = place()
  const cases: Array<[string, (at: string) => void, RegExp]> = [
    ['app-file', (at) => fs.writeFileSync(at, 'x'), /is a file/],
    ['app-empty', (at) => fs.mkdirSync(at), /is an empty folder/],
    ['app-full', (at) => { fs.mkdirSync(at); fs.writeFileSync(path.join(at, 'notes.txt'), 'x') }, /is a folder that is not a checkout/],
    ['app-clone', (at) => { sh(p.dir, 'clone', '-q', p.bare, at) }, /is a checkout of another repository/],
    ['app-elsewhere', (at) => { sh(p.repo, 'worktree', 'add', '-q', '-b', 'elsewhere', at) }, /is a worktree of this repository on branch elsewhere, not step\/one/],
    ['app-detached', (at) => { sh(p.repo, 'worktree', 'add', '-q', '--detach', at) }, /is a worktree of this repository on no branch, not step\/one/],
  ]
  for (const [name, make, re] of cases) {
    make(p.at(name))
    const before = [refs(p.repo), fs.statSync(p.at(name)).isDirectory() ? fs.readdirSync(p.at(name)).join() : '']
    assert.match(folder(p, { at: p.at(name) }).why, re, name)
    assert.deepEqual([refs(p.repo), fs.statSync(p.at(name)).isDirectory() ? fs.readdirSync(p.at(name)).join() : ''], before, name)
  }
  // The repository itself, and a link that leads somewhere else.
  assert.match(folder(p, { branch: 'main', at: p.repo }).why, /must be beside the repository/)
  fs.mkdirSync(p.at('deep'))
  sh(p.repo, 'worktree', 'add', '-q', '-b', 'step/one', path.join(p.at('deep'), 'wt'))
  fs.symlinkSync(path.join(p.at('deep'), 'wt'), p.at('app-link'), 'junction')
  assert.match(folder(p, { at: p.at('app-link') }).why, /must be beside the repository/)
})

test('it is made beside the repository only: not inside it, not inside another one, not anywhere else', () => {
  const p = place()
  fs.mkdirSync(p.at('elsewhere'))
  for (const at of [path.join(p.repo, 'wt'), path.join(p.repo, 'sandbox', 'wt'), path.join(p.other, 'wt'), path.join(p.at('elsewhere'), 'wt'), path.join(p.dir, '..', 'app-up')]) assert.match(folder(p, { at }).why, /must be beside the repository/, at)
  // A repository that is itself inside another one: beside it is inside that one.
  const inner = path.join(p.other, 'inner')
  fs.mkdirSync(inner)
  sh(inner, 'init', '-q', '-b', 'main', '.')
  sh(inner, 'commit', '-q', '--allow-empty', '-m', 'one')
  assert.match(folder({ ...p, repo: inner }, { at: path.join(p.other, 'inner-step') }).why, /is inside another repository/)
  // Asked from a worktree of it, or a folder in it, the repository is the one they are of.
  const sub = path.join(p.repo, 'sub')
  fs.mkdirSync(sub)
  assert.equal(folder({ ...p, repo: sub }).got?.made, true)
  assert.equal(folder({ ...p, repo: p.at('app-step-one') }, { branch: 'step/two', at: p.at('app-step-two') }).got?.made, true)
  assert.match(folder({ ...p, repo: p.at('elsewhere') }).why, /is not a git checkout/)
})

test('a name that git would not take, or would take for an option or something else, never reaches it', () => {
  const p = place()
  for (const bad of ['-b', '--force', '--upload-pack=touch x', 'a..b', 'a b', 'x.lock', '@{-1}', '', 'HEAD', 'a:b', 'a\nb']) {
    for (const which of ['branch', 'base'] as const) {
      assert.match(folder(p, { [which]: bad }).why, new RegExp(`--${which} (is not a branch name|needs a value)`), `${which} ${JSON.stringify(bad)}`)
    }
  }
  assert.equal(sh(p.repo, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length, 1)
  assert.throws(() => parseFolder(['--repo', 'x', '--branch', 'a', '--base', 'b']), /usage: npm run engine -- folder/)
  assert.throws(() => parseFolder(['--repo', 'x', '--branch', 'a', '--base', 'b', '--at', 'c', '--force']), /unknown option --force/)
})

test('no prompt is ever waited for, whatever asks', () => {
  const p = place()
  // A credential is asked for by a helper the repository names; ssh is given its batch mode.
  const seen = path.join(p.dir, 'env.txt')
  const helper = path.join(p.dir, 'ssh.mjs')
  fs.writeFileSync(helper, `import fs from 'node:fs'\nfs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify([process.env.GIT_TERMINAL_PROMPT, process.env.GIT_ASKPASS, process.env.GCM_INTERACTIVE, process.argv.slice(2)]))\nprocess.exit(255)\n`)
  sh(p.repo, 'remote', 'set-url', 'origin', 'ssh://nobody@localhost/app.git')
  sh(p.repo, 'config', 'core.sshCommand', `"${process.execPath.replaceAll('\\', '/')}" "${helper.replaceAll('\\', '/')}"`)
  assert.match(folder(p).why, /could not be fetched/)
  const [terminal, askpass, gcm] = JSON.parse(fs.readFileSync(seen, 'utf8')) as string[]
  assert.deepEqual([terminal, askpass, gcm], ['0', '', 'never'])
})

test('typed as a command, folder prints its object alone on standard output, and what is said on the way on standard error', () => {
  const p = place({ remote: false })
  const engine = path.join(import.meta.dirname, '..', 'src', 'main.ts')
  const got = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', engine, 'folder', '--repo', p.repo, '--branch', 'step/one', '--base', 'main', '--at', p.at('app-step-one')], { encoding: 'utf8', env: { ...process.env, CENTIMANUS_DATA: tmp('engine-data-') }, timeout: 50_000, windowsHide: true })
  assert.equal(got.status, 0, got.stderr)
  assert.equal((JSON.parse(got.stdout) as Folder).branch, 'step/one')
  assert.match(got.stderr, /has no remote/)
  assert.doesNotMatch(got.stderr, /"folder"/)
})
