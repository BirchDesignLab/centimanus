// Where the time went, from the inbox's own journal: how long agents worked, how long they sat
// finished and waiting for the developer, what the developer typed to move them on, and how
// long an engine run that stopped waited to be started again. Reads only, counts only.
//
//   node --disable-warning=ExperimentalWarning scripts/probes/journal-waits.mjs
//   CENTIMANUS_DATA names another data folder. Findings: scripts/probes/README.md.
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'

const data = process.env.CENTIMANUS_DATA ? path.resolve(process.env.CENTIMANUS_DATA) : path.join(import.meta.dirname, '..', '..', 'data')
const db = new DatabaseSync(path.join(data, 'journal.db'), { readOnly: true })
const H = 3_600_000
const M = 60_000
const fmt = (ms) => (ms < H ? `${(ms / M).toFixed(1)}m` : `${(ms / H).toFixed(1)}h`)
const pct = (arr, p) => {
  const s = [...arr].sort((a, b) => a - b)
  return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0
}
const sum = (arr) => arr.reduce((a, b) => a + b, 0)
// A prompt nobody typed arrives wrapped in a tag: a subagent's hand-back, a background task's
// wake, another session's message, the app's note that a session it started finished a turn.
const kind = (t) => /^<([a-z-]+)/.exec(String(t ?? '').trimStart())?.[1] ?? 'typed'
// What the developer types only to let work go on: a yes, or a step the session could take itself.
const GO = /^(yes|ok|okay|go|do it|proceed|continue|commit|push|open (a )?pr|merged|approved?|done|saved|ship it|sounds good|that works|take, dispatch)\b/i

const rows = db.prepare("select ts, session_id s, event e, payload p from events where source='claude-code' and agent_id is null and event in ('UserPromptSubmit','Stop','StopFailure') order by ts, id").all()
const by = new Map()
const kinds = {}
for (const r of rows) {
  const j = JSON.parse(r.p)
  const k = r.e === 'UserPromptSubmit' ? kind(j.prompt) : null
  if (k) kinds[k] = (kinds[k] ?? 0) + 1
  const a = by.get(r.s) ?? []
  a.push({ ts: r.ts, e: r.e, k, text: k === 'typed' ? String(j.prompt).trim() : '', project: path.basename(String(j.cwd ?? '')), bg: (j.background_tasks ?? []).length, err: j.error })
  by.set(r.s, a)
}

let work = 0
const waits = [] // a turn ended with nothing left running, and the next prompt was typed
const walls = []
for (const a of by.values()) {
  let started = null
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    if (x.e === 'UserPromptSubmit') started ??= x.ts
    else {
      if (started !== null) work += x.ts - started
      started = null
      const next = a.slice(i + 1).find((y) => y.e === 'UserPromptSubmit')
      if (x.e === 'StopFailure' && x.err === 'rate_limit') walls.push(next ? next.ts - x.ts : null)
      else if (x.e === 'Stop' && !x.bg && next?.k === 'typed') waits.push({ from: x.ts, to: next.ts, ms: next.ts - x.ts, text: next.text, project: x.project })
    }
  }
}
const first = rows[0]?.ts
const last = rows.at(-1)?.ts
console.log(`${new Date(first).toLocaleDateString()} to ${new Date(last).toLocaleDateString()}: ${by.size} sessions, ${rows.filter((r) => r.e !== 'UserPromptSubmit').length} turns`)
console.log(`prompts by where they came from: ${Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ')}`)
console.log(`agents working: ${fmt(work)}`)

// Only waits under four hours: a longer one is a night or a day away, not a queue.
const near = waits.filter((w) => w.ms < 4 * H)
console.log(`finished and waiting for a typed prompt (waits under 4h): ${fmt(sum(near.map((w) => w.ms)))} over ${near.length} waits; median ${fmt(pct(near.map((w) => w.ms), 0.5))}, p90 ${fmt(pct(near.map((w) => w.ms), 0.9))}`)
const depth = near.map((w) => near.filter((o) => o !== w && o.from < w.to && o.to > w.to).length)
console.log(`other sessions also waiting at the moment one was answered: mean ${(sum(depth) / depth.length).toFixed(1)}, median ${pct(depth, 0.5)}, p90 ${pct(depth, 0.9)}, most ${Math.max(...depth)}`)

const go = near.filter((w) => w.text.length <= 80 && GO.test(w.text))
console.log(`of those waits, ended by a go-ahead of 80 characters or less: ${go.length} (${Math.round((100 * go.length) / near.length)}%), ${fmt(sum(go.map((w) => w.ms)))} waited; median ${fmt(pct(go.map((w) => w.ms), 0.5))}`)
const word = {}
for (const w of go) {
  const k = /merged/i.test(w.text) ? 'merged' : /push|pr\b/i.test(w.text) ? 'push or open a PR' : /commit/i.test(w.text) ? 'commit' : 'yes, go on'
  word[k] = word[k] ?? { n: 0, ms: 0 }
  word[k].n += 1
  word[k].ms += w.ms
}
for (const [k, v] of Object.entries(word).sort((a, b) => b[1].ms - a[1].ms)) console.log(`  ${k}: ${v.n}, ${fmt(v.ms)} waited`)

const proj = {}
for (const w of near) {
  proj[w.project] = proj[w.project] ?? { n: 0, ms: 0 }
  proj[w.project].n += 1
  proj[w.project].ms += w.ms
}
console.log('waiting, by project:')
for (const [k, v] of Object.entries(proj).sort((a, b) => b[1].ms - a[1].ms).slice(0, 8)) console.log(`  ${k}: ${fmt(v.ms)} over ${v.n} waits`)

const came = walls.filter((w) => w !== null)
console.log(`turns ended by Claude's usage limit: ${walls.length}; prompted again after a median of ${fmt(pct(came, 0.5))}, at most ${fmt(Math.max(0, ...came))}; ${walls.length - came.length} never`)

// An engine run that stopped, and the next run started in the same checkout.
const eng = db.prepare("select ts, session_id s, event e, payload p from events where source='engine' and event in ('Engine.run_start','Engine.run_end') order by ts, id").all().map((r) => ({ ...r, j: JSON.parse(r.p) }))
const cwdOf = new Map(eng.filter((r) => r.e === 'Engine.run_start').map((r) => [r.s, r.j.cwd]))
const again = []
for (const end of eng.filter((r) => r.e === 'Engine.run_end')) {
  const next = eng.find((r) => r.e === 'Engine.run_start' && r.ts > end.ts && r.j.cwd === cwdOf.get(end.s))
  if (next) again.push(next.ts - end.ts)
}
const ends = eng.filter((r) => r.e === 'Engine.run_end')
console.log(`engine runs ended: ${ends.length}, complete: ${ends.filter((r) => r.j.outcome?.what === 'complete').length}; started again in the same checkout: ${again.length}, after a median of ${fmt(pct(again, 0.5))}, at most ${fmt(Math.max(0, ...again))}`)
const long = near.filter((w) => w.ms >= 10 * M)
console.log(`waits of ten minutes or more: ${long.length} of ${near.length}, holding ${Math.round((100 * sum(long.map((w) => w.ms))) / sum(near.map((w) => w.ms)))}% of the waiting time`)
