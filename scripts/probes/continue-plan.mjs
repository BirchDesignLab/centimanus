// What `engine continue` would do for each run registered under the data folder, and why not
// where it would refuse. Reads only: it starts nothing and pays for nothing.
//
//   node --disable-warning=ExperimentalWarning scripts/probes/continue-plan.mjs [run id]...
//   CENTIMANUS_DATA names another data folder.
import fs from 'node:fs'
import path from 'node:path'
import { planOf, readPrior } from '../../engine/src/continue.ts'
import { kitName } from '../../engine/src/kit.ts'
import { dataDir, git, runsDir } from '../../engine/src/paths.ts'

const data = dataDir()
const ids = process.argv.slice(2).length ? process.argv.slice(2) : fs.readdirSync(runsDir(data)).map((f) => f.replace(/\.json$/, '')).sort()
for (const id of ids) {
  const p = readPrior(data, id)
  if ('refused' in p) {
    console.log(`${id}: not gone on from: ${p.refused}`)
    continue
  }
  const head = git(p.cwd, ['rev-parse', 'HEAD'])
  const plan = planOf(kitName(path.resolve(p.script)), p, { answers: [], head: head.ok ? head.out : null })
  const was = `${path.basename(p.cwd)}: ${p.how}${p.outcome ? ` ${p.outcome.what}${p.outcome.stopPoint ? ` at ${p.outcome.stopPoint}` : ''}` : ''}, next ${p.next ?? 'not known'}, ${p.paid} of ${p.cap} paid`
  if ('refused' in plan) console.log(`${id} (${was}): ${plan.refused}`)
  else console.log(`${id} (${was}): ${plan.says.join('; ')}${plan.replay ? `; ${p.results.size} call(s) answered from it` : ''}; cap left ${p.cap - p.paid}`)
}
