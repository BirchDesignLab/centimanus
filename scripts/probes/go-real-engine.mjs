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

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { conductorChild, engineChild } from '../../server/src/child.ts'
import { createGo } from '../../server/src/go.ts'

if (!process.argv.includes('--go')) {
  console.log('It would make a throwaway repository, look at a start with the real engine and have the engine refuse it. --go runs it.')
  process.exit(0)
}
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'go-real-')))
const at = (...n) => path.join(root, ...n)
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', windowsHide: true }).trim()
fs.mkdirSync(at('work'))
git(at('work'), 'init', '-q', '-b', 'main')
git(at('work'), 'config', 'user.name', 'Probe')
git(at('work'), 'config', 'user.email', 'probe@example.invalid')
fs.writeFileSync(at('work', 'README.md'), 'A throwaway repository.\n')
fs.writeFileSync(at('work', '.gitignore'), 'sandbox/\n')
git(at('work'), 'add', '-A')
git(at('work'), 'commit', '-q', '-m', 'Start')
git(root, 'init', '-q', '--bare', 'origin.git')
git(at('work'), 'remote', 'add', 'origin', at('origin.git'))
git(at('work'), 'push', '-q', 'origin', 'main')
const brief = at('brief.md')
fs.writeFileSync(brief, '# A small thing\n\nAnswer with the word "fine" and do nothing else.\n')
const data = at('data')
fs.mkdirSync(data)

const place = { repo: at('work'), branch: 'step/one', base: 'main', at: at('work-step-one') }
const args = ['brief', brief, '--on', 'codex', '--repo', place.at, '--model', 'gpt-6-luna', '--effort', 'low', '--read-only']
const launch = { args, missing: [{ what: '--cap', hole: '<n>' }], then: null, place }
const view = { known: true, at: Date.now(), failed: null, view: { steps: [{ step: 'one', dispatch: { answer: 'clear', reasons: [], command: '', launch } }] } }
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
console.log('\nworktrees:', git(at('work'), 'worktree', 'list').split(root.replace(/\\/g, '/')).join('<root>'))
if (seen.ok && seen.ticket) {
  fs.appendFileSync(brief, '\nChanged after the look.\n')
  fs.writeFileSync(path.join(place.at, 'untracked.txt'), 'so that the tree is not clean\n')
  await time('go, after the brief was changed', go.start({ key: 'k', ticket: seen.ticket }))
  await time('the same ticket again', go.start({ key: 'k', ticket: seen.ticket }))
}
await time('stop a run that is not there', go.stop({ key: 'k', run: 'en_doesnotexist0' }))
console.log('\nin the data folder:', fs.readdirSync(data, { recursive: true }).join(', '))
console.log(`\nleft in ${root}`)
