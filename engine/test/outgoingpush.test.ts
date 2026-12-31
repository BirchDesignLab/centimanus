// The look through what goes out, on every way that --then goes: a wave, a wave that nobody reviews, a review,
// a brief, and `continue`. As in wavereview.test.ts the scripts are stand-ins, the seats fakes, and nothing is
// pushed, opened or paid for. The name is made up.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { shells } from '../../conductor/test/shells.ts'
import type { Shell } from '../../conductor/test/shells.ts'
import { engineChild } from '../../server/src/child.ts'
import { briefCommand, continueCommand, reviewCommand, seams, waveCommand } from '../src/main.ts'
import { gitIn } from '../src/outgoing.ts'
import { runIn } from '../src/review.ts'
import type { Runs } from '../src/review.ts'
import { sh, tmp } from './helpers.ts'
import { NAME, briefOf, builds, idOf, listed, onOrigin, without, world } from './outgoing-rig.ts'
import { build, head, pushed, setup, text } from './review-rig.ts'
import type { Setup } from './review-rig.ts'

beforeEach(() => {
  for (const k of Object.keys(seams)) delete seams[k as keyof typeof seams]
})

// Each way, up to its push, with the build it is given, which comes while it runs: what is there before stops the
// launch. `reviews`: how many calls the review made by then.
type Way = { reviews: number; go: (s: Setup, builds: () => ReturnType<typeof build>, more?: string[]) => Promise<number> }
const wave = (over: (argv: string[]) => string[]) => async (s: Setup, does: () => ReturnType<typeof build>, more: string[] = []): Promise<number> => {
  s.reply = (req) => (req.label.startsWith('implementer') ? does() : undefined)
  return waveCommand([...over(s.argv), ...more])
}
// A wave whose first call failed, gone on from.
const goneOn = (then: string[]) => async (s: Setup, does: () => ReturnType<typeof build>, more: string[] = []): Promise<number> => {
  s.reply = (req) => (!req.label.startsWith('implementer') ? undefined : s.claude.calls.length === 1 ? { fail: 'it broke' } : does())
  await waveCommand([...without(s.argv, '--then'), '--retries', '0'])
  return continueCommand([idOf(s), ...then, ...more])
}
const WAYS: Record<string, Way> = {
  'a wave with --then push': { reviews: 0, go: wave((a) => [...without(a, '--then'), '--then', 'push']) },
  'a wave with --then pr': { reviews: 0, go: wave((a) => a) },
  'a wave that nobody reviews': { reviews: 0, go: wave((a) => [...a, '--review', 'none']) },
  'a wave gone on from, with --then pr': { reviews: 0, go: goneOn(['--then', 'pr']) },
  'a wave gone on from, with --then push': { reviews: 0, go: goneOn(['--then', 'push']) },
  'a review': { reviews: 1, go: (s, does, more = []) => {
    s.reply = () => void does()
    return reviewCommand(['--repo', s.dir, '--plan', s.plan, '--cap', '6', '--on', 'codex', '--then', 'pr', ...more])
  } },
  'a review gone on from': { reviews: 2, go: async (s, does, more = []) => {
    s.reply = () => (s.codex.calls.length === 1 ? { never: true } : void does())
    const first = reviewCommand(['--repo', s.dir, '--plan', s.plan, '--cap', '6', '--on', 'codex'])
    while (!s.codex.calls.length) await new Promise((done) => setTimeout(done, 10))
    process.emit('SIGINT')
    await first
    return continueCommand([idOf(s), '--then', 'pr', ...more])
  } },
  'a brief': { reviews: 0, go: async (s, does, more = []) => {
    s.reply = () => ({ ...does(), output: 'done' })
    return briefCommand([...briefOf(s), '--then', 'pr', ...more])
  } },
}

