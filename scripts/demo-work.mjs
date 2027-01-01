// The demo's builds: five made-up programs kept in memory, answered in the shape the server's own
// reader gives the page (server/src/types.ts, `Work`). No records file, no gh and no child process, and
// nothing read from this machine but the runs the demo's own stand-in made (scripts/demo-go.mjs) under
// the demo's data folder, when one is given. A done or a ruling is kept in memory. What each step's state, what waits and the command lines come to is
// worked out by the atlas and the conductor's own functions from made-up facts, so they say what the
// real ones would.
//
//   harbor-site/checkout   the demo's checkout story: a step in every state, and one held by the
//                          session that is waiting to push release/checkout-3
//   field-notes/api-docs   quiet and nearly done: its wave is the demo's engine run, up for a merge
//   atlas/search-index     a program that cannot be read, with why
//   field-kit/long-plan    a long one: 22 steps, 11 deep, five lanes that part and join again. Its briefs are
//                          files, so "Run until it needs me" can be tried on it
//   tide-log/first-release three steps in the middle: a pull request to mend, a complete wave that nobody
//                          reviewed, and a wave that used its cap and was to open a pull request
//
// The pull request of a run that was started here is open for 20 seconds and then merged, as if by you.
//
// CENTIMANUS_DEMO_GITHUB=away: GitHub does not answer in any of them, to look at that.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { statementOf } from '../atlas/src/work/assignments.ts'
import { rowOf } from '../atlas/src/work/programs.ts'
import { viewOf } from '../atlas/src/work/view.ts'
import { known, notKnown as notKnownFact } from '../conductor/src/known.ts'
import { fixBrief } from '../conductor/src/fix.ts'
import { engineArgs, stepFolder } from '../conductor/src/main.ts'
import { parseProgram } from '../conductor/src/program.ts'
import { runsFor } from '../conductor/src/runs.ts'
import { ASKING, HEAD } from './demo-go.mjs'

const MIN = 60_000
const DAY = 24 * 60 * MIN

const HOLDER = 'Checkout flow, wave 3'

const CHECKOUT = {
  version: 1,
  name: 'checkout',
  repo: 'C:/work/harbor-site',
  base: 'main',
  plan: 'docs/plans/checkout.md',
  atOnce: 3,
  steps: [
    { id: 'totals', kind: 'wave', tasks: '1,2', branch: 'checkout-totals', cap: 12, what: 'cart totals and tax lines' },
    { id: 'address', kind: 'wave', tasks: '3', branch: 'checkout-address', cap: 8, needs: ['merged:totals'], what: 'the address form' },
    { id: 'summary', kind: 'session', branch: 'release/checkout-3', on: 'claude', brief: 'docs/briefs/summary.md', cap: 1, needs: ['merged:totals'], what: 'the new summary step' },
    { id: 'images', kind: 'session', branch: 'checkout-images', on: 'codex', brief: 'docs/briefs/images.md', cap: 1, needs: ['merged:totals'], what: 'resize the product images' },
    { id: 'tax', kind: 'wave', tasks: '4,5', branch: 'checkout-tax', cap: 10, needs: ['merged:totals'], what: 'tax by country' },
    { id: 'emails', kind: 'session', branch: 'checkout-emails', on: 'codex', model: 'gpt-6.3-astra', effort: 'medium', brief: 'docs/briefs/receipt-email.md', cap: 2, needs: ['merged:totals'], what: 'the receipt email' },
    { id: 'labels', kind: 'session', branch: 'checkout-labels', on: 'codex', brief: 'docs/briefs/labels.md', cap: 2, needs: ['merged:totals'], what: 'the delivery labels' },
    { id: 'try-it', kind: 'you', needs: ['merged:totals'], what: 'try the checkout on a phone' },
    { id: 'launch', kind: 'wave', tasks: '7', branch: 'checkout-launch', cap: 6, needs: ['merged:address', 'merged:summary'], what: 'switch the new checkout on' },
    { id: 'gift-cards', kind: 'session', branch: 'checkout-gift-cards', on: 'claude', needs: ['merged:totals', 'ruled:gift-card-refunds'], what: 'gift cards' },
  ],
}

