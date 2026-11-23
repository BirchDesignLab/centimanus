#!/usr/bin/env node
// A workflow run's records, scrubbed to an allowlist, as a test fixture.
//
//   node --disable-warning=ExperimentalWarning scripts/probes/scrub-run.mjs [project:run] [out dir]
//       default: C--git-onetool:wf_5a9bbcc2-452 into server/test/fixtures/run-w3
//
// Reads, and only reads, one run folder under ~/.claude/projects and the inbox's journal
// (data/journal.db) for that session's hook events. Writes the fixture folder and nothing else.
//
// What is kept, and nothing else:
//   journal.jsonl        each line's type. On started lines the agent id (renumbered a1, a2, ...),
//                        the label and the phase, each cut at its first colon and to 32 characters.
//                        On result lines only what a picture of a run reads: status, verdict and ok
//                        when they are a boolean or a short enum word; the one enum of each item of
//                        cases, checks, verdicts, results, declined and rulings; and how long each
//                        list of questions is.
//   agent-<n>.jsonl      each line's type and timestamp. On assistant lines the message id
//                        (renumbered), its model and the four token counts.
//   agent-<n>.meta.json  the model.
//   hooks.json           the session's hook events about this run, with the time each arrived: its
//                        agents' starts, stops and tool batches, the turn ends that listed a
//                        workflow, and the wake that ended it. Ids renumbered, every path replaced,
//                        no prompt text and no reply text.
//
// One line out for each line in, so a file's first n lines are what it held when it had n lines.
// capture-live.mjs leans on that.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'

export const ENUM = /^[A-Za-z][A-Za-z_ -]{0,23}$/
const word = (v) => (typeof v === 'string' && ENUM.test(v) ? v : undefined)
const cut = (s) => String(s).split(':')[0].slice(0, 32)
const MODEL = /^[\w.:[\]-]{1,64}$/

// Renumbers ids in the order they are first met, so the same id always gets the same name.
export function namer(prefix) {
  const seen = new Map()
  const name = (id) => {
    if (!seen.has(id)) seen.set(id, `${prefix}${seen.size + 1}`)
    return seen.get(id)
  }
  name.has = (id) => seen.has(id)
  name.ids = () => [...seen.keys()]
  return name
}

const ITEM_ENUM = { cases: 'result', checks: 'verdict', verdicts: 'verdict', results: 'result', declined: 'kind', rulings: 'decision' }
const LENGTH_ONLY = ['mustFix', 'regressions', 'questions', 'founder_questions', 'open_for_founder', 'openQuestions']

// What one agent returned, cut down to enums, booleans and list lengths.
export function scrubResult(v) {
  if (v === null || typeof v === 'boolean') return v
  if (typeof v === 'number') return 0
  if (typeof v === 'string') return ''
  if (Array.isArray(v)) return []
  if (typeof v !== 'object') return null
  const out = {}
  for (const k of ['status', 'verdict']) if (word(v[k]) !== undefined) out[k] = v[k]
  if (typeof v.ok === 'boolean') out.ok = v.ok
  for (const [list, key] of Object.entries(ITEM_ENUM)) {
    if (!Array.isArray(v[list])) continue
    out[list] = v[list].map((item) => {
      const e = item && typeof item === 'object' ? word(item[key]) : undefined
      return e === undefined ? {} : { [key]: e }
    })
  }
  for (const k of LENGTH_ONLY) if (Array.isArray(v[k])) out[k] = v[k].map(() => null)
  return out
}

// A line that is not JSON stays a line that is not JSON.
const NOT_JSON = '?'

