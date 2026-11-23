#!/usr/bin/env node
// Look at the run picture on the built page, over runs that already happened.
//
//   node --disable-warning=ExperimentalWarning scripts/probes/run-look.mjs [--port=7721] <source>...
//
// A source is one of:
//   <folder>            a captured run as the fixtures hold one (hooks.json, journal.jsonl, agent files),
//                       for example server/test/fixtures/run-w3
//   <project>:<run>     a run folder under ~/.claude/projects/<project>/<session>/subagents/workflows/
// and either may end in @<speed> to be replayed as live, cut at a moving time, that many times
// faster than it ran, starting over half a minute after it ends: server/test/fixtures/run-w3@8
//
// For stills (scripts/probes/run-shots.mjs) the built page is served from a copy with one page more:
// /set.html?key=value#/session puts each key in the page's own storage (the face, which run is
// opened) and goes on to the inbox at that hash.
//
// Read only. A folder source is copied under sandbox/run-look/ and read there. A project source is
// read where it is, with its session's hook events read from the live journal: it reads under
// ~/.claude/projects, so each use is asked for. Nothing is written outside sandbox/, and no hook
// points at this port.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { dataDir, ROOT } from '../../server/src/config.ts'
import { DesktopIndex } from '../../server/src/desktop.ts'
import { createApp } from '../../server/src/http.ts'
import { createReads } from '../../server/src/reads.ts'
import { cutRun } from '../../server/src/run.ts'
import { createRuns, RUN_ID, summary } from '../../server/src/runs.ts'
import { Store } from '../../server/src/store.ts'

const args = process.argv.slice(2)
const port = Number(args.find((a) => a.startsWith('--port='))?.slice(7) ?? 7721)
const sources = args.filter((a) => !a.startsWith('--'))
if (!sources.length) {
  console.error('usage: run-look.mjs [--port=7721] <folder | project:run>[@speed] ...')
  process.exit(1)
}

const scratch = path.join(ROOT, 'sandbox', 'run-look')
fs.rmSync(scratch, { recursive: true, force: true })
fs.mkdirSync(scratch, { recursive: true })

const store = new Store(':memory:')
const reads = createReads()
// Far enough ahead that every run is read whole; a replay cuts it afterwards.
const whole = createRuns({ store, reads, now: () => Date.now() })
const bySession = new Map()

function folderSource(dir, session) {
  const from = path.resolve(ROOT, dir)
  const hooks = JSON.parse(fs.readFileSync(path.join(from, 'hooks.json'), 'utf8'))
  if (!RUN_ID.test(hooks.run)) throw new Error(`${dir}: hooks.json names no run`)
  const transcript = path.join(scratch, `${session}.jsonl`)
  fs.writeFileSync(transcript, '')
  const runDir = path.join(scratch, session, 'subagents', 'workflows', hooks.run)
  fs.mkdirSync(runDir, { recursive: true })
  for (const name of fs.readdirSync(from)) {
    if (name === 'journal.jsonl' || /^agent-.*\.jsonl$/.test(name)) fs.copyFileSync(path.join(from, name), path.join(runDir, name))
    // As the vendor writes it: one object, no newline after it.
    else if (/^agent-.*\.meta\.json$/.test(name)) fs.writeFileSync(path.join(runDir, name), fs.readFileSync(path.join(from, name), 'utf8').trim())
  }
  const base = transcript.replace(/\.jsonl$/, '')
  const placed = (v) => (typeof v === 'string' ? v.replaceAll('{session}', base) : Array.isArray(v) ? v.map(placed) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, placed(x)])) : v)
  const first = hooks.events[0]?.at ?? Date.now()
  store.ingest({ hook_event_name: 'SessionStart', session_id: session, transcript_path: transcript, cwd: from, session_title: `${path.basename(from)}, ${hooks.events.length} events` }, 'claude-code', first - 1000)
  for (const r of hooks.events) store.ingest({ ...placed(r.event), session_id: session }, r.source ?? 'claude-code', r.at)
  return hooks.run
}