for (const [name, way] of Object.entries(WAYS)) {
  test(`${name}: with a name in it nothing is pushed or opened, exit 3, and it is said where and what to do; without, it goes out`, async () => {
    const s = world()
    listed(s)
    assert.equal(await way.go(s, () => builds(s, `of the ${NAME}`)), 3, text(s))
    assert.deepEqual([s.outward, s.codex.calls.length, onOrigin(s)], [[], way.reviews, [`main ${s.base}`]], text(s))
    const said = text(s)
    assert.match(said, /^nothing was pushed: what would go out holds what is not to leave this machine, in 1 place$/m)
    assert.match(said, /^ {2}commit \w{12}, a\.txt line 2: "big fish"$/m)
    assert.match(said, /^to take it out, rewrite the commits/m)
    assert.ok(said.split('\n').includes(`  ${pushed(s)[0]}`), said)
    assert.match(said, /^ {2}everywhere: npm run engine -- outgoing --drop "big fish"$/m)
    assert.match(said, /^the work is done and committed here, and was not sent\. This is kept nowhere but above/m)
    if (way.reviews) assert.match(said, /^to review the branch again, which is paid for: /m)

    const t = world()
    listed(t)
    assert.equal(await way.go(t, () => builds(t, 'nothing of note')), 0, text(t))
    assert.deepEqual(onOrigin(t), [`lane ${head(t)}`, `main ${t.base}`])
    assert.equal(t.outward[0], pushed(t)[0])
    assert.match(text(t), /^looked through what goes out for your names and paths: \d commits that origin(\/main)? does not have/m)
  })

  test(`${name}: started from the page, what is said has the place and the number of the name, and nothing that is kept has the name`, async () => {
    const s = world()
    listed(s)
    const idFile = path.join(tmp('engine-id-'), 'id')
    assert.equal(await way.go(s, () => builds(s, `of the ${NAME}`), ['--run-id-file', idFile]), 3, text(s))
    assert.match(text(s), /kept in what this start printed, which the inbox keeps for 14 days/)
    assert.match(text(s), /^ {2}commit \w{12}, a\.txt line 2: name 2 of your list$/m)
    assert.doesNotMatch(text(s), /big fish|red door/i)
    assert.deepEqual(s.outward, [])
    // Nor has any file of the runs, or a prompt.
    const files = [s.data, path.join(s.dir, 'sandbox')].flatMap((dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && f.name !== 'outgoing.json').map((f) => path.join(f.parentPath, f.name)))
    assert.ok(files.some((f) => f.endsWith('journal.jsonl')))
    for (const f of files) assert.doesNotMatch(fs.readFileSync(f, 'latin1'), /big fish|red door/i, f)
    for (const c of [...s.claude.calls, ...s.codex.calls]) assert.doesNotMatch(c.prompt, /big fish|red door/i)
  })
}

test('it is asked again right before the push: a name that came with a fix, or a list that changed during the review, still stops it', async () => {
  for (const [meanwhile, why] of [
    [(s: Setup) => listed(s), /in 1 place$/m],
    [(s: Setup) => listed(s, '{'), /could not be looked through: the list of what may not go out cannot be read/],
  ] as const) {
    const s = setup()
    s.reply = (req) => {
      if (req.label.startsWith('implementer')) return builds(s, NAME)
      meanwhile(s)
      return undefined
    }
    assert.equal(await waveCommand(s.argv), 3, text(s))
    assert.deepEqual([s.codex.calls.length, s.outward], [1, []])
    assert.match(text(s), why)
    assert.match(text(s), /^to review the branch again, which is paid for: /m)
  }
})