const DOCS = {
  version: 1,
  name: 'api-docs',
  repo: 'C:/work/field-notes',
  base: 'main',
  plan: 'docs/plans/api-docs.md',
  atOnce: 1,
  steps: [
    { id: 'reference', kind: 'session', branch: 'docs-reference', on: 'claude', what: 'the reference pages' },
    { id: 'errors', kind: 'session', branch: 'docs-errors', on: 'codex', needs: ['merged:reference'], what: 'the table of error codes' },
    { id: 'examples', kind: 'wave', tasks: '4,6', branch: 'docs-examples', cap: 30, needs: ['merged:errors'], what: 'an example for each endpoint' },
    { id: 'publish', kind: 'you', needs: ['merged:examples'], what: 'publish the reference' },
  ],
}

// A need with no step to it, so the check refuses the program.
const BROKEN = {
  version: 1,
  name: 'search-index',
  repo: 'C:/work/atlas',
  base: 'main',
  steps: [
    { id: 'consumer', kind: 'session', branch: 'index-consumer' },
    { id: 'switch-off', kind: 'you', needs: ['merged:change-feed'] },
  ],
}

const LANES = [['maps', 'maps'], ['sync', 'sync'], ['voice', 'voice notes'], ['photos', 'photos'], ['offline', 'working offline']]
const session = (id, what, needs) => ({ id, kind: 'session', branch: `kit-${id}`, on: 'codex', cap: 6, needs: needs.map((n) => `merged:${n}`), what, brief: `docs/briefs/${id}.md` })
const KIT = {
  version: 1,
  name: 'long-plan',
  repo: 'C:/work/field-kit',
  base: 'main',
  atOnce: 3,
  steps: [
    session('store', 'the store', []),
    session('commands', 'the commands', ['store']),
    session('pages', 'the pages', ['commands']),
    // One leaves out who works on it and the cap, so the page asks.
    ...LANES.map(([k, n]) => (k === 'offline' ? { ...session(`${k}-1`, `${n}, first part`, ['pages']), on: undefined, cap: undefined } : session(`${k}-1`, `${n}, first part`, ['pages']))),
    ...LANES.map(([k, n]) => session(`${k}-2`, `${n}, second part`, [`${k}-1`])),
    session('case', 'the case and its parts', ['maps-2', 'sync-2']),
    session('sound', 'sound and light', ['voice-2', 'photos-2']),
    session('origin', 'where each file came from', ['offline-2']),
    session('case-built', 'the case, assembled', ['case']),
    session('tuned', 'sound, tuned', ['sound', 'origin']),
    session('join', 'everything together', ['case-built', 'tuned']),
    { id: 'device', kind: 'you', needs: ['merged:join'], what: 'try it on the device' },
    { id: 'show', kind: 'session', branch: 'kit-show', on: 'claude', needs: ['done:device'], what: 'the page that shows it' },
    session('film', 'a short film of it', ['show']),
  ],
}

const TIDE = {
  version: 1,
  name: 'first-release',
  repo: 'C:/work/tide-log',
  base: 'main',
  plan: 'docs/plans/first-release.md',
  atOnce: 3,
  steps: [
    { id: 'charts', kind: 'session', branch: 'charts', on: 'codex', brief: 'docs/briefs/charts.md', cap: 2, what: 'the tide charts' },
    { id: 'sync', kind: 'wave', tasks: '1,2', branch: 'sync', builds: 'codex', cap: 12, what: 'sync between two phones' },
    { id: 'export', kind: 'wave', tasks: '3', branch: 'export', builds: 'claude', cap: 8, then: 'pr', what: 'export to a file' },
  ],
}
const FAILED = ['unit tests', 'lint'].map((name, i) => ({ name, url: `https://github.com/example/tide-log/actions/runs/7/job/${i + 1}` }))
const LOG = "FAIL test/tides.test.ts\n  the evening tide is an hour late after the clocks change\n  expected 18:40, got 19:40\n\n1 failed, 86 passed"

const sha = (n) => n.toString(16).padStart(2, '0').repeat(20)
const pr = (project, number, branch, state, mergedAt = null) => ({ number, state, headRefName: branch, baseRefName: 'main', mergedAt, isCrossRepository: false, url: `https://example.test/${project}/pull/${number}`, headRefOid: sha(number) })

// An engine run as the conductor reads one.
const run = (runId, over) => ({ runId, ended: known(true), how: known('returned'), what: known('complete'), asks: known([]), ownerAlive: known(false), next: known('nothing'), stopPoint: known(null), ...over })

