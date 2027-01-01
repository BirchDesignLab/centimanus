import path from 'node:path'
import { dataDir, dataFolder, hookUrl, port, ROOT, token } from './config.ts'
import { createCodexLanes, defaultCodexDir } from './codex-lanes.ts'
import { DesktopIndex } from './desktop.ts'
import { createEngineRuns } from './engine-runs.ts'
import { createApp } from './http.ts'
import { Store } from './store.ts'
import { createAhead } from './ahead.ts'
import { conductorChild, engineChild } from './child.ts'
import { createGo, runWaits } from './go.ts'
import { leftFor } from './left.ts'
import { createPlanIn, PLAN_MS } from './plan-in.ts'
import { createTalk } from './talk.ts'
import { createWire, recordsFile } from './wire.ts'
import { createWork } from './work.ts'

const secret = token(true)
if (!secret) throw new Error('could not create the hook token')

const store = new Store(path.join(dataDir(), 'journal.db'))
const desktop = new DesktopIndex()
desktop.refresh()

// The engine's runs are read from their own folders: at start, on a post, and every 15 seconds.
const engine = createEngineRuns({ store, dir: dataDir(), onChange: () => app.notify() })
// Codex lanes and threads are read from the rollouts Codex writes: at start and every 15 seconds.
const codexDir = defaultCodexDir()
const codex = createCodexLanes({ store, dir: codexDir, onChange: () => app.notify() })
// The wire is read through its own command, only while a page is open.
const wire = createWire({ data: dataDir(), db: recordsFile(dataDir()), onChange: () => app.notify() })
// The conversations of the canvas: a process of their own, started when a page first asks and never here.
const talk = createTalk({ data: dataDir() })
// A build's state is read through the atlas's own command, only when a page asks.
const work = createWork({ data: dataDir(), db: recordsFile(dataDir()) })
// Starting, answering and stopping from a paired browser: the one thing here that can spend money.
const go = createGo({
  data: dataDir(),
  db: recordsFile(dataDir()),
  engine: engineChild(dataDir()),
  conduct: conductorChild(dataDir()),
  key: wire.key,
  work,
  runs: { waits: (what) => runWaits(store.all(), what), known: (run) => Boolean(store.get(run)?.engine), over: (run) => store.get(run)?.ended === true, left: (what) => leftFor(store.get(what.run)?.engine ?? null, engine.registration(what.run)?.runDir ?? null, what), look: (run) => void engine.look(run) },
})
// One yes to several steps: each started by `go`, when it becomes clear.
const ahead = createAhead({ data: dataDir(), port: port(), engine: engineChild(dataDir()), work, way: go.way, onChange: () => app.notify() })
// An approved plan becomes a program, from a paired browser too.
const planIn = createPlanIn({ db: recordsFile(dataDir()), conduct: conductorChild(dataDir(), PLAN_MS), key: wire.key, work })
const app = createApp({ store, desktop, token: secret, webRoot: path.join(ROOT, 'web', 'dist'), data: dataFolder(), log: (line) => console.error(line), engine, unread: () => codex.unread(), wire, key: wire.key, work, go, ahead, planIn, talk })

app.server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') console.error(`Port ${port()} is taken. The inbox may already be running.`)
  else console.error(err.message)
  process.exit(1)
})

// 127.0.0.1 only: nothing off this machine can reach it.
app.server.listen(port(), '127.0.0.1', () => {
  const { events, sessions } = store.stats()
  console.log(`inbox    http://127.0.0.1:${port()}/`)
  console.log(`journal  ${path.join(dataDir(), 'journal.db')} (${events} events, ${sessions} sessions)`)
  console.log(`desktop  ${desktop.known ? 'session records found: titles, links and "seen" are on' : 'no session records found: running on hooks alone'}`)
  console.log(`hooks    ${hookUrl(secret).replace(secret, '<token>')}   (npm run hooks -- status)`)
  // After the page can be told: a run that finished while the inbox was off is read now.
  engine.start()
  console.log(`codex    ${codexDir ? `lanes and threads read from ${codexDir}` : 'lanes and threads not read (CENTIMANUS_CODEX_DIR is empty)'}`)
  codex.start()
})

const stop = (): void => {
  void Promise.all([app.close(), talk.close()]).then(() => {
    store.close()
    process.exit(0)
  })
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
