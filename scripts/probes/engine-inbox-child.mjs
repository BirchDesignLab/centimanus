// One engine run in a process of its own, over a seat that starts nothing. Started by
// engine-inbox.mjs, which may end this process halfway to see what the inbox then says.
//
//   node engine-inbox-child.mjs <run id> <repo> <data folder> <inbox port> <never | ms per call> <labels,comma,separated>

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { lookNow } from '../../engine/src/post.ts'
import { run } from '../../engine/src/runtime.ts'
import { fakeSeat } from '../../engine/src/seats/fake.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const [runId, repo, data, port, pace, labels] = process.argv.slice(2)
const seat = fakeSeat('claude', (req) => (pace === 'never' && req.label !== 'first' ? { never: true, session: `seat-${req.label}` } : { output: `${req.label} done`, afterMs: pace === 'never' ? 300 : Number(pace) }))

const end = await run({
  runId,
  script: path.join(root, 'engine', 'test', 'fixtures', 'labels.js'),
  args: { labels: labels.split(',') },
  argsFile: null,
  seats: { claude: seat },
  seatMap: {},
  cap: 20,
  runDir: path.join(repo, 'sandbox', 'engine', runId),
  cwd: repo,
  extraDirs: [],
  timeoutMs: 600_000,
  say: () => {},
  guard: { data, cli: () => 'fake', codexLimits: () => null, post: lookNow(data, Number(port)) ?? undefined },
})
console.log(JSON.stringify(end.how === 'precondition' ? end : { how: end.how }))