test('origin is asked right before the push: what it no longer has goes out anew, and is looked through', async () => {
  const s = world()
  listed(s)
  fs.writeFileSync(path.join(s.dir, 'old.txt'), `${NAME}\n`)
  sh(s.dir, 'add', '-A')
  sh(s.dir, 'commit', '-q', '-m', 'earlier')
  sh(s.dir, 'push', '-q', 'origin', 'HEAD:refs/heads/old')
  sh(s.origin, 'update-ref', '-d', 'refs/heads/old')
  s.reply = () => ({ ...builds(s, 'x'), output: 'done' })
  assert.equal(await briefCommand([...briefOf(s), '--then', 'push']), 3, text(s))
  assert.match(text(s), /old\.txt line 1: "big fish"/)
  assert.deepEqual([s.outward, onOrigin(s)], [[], [`main ${s.base}`]])
})

test('what is looked through is the commit that is pushed: one made after the look stays here, and no pull request takes its words', async () => {
  for (const more of [[], ['--review', 'none'], ['--then', 'push']]) {
    const s = world()
    listed(s)
    const real = seams.push as Runs
    let sha = ''
    seams.push = (cmd, args) => {
      if (args[0] === 'push') {
        sha = head(s)
        sh(s.dir, 'commit', '-q', '--allow-empty', '-m', `late, of the ${NAME}`)
        sh(s.dir, 'tag', '-a', 'late', '-m', NAME)
        sh(s.dir, 'config', 'push.followTags', 'true')
      }
      return real(cmd, args)
    }
    const push = more.includes('push')
    assert.equal(await waveCommand([...s.argv, ...more]), push ? 0 : 3, text(s))
    assert.deepEqual(s.outward, [`git push --no-follow-tags --recurse-submodules=no origin ${sha}:refs/heads/lane`])
    assert.deepEqual(onOrigin(s), [`lane ${sha}`, `main ${s.base}`])
    if (!push) assert.match(text(s), /^lane is pushed, and no pull request was opened: it has moved on here since[^\n]*\n[^\n]*free[^\n]*\n {2}gh pr create .*--head lane$/m)
  }
})

// Pasted as it is printed, in each shell there is here.
function pasted(shell: Shell, line: string, cwd: string): void {
  const got = shell.kind === 'powershell' ? spawnSync(shell.file, ['-NoProfile', '-NonInteractive', '-Command', '-'], { cwd, input: `${line}\n`, encoding: 'utf8', timeout: 50_000 }) : spawnSync(shell.file, ['-s'], { cwd, input: line, encoding: 'utf8', timeout: 50_000 })
  assert.equal(got.error, undefined, shell.name)
}
const byHandIn = (s: Setup): string[] => text(s).split('\n').filter((l) => /^ {2}(git push|gh pr create) /.test(l)).map((l) => l.trim())

