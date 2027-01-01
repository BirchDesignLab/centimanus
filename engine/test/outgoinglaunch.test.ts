// What is said of what goes out at the launch, before anything is paid for: a name that is there already, and no
// branch to open a pull request into. The rest is as in outgoingpush.test.ts.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { briefCommand, continueCommand, reviewCommand, seams, waveCommand } from '../src/main.ts'
import { noBase } from '../src/outgoing.ts'
import { sh, tmp } from './helpers.ts'
import { NAME, briefOf, builds, calls, idOf, listed, look, without, world } from './outgoing-rig.ts'
import { setup, text } from './review-rig.ts'
import type { Setup } from './review-rig.ts'

beforeEach(() => {
  for (const k of Object.keys(seams)) delete seams[k as keyof typeof seams]
})

// ---------- the look at a launch ----------
// Each command that takes --then, on a branch with a commit past its base.
const LAUNCHES: Record<string, (s: Setup) => Promise<[(argv: string[]) => Promise<number>, string[]]>> = {
  'a wave': async (s) => [waveCommand, without(s.argv, '--then')],
  'a wave that nobody reviews': async (s) => [waveCommand, [...without(s.argv, '--then'), '--review', 'none']],
  'a review': async (s) => [reviewCommand, ['--repo', s.dir, '--plan', s.plan, '--cap', '6', '--on', 'codex']],
  'a brief': async (s) => [briefCommand, briefOf(s)],
  'a wave gone on from': async (s) => {
    s.reply = (req) => (req.label.startsWith('implementer') && s.claude.calls.length === 1 ? { fail: 'it broke' } : undefined)
    await waveCommand([...without(s.argv, '--then'), '--retries', '0'])
    return [continueCommand, [idOf(s)]]
  },
}
const emptyOrigin = (s: Setup): void => {
  const to = path.join(tmp('engine-new-'), 'new.git')
  sh(s.dir, 'init', '-q', '--bare', '-b', 'main', to)
  sh(s.dir, 'remote', 'remove', 'origin')
  sh(s.dir, 'remote', 'add', 'origin', to)
}

for (const [name, of] of Object.entries(LAUNCHES)) {
  test(`${name}: a name that is on its branch already refuses --then before anything is paid for, by its number, and a start without it goes`, async () => {
    for (const then of ['push', 'pr']) {
      const s = world()
      listed(s)
      builds(s, `of the ${NAME}`, 'old.txt')
      const [command, argv] = await of(s)
      const before = calls(s)
      const seen = await look(s, command, [...argv, '--then', then])
      const mine = seen.problems.filter((p) => p.startsWith('--then'))
      assert.equal(mine.length, 1, seen.problems.join('\n'))
      assert.match(mine[0] ?? '', new RegExp(`^--then ${then} would push nothing: what is on the branch already holds what is not to leave this machine, in 1 place \\(commit \\w{12}, old\\.txt line 2: name 2 of your list\\)\\. By what is known here of origin, which was not asked\\. .*engine -- outgoing --repo ".*A start without --then goes$`))
      assert.notEqual(await command([...argv, '--then', then]), 0, text(s))
      assert.match(text(s), /--then \w+ would push nothing: /)
      assert.doesNotMatch(text(s) + JSON.stringify(seen), /big fish/i)
      assert.deepEqual([calls(s) - before, s.outward], [0, []], 'nothing is paid for')
      if (then === 'pr') continue
      const plain = await look(s, command, argv)
      assert.deepEqual(plain.problems, [])
      await command(argv)
      assert.ok(calls(s) > before, 'without --then it goes')
    }
  })
}

test('what a push cannot be told is said at the launch, and is not paid for: no branch to open it into, no base known, no branch checked out', async () => {
  const cases: Array<[string, (s: Setup) => void, RegExp]> = [
    ['pr', (s) => sh(s.dir, 'remote', 'set-head', 'origin', '--delete'), /^--then pr would push nothing: the branch a pull request goes into is not known here\. Ask origin: git -C ".+" remote set-head origin --auto\. A start without --then goes/],
    ['pr', emptyOrigin, /^--then pr would push nothing: no branch of origin is known here to open a pull request into/],
    ['push', (s) => sh(s.dir, 'remote', 'remove', 'origin'), /could not be looked through: there is no remote named origin/],
    ['push', (s) => sh(s.dir, 'checkout', '-q', '--detach'), /could not be looked through: the commit or its branch cannot be read/],
  ]
  for (const [then, spoil, why] of cases) for (const none of [true, false]) {
    const s = world()
    listed(s)
    const [command, argv] = none ? [waveCommand, [...without(s.argv, '--then'), '--review', 'none', '--then', then]] : [briefCommand, [...briefOf(s), '--then', then]]
    spoil(s)
    const seen = await look(s, command, argv).catch(() => null)
    if (seen) assert.match(seen.problems.join('\n'), why)
    else assert.match(String(then), /push/)
    assert.notEqual(await command(argv).catch(() => 1), 0)
    assert.deepEqual([calls(s), s.outward], [0, []], text(s))
  }
})

