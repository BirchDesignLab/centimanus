// What is not a pair's own: a person's changes in the step's folder, whatever is behind a link, and work that is paid
// for and in no commit yet (pairsteps.ts, bring.ts). Real git and real `node --test`, stand-ins for both
// vendors. What is behind a link here is always another temporary folder.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { notAsLeft } from '../src/pairsteps.ts'
import { GOOD, TEST, builds, headIn, keptClean, labels, pair, put, world, writes } from './pair-rig.ts'
import type { Play, Ran } from './pair-rig.ts'
import { sh, tmp } from './helpers.ts'

// A folder that is not the repository's, with two files in it.
const outside = (): string => {
  const dir = tmp('engine-outside-')
  put(dir, 'one.txt', 'one')
  put(dir, 'sub/two.txt', 'two')
  return dir
}
const whole = (dir: string): string[] => fs.readdirSync(dir, { recursive: true }).map((f) => String(f).replaceAll('\\', '/')).sort()
const read = (...at: string[]): string => fs.readFileSync(path.join(...at), 'utf8')
const link = (to: string, at: string): void => fs.symlinkSync(to, at, 'junction')
const fails: Play = () => ({ fail: 'broke off' })

test('a link in either folder is taken off alone, and nothing behind it is touched, copied or taken for a file of ours', async () => {
  const [a, b] = [outside(), outside()]
  // One made by who writes the checks, in a folder that is new too, and one by who builds.
  const r = await pair({ plays: {
    checks: (q, n) => {
      fs.mkdirSync(path.join(q.cwd, 'new'))
      link(a, path.join(q.cwd, 'new', 'data'))
      return fails(q, n)
    },
  } })
  assert.equal(r.result.problem, 'the call "checks" failed')
  const s = await pair({ plays: {
    implementer: (q, n) => {
      link(b, path.join(q.cwd, 'data'))
      put(q.cwd, 'README.md', 'changed')
      return fails(q, n)
    },
  } })
  for (const [ran, to, at] of [[r, a, 'new/data'], [s, b, 'data']] as const) {
    assert.deepEqual(whole(to), ['one.txt', 'sub', 'sub/two.txt'])
    assert.ok(ran.logs.includes(`${at} in ${ran === r ? ran.w.dir : ran.args.folder} was a link to ${to}. The link was taken off, and what it leads to was not touched`), ran.logs)
    keptClean(ran)
  }
  // What was behind it was never taken for a file to keep, and the tracked one is told as put back.
  assert.deepEqual(whole(path.join(s.runDir, 'left-1')), ['README.md'])
  assert.match(s.logs, /They are in \S+left-1 now, and it is as git knows it: README\.md \(put back as it was\)/)
})

const edits = (r: { dir: string }): void => {
  put(r.dir, 'README.md', 'my own words\n')
  put(r.dir, 'notes/mine.txt', 'mine')
}
const edited = (r: Ran): void => {
  assert.deepEqual([read(r.w.dir, 'README.md'), read(r.w.dir, 'notes', 'mine.txt')], ['my own words\n', 'mine'])
  assert.ok(!fs.existsSync(path.join(r.runDir, 'left-1')))
  assert.match(r.logs, /slugs has changes that nothing of this pair made, and they are left as they are: README\.md, notes\/mine\.txt/)
}
const undone = (r: Ran): void => {
  sh(r.w.dir, 'checkout', '--', 'README.md')
  fs.rmSync(path.join(r.w.dir, 'notes'), { recursive: true })
}

test("what somebody changes in the step's folder while the builder works stays as it is, no check runs on it, and the run goes on once it is gone", async () => {
  const w = world()
  const r = await pair({ w, plays: { implementer: (q, n) => {
    edits(w)
    return builds()(q, n)
  } } })
  assert.deepEqual([r.result.stopPoint, r.result.answer], ['build', undefined])
  assert.match(String(r.result.problem), /has changes that nothing of this pair made, and they are left as they are: README\.md, notes\/mine\.txt\. Once that folder is as git knows it, this can be gone on from$/)
  assert.equal(r.of('step_end', 'judge the build')[0]?.known, false)
  edited(r)
  undone(r)
  const next = await pair({ after: r })
  assert.equal(next.result.status, 'complete', JSON.stringify(next.result))
  assert.deepEqual(labels(next), ['faults'])
})

