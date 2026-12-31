// The review of a wave's branch (engine/src/review.ts) through the kit's real branch-review.js, with fake
// seats: which vendor makes each call of it, whose the fix is, and which commit is pushed. The kit is not in
// this repo, so this is a probe and no test. It starts no vendor's program, pushes nothing and pays for
// nothing: `git push` and `gh` are written down (engine/test/review-rig.ts). What it does not show is a real
// seat's sandbox: the fakes commit by themselves.
//
//   node --disable-warning=ExperimentalWarning scripts/probes/review-real-kit.mjs <the installed kit's folder>

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { seams, waveCommand } from '../../engine/src/main.ts'
import { KIT_SEATS_CODEX_BUILDS } from '../../engine/src/seats/defaults.ts'
import { limits, sh, tmp } from '../../engine/test/helpers.ts'
import { finding } from '../../engine/test/review-shape.ts'
import { build, head, pushed, runs, setup, text } from '../../engine/test/review-rig.ts'

process.env.CLAUDE_CODE_OAUTH_TOKEN = 'made-up-token-1'
const kit = process.argv[2]
if (!kit) throw new Error('name the folder of the installed kit, the one with branch-review.js')
const script = fs.readFileSync(path.join(kit, 'branch-review.js'), 'utf8')

// Each label's answer in the form the script's own schemas ask for. The first review finds one important
// fault, the fixer commits, and the re-review approves.
function answers(s, found) {
  let reviewed = ''
  return (req, on) => {
    const label = req.label.replace(/-retry$/, '')
    if (label.startsWith('implementer')) return build(s)
    const at = head(s)
    const json = (output) => ({ output })
    if (label === 'reviewer') {
      reviewed = at
      return json({ verdict: found ? 'fixes' : 'approve', reviewedSha: at, preconditionFailed: '', findings: found ? [finding('F1', 'important')] : [], answers: [], declined: [], artifactWritten: false })
    }
    if (label.startsWith('verify-head')) return json({ revParse: at, catFile: `EXISTS ${at}` })
    if (label === 'fixer') {
      sh(s.dir, 'commit', '-q', '--allow-empty', '-m', `the fix, by ${on}`)
      const sha = head(s)
      return json({ status: 'DONE', commits: [{ sha, subject: 'the fix' }], head: sha, testSummary: '1 pass', concerns: [], questions: [] })
    }
    if (label === 'progress') return json({ ok: true, problems: [], head: at, newCommits: [{ sha: at, subject: 'the fix' }], testCount: 1 })
    if (label === 're-reviewer') return json({ verdict: 'approve', reviewedSha: at, verdicts: [{ id: 'F1', verdict: 'ADDRESSED', evidence: reviewed }], acceptedStands: [], newFindings: [], artifactWritten: false })
    throw new Error(`a call this probe does not know: ${req.label}`)
  }
}

const other = { claude: 'codex', codex: 'claude' }
async function one(name, { linked = false, found = true, argv = [], seats = null, reviewer, before = () => {} }) {
  for (const k of Object.keys(seams)) delete seams[k]
  const s = setup(script, linked)
  s.reply = answers(s, found)
  if (seats) {
    const file = path.join(tmp('engine-seats-'), 'seats.json')
    fs.writeFileSync(file, JSON.stringify(seats))
    argv = [...argv, '--seats', file]
  }
  before(s)
  const code = await waveCommand([...s.argv, ...argv])
  assert.equal(code, 0, text(s))
  const [wave, review] = runs(s)
  const calls = (run) => run.lines.filter((l) => l.type === 'agent_reserved').map((l) => `${l.label} ${l.seat}`)
  const got = calls(review)
  assert.equal(got.find((c) => c.startsWith('reviewer ')), `reviewer ${reviewer}`)
  if (found) {
    assert.equal(got.find((c) => c.startsWith('fixer ')), `fixer ${other[reviewer]}`)
    assert.equal(got.find((c) => c.startsWith('re-reviewer ')), `re-reviewer ${reviewer}`)
  }
  assert.deepEqual(s.outward, pushed(s))
  // The kit tells its reviewer that the range delivers the plan; our question says which tasks the wave ran.
  const asked = [...s.claude.calls, ...s.codex.calls].find((c) => c.label === 'reviewer').prompt
  assert.match(asked, /^Controller questions .*\n1\. The wave before this review ran task 1 of the plan: .*no missing work, and no finding\.$/m)
  assert.ok(review.p.paid <= review.p.cap)
  const said = text(s).split('\n').filter((l) => /not independent/.test(l))
  console.log(`${name}\n  wave:   ${calls(wave).join(', ')}\n  review: ${got.join(', ')}\n  ${review.p.paid} of ${review.p.cap} paid; pushed the head${found ? ' the re-review approved' : ''}${said.map((l) => `\n  said: ${l}`).join('')}`)
}

const mixed = { ...KIT_SEATS_CODEX_BUILDS, rules: Object.fromEntries(Object.entries(KIT_SEATS_CODEX_BUILDS.rules).map(([label, rule]) => [label, label.startsWith('fixer') ? { seat: 'claude', model: 'sonnet' } : rule])) }
await one('Claude builds, approved at once', { found: false, reviewer: 'codex' })
await one('Claude builds, one fix', { reviewer: 'codex' })
await one('Codex builds, one fix, in a linked worktree', { linked: true, argv: ['--builds', 'codex'], reviewer: 'claude' })
await one('Claude alone builds and reviews its tasks (claude-only)', { argv: ['--builds', 'claude-only'], reviewer: 'codex' })
await one('a mixed map: Codex implements, Claude fixes', { seats: mixed, reviewer: 'claude' })
await one('named: Claude builds and Claude reviews', { found: false, argv: ['--review', 'claude'], reviewer: 'claude' })
await one('Codex builds with a fallback, and its seats went to Claude', {
  argv: ['--builds', 'codex', '--fallback'], reviewer: 'claude', found: false,
  before: (s) => {
    let used = 99
    const reply = s.reply
    seams.codexLimits = () => limits(Date.now(), used, 10)
    s.reply = (req, on) => { if (req.label.startsWith('implementer')) used = 10; return reply(req, on) }
  },
})
console.log('every one as it should be')