// Neither looks through anything against a base: a private one is looked through for nothing, and what is pushed
// elsewhere than it is read from is looked through whole. A pull request needs a branch to go into all the same.
const ELSEWHERE: Record<string, (s: Setup) => void> = {
  'on the private list': (s) => {
    listed(s, { private: ['some/where'] })
    sh(s.dir, 'remote', 'set-url', 'origin', 'https://example.invalid/some/where')
  },
  'pushed to another address': (s) => {
    listed(s)
    sh(s.dir, 'remote', 'set-url', '--push', 'origin', 'https://example.invalid/some/where')
  },
}
for (const [name, place] of Object.entries(ELSEWHERE)) {
  test(`${name}: with no branch known to open a pull request into, --then pr is refused at the launch and stopped at the push`, async () => {
    for (const brief of [true, false]) {
      const s = world()
      place(s)
      const [command, argv] = brief ? [briefCommand, [...briefOf(s), '--then', 'pr']] as const : [waveCommand, [...s.argv, '--review', 'none']] as const
      sh(s.dir, 'remote', 'set-head', 'origin', '--delete')
      const seen = await look(s, command, [...argv])
      assert.equal(seen.problems.length, 1, seen.problems.join('\n'))
      assert.match(seen.problems[0] ?? '', /^--then pr would push nothing: the branch a pull request goes into is not known here\. Ask origin: git -C ".+" remote set-head origin --auto\. A start without --then goes$/)
      assert.equal(await command([...argv]), 1, text(s))
      assert.deepEqual([calls(s), s.outward], [0, []])
      // What is pushed alone needs none.
      if (brief) assert.deepEqual((await look(s, command, [...argv.slice(0, -1), 'push'])).problems, [])

      // Known as it is launched, and gone by the push.
      sh(s.dir, 'remote', 'set-head', 'origin', 'main')
      assert.deepEqual((await look(s, command, [...argv])).problems, [])
      s.reply = (req) => {
        if (!brief && !req.label.startsWith('implementer')) return undefined
        sh(s.dir, 'remote', 'set-head', 'origin', '--delete')
        return { ...builds(s, 'x'), ...(brief ? { output: 'done' } : {}) }
      }
      assert.equal(await command([...argv]), 3, text(s))
      assert.deepEqual([calls(s), s.outward], [1, []], text(s))
      assert.match(text(s), /^nothing was pushed: the branch a pull request goes into is not known here\. Ask origin: git -C /m)
      assert.match(text(s), /^the work is done and committed here, and was not sent/m)
    }
  })
}

const OWN = 'the branch checked out is the one that a pull request would go into\\. Give the work a branch of its own: git -C ".+" switch -c <the branch>'
for (const brief of [true, false]) {
  const of = (s: Setup) => brief ? [briefCommand, [...briefOf(s), '--then', 'pr']] as const : [waveCommand, [...s.argv, '--review', 'none']] as const
  const name = brief ? 'a brief' : 'a wave that nobody reviews'
  test(`${name}: --then pr on the branch that a pull request would go into is refused at the launch, and not paid for`, async () => {
    const s = world()
    listed(s)
    const [command, argv] = of(s)
    sh(s.dir, 'branch', '-q', '-f', 'main')
    sh(s.dir, 'checkout', '-q', 'main')
    const { problems } = await look(s, command, [...argv])
    assert.equal(problems.length, 1, problems.join('\n'))
    assert.match(problems[0] ?? '', new RegExp(`^--then pr would push nothing: ${OWN}\\. A start without --then goes$`))
    assert.equal(await command([...argv]), 1, text(s))
    assert.deepEqual([calls(s), s.outward], [0, []])
    // Whoever names a push means that very branch.
    if (brief) assert.deepEqual((await look(s, command, [...argv.slice(0, -1), 'push'])).problems, [])
  })

  test(`${name}: --then pr pushes nothing where that branch was come to while the work was done, and its commands name none`, async () => {
    const s = world()
    listed(s)
    const [command, argv] = of(s)
    sh(s.dir, 'branch', '-q', '-f', 'main')
    s.reply = (req) => {
      if (!brief && !req.label.startsWith('implementer')) return undefined
      sh(s.dir, 'checkout', '-q', 'main')
      return { ...builds(s, 'x'), ...(brief ? { output: 'done' } : {}) }
    }
    assert.equal(await command([...argv]), 3, text(s))
    assert.deepEqual([calls(s), s.outward], [1, []], text(s))
    assert.match(text(s), new RegExp(`^nothing was pushed: ${OWN}`, 'm'))
    assert.match(text(s), /^ {2}git push \S.* origin \w{40}:refs\/heads\/<the branch>$/m)
    assert.match(text(s), /^ {2}gh pr create --base main --head <the branch>/m)
    assert.doesNotMatch(text(s), /refs\/heads\/main/)
  })
}