export function scrubJournalLine(line, agent) {
  let j
  try {
    j = JSON.parse(line)
  } catch {
    return NOT_JSON
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return NOT_JSON
  const out = { type: word(j.type) ?? '?' }
  if (typeof j.agentId === 'string') out.agentId = agent(j.agentId)
  if (out.type === 'started') {
    if (typeof j.label === 'string') out.label = cut(j.label)
    if (typeof j.phase === 'string') out.phase = cut(j.phase)
  }
  if (out.type === 'result') out.result = scrubResult(j.result)
  return JSON.stringify(out)
}

export function scrubTranscriptLine(line, message) {
  let j
  try {
    j = JSON.parse(line)
  } catch {
    return NOT_JSON
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return NOT_JSON
  const out = { type: word(j.type) ?? '?' }
  if (typeof j.timestamp === 'string' && Number.isFinite(Date.parse(j.timestamp))) out.timestamp = j.timestamp
  const m = j.message
  if (out.type === 'assistant' && m && typeof m === 'object') {
    out.message = {}
    if (typeof m.id === 'string') out.message.id = message(m.id)
    if (typeof m.model === 'string') out.message.model = MODEL.test(m.model) ? m.model : 'unknown'
    if (m.usage && typeof m.usage === 'object') {
      out.message.usage = {}
      for (const k of ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']) if (typeof m.usage[k] === 'number') out.message.usage[k] = m.usage[k]
    }
  }
  return JSON.stringify(out)
}

export function scrubMeta(text) {
  try {
    const m = JSON.parse(text)
    return JSON.stringify(typeof m?.model === 'string' && MODEL.test(m.model) ? { model: m.model } : {})
  } catch {
    return '{}'
  }
}

// The lines of a file that are whole, and whether a half-written one trails them.
export function wholeLines(text) {
  const parts = text.split('\n')
  const tail = parts.pop()
  return { lines: parts, partial: tail.length > 0 }
}

// Where a run's folder is, and the session it belongs to.
export function findRun(project, run, root = path.join(os.homedir(), '.claude', 'projects')) {
  let sessions = []
  try {
    sessions = fs.readdirSync(path.join(root, project))
  } catch {
    return null
  }
  for (const session of sessions) {
    const dir = path.join(root, project, session, 'subagents', 'workflows', run)
    if (fs.existsSync(path.join(dir, 'journal.jsonl'))) return { dir, session }
  }
  return null
}

const tag = (text, name) => (new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text) ?? [])[1] ?? null

// The session's hook events about this run. `agent` must already know the run's agent ids.
// Returns each kept event with the journal's row id, so a capture can say how many had arrived.
export function scrubHooks(rows, { run, agent, sessionName }) {
  const task = namer('task-')
  const out = []
  let first = Infinity
  for (const r of rows) if (typeof r.agent_id === 'string' && agent.has(r.agent_id)) first = Math.min(first, r.ts)
  for (const r of rows) {
    let p
    try {
      p = JSON.parse(r.payload)
    } catch {
      continue
    }
    if (!p || typeof p !== 'object') continue
    const e = { hook_event_name: word(r.event) ?? '?', session_id: sessionName }
    if (typeof p.agent_id === 'string') {
      // One of the run's own agents: when it started, stopped and worked, and any need it raised.
      if (!agent.has(p.agent_id)) continue
      e.agent_id = agent(p.agent_id)
      for (const k of ['agent_type', 'tool_name', 'notification_type']) if (word(p[k]) !== undefined) e[k] = p[k]
      if (typeof p.agent_transcript_path === 'string') {
        // The path as the vendor wrote it from "subagents" on, separators and all, under a stand-in.
        const at = p.agent_transcript_path.search(/[\\/]subagents[\\/]/)
        if (at >= 0) e.agent_transcript_path = `{session}${p.agent_transcript_path.slice(at).split(p.agent_id).join(e.agent_id)}`
      }
    } else if (r.event === 'Stop') {
      // A turn end that listed a workflow still running.
      if (r.ts < first - 60_000) continue
      const list = Array.isArray(p.background_tasks) ? p.background_tasks.filter((t) => t && t.type === 'workflow' && typeof t.id === 'string') : []
      if (!list.length) continue
      e.background_tasks = list.map((t) => ({ id: task(t.id), type: 'workflow', ...(word(t.status) !== undefined ? { status: t.status } : {}), ...(word(t.name) !== undefined ? { name: t.name } : {}) }))
    } else if (r.event === 'UserPromptSubmit' && typeof p.prompt === 'string' && /^\s*<task-notification>/.test(p.prompt)) {
      // The wake. Kept when it is for a workflow task seen above or its diagnostics name this run.
      const id = (tag(p.prompt, 'task-id') ?? '').trim()
      const diagnostics = tag(p.prompt, 'diagnostics') ?? ''
      if (!task.has(id) && !diagnostics.includes(run)) continue
      // Every run folder the diagnostics name, each as it was written from "subagents" on.
      const folders = [...diagnostics.matchAll(/[\\/]subagents[\\/]workflows[\\/][\w-]+(?:[\\/][\w.-]+)?/g)].map((m) => `{session}${m[0]}`)
      const resume = [...diagnostics.matchAll(/resumeFromRunId: '([\w-]+)'/g)].map((m) => `resumeFromRunId: '${m[1]}'`)
      const inner = {
        'task-id': task(id),
        status: word((tag(p.prompt, 'status') ?? '').trim()) ?? '?',
        diagnostics: [...folders.map((f) => `Per-agent results: ${f}`), ...resume].join('\n'),
      }
      const names = [...p.prompt.matchAll(/<([a-z-]+)>/g)].map((m) => m[1]).filter((n) => n !== 'task-notification')
      e.prompt = `<task-notification>\n${names.map((n) => `<${n}>${inner[n] ?? 'left out'}</${n}>`).join('\n')}\n</task-notification>`
    } else continue
    out.push({ id: r.id, at: r.ts, source: typeof r.source === 'string' ? r.source : 'claude-code', event: e })
  }
  return out
}

export function hookRows(dbFile, session) {
  const db = new DatabaseSync(dbFile, { readOnly: true })
  try {
    return db.prepare('SELECT id, ts, source, event, agent_id, payload FROM events WHERE session_id = ? ORDER BY id').all(session)
  } finally {
    db.close()
  }
}

// Scrubs a run folder as it stands. Returns what a caller needs to check or go on from.
export function scrubRun(dir, { run, sessionName, rows }) {
  const agent = namer('a')
  const files = new Map()
  const journal = wholeLines(fs.readFileSync(path.join(dir, 'journal.jsonl'), 'utf8'))
  files.set('journal.jsonl', journal.lines.map((l) => scrubJournalLine(l, agent)))
  const real = agent.ids()
  for (const id of real) {
    const message = namer(`${agent(id)}-m`)
    try {
      files.set(`agent-${agent(id)}.jsonl`, wholeLines(fs.readFileSync(path.join(dir, `agent-${id}.jsonl`), 'utf8')).lines.map((l) => scrubTranscriptLine(l, message)))
    } catch {
      // no transcript: the agent has none in the fixture either
    }
    try {
      files.set(`agent-${agent(id)}.meta.json`, [scrubMeta(fs.readFileSync(path.join(dir, `agent-${id}.meta.json`), 'utf8'))])
    } catch {
      // no meta file
    }
  }
  const hooks = scrubHooks(rows, { run, agent, sessionName })
  return { files, hooks, agent, real }
}

// Empties the fixture folder of what an earlier write left, then writes the run's files and hooks.json.
export function writeFixture(outDir, files, hooks, head) {
  fs.mkdirSync(outDir, { recursive: true })
  for (const old of fs.readdirSync(outDir)) if (/^(journal\.jsonl|agent-[\w-]+\.(jsonl|meta\.json)|hooks\.json|ticks\.json|README\.md)$/.test(old)) fs.rmSync(path.join(outDir, old))
  for (const [file, lines] of files) fs.writeFileSync(path.join(outDir, file), lines.join('\n') + '\n')
  fs.writeFileSync(path.join(outDir, 'hooks.json'), JSON.stringify({ ...head, events: hooks.map(({ at, source, event }) => ({ at, source, event })) }, null, 1) + '\n')
}

// Nothing real may be left: exits loudly if a path, the user's name, or a real id is in the output.
// Returns the fixture's size in bytes.
export function checkNothingReal(outDir, realIds) {
  const banned = [os.homedir(), os.homedir().split('\\').join('/'), os.homedir().split('\\').join('\\\\'), os.userInfo().username, ...realIds].filter(Boolean)
  let bytes = 0
  for (const file of fs.readdirSync(outDir)) {
    const text = fs.readFileSync(path.join(outDir, file), 'utf8')
    bytes += text.length
    for (const b of banned) {
      if (text.includes(b)) {
        console.error(`LEAK: ${file} holds something real. The fixture is not safe to commit.`)
        process.exit(2)
      }
    }
  }
  return bytes
}

const README = (run, name) => `# ${name}

A real workflow run of this repo (\`${run}\`), scrubbed to an allowlist by \`scripts/probes/scrub-run.mjs\`. Do not edit by hand: run the script again.

- \`journal.jsonl\`: the run's own journal. Line types, agent ids renumbered (\`a1\`, \`a2\`, ...), labels and phases cut at the first colon and to 32 characters. A result keeps only \`status\`, \`verdict\`, \`ok\`, the one enum of each item of \`cases\`, \`checks\`, \`verdicts\`, \`results\`, \`declined\` and \`rulings\`, and the length of each question list (as that many nulls).
- \`agent-<n>.jsonl\`: one agent's transcript. Each line's \`type\` and \`timestamp\`; on assistant lines \`message.id\` (renumbered), \`message.model\` and the four counts of \`message.usage\`.
- \`agent-<n>.meta.json\`: \`model\`.
- \`hooks.json\`: the session's hook events about this run, each as \`{ at, source, event }\`, ready for \`Store.ingest(event, source, at)\`. The run's agents' starts, stops and tool batches; the turn ends that listed a workflow (only the workflow's entry of \`background_tasks\`); the wake that ended it. The session's other events are left out.

Stand-ins: \`{session}\` is the session's transcript path without \`.jsonl\`. Paths after it are as the vendor wrote them, separators included: the wake's \`<diagnostics>\` names the run's folder with backslashes and then a forward slash. Tags of the wake other than \`task-id\`, \`status\` and \`diagnostics\` read "left out".

No prompt text, no reply text, no real path, no real id.
`

function main() {
  const [pick = 'C--git-onetool:wf_5a9bbcc2-452', outDir = path.join('server', 'test', 'fixtures', 'run-w3')] = process.argv.slice(2)
  const [project, run] = pick.split(':')
  const found = findRun(project, run)
  if (!found) {
    console.error(`No run ${run} under ${project}.`)
    process.exit(1)
  }
  const name = path.basename(outDir)
  const sessionName = `session-${name}`
  const { files, hooks, real } = scrubRun(found.dir, { run, sessionName, rows: hookRows(path.join('data', 'journal.db'), found.session) })
  writeFixture(outDir, files, hooks, { run, session: sessionName })
  fs.writeFileSync(path.join(outDir, 'README.md'), README(run, name))
  const bytes = checkNothingReal(outDir, [found.session, ...real])
  const journal = files.get('journal.jsonl').map((l) => JSON.parse(l))
  const count = (xs, f) => Object.entries(xs.reduce((m, x) => ((m[f(x)] = (m[f(x)] ?? 0) + 1), m), {})).map(([k, n]) => `${k} x${n}`).join(', ')
  console.log(`${name}: ${files.size + 2} files, ${bytes} bytes, from ${run}`)
  console.log(`  journal: ${count(journal, (l) => l.type)}`)
  for (const s of journal.filter((l) => l.type === 'started')) {
    const r = journal.find((l) => l.type === 'result' && l.agentId === s.agentId)
    console.log(`  ${s.agentId.padEnd(4)} ${String(s.label).padEnd(18)} ${String(s.phase).padEnd(14)} ${files.get(`agent-${s.agentId}.jsonl`)?.length ?? 0} lines  ${r ? JSON.stringify(r.result) : 'no result line'}`)
  }
  console.log(`  hooks: ${count(hooks, (h) => h.event.hook_event_name + (h.event.agent_id ? '' : ' (main thread)'))}`)
  for (const h of hooks.filter((x) => x.event.prompt)) console.log(`  wake at ${new Date(h.at).toISOString()}:\n${h.event.prompt.split('\n').map((l) => `    ${l}`).join('\n')}`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
