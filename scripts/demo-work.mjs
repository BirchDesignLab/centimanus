// The demo's builds: three made-up programs kept in memory, answered in the shape the server's own
// reader gives the page (server/src/types.ts, `Work`). No records file, no gh, no child process and
// nothing read from this machine. What each step's state, what waits and the command lines come to is
// worked out by the atlas and the conductor's own functions from made-up facts, so they say what the
// real ones would.
//
//   harbor-site/checkout   the demo's checkout story: a step in every state, and one held by the
//                          session that is waiting to push release/checkout-3
//   field-notes/api-docs   quiet and nearly done: its wave is the demo's engine run, up for a merge
//   atlas/search-index     a program that cannot be read, with why

import { statementOf } from '../atlas/src/work/assignments.ts'
import { rowOf } from '../atlas/src/work/programs.ts'
import { viewOf } from '../atlas/src/work/view.ts'
import { known } from '../conductor/src/known.ts'
import { parseProgram } from '../conductor/src/program.ts'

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

const sha = (n) => n.toString(16).padStart(2, '0').repeat(20)
const pr = (project, number, branch, state, mergedAt = null) => ({ number, state, headRefName: branch, baseRefName: 'main', mergedAt, url: `https://example.test/${project}/pull/${number}`, headRefOid: sha(number) })

// An engine run as the conductor reads one.
const run = (runId, over) => ({ runId, ended: known(true), how: known('returned'), what: known('complete'), asks: known([]), ownerAlive: known(false), next: known('nothing'), stopPoint: known(null), ...over })

export function createDemoWork({ start = Date.now() } = {}) {
  const merged = (days) => new Date(start - days * DAY).toISOString()
  let id = 100
  const said = (program, step, who, minutesAgo, body) => statementOf({ id: ++id, at: start - minutesAgo * MIN, project: 'harbor-site', name: `${program}/${step}`, how: 'add', body, meta: { who } })

  // In the order the records list them: by project, then name.
  const kept = [
    { project: 'atlas', written: start - 6 * DAY, program: BROKEN },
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
        tax: [run('en_demotax01', { what: known('stopped'), asks: known(['The tax table has no rate for Norway. Charge no tax there, or block the order?']), next: known('answer'), stopPoint: known('implementer') })],
      },
      statements: [
        said('checkout', 'summary', 'lead', 41, `offer summary-1; to: ${HOLDER}; branch: release/checkout-3`),
        said('checkout', 'summary', HOLDER, 38, 'accept summary-1\nThe summary step is mine. I push when it is allowed.'),
      ],
    },
  ]

  const rows = () => kept.map((k) => rowOf({ project: k.project, name: k.program.name, written: k.written, body: JSON.stringify(k.program), split: false }))

  function view(k, program) {
    const at = Date.now()
    const byBranch = new Map()
    for (const p of k.prs) byBranch.set(p.headRefName, [...(byBranch.get(p.headRefName) ?? []), p])
    return viewOf({
      project: k.project,
      program,
      problem: null,
      facts: {
        prs: known({ byBranch, truncated: false, complete: new Set() }),
        rulings: known([]),
        done: known([]),
        runs: new Map(program.steps.map((s) => [s.id, known(k.runs[s.id] ?? [])])),
      },
      statements: known(k.statements),
      read: { records: at, runs: at, pulls: at },
      at,
      runsIn: () => known([]),
      sameFolder: (folder) => folder.replaceAll('\\', '/').toLowerCase(),
    })
  }

  const notKnown = (reason) => ({ known: false, at: Date.now(), reason })

  return {
    programs: async () => ({ known: true, at: Date.now(), programs: rows(), failed: null }),
    async program(project, name) {
      const k = kept.find((x) => x.project === project && x.program.name === name)
      if (!k) return notKnown(`no program ${name} in ${project}. Write one with: conduct put <file>`)
      const parsed = parseProgram(JSON.stringify(k.program))
      if (!parsed.ok) return notKnown(`program ${name} in ${project} does not pass its check: ${parsed.problems.map((p) => `${p.where}: ${p.message}`).join(' ')}`)
      const made = view(k, parsed.program)
      return { known: true, at: made.at, view: made, failed: null }
    },
  }
}