test("nor are checks written beside it, or committed beside it, and it is there at the end of a pair that is complete", async () => {
  const w = world()
  const first = await pair({ w, plays: { compare: (q, n) => {
    edits(w)
    return { output: { demands: [{ says: 'words are joined', from: ['C1', 'B1'] }, { says: 'an empty text is refused', from: ['C2', 'B2'] }], differ: [] } }
  } } })
  assert.equal(first.result.stopPoint, 'readings')
  assert.deepEqual(labels(first), ['reading-check', 'reading-build', 'compare'])
  edited(first)
  undone(first)
  // While the faults are in the second folder.
  const next = await pair({ after: first, each: (lines) => {
    if (lines.some((l) => l.type === 'step_start' && l.name === 'plant F1') && !fs.existsSync(path.join(w.dir, 'notes'))) edits(w)
  } })
  assert.deepEqual([next.result.stopPoint, labels(next)], ['faults', ['checks', 'implementer', 'faults']], JSON.stringify(next.result))
  assert.match(String(next.result.problem), /^the checks could not be committed: .*nothing of this pair made/)
  edited(next)
  undone(next)
  const last = await pair({ after: next, each: (lines) => {
    if (lines.some((l) => l.type === 'step_end' && l.name === 'commit the checks') && !fs.existsSync(path.join(w.dir, 'notes'))) edits(w)
  } })
  assert.deepEqual([last.result.status, labels(last)], ['complete', []])
  assert.ok(!fs.existsSync(path.join(last.runDir, 'left-1')))
})

test('a build that came back as the run was ended is left where it is, and the run that goes on commits it', async () => {
  const ac = new AbortController()
  const r = await pair({ over: { signal: ac.signal }, plays: { implementer: (q, n) => {
    const got = builds()(q, n)
    ac.abort()
    return got
  } } })
  assert.equal(r.end.how, 'interrupted')
  assert.equal(r.of('step_start', 'land').length, 0)
  assert.equal(read(r.args.folder, 'src', 'slug.mjs'), GOOD)
  assert.match(r.logs, /what was built is in \S+, in no commit of the step's branch, and is left there for the run that goes on/)
  assert.deepEqual(notAsLeft({ args: r.args, cwd: r.w.dir, runId: r.runId, lines: r.lines }), [])
  const next = await pair({ after: r })
  assert.deepEqual([next.result.status, labels(next)], ['complete', ['faults']], JSON.stringify(next.result))
  // Once it is taken nothing may lie there.
  put(next.args.folder, 'src/new.mjs', 'x')
  assert.match(notAsLeft({ args: next.args, cwd: next.w.dir, runId: next.runId, lines: next.lines }).join(), /has changes that are in no commit: src\/new\.mjs/)
})

test('a file that cannot be taken out of a folder is said, with where its copy is', async (t) => {
  const real = fs.rmSync
  t.mock.method(fs, 'rmSync', (p: fs.PathLike, o?: fs.RmOptions) => {
    if (String(p).endsWith('open.xlsx')) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
    return real(p, o)
  })
  const r = await pair({ plays: { implementer: (q, n) => {
    put(q.cwd, 'open.xlsx', 'a sheet')
    return fails(q, n)
  } } })
  assert.match(r.logs, /slugs-build-\S+ could not be put back as git knows it: EPERM: operation not permitted\. What was changed in it was copied first, into \S+left-1/)
  assert.equal(read(r.runDir, 'left-1', 'open.xlsx'), 'a sheet')
})

test('what who writes the checks left is in the log too, with where it is', async () => {
  const r = await pair({ plays: { checks: writes() } })
  assert.equal(r.result.head, headIn(r.w.dir))
  assert.match(r.logs, new RegExp(`the step's folder had changes that are in no commit\\. They are in \\S+draft-1 now, and it is as git knows it: ${TEST.replaceAll('.', '\\.')}`))
  keptClean(r)
})
