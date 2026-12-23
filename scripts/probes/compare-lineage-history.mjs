// What compare's lineage makes of this repository's own history: each commit of a path is a capture,
// and the ranges are git's. It costs nothing and starts no vendor. It reads history with `git log`
// and `git show`, writes only in a temp folder, and needs a full clone.
//
//   node --disable-warning=ExperimentalWarning scripts/probes/compare-lineage-history.mjs [<commit>]
//
// It takes the way the commands take: the captures are commits in a private store, chain.ts derives
// and writes down the ranges of each edge, lineage.ts says what each unit requires. Every capture
// must come back byte for byte. Then every pair of units is asked whether both can be switched: when
// neither requires the other, the four versions (what the two require, with neither, one, the other
// and both) are replayed. Review 4 measured the same with the reference, at the commit that is the
// default here; the table to compare with is in EXPECTED. Review 5 counted the marks: MARKS.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chainOf } from '../../compare/src/chain.ts'
import { git as onStore, gitLine, openStore } from '../../compare/src/git.ts'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const REVIEWED = '22f4a3f5a89d2d6bea836976ce4e27959b3f3584'
const EXPECTED = {
  'server/src/view.ts': '12 captures, 63 units, 33 requiring another, largest closure 6, 1898 of 1953 pairs independent',
  'engine/src/runtime.ts': '27 captures, 226 units, 169 requiring another, largest closure 10, 24942 of 25425 pairs independent',
  'wire/src/wire.ts': '3 captures, 75 units, 3 requiring another, largest closure 2, 2772 of 2775 pairs independent',
}
// Review 5 measured these, at the same commit.
const MARKS = {
  'server/src/view.ts': '4 could sit elsewhere, 1 depending on one through what they require',
  'engine/src/runtime.ts': '13 could sit elsewhere, 26 depending on one through what they require',
  'wire/src/wire.ts': '3 could sit elsewhere, 0 depending on one through what they require',
}

const git = (...args) => execFileSync('git', ['--no-pager', '--no-optional-locks', ...args], { cwd: ROOT, windowsHide: true, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, maxBuffer: 64 << 20 })
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'compare-history-')))

// The versions of one path, each a capture on the one before.
function capturesOf(store, name, versions) {
  let parent = []
  return versions.map((bytes) => {
    const oid = gitLine(store, ['hash-object', '-w', '--no-filters', '--stdin'], { input: bytes })
    const index = path.join(base, 'index')
    fs.rmSync(index, { force: true })
    onStore(store, ['update-index', '-z', '--index-info'], { index, workTree: base, input: `100644 ${oid}\t${name}\0` })
    const commit = gitLine(store, ['commit-tree', gitLine(store, ['write-tree'], { index }), ...parent, '-m', 'capture'])
    parent = ['-p', commit]
    return commit
  })
}

const textOf = (plan, name, ids) => {
  const made = plan.replay(ids)
  assert.ok(made.ok, `not replayed: ${ids}`)
  return made.files.get(name)
}

try {
  const revision = process.argv[2] ?? REVIEWED
  const head = git('rev-parse', '--verify', `${revision}^{commit}`).toString().trim()
  console.log(`at ${head}`)
  let differs = false
  let all = 0
  for (const [name, expected] of Object.entries(EXPECTED)) {
    const commits = git('log', '-40', '--format=%H', head, '--', name).toString().trim().split('\n').reverse()
    const versions = commits.map((c) => git('show', '--no-textconv', '--no-ext-diff', `${c}:${name}`))
    const store = openStore(path.join(base, String(commits.length)))
    const made = capturesOf(store, name, versions)
    const { captures, units, lineage: plan } = chainOf(store, made[0], made[made.length - 1])

    for (const c of captures) {
      const file = textOf(plan, name, units.filter((u) => u.capture <= c.number).map((u) => u.id))
      if ('bytes' in file) assert.ok(file.bytes.equals(versions[c.number]), `${name} at ${commits[c.number]} did not come back`)
      else assert.equal(file.oid, gitLine(store, ['rev-parse', `${c.commit}:${name}`]))
    }

    const needs = new Map(units.map((u) => [u.id, new Set(plan.closure([u.id]))]))
    const replayed = new Set()
    let independent = 0
    for (const u of units) {
      for (const v of units) {
        // What a unit requires came before it, so only the later of two can require the other.
        if (v.id >= u.id || needs.get(u.id).has(v.id)) continue
        independent++
        const held = [...new Set([...needs.get(u.id), ...needs.get(v.id)])].filter((id) => id !== u.id && id !== v.id)
        for (const more of [[], [u.id], [v.id], [u.id, v.id]]) {
          const ids = [...held, ...more].sort((x, y) => x - y)
          if (replayed.has(ids.join())) continue
          replayed.add(ids.join())
          textOf(plan, name, ids)
        }
      }
    }
    all += replayed.size
    const pairs = (units.length * (units.length - 1)) / 2
    const found = `${captures.length} captures, ${units.length} units, ${units.filter((u) => u.requires.length).length} requiring another, largest closure ${Math.max(...[...needs.values()].map((s) => s.size))}, ${independent} of ${pairs} pairs independent`
    console.log(`\n${name}\n  ${found} (${((100 * independent) / pairs).toFixed(2)}%)`)
    // Three reasons, told apart: it could sit elsewhere itself; it requires one that could; it only reads a line beside one.
    const direct = new Set(units.filter((u) => u.match).map((u) => u.id))
    const through = units.filter((u) => !direct.has(u.id) && [...needs.get(u.id)].some((id) => direct.has(id)))
    const reading = units.filter((u) => !direct.has(u.id) && u.depends.length && !through.includes(u))
    const marks = `${direct.size} could sit elsewhere, ${through.length} depending on one through what they require`
    console.log(`  every capture came back; ${replayed.size} choices replayed`)
    console.log(`  ${marks}, ${reading.length} by a line they read alone; ${units.filter((u) => u.inferred).length} with an equal line somewhere`)
    if (head === REVIEWED) {
      console.log(found === expected ? '  as review 4 has it' : `  REVIEW 4 HAS: ${expected}`)
      console.log(marks === MARKS[name] ? '  as review 5 has it' : `  REVIEW 5 HAS: ${MARKS[name]}`)
      differs ||= found !== expected || marks !== MARKS[name]
    }
  }
  console.log(`\n${all} choices replayed in all`)
  if (differs) process.exitCode = 1
} finally {
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
