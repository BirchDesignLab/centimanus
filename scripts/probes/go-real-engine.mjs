#!/usr/bin/env node
// Whether the server's look and go (server/src/go.ts) work with the real engine, as far as that is free.
//
//   node --disable-warning=ExperimentalWarning scripts/probes/go-real-engine.mjs --go
//
// In a throwaway repository with a bare one as its origin, and a data folder of its own: the real `engine
// folder` makes a step's folder, the real `brief --show` on Codex gives a look and a ticket, and the go starts
// the real engine on its own. NOTHING IS PAID FOR: before the go the brief is changed and an untracked file is
// put in the tree, so the engine refuses it twice over (--expect, and a tree that is not clean) before any call.
// The cap is 1, the model the cheapest and the brief read-only all the same. It asks Codex for its sign-in and
// its windows, as `engine room` does. The atlas and the key are stand-ins: they are tested elsewhere.
//
// With `--kit <the kit's folder> --profile <name>` it also looks at a wave of one task, with the real kit put in
// the throwaway step folder. The kit takes a profile by the repository's folder name, so the throwaway one is
// called <name>, which must be in the kit's own profiles folder. A wave is only looked at, never started.
//
// With `--paid codex` or `--paid claude` IT IS PAID FOR, so only on the developer's word: nothing is changed after
// the look and the start goes through, one read-only call with a cap of 1, on gpt-6-luna at low effort or on
// Haiku (and one small Haiku call before it, since the data folder is new and Claude's figures are not known).
// Then it waits for the run and says how it ended.

import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { conductorChild, engineChild } from '../../server/src/child.ts'
import { createGo } from '../../server/src/go.ts'

if (!process.argv.includes('--go')) {
  console.log('It would make a throwaway repository, look at a start with the real engine and have the engine refuse it. --go runs it.')
  process.exit(0)
}
const said = (flag) => (process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : undefined)
const kit = said('--kit')
const work = said('--profile') ?? 'work'
const paid = said('--paid') ?? null
if (process.argv.includes('--paid') && paid !== 'codex' && paid !== 'claude') throw new Error('--paid must be codex or claude')
if (kit) process.env.CENTIMANUS_KIT = path.resolve(kit)
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'go-real-')))
const at = (...n) => path.join(root, ...n)
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', windowsHide: true }).trim()
fs.mkdirSync(at(work))
git(at(work), 'init', '-q', '-b', 'main')
git(at(work), 'config', 'user.name', 'Probe')
git(at(work), 'config', 'user.email', 'probe@example.invalid')
fs.writeFileSync(at(work, 'README.md'), 'A throwaway repository.\n')
fs.writeFileSync(at(work, '.gitignore'), 'sandbox/\n')
git(at(work), 'add', '-A')
git(at(work), 'commit', '-q', '-m', 'Start')
git(root, 'init', '-q', '--bare', 'origin.git')
git(at(work), 'remote', 'add', 'origin', at('origin.git'))
git(at(work), 'push', '-q', 'origin', 'main')
const brief = at('brief.md')
fs.writeFileSync(brief, '# A small thing\n\nAnswer with the word "fine" and do nothing else.\n')
const data = at('data')
fs.mkdirSync(data)

const place = { repo: at(work), branch: 'step/one', base: 'main', at: at(`${work}-step-one`) }
const seat = paid === 'claude' ? ['--on', 'claude', '--model', 'haiku'] : ['--on', 'codex', '--model', 'gpt-6-luna', '--effort', 'low']
const args = ['brief', brief, ...seat, '--repo', place.at, '--read-only']
const launch = { args, missing: [{ what: '--cap', hole: '<n>' }], then: null, place }
const step = (id, l) => ({ step: id, dispatch: { answer: 'clear', reasons: [], command: '', launch: l } })
const plan = at('plan.md')
fs.writeFileSync(plan, '# A plan\n\n## Task 1: a small file\n\nWrite `fine.txt` with the word "fine" in it.\n')
const wavePlace = { ...place, branch: 'step/two', at: at(`${work}-step-two`) }
const wave = { args: ['wave', '--plan', plan, '--task', '1', '--repo', wavePlace.at, '--name', 'two'], missing: [{ what: '--cap', hole: '<n>' }], then: null, place: wavePlace }
const view = { known: true, at: Date.now(), failed: null, view: { steps: [step('one', launch), step('two', wave)] } }
const go = createGo({
  data, db: at('data', 'records.db'), engine: engineChild(data), conduct: conductorChild(data),
  key: async () => ({ ok: true }), work: { anew: async () => view, forget() {} },
  runs: { waits: () => 'none waits', known: (run) => run.startsWith('en_'), look() {} },
})
const time = async (name, p) => {
  const t = performance.now()
  const got = await p
  console.log(`\n== ${name} (${Math.round(performance.now() - t)} ms)\n${JSON.stringify(got, null, 2).split(root).join('<root>').split(JSON.stringify(root).slice(1, -1)).join('<root>')}`)
  return got
}
const what = { step: { project: 'p', program: 'q', id: 'one' }, cap: 1 }
const seen = await time('look', go.look({ key: 'k', what }))
console.log('\nworktrees:', git(at(work), 'worktree', 'list').split(root.replace(/\\/g, '/')).join('<root>'))
if (paid && seen.ok && seen.ticket) {
  const began = await time('go', go.start({ key: 'k', ticket: seen.ticket }))
  await time('the same ticket again', go.start({ key: 'k', ticket: seen.ticket }))
  if (began.ok) {
    const main = fileURLToPath(new URL('../../engine/src/main.ts', import.meta.url))
    const w = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', main, 'wait', began.run, '--timeout-min', '8'], { encoding: 'utf8', windowsHide: true, env: { ...process.env, CENTIMANUS_DATA: data } })
    console.log(`\n== the run ended: wait says ${w.status}\n${(w.stdout + w.stderr).split(root).join('<root>').trim()}`)
    const dir = path.join(data, 'engine-runs', began.run)
    console.log('\nin its folder:', fs.readdirSync(dir, { recursive: true }).join(', '))
    if (fs.existsSync(path.join(dir, 'result.json'))) console.log(`\nresult.json: ${fs.readFileSync(path.join(dir, 'result.json'), 'utf8').split(root).join('<root>').slice(0, 1500)}`)
    console.log('\nthe tree after it:', git(place.at, 'status', '--short') || 'clean')
  }
} else if (seen.ok && seen.ticket) {
  fs.appendFileSync(brief, '\nChanged after the look.\n')
  fs.writeFileSync(path.join(place.at, 'untracked.txt'), 'so that the tree is not clean\n')
  await time('go, after the brief was changed', go.start({ key: 'k', ticket: seen.ticket }))
  await time('the same ticket again', go.start({ key: 'k', ticket: seen.ticket }))
}
if (kit) {
  const two = await time('look at a wave', go.look({ key: 'k', what: { step: { project: 'p', program: 'q', id: 'two' }, cap: 1 } }))
  if (two.ok) console.log('\nthe tree after it:', git(wavePlace.at, 'status', '--short') || 'clean')
  const again = await time('look at the wave again', go.look({ key: 'k', what: { step: { project: 'p', program: 'q', id: 'two' }, cap: 1 } }))
  console.log('\nthe second look is the same launch:', JSON.stringify(again.look?.seats) === JSON.stringify(two.look?.seats))
}
await time('stop a run that is not there', go.stop({ key: 'k', run: 'en_doesnotexist0' }))
console.log('\nin the data folder:', fs.readdirSync(data, { recursive: true }).join(', '))
console.log(`\nleft in ${root}`)
