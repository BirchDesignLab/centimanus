// How a pair ends: its checks go into git past the project's own hooks, and what its account says first (pairsteps.ts,
// pairaccount.ts). Real git with real hooks and real `node --test`, stand-ins for both vendors.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { linkId } from '../src/bring.ts'
import { GOOD, TEST, builds, headIn, keptClean, labels, pair, put, world } from './pair-rig.ts'
import type { Ran, World } from './pair-rig.ts'
import { sh } from './helpers.ts'

// A hook that does something to each file of the checks as it is committed. `f`: its name.
function hooked(does: string): World {
  const w = world()
  put(w.dir, '.git/hooks/pre-commit', `#!/bin/sh\nfor f in $(git diff --cached --name-only | grep pair); do\n${does}\ndone\n`)
  return w
}
const unhook = (w: World): void => fs.rmSync(path.join(w.dir, '.git', 'hooks', 'pre-commit'))
const top = (r: Ran): string => String(r.result.account).split('\n## ')[0] as string
const nothingPaid = async (after: Ran): Promise<void> => {
  const next = await pair({ after })
  assert.deepEqual([next.result.status, labels(next)], ['complete', []], JSON.stringify(next.result))
  keptClean(next)
}

test('checks that a commit hook rewrote so that one fails park the pair, with that as why', async () => {
  const w = hooked("sed -i 's/hello-world/hello_world/g' \"$f\"; git add \"$f\"")
  const r = await pair({ w, plays: { implementer: builds(GOOD, { left: 'Accents are not done.' }) } })
  assert.equal(r.result.status, 'parked')
  assert.match(String(r.result.problem), /^2 of 2 demands have a fault that was caught, and 0 faults were not caught\. .*The checks as a commit hook left them do not all pass$/)
  assert.match((r.result.parked as string[]).join(), /^the checks as a commit hook left them do not all pass: D1\.1 failed: D1\.1: "Hello World" gives hello_world; got "hello-world"/)
  assert.ok(top(r).includes(`A commit hook of the project rewrote ${TEST} as the checks were committed. Run once more as they are in the commit, not all of them pass. The sealed ones are in ${path.join(r.runDir, 'sealed-1')}.`), top(r))
  // And what the builder left is pointed at from the top.
  assert.match(top(r), /Claude says that something is left, or asks something: see section 5\.\n/)
  assert.match(String(r.result.account), /## 5\. [^#]*Claude says that it left this: Accents are not done\./)
  assert.equal(r.result.head, headIn(w.dir))
  keptClean(r)
})

test('checks that a hook rewrote and that --build then rewrites again park the pair: what would run is not what is in the commit', async () => {
  const w = hooked('echo "// formatted" >> "$f"; git add "$f"')
  put(w.dir, 'tidy.mjs', `import fs from 'node:fs'\nif (fs.existsSync('${TEST}')) fs.appendFileSync('${TEST}', '// tidied')\n`)
  sh(w.dir, 'add', '.')
  sh(w.dir, 'commit', '-q', '-m', 'a tidy build')
  const r = await pair({ w, build: 'node tidy.mjs' })
  assert.deepEqual([r.result.status, r.result.parked], ['parked', [`the checks as a commit hook left them do not all pass: --build changes files that git tracks: ${TEST}`]])
  keptClean(r)
})

test('a hook that leaves another file in the commit is named, and the pair goes on once that commit is taken back and the hook is off', async () => {
  const w = hooked('echo more > extra.txt; git add extra.txt')
  const r = await pair({ w })
  assert.equal(r.result.stopPoint, 'faults')
  assert.match(String(r.result.problem), /^the checks could not be committed: the commit [0-9a-f]{12} has other files than the checks \(extra\.txt, test\/slug\.pair\.test\.mjs\): a commit hook of the project did that\. Take that commit back and turn the hook off, and this can be gone on from$/)
  keptClean(r)
  sh(w.dir, 'reset', '-q', '--hard', 'HEAD~1')
  unhook(w)
  await nothingPaid(r)
})

test('a hook that refuses the checks, or after which they cannot be judged, leaves the branch at the build', async () => {
  const w = hooked('echo "lint: no-await-in-loop"; exit 1')
  const r = await pair({ w })
  assert.match(String(r.result.problem), /^the checks could not be committed: git commit failed in .*lint: no-await-in-loop/)
  assert.equal(headIn(w.dir), headIn(r.args.folder))
  assert.match(r.logs, /They are in \S+left-1 now, and it is as git knows it: test\/slug\.pair\.test\.mjs/)
  keptClean(r)
  // Two tests have one id after this one, so the report tells nothing.
  put(w.dir, '.git/hooks/pre-commit', `#!/bin/sh\nprintf "\\ntest('D1.1 again', () => {})\\n" >> ${TEST}\ngit add ${TEST}\n`)
  const next = await pair({ after: r })
  assert.match(String(next.result.problem), /^the checks could not be committed: what they come to as a commit hook left them is not known: D1\.1 is in the report twice/)
  assert.equal(headIn(w.dir), headIn(r.args.folder))
  keptClean(next)
  unhook(w)
  await nothingPaid(next)
})

test('what was brought into the second folder, and what was left out, is in the log by name', async () => {
  const w = world()
  put(w.dir, '.gitignore', 'sandbox/\n.env\npacks\n')
  put(w.dir, '.worktreeinclude', '.env\n')
  put(w.dir, '.claude/settings.json', '{"worktree":{"symlinkDirectories":["nowhere","packs"]}}')
  sh(w.dir, 'add', '.')
  sh(w.dir, 'commit', '-q', '-m', 'what goes along')
  put(w.dir, '.env', 'DB=1')
  put(w.dir, 'packs/one.txt', 'one')
  const r = await pair({ w: { ...w, head: headIn(w.dir) }, plays: { 'reading-check': () => ({ fail: 'enough' }) } })
  assert.match(r.logs, /^into the second folder \S+: copied \.env$/m)
  assert.match(r.logs, /^into the second folder \S+: nowhere is not linked: it is not in the main checkout$/m)
  // A link that was made is kept as that very one, for the line that removes the folder. Windows may refuse every link.
  const { links } = r.of('step_end', 'place')[0]?.output as { links: Record<string, string> }
  assert.deepEqual(links, /: linked packs$/m.test(r.logs) ? { packs: linkId(path.join(r.args.folder, 'packs')) } : {})
})