test('what is printed to push by hand pushes as the engine does, in each shell: that commit and no tag, whatever git is set to', async () => {
  const there = shells().flatMap((f) => ('shell' in f ? [f.shell] : []))
  assert.ok(there.length, 'no shell was found to paste into')
  // A wave, a review that approves (its own line and that of a refusal), and a branch whose name a shell would read.
  for (const [branch, review] of [['lane', false], ['lane', true], ["fix/a,b&c'd", false], ['fix/$x;(y)', false]] as const) {
    const s = world()
    sh(s.dir, 'branch', '-m', branch)
    sh(s.dir, 'config', 'push.followTags', 'true')
    s.reply = (req) => {
      if (req.label.startsWith('implementer')) return builds(s, 'x')
      sh(s.dir, 'tag', '-f', '-a', 'noted', '-m', `for ${NAME}`)
      return undefined
    }
    if (review) assert.equal(await reviewCommand(['--repo', s.dir, '--plan', s.plan, '--cap', '6', '--on', 'codex']), 0, text(s))
    else {
      listed(s)
      s.reply = () => {
        const r = builds(s, NAME)
        sh(s.dir, 'tag', '-f', '-a', 'noted', '-m', `for ${NAME}`)
        return r
      }
      assert.equal(await waveCommand([...s.argv, '--review', 'none']), 3, text(s))
    }
    const line = byHandIn(s).find((l) => l.startsWith('git push')) as string
    assert.ok(line, text(s))
    for (const shell of there) {
      pasted(shell, line, s.dir)
      assert.deepEqual(sh(s.origin, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n').sort(), [`refs/heads/${branch} ${head(s)}`, `refs/heads/main ${s.base}`].sort(), `${shell.name}: ${line}`)
      sh(s.origin, 'update-ref', '-d', `refs/heads/${branch}`)
    }
  }
})

test('a pull request that gh does not open, or a push that is refused, leaves the free command for what is left', async () => {
  for (const brief of [false, true]) {
    const s = world({ status: 1, out: 'signed out' })
    if (brief) s.reply = () => ({ ...builds(s, 'x'), output: 'done' })
    const go = (r: Setup): Promise<number> => (brief ? briefCommand([...briefOf(r), '--then', 'pr']) : waveCommand([...r.argv, '--review', 'none']))
    await assert.rejects(go(s), /^Error: lane is pushed, and no pull request was opened: signed out\n.*free.*\n {2}gh pr create --base main --head lane$/)
    assert.equal(onOrigin(s).length, 2)
    const t = setup()
    if (brief) t.reply = () => ({ ...builds(t, 'x'), output: 'done' })
    seams.push = (cmd, args) => (args[0] === 'push' ? { status: 1, out: 'rejected' } : runIn(t.dir)(cmd, args))
    await assert.rejects(go(t), /was not pushed: rejected\n.*free.*\n {2}git push --no-follow-tags --recurse-submodules=no origin [0-9a-f]{40}:refs\/heads\/lane\n {2}gh pr create --base main --head lane$/)
  }
})

// As go.ts of the server starts it: a process of its own, whose output is in two files that are kept.
async function pageStart(s: Setup, env: Record<string, string>, argv: string[]): Promise<{ code: number | null; kept: string }> {
  const dir = tmp('engine-page-')
  const files = { out: path.join(dir, 'x.out'), err: path.join(dir, 'x.err') }
  const own = { PAGE_ORIGIN: s.origin, ...env }
  Object.assign(process.env, own)
  try {
    const got = await engineChild(s.data, path.join(import.meta.dirname, 'fixtures', 'page-start.ts')).start(['brief', ...argv, '--run-id-file', path.join(dir, 'x.id')], files)
    assert.ok(got.ok)
    return { code: await got.exited, kept: `${fs.readFileSync(files.out, 'utf8')}\n${fs.readFileSync(files.err, 'utf8')}` }
  } finally {
    for (const k of Object.keys(own)) delete process.env[k]
  }
}

test("a repository whose own name is on the list is not named in the two files a page's start leaves: at the launch, at the push, or by git", async () => {
  const s = world()
  sh(s.dir, 'remote', 'set-url', 'origin', 'https://example.invalid/Owner/big-fish.git')
  listed(s, { names: [{ text: 'red door' }, { text: NAME }] })
  const argv = [...briefOf(s), '--then', 'push']
  // Found right before the push.
  const held = await pageStart(s, { PAGE_TEXT: 'the red door' }, argv)
  assert.equal(held.code, 3, held.kept)
  assert.match(held.kept, /^nothing was pushed: what would go out holds/m)
  assert.match(held.kept, /^ {2}in <this repository>: npm run engine -- outgoing --add <name 1> --except <this repository>$/m)
  assert.ok(held.kept.split('\n').includes(`which repository that is: git -C "${s.dir}" remote get-url --push origin`), held.kept)
  assert.doesNotMatch(held.kept, /big.?fish|red.?door/i)
  // On the branch already as it is launched, and with no branch to open a pull request into.
  sh(s.dir, 'remote', 'set-head', 'origin', '--delete')
  const refused = await pageStart(s, { PAGE_TEXT: 'x' }, [...argv.slice(0, -1), 'pr'])
  assert.equal(refused.code, 1, refused.kept)
  assert.match(refused.kept, /--then pr would push nothing: [^]*--then pr would push nothing: /)
  assert.doesNotMatch(refused.kept, /big.?fish|red.?door/i)
  // Clean, and git itself says where it could not push.
  sh(s.dir, 'reset', '-q', '--hard', 'HEAD~1')
  const failed = await pageStart(s, { PAGE_TEXT: 'x', PAGE_PUSH: "error: failed to push some refs to 'https://example.invalid/Owner/big-fish.git'" }, argv)
  assert.equal(failed.code, 1, failed.kept)
  assert.match(failed.kept, /was not pushed: error: failed to push some refs to 'https:\/\/example\.invalid\/<this repository>\.git'/)
  assert.doesNotMatch(failed.kept, /big.?fish/i)
  // A repository with none of them in its name is named.
  sh(s.dir, 'reset', '-q', '--hard', 'HEAD~1')
  sh(s.dir, 'remote', 'set-url', 'origin', 'https://example.invalid/owner/pond')
  const plain = await pageStart(s, { PAGE_TEXT: 'the red door' }, argv)
  assert.match(plain.kept, /^ {2}in owner\/pond: npm run engine -- outgoing --add <name 1> --except owner\/pond$/m)
  // In a terminal the person is told all of it.
  sh(s.dir, 'reset', '-q', '--hard', 'HEAD~1')
  sh(s.dir, 'remote', 'set-url', 'origin', 'https://example.invalid/owner/big-fish')
  seams.git = (cwd) => (args, input) => gitIn(cwd)(args[0] === 'ls-remote' ? ['ls-remote', '--heads', s.origin] : args, input)
  s.reply = () => ({ ...builds(s, 'the red door'), output: 'done' })
  assert.equal(await briefCommand(argv), 3, text(s))
  assert.match(text(s), /^ {2}in owner\/big-fish: npm run engine -- outgoing --add "red door" --except owner\/big-fish$/m)
})

for (const [where, url, says] of [
  ['in its repository, told by its capitals alone', 'https://example.invalid/owner/myBigFishTank.git', 'https://example.invalid/<this repository>.git'],
  ["in its machine's name", 'https://big-fish.invalid/owner/pond.git', 'https://<this repository>/owner/pond.git'],
] as const) {
  test(`an address with a listed name ${where}, is not in what git says to the page of a push it refused`, async () => {
    const s = world()
    sh(s.dir, 'remote', 'set-url', 'origin', url)
    listed(s)
    const got = await pageStart(s, { PAGE_TEXT: 'x', PAGE_PUSH: `error: failed to push some refs to '${url}'` }, [...briefOf(s), '--then', 'push'])
    assert.equal(got.code, 1, got.kept)
    assert.ok(got.kept.includes(`failed to push some refs to '${says}'`), got.kept)
    assert.doesNotMatch(got.kept, /big.?fish/i)
  })
}

// The run's own record has the names of the files it made, as before, and they are in what a brief says it committed.
test('a name in the name of a file, in a message or in the branch is not said to the page either', async () => {
  const s = world()
  sh(s.dir, 'branch', '-m', 'big-fish')
  s.reply = (req) => {
    if (!req.label.startsWith('implementer')) return undefined
    listed(s)
    const r = builds(s, NAME, 'big_fish.txt')
    sh(s.dir, 'commit', '-q', '--amend', '-m', `for ${NAME}`)
    return r
  }
  assert.equal(await waveCommand([...s.argv, '--run-id-file', path.join(tmp('engine-id-'), 'id')]), 3, text(s))
  const said = text(s).slice(text(s).indexOf('nothing was pushed: '))
  assert.match(said, /in 4 places/)
  assert.match(said, /^ {2}git push --no-follow-tags --recurse-submodules=no origin [0-9a-f]{40}:refs\/heads\/<the branch>$/m)
  assert.doesNotMatch(said, /big.?fish/i)
  assert.deepEqual([s.codex.calls.length, onOrigin(s)], [0, [`main ${s.base}`]])
})