test('only the very branch that the pull request goes into is held back, by its whole name: origin\'s default one, or the one that is named', async () => {
  const s = world()
  listed(s)
  sh(s.dir, 'branch', '-q', '-f', 'main')
  for (const like of ['main-2', 'x/main', 'origin/main', 'mai']) {
    sh(s.dir, 'checkout', '-q', '-B', like, 'main')
    assert.deepEqual((await look(s, briefCommand, [...briefOf(s), '--then', 'pr'])).problems, [], like)
  }
  sh(s.dir, 'push', '-q', 'origin', 'lane')
  sh(s.dir, 'fetch', '-q', 'origin')
  const own = (branch: string, onto?: string) => noBase(s.dir, branch, onto)?.own === true
  assert.deepEqual([own('main'), own('lane'), own(''), own('lane', 'lane'), own('main', 'lane')], [true, false, false, true, false])
})

test('a start of the page\'s keeps no listed name of that branch: neither in the refusal at the launch nor in what stops its push', async () => {
  const s = world()
  const named = `${NAME.replace(' ', '-')}`
  listed(s)
  sh(s.dir, 'push', '-q', 'origin', `main:${named}`)
  sh(s.dir, 'fetch', '-q', 'origin')
  sh(s.dir, 'remote', 'set-head', 'origin', named)
  sh(s.dir, 'branch', '-q', '-f', named)
  const argv = () => [...briefOf(s), '--then', 'pr', '--run-id-file', path.join(tmp('engine-id-'), 'id')]
  s.reply = () => {
    sh(s.dir, 'checkout', '-q', named)
    return { ...builds(s, 'x'), output: 'done' }
  }
  assert.equal(await briefCommand(argv()), 3, text(s))
  const from = text(s).indexOf('nothing was pushed: ')
  const kept = text(s).slice(from)
  assert.match(kept, new RegExp(`^nothing was pushed: ${OWN}`))
  assert.match(kept, /^ {2}gh pr create --base <the base> --head <the branch>/m)
  assert.ok(from >= 0 && !kept.toLowerCase().includes(named), kept)
  // And as it is launched on it.
  s.said.length = 0
  assert.equal(await briefCommand(argv()), 1, text(s))
  const why = text(s).split('\n').filter((l) => l.includes('--then pr would push nothing')).join('\n')
  assert.match(why, new RegExp(OWN))
  assert.ok(!why.toLowerCase().includes(named), why)
  assert.deepEqual([calls(s), s.outward], [1, []])
})

test('where no branch is known to open a pull request into, the text is looked through all the same, and both are said', async () => {
  const s = world()
  listed(s)
  builds(s, NAME, 'old.txt')
  sh(s.dir, 'remote', 'set-head', 'origin', '--delete')
  const { problems } = await look(s, briefCommand, [...briefOf(s), '--then', 'pr'])
  assert.equal(problems.length, 2, problems.join('\n'))
  assert.match(problems.join('\n'), /is not known here[^]*in 1 place \(commit \w{12}, old\.txt line 2: name 2 of your list\)/)
})

test('a first push to an origin with nothing in it is looked through whole and goes', async () => {
  const s = world()
  listed(s)
  emptyOrigin(s)
  s.reply = () => ({ ...builds(s, 'x'), output: 'done' })
  assert.equal(await briefCommand([...briefOf(s), '--then', 'push']), 0, text(s))
  assert.match(text(s), /commits of its whole history, since what is there already cannot be told/)
  assert.match(s.outward.join(), /^git push /)
})

test('a look with --then says how many names are looked for and never which; its digest is not of the list; a damaged list is a problem', async () => {
  const s = setup()
  const ways: Array<[(argv: string[]) => Promise<number>, string[]]> = [[waveCommand, s.argv], [briefCommand, [...briefOf(s), '--then', 'push']], [reviewCommand, ['--repo', s.dir, '--plan', s.plan, '--cap', '6', '--on', 'codex', '--then', 'pr']]]
  for (const [command, argv] of ways) {
    fs.rmSync(path.join(s.data, 'outgoing.json'), { force: true })
    const none = await look(s, command, argv)
    assert.ok(none.notes.some((n) => /^what goes out is looked through before it is pushed, for the paths of .*You have no list of names/.test(n)), none.notes.join('\n'))
    listed(s)
    const two = await look(s, command, argv)
    assert.ok(two.notes.some((n) => /for 2 names of your list and the paths/.test(n)), two.notes.join('\n'))
    assert.doesNotMatch(JSON.stringify(two), /big fish|red door/i)
    assert.deepEqual([two.digest, two.problems], [none.digest, []])
    listed(s, `{ "names": ["${NAME}"] }`)
    const bad = await look(s, command, argv)
    assert.match(bad.problems.join('\n'), /^--then \w+ would push nothing: what would go out could not be looked through: the list of what may not go out cannot be read, so nothing is pushed: name 1 has no text/)
    assert.doesNotMatch(JSON.stringify(bad), /big fish/i)
    assert.notEqual(await command(argv), 0, text(s))
    assert.equal(calls(s), 0, 'nothing is paid for')
    // Nothing goes out without --then, so nothing is said or asked.
    const quiet = await look(s, command, without(argv, '--then'))
    assert.deepEqual([quiet.problems, quiet.notes.filter((n) => n.includes('goes out'))], [[], []])
  }
})
