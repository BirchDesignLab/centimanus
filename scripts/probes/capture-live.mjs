#!/usr/bin/env node
// One workflow run, captured while it runs: how much each of its files held at each moment, and
// which hook events had arrived. The only true record of "the inputs as they stood at t", for the
// test that cutRun shows nothing early (docs/plans/2026-11-22-run-picture.md, task 1).
//
// Start it BEFORE launching the workflow, and leave it until the run has ended:
//
//   node --disable-warning=ExperimentalWarning scripts/probes/capture-live.mjs
//       --project C--git-onetool   the transcripts folder to watch (default)
//       --run wf_...               a run to follow by name; without it, the first new run
//       --out server/test/fixtures/run-live
//       --max 240                  minutes before it gives up
//       --root, --db               for a rehearsal: another projects folder, another journal
//
// The inbox must be up (npm start), or no hook event is journaled and the capture has no hook times.
//
// Reads, and only reads, that run's folder under ~/.claude/projects and the inbox's journal.
// The run's files only ever grow, so it keeps no copies: it notes how many whole lines each file
// had at each moment, and at the end scrubs the finished files once, by the same allowlist as
// scrub-run.mjs, one line out for each line in. A file's first n lines are then what it held when
// it had n lines. A file seen to change other than by growing is reported, since that would break
// this.
//
// Writes the fixture: the scrubbed run, hooks.json, and ticks.json:
//   ticks        each moment something changed: { at, files: { name: [whole lines, 1 if a
//                half-written line trailed them] }, hooks: how many of hooks.json's events had
//                arrived }. Only what changed since the tick before is listed.
//   journalSeen  for each line of journal.jsonl, when it was first seen, within the journal poll.
// While it runs it keeps sandbox/run-live/ticks-raw.json up to date, in case it is cut short.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { checkNothingReal, hookRows, scrubRun, writeFixture } from './scrub-run.mjs'

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const project = arg('project', 'C--git-onetool')
const root = arg('root', path.join(os.homedir(), '.claude', 'projects'))
const dbFile = arg('db', path.join('data', 'journal.db'))
const outDir = arg('out', path.join('server', 'test', 'fixtures', 'run-live'))
const maxMs = Number(arg('max', '240')) * 60_000
const JOURNAL_MS = 200
const FILES_EVERY = 5 // file sweeps are every fifth journal poll: one second
const AFTER_WAKE_MS = 3000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sha = (buf) => crypto.createHash('sha1').update(buf).digest('hex')

function runFolders() {
  const out = new Map()
  let sessions = []
  try {
    sessions = fs.readdirSync(path.join(root, project))
  } catch {
    return out
  }
  for (const session of sessions) {
    const wf = path.join(root, project, session, 'subagents', 'workflows')
    let names = []
    try {
      names = fs.readdirSync(wf)
    } catch {
      continue
    }
    for (const name of names) out.set(name, { dir: path.join(wf, name), session })
  }
  return out
}

const began = Date.now()
let run = arg('run', null)
const already = new Set(runFolders().keys())
console.log(run ? `Waiting for ${run} under ${project}.` : `Waiting for a new run under ${project} (${already.size} there already). Launch the workflow now.`)
let found = null
while (!found) {
  for (const [name, f] of runFolders()) if (run ? name === run : !already.has(name)) [found, run] = [f, name]
  if (found) break
  if (Date.now() - began > maxMs) {
    console.error('No run appeared. Nothing written.')
    process.exit(1)
  }
  await sleep(500)
}
console.log(`Following ${run}.`)

const db = new DatabaseSync(dbFile, { readOnly: true })
const maxRow = db.prepare('SELECT max(id) AS m FROM events WHERE session_id = ?')
const prompts = db.prepare("SELECT id, payload FROM events WHERE session_id = ? AND event = 'UserPromptSubmit' AND id > ? ORDER BY id")

const state = new Map() // file name -> { size, hash, lines, partial }
const ticks = []
const journalSeen = []
const rewritten = []
let lastRow = null
let lastPrompt = 0
let wakeSeenAt = null
let stopping = false
process.on('SIGINT', () => {
  stopping = true
})

// Looks at one file. Returns [whole lines, partial] when that changed, else null. What needs the
// moment's time is left in `notes`, because the time is taken after every read of the moment.
function look(name, notes) {
  const file = path.join(found.dir, name)
  let size
  try {
    size = fs.statSync(file).size
  } catch {
    return null
  }
  const prev = state.get(name)
  if (prev && prev.size === size) return null
  let buf
  try {
    buf = fs.readFileSync(file)
  } catch {
    return null
  }
  if (prev && (buf.length < prev.size || sha(buf.subarray(0, prev.size)) !== prev.hash)) notes.rewritten.push(name)
  let lines = 0
  for (const b of buf) if (b === 10) lines += 1
  const partial = buf.length > 0 && buf[buf.length - 1] !== 10 ? 1 : 0
  state.set(name, { size: buf.length, hash: sha(buf), lines, partial })
  if (name === 'journal.jsonl' && lines > (prev ? prev.lines : 0)) notes.journal = [prev ? prev.lines : 0, lines]
  return prev && prev.lines === lines && prev.partial === partial ? null : [lines, partial]
}

function saveRaw() {
  fs.mkdirSync(path.join('sandbox', 'run-live'), { recursive: true })
  fs.writeFileSync(path.join('sandbox', 'run-live', 'ticks-raw.json'), JSON.stringify({ run, began, ticks, journalSeen, rewritten, wakeSeenAt }))
}