export function createDemoWork({ start = Date.now(), data = null, away = process.env.CENTIMANUS_DEMO_GITHUB === 'away' } = {}) {
  const briefs = data === null ? null : path.join(data, 'briefs')
  if (briefs !== null) fs.mkdirSync(briefs, { recursive: true })
  const written = (s) => {
    if (briefs === null || !s.brief) return s
    const brief = path.join(briefs, `${s.id}.md`)
    fs.writeFileSync(brief, `# ${s.what}\n`)
    return { ...s, brief: brief.replaceAll('\\', '/') }
  }
  const merged = (days) => new Date(start - days * DAY).toISOString()
  let id = 100
  const said = (program, step, who, minutesAgo, body) => statementOf({ id: ++id, at: start - minutesAgo * MIN, project: 'harbor-site', name: `${program}/${step}`, how: 'add', body, meta: { who } })

  // In the order the records list them: by project, then name.
  const kept = [
    { project: 'atlas', written: start - 6 * DAY, program: BROKEN },
    {
      project: 'field-kit',
      written: start - 5 * DAY,
      program: { ...KIT, steps: KIT.steps.map(written) },
      prs: [
        ...['store', 'commands', 'pages', 'maps-1', 'sync-1'].map((s, i) => pr('field-kit', 3 + i, `kit-${s}`, 'MERGED', merged(4))),
        pr('field-kit', 11, 'kit-photos-1', 'OPEN'),
      ],
      runs: {
        'maps-2': [run('en_demomaps2', { ended: known(false), how: known(null), what: known(null), next: known(null), ownerAlive: known(true) })],
        'voice-1': [run('en_demovoic1', { ended: known(false), how: known(null), what: known(null), next: known(null), ownerAlive: known(true) })],
      },
      statements: [],
    },
    {
      project: 'field-notes',
      written: start - 4 * DAY,
      program: DOCS,
      prs: [pr('field-notes', 12, 'docs-reference', 'MERGED', merged(3)), pr('field-notes', 13, 'docs-errors', 'MERGED', merged(1)), pr('field-notes', 15, 'docs-examples', 'OPEN')],
      runs: { examples: [run('en_demowave1', {})] },
      statements: [],
    },
    {
      project: 'harbor-site',
      written: start - 2 * DAY,
      program: CHECKOUT,
      prs: [pr('harbor-site', 41, 'checkout-totals', 'MERGED', merged(1)), pr('harbor-site', 44, 'checkout-images', 'OPEN')],
      runs: {
        address: [run('en_demoaddr1', { ended: known(false), how: known(null), what: known(null), next: known(null), ownerAlive: known(true) })],
        tax: [run(ASKING.id, { what: known('stopped'), asks: known([ASKING.question]), next: known('answer'), stopPoint: known('implementer') })],
      },
      statements: [
        said('checkout', 'summary', 'lead', 41, `offer summary-1; to: ${HOLDER}; branch: release/checkout-3`),
        said('checkout', 'summary', HOLDER, 38, 'accept summary-1\nThe summary step is mine. I push when it is allowed.'),
      ],
    },
    {
      project: 'tide-log',
      written: start - DAY,
      program: TIDE,
      prs: [{ ...pr('tide-log', 21, 'charts', 'OPEN'), url: 'https://github.com/example/tide-log/pull/21', headRefOid: HEAD }],
      tip: HEAD,
      runs: { charts: [run('en_democharts1', {})], sync: [run('en_demosync1', { isWave: true })] },
      statements: [],
    },
  ]

  const rows = () => kept.map((k) => rowOf({ project: k.project, name: k.program.name, written: k.written, body: JSON.stringify(k.program), split: false }))

  // What was said done and ruled here: `project/program/step` and `project/ruling`.
  const told = { done: new Set(), ruled: new Set() }
  const names = (set, before) => [...set].filter((s) => s.startsWith(before)).map((s) => s.slice(before.length))
  const ranIn = (step, k, program) => {
    const made = data === null || step.kind === 'you' ? known([]) : runsFor(stepFolder(step, program), { data })
    return made.known ? known([...made.value, ...(k.runs[step.id] ?? [])]) : made
  }

  // What the stand-in left word of, and who merges it here.
  const opened = (k, program) => {
    if (data === null || !fs.existsSync(path.join(data, 'pulls'))) return []
    return program.steps.flatMap((s, i) => {
      const file = path.join(data, 'pulls', `${path.basename(stepFolder(s, program))}.json`)
      if (s.kind === 'you' || !fs.existsSync(file)) return []
      const { at } = JSON.parse(fs.readFileSync(file, 'utf8'))
      const merged = at + 20_000 < Date.now()
      return [pr(k.project, 60 + i, s.branch, merged ? 'MERGED' : 'OPEN', merged ? new Date(at + 20_000).toISOString() : null)]
    })
  }

  // The one pull request here that cannot be merged, until the run that mends it is complete.
  const standingsOf = (k, program) => {
    if (k.program !== TIDE) return {}
    const newest = ranIn(program.steps[0], k, program).value?.[0]
    const mended = newest?.runId !== 'en_democharts1' && newest?.what.value === 'complete'
    return { standings: new Map([[21, { head: HEAD, conflicts: 'no', checks: mended ? { is: 'passed' } : { is: 'failed', running: false, failed: FAILED } }]]) }
  }

  // `conduct fix --json` of it: the conductor's own brief and command, from one log that is made up.
  const fixOf = (k, program, id, on) => {
    const step = program.steps.find((s) => s.id === id)
    const standing = standingsOf(k, program).standings.get(21)
    const brief = fixBrief({ step, program, pr: k.prs[0], standing, logs: [{ job: '1', text: LOG, cut: 0 }, { job: '2', text: null, why: 'the log is gone' }] })
    const file = path.join(briefs, `${program.name}-${id}-fix.md`).replaceAll('\\', '/')
    fs.writeFileSync(file, brief)
    const args = engineArgs({ id, kind: 'session', needs: [], branch: step.branch, brief: file, on, cap: 1, then: 'push' }, program).args
    return { ok: true, project: k.project, program: program.name, step: id, record: `${program.name}/${id}/fix`, version: 1, split: null, file, digest: createHash('sha256').update(brief).digest('hex'), brief, args, logs: [{ job: '1', cut: 0, why: null }, { job: '2', cut: 0, why: 'the log is gone' }], noLog: [], pull: 21, standing, against: [] }
  }

  function view(k, program) {
    const at = Date.now()
    const byBranch = new Map()
    for (const p of [...k.prs, ...opened(k, program)]) byBranch.set(p.headRefName, [...(byBranch.get(p.headRefName) ?? []), p])
    return viewOf({
      project: k.project,
      program,
      version: k.written,
      problem: null,
      facts: {
        prs: away ? notKnownFact('gh did not answer: could not connect to github.com') : known({ byBranch, truncated: false, complete: new Set() }),
        rulings: known(names(told.ruled, `${k.project}/`)),
        done: known(names(told.done, `${k.project}/${program.name}/`)),
        runs: new Map(program.steps.map((s) => [s.id, ranIn(s, k, program)])),
        ...standingsOf(k, program),
      },
      statements: known(k.statements),
      read: { records: at, runs: at, pulls: at },
      at,
      runsIn: () => known([]),
      sameFolder: (folder) => folder.replaceAll('\\', '/').toLowerCase(),
      coverOf: () => known('whole'),
      into: known('main'),
      tipOf: () => (k.tip ? known(k.tip) : notKnownFact('there is no repository in the demo')),
    })
  }

  const notKnown = (reason) => ({ known: false, at: Date.now(), reason })

  const work = {
    programs: async () => ({ known: true, at: Date.now(), programs: rows(), failed: null }),
    async program(project, name) {
      const k = kept.find((x) => x.project === project && x.program.name === name)
      if (!k) return notKnown(`no program ${name} in ${project}. Write one with: conduct put <file>`)
      const parsed = parseProgram(JSON.stringify(k.program))
      if (!parsed.ok) return notKnown(`program ${name} in ${project} does not pass its check: ${parsed.problems.map((p) => `${p.where}: ${p.message}`).join(' ')}`)
      const made = view(k, parsed.program)
      return { known: true, at: made.at, view: made, failed: null }
    },
    // Every reading is a new one here, so there is nothing to forget.
    anew: (project, name) => work.program(project, name),
    forget() {},
    /** The conductor's `done`, `rule` and `fix`, as go.ts calls them. */
    async conduct([act, program, name, ...rest]) {
      const project = rest[rest.indexOf('--project') + 1]
      if (act === 'fix') {
        const k = kept.find((x) => x.project === project)
        const made = fixOf(k, parseProgram(JSON.stringify(k.program)).program, name, rest.find((a) => a.startsWith('--on=')).slice(5))
        return { started: true, code: 0, stdout: JSON.stringify(made), stderr: '', timedOut: false }
      }
      if (act === 'done') told.done.add(`${project}/${program}/${name}`)
      else told.ruled.add(`${project}/${name}`)
      return { started: true, code: 0, stdout: act === 'done' ? `${name} is said done` : `ruled ${name}`, stderr: '', timedOut: false }
    },
  }
  return work
}