function projectSource(project, run, session) {
  if (!RUN_ID.test(run)) throw new Error(`${run}: not a run folder's name`)
  const root = path.join(os.homedir(), '.claude', 'projects', project)
  const real = fs.readdirSync(root).find((name) => fs.existsSync(path.join(root, name, 'subagents', 'workflows', run, 'journal.jsonl')))
  if (!real) throw new Error(`${project}: no session holds ${run}`)
  const journal = new DatabaseSync(path.join(dataDir(), 'journal.db'), { readOnly: true })
  const rows = journal.prepare('SELECT ts, source, payload FROM events WHERE session_id = ? ORDER BY id').all(real)
  journal.close()
  store.ingest({ hook_event_name: 'SessionStart', session_id: session, transcript_path: path.join(root, `${real}.jsonl`), cwd: root, session_title: `${project}: ${run}` }, 'claude-code', (rows[0]?.ts ?? Date.now()) - 1000)
  for (const r of rows) {
    try {
      store.ingest({ ...JSON.parse(r.payload), session_id: session, transcript_path: path.join(root, `${real}.jsonl`) }, r.source, r.ts)
    } catch {
      // A line that does not parse is left out.
    }
  }
  return run
}

sources.forEach((source, i) => {
  const cut = /^(.*)@(\d+(?:\.\d+)?)$/.exec(source)
  const name = cut ? cut[1] : source
  const speed = cut ? Number(cut[2]) : null
  const session = `look-${i + 1}`
  const colon = name.indexOf(':')
  // A drive letter's colon is not a project's.
  // A folder that is not there is left out and said so: a capture kept only in sandbox/ may be gone.
  if (colon <= 1 && !fs.existsSync(path.join(path.resolve(ROOT, name), 'hooks.json'))) return console.log(`  ${session}  ${name}  not there, left out`)
  const run = colon > 1 ? projectSource(name.slice(0, colon), name.slice(colon + 1), session) : folderSource(name, session)
  bySession.set(session, { run, speed, began: Date.now() })
  console.log(`  ${session}  ${name}  ${run}${speed ? `  replayed at ${speed}x` : ''}`)
})

// The moment a replayed run is cut at: from five seconds before its start, at its speed, to half a
// minute of looking after its end, and then again.
function momentOf(look, run) {
  if (run.startedAt === null) return Date.now()
  const end = run.endedAt ?? run.lastWordAt ?? run.startedAt
  const span = end - run.startedAt + 5000 + 30_000 * look.speed
  return run.startedAt - 5000 + (((Date.now() - look.began) * look.speed) % span)
}

const runs = {
  list(sessionId) {
    const look = bySession.get(sessionId)
    if (!look?.speed) return whole.list(sessionId)
    return whole.list(sessionId).flatMap((s) => {
      const run = whole.get(sessionId, s.id)
      return run ? [summary(cutRun(run, momentOf(look, run)))] : []
    })
  },
  get(sessionId, runId) {
    const look = bySession.get(sessionId)
    const run = whole.get(sessionId, runId)
    if (!run || !look?.speed) return run
    return { ...cutRun(run, momentOf(look, run)), reading: run.reading }
  },
}

// The desktop app's records are not read: titles come from the sources.
const desktop = new DesktopIndex(null)
const webRoot = path.join(scratch, 'web')
fs.cpSync(path.join(ROOT, 'web', 'dist'), webRoot, { recursive: true })
fs.writeFileSync(path.join(webRoot, 'set.html'), '<!doctype html><meta charset="utf-8"><script src="/set.js"></script>')
fs.writeFileSync(path.join(webRoot, 'set.js'), "for (const [k, v] of new URLSearchParams(location.search)) localStorage.setItem(k, v); location.replace('/' + location.hash)")
const app = createApp({ store, desktop, token: 'run-look-run-look-run-look-run-look', webRoot, reads, runs })
// A replayed run moves by the clock alone, so the page is told once a second.
if ([...bySession.values()].some((l) => l.speed)) setInterval(() => app.notify(), 1000).unref()
app.server.listen(port, '127.0.0.1', () => console.log(`run-look  http://127.0.0.1:${port}/`))
