// A reading as text. Outcomes are in GitHub's own words, each beside the one thing it is of, and what is
// not known and what was not read are lines of their own.

import type { Known } from '../../../conductor/src/known.ts'
import type { Evidence, JobFacts, Outcome, PullFacts, RunFacts } from './shape.ts'

const when = (at: number): string => new Date(at).toISOString().replace(/\.\d+Z$/, 'Z')

// Names, branches and gh's own words come from others: one stays on its line, and says nothing to a terminal.
const plain = (line: string): string => line.replace(/[\t\r\n\u2028\u2029]+/g, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '')

const outcome = (o: Outcome): string => `${o.status}, ${o.conclusion ?? 'no conclusion'}`

function newest(r: RunFacts): string {
  if (!r.newestAttempt.known) return `whether it is the newest is not known: ${r.newestAttempt.why}`
  const n = r.newestAttempt.value
  return n > r.attempt ? `NOT the newest: attempt ${n} is there` : 'the newest'
}

const RAN: Record<JobFacts['ran'], string> = {
  'in this attempt': 'ran in this attempt',
  'in an earlier attempt': 'not run again: this is what an earlier attempt came to',
  'not started': 'not started: nothing ran',
  'not known': 'whether it ran in this attempt is not known',
}

const jobLine = (j: JobFacts): string => `    ${j.job}  "${j.name}"  ${outcome(j)}  (${RAN[j.ran]})`

function jobsText(r: RunFacts): string[] {
  if (!r.jobs.known) return [`  jobs      not known: ${r.jobs.why}`]
  const { complete, why, total, jobs } = r.jobs.value
  const all = complete ? `all ${jobs.length}` : `${jobs.length} read${total === null ? '' : ` of the ${total} GitHub counts`}, not all: ${why ?? ''}`
  return [`  jobs      ${all}`, ...jobs.map(jobLine)]
}

function runText(r: RunFacts): string[] {
  return [
    '',
    `run ${r.run} attempt ${r.attempt} (${newest(r)})  "${r.workflow.name}"  ${outcome(r)}`,
    `  ${r.url}`,
    `  workflow  ${r.workflow.id}  ${r.workflow.path}`,
    `  event     ${r.event}${r.branch === null ? '' : `, branch ${r.branch}`}, attempt began ${r.startedAt ?? 'at a time not known'}`,
    `  filed     under ${r.filedUnder}`,
    `  checkout  ${r.checkedOut.known ? r.checkedOut.value : `not known: ${r.checkedOut.why}`}`,
    ...jobsText(r),
  ]
}

function runsText(e: Evidence): string[] {
  if (!e.runs.known) return [`runs: not known: ${e.runs.why}`]
  const { complete, why, runs } = e.runs.value
  return [`runs filed under this commit: ${complete ? `${runs.length}, all GitHub lists` : `${runs.length} read, not all: ${why ?? ''}`}`, ...runs.flatMap(runText)]
}

function pullText(p: PullFacts, revision: string): string {
  const head = p.head === revision ? 'its head now is this commit' : `its head now is ${p.head}`
  const merged = p.mergedAs === null ? 'not merged' : !p.mergedAs.known ? `merged, as a commit not known: ${p.mergedAs.why}` : `merged as ${p.mergedAs.value}${p.mergedAs.value === revision ? ', this commit' : ''}`
  return `  #${p.number} ${p.state}; ${head}; ${merged}; ${p.url}`
}

function pullsText(pulls: Known<PullFacts[]>, revision: string): string[] {
  if (!pulls.known) return [`pull requests: not known: ${pulls.why}`]
  return pulls.value.length === 0 ? ['pull requests: GitHub names none with this commit'] : ['pull requests GitHub names with this commit:', ...pulls.value.map((p) => pullText(p, revision))]
}

export function evidenceText(e: Evidence): string {
  const { repo, project, change, revision } = e.asked
  const lines = [
    `${repo} at ${revision}`,
    e.recorded ? `NOT LIVE: read from a recording begun ${when(e.at)}. What came after is not in it` : `GitHub Actions, read ${when(e.at)}`,
    `for change ${change} of project ${project}, by the caller's word: GitHub does not say which change a run is of`,
    '',
    ...runsText(e),
    ...e.elsewhere.flatMap((r) => ['', `run ${r.run} attempt ${r.attempt} is filed under another commit, ${r.filedUnder}: it is no evidence about this one`, `  ${r.url}`]),
    '',
    ...pullsText(e.pulls, revision),
    '',
    'not covered: logs, artifacts, attempts not named here, and checks that are not GitHub Actions. A job\'s',
    'outcome is that job\'s only, a run\'s is that run\'s, and none of it is an approval.',
  ]
  return `${lines.map(plain).join('\n')}\n`
}