let polls = 0
let lastSave = Date.now()
while (!stopping) {
  const notes = { rewritten: [], journal: null }
  const changed = {}
  const sweep = polls % FILES_EVERY === 0
  let row = lastRow
  let woke = false
  const j = look('journal.jsonl', notes)
  if (j) changed['journal.jsonl'] = j
  if (sweep) {
    let names = []
    try {
      names = fs.readdirSync(found.dir)
    } catch {
      // the folder is not readable just now
    }
    for (const name of names) {
      if (!/^agent-[\w-]+\.(jsonl|meta\.json)$/.test(name)) continue
      const f = look(name, notes)
      if (f) changed[name] = f
    }
    row = maxRow.get(found.session)?.m ?? null
    // The wake: a prompt nobody typed whose diagnostics name this run. Then a few seconds more.
    for (const r of prompts.all(found.session, lastPrompt)) {
      lastPrompt = r.id
      let prompt = ''
      try {
        prompt = JSON.parse(r.payload).prompt ?? ''
      } catch {
        // not readable
      }
      if (typeof prompt === 'string' && /^\s*<task-notification>/.test(prompt) && (/<diagnostics>([\s\S]*?)<\/diagnostics>/.exec(prompt)?.[1] ?? '').includes(run)) woke = true
    }
  }
  // The moment is stamped after every read, so nothing it lists was written later than its time.
  // It can be stale by one poll. It can never be early.
  const at = Date.now()
  if (notes.journal) for (let i = notes.journal[0]; i < notes.journal[1]; i++) journalSeen[i] = at
  for (const file of notes.rewritten) rewritten.push({ at, file })
  const tick = { at }
  if (Object.keys(changed).length) tick.files = changed
  if (row !== lastRow) tick.row = lastRow = row
  if (tick.files || 'row' in tick) ticks.push(tick)
  if (woke) wakeSeenAt ??= at
  if (wakeSeenAt !== null && at - wakeSeenAt > AFTER_WAKE_MS) break
  if (at - began > maxMs) break
  if (at - lastSave > 10_000) {
    saveRaw()
    lastSave = at
  }
  polls += 1
  await sleep(JOURNAL_MS)
}
const ended = Date.now()
saveRaw()
db.close()

// The finished files, scrubbed once, and the ticks renamed to match.
const sessionName = `session-${path.basename(outDir)}`
const { files, hooks, agent, real } = scrubRun(found.dir, { run, sessionName, rows: hookRows(dbFile, found.session) })
const rename = (name) => {
  const m = /^agent-([\w-]+)\.(jsonl|meta\.json)$/.exec(name)
  if (!m) return name
  return agent.has(m[1]) ? `agent-${agent(m[1])}.${m[2]}` : null
}
let unlisted = 0
const outTicks = []
for (const t of ticks) {
  const o = { at: t.at }
  for (const [name, v] of Object.entries(t.files ?? {})) {
    const to = rename(name)
    if (to === null) unlisted += 1
    else (o.files ??= {})[to] = v
  }
  if ('row' in t) o.hooks = hooks.filter((h) => t.row !== null && h.id <= t.row).length
  if (o.files || 'hooks' in o) outTicks.push(o)
}
writeFixture(outDir, files, hooks, { run, session: sessionName })
fs.writeFileSync(
  path.join(outDir, 'ticks.json'),
  JSON.stringify({ run, began, ended, wakeSeenAt, pollMs: { journal: JOURNAL_MS, files: JOURNAL_MS * FILES_EVERY }, rewritten: rewritten.map((r) => ({ at: r.at, file: rename(r.file) ?? 'unlisted' })), unlisted, journalSeen, ticks: outTicks }) + '\n',
)
fs.writeFileSync(
  path.join(outDir, 'README.md'),
  `# ${path.basename(outDir)}

A real workflow run of this repo (\`${run}\`), captured while it ran by \`scripts/probes/capture-live.mjs\` and scrubbed by the same allowlist as \`run-w3\` (see that folder's README for what each file keeps). Do not edit by hand.

\`ticks.json\` is what makes it a capture: \`ticks\` lists each moment something changed, as \`{ at, files: { name: [whole lines, 1 if a half-written line trailed them] }, hooks: n }\`, only what changed since the tick before. The run's files only grow, so the inputs as they stood at a tick are each file's first \`lines\` lines and the first \`hooks\` events of \`hooks.json\`. \`journalSeen\` gives, for each line of \`journal.jsonl\`, when it was first seen, to within \`pollMs.journal\`. \`rewritten\` lists any file seen to change other than by growing; it should be empty.
`,
)
const bytes = checkNothingReal(outDir, [found.session, ...real])

// What the capture was for: how long after an agent's stop its result line is written.
const journal = files.get('journal.jsonl').map((l) => {
  try {
    return JSON.parse(l)
  } catch {
    return {}
  }
})
const stopAt = new Map(hooks.filter((h) => h.event.hook_event_name === 'SubagentStop').map((h) => [h.event.agent_id, h.at]))
const gaps = []
journal.forEach((l, i) => {
  if ((l.type === 'result' || l.type === 'failed') && stopAt.has(l.agentId) && journalSeen[i] !== undefined) gaps.push(journalSeen[i] - stopAt.get(l.agentId))
})
gaps.sort((a, b) => a - b)
console.log(`${path.basename(outDir)}: ${files.size + 3} files, ${bytes} bytes, ${outTicks.length} ticks over ${((ended - began) / 1000).toFixed(0)}s, from ${run}`)
console.log(`  wake seen: ${wakeSeenAt === null ? 'no' : 'yes'}; files rewritten: ${rewritten.length}; files of agents the journal never listed: ${unlisted}`)
console.log(gaps.length ? `  result line first seen after the hook stop: ${gaps[0]} ms to ${gaps[gaps.length - 1]} ms, median ${gaps[Math.floor(gaps.length / 2)]} ms, over ${gaps.length} agents (journal polled every ${JOURNAL_MS} ms)` : '  no agent had both a hook stop and a result line')
