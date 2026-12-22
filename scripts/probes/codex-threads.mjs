// What a Codex thread opened by hand writes to its rollout, read only. For the inbox's reading of
// threads (server/src/codex.ts): each thing one of its rules leans on, as a count.
//
// Those files hold private work. This prints and writes keys, value types, counts and the values of
// a few fixed enums (source, originator, cli_version, kind, delivery, reason, approval_policy), and
// never a text, title, path, name or id. A key or a value that does not look like a short plain word
// is printed as <other>.
//
//   node scripts/probes/codex-threads.mjs [--out <dir>]
//
// Writes `summary.json` under sandbox/codex-threads/ (or --out). Starts nothing and pays for nothing.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name)
  return i > 0 ? process.argv[i + 1] : fallback
}
const out = arg('--out', path.join(import.meta.dirname, '..', '..', 'sandbox', 'codex-threads'))
const home = process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex')
const root = path.join(home, 'sessions')

const files = []
const walk = (dir) => {
  let list = []
  try {
    list = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of list) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p)
    else if (/^rollout-.*\.jsonl$/.test(e.name)) files.push(p)
  }
}
walk(root)

const bag = (v) => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v : {})
const str = (v) => (typeof v === 'string' ? v : '')
const type = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)
// Only what is shaped like an enum or a key gets printed.
const word = (v) => (typeof v === 'string' && /^[A-Za-z0-9_. -]{1,32}$/.test(v) ? v : '<other>')
const inc = (o, k, n = 1) => {
  o[k] = (o[k] ?? 0) + n
}
const keysOf = (o, v) => {
  for (const [k, x] of Object.entries(bag(v))) inc(o, `${word(k)}:${type(x)}`)
}
const shape = (v) => `{${Object.keys(bag(v)).map(word).sort().join(',')}}`

const all = { rollouts: files.length, unreadable: 0, sources: {}, originators: {}, cli: {}, approvalPolicy: {} }
const meta = { secondMeta: {}, historyStart: {}, copiedLines: {}, abortedInCopy: 0, agentPathSegments: {}, parent: {}, git: {} }
const turns = { started: {}, firstItemAfterStart: {}, completed: {}, completeKeys: {}, errorKeys: {}, errorMessageType: {}, aborted: {}, abortedKeys: {}, abortedReason: {}, abortedTurnOpen: {}, openAtEnd: {}, contextCwdDiffers: {} }
const questions = { itemsWithQuestions: {}, delivery: {}, questionKeys: {}, optionsType: {}, optionElement: {}, calls: {}, replies: 0, replyKeys: {}, replyJsonBad: 0, replyIdForm: {}, replyIdIsItemId: 0, replyIdNamesLatest: 0, replyIdOther: 0, answeredByReply: {}, answeredByMessage: {}, neverAnswered: {}, twoAtOnce: 0 }
const items = { types: {}, keys: {}, userContent: {}, noText: 0, filesHeading: {}, subAgentKinds: {}, parsedCmd: {}, extensionKind: {}, mcp: {}, fileChangeType: {} }
const tokens = { totalIsInputPlusOutput: {}, infoKeys: {}, usageKeys: {} }
const silence = { longestSeconds: {} }
const behind = { of: {}, modifiedOver5Min: {}, changedOver0Min: {}, modifiedMostMin: 0, changedMostMin: 0 }
const zero = { questionsInSpawnedThreads: 0, threadTurnsReviewedByUser: 0, threadsFromTheTerminal: 0 }

const RAN = new Set(['CommandExecution', 'FileChange', 'McpToolCall', 'Extension', 'ImageView'])
const REPLY = /^<send_user_message_question_reply>([\s\S]*)<\/send_user_message_question_reply>\s*$/

// A reply's questionItemId: the item's id itself, or a JSON array that carries it.
const namedBy = (id) => {
  let list
  try {
    list = JSON.parse(id)
  } catch {
    questions.replyIdIsItemId++
    return id
  }
  if (!Array.isArray(list)) return id
  const tool = list[0] === 'request_user_input_async' ? "the question tool's name" : 'another string'
  inc(questions.replyIdForm, `JSON array of ${list.length}: ${tool}, ${type(list[1])}, ${type(list[2])} ${Number.isInteger(list[2]) ? list[2] : ''}`)
  return str(list[1])
}

// What the source says the session is, and which of the reading's kinds that makes it.
const sourceOf = (first) => {
  if (typeof first.source === 'string') return word(first.source)
  const sub = bag(first.source).subagent
  if (typeof sub === 'string') return `subagent:${word(sub)}`
  if (bag(sub).thread_spawn) return 'subagent.thread_spawn'
  if (typeof bag(sub).other === 'string') return `subagent.other:${word(bag(sub).other)}`
  return 'object'
}
const kindOf = (first) => {
  const parent = str(first.parent_thread_id)
  if (!parent && first.source === 'vscode') return 'thread'
  if (parent && bag(bag(first.source).subagent).thread_spawn) return 'spawned'
  if (!parent && first.source === 'exec') return 'lane'
  return 'left out'
}

// One rollout's own turns, questions and items.
function follow(own, who, first) {
  let open = false
  let justStarted = false
  let lastFact = 0
  let asked = null
  let latestAsk = null
  // The turn that asked has ended: what comes now is a later turn's.
  let over = false
  const when = () => (over ? 'after the turn ended' : 'in the same turn')
  const cwds = new Set([str(first.cwd)])
  // The longest silence between two lines that would be facts, inside an open turn.
  const fact = (t) => {
    if (open && lastFact) {
      const s = Math.round((t - lastFact) / 1000)
      if (s > (silence.longestSeconds[who] ?? 0)) silence.longestSeconds[who] = s
    }
    lastFact = t
  }
  for (const l of own) {
    const p = bag(l.payload)
    const at = Date.parse(l.timestamp)
    if (l.type === 'turn_context') {
      cwds.add(str(p.cwd))
      if (who === 'thread' && p.approvals_reviewer === 'user') zero.threadTurnsReviewedByUser++
      fact(at)
      continue
    }
    if (l.type === 'response_item' && p.type === 'function_call' && str(p.name).startsWith('request_user_input')) inc(questions.calls, `${who} ${word(p.name)}`)
    if (l.type !== 'event_msg') continue
    if (p.type === 'task_started') {
      inc(turns.started, who)
      fact(at)
      open = true
      justStarted = true
    } else if (p.type === 'task_complete') {
      fact(at)
      open = false
      inc(turns.completed, who)
      keysOf(turns.completeKeys, p)
      if (asked) over = true
    } else if (p.type === 'turn_aborted') {
      inc(turns.abortedTurnOpen, `${who} ${open ? 'a turn open' : 'no turn open'}`)
      fact(at)
      open = false
      if (asked) inc(questions.neverAnswered, `${who} the turn was stopped`)
      asked = null
      inc(turns.aborted, who)
      keysOf(turns.abortedKeys, p)
      inc(turns.abortedReason, word(p.reason))
    } else if (p.type === 'token_count' && p.info) {
      keysOf(tokens.infoKeys, p.info)
      const u = bag(bag(p.info).total_token_usage)
      keysOf(tokens.usageKeys, u)
      inc(tokens.totalIsInputPlusOutput, String(u.total_tokens === u.input_tokens + u.output_tokens))
    } else if (p.type === 'item_completed') {
      const it = bag(p.item)
      const kind = word(it.type)
      inc(items.types, `${who} ${kind}`)
      items.keys[kind] ??= {}
      keysOf(items.keys[kind], it)
      if (justStarted) {
        inc(turns.firstItemAfterStart, `${who} ${kind}`)
        justStarted = false
      }
      if (it.type === 'UserMessage') {
        const parts = Array.isArray(it.content) ? it.content : []
        for (const c of parts) inc(items.userContent, `${word(c?.type)} ${shape(c)}`)
        const said = parts.map((c) => str(c?.text)).join('\n').trim()
        fact(at)
        if (said.startsWith('<send_user_message_question_reply')) {
          questions.replies++
          let list = null
          try {
            list = JSON.parse(REPLY.exec(said)?.[1] ?? '')
          } catch {
            questions.replyJsonBad++
          }
          if (Array.isArray(list)) {
            for (const a of list) keysOf(questions.replyKeys, a)
            const ids = list.map((a) => namedBy(str(bag(a).questionItemId)))
            if (latestAsk && ids.includes(latestAsk)) questions.replyIdNamesLatest++
            else questions.replyIdOther++
            if (asked && ids.includes(asked)) {
              inc(questions.answeredByReply, `${who} ${when()}`)
              asked = null
            }
          }
        } else {
          if (said.startsWith('# Files mentioned by the user')) inc(items.filesHeading, /^## My request/m.test(said) ? 'with "## My request"' : 'without it')
          if (!said) items.noText++
          if (asked) {
            inc(questions.answeredByMessage, `${who} ${when()}`)
            asked = null
          }
        }
      } else if (it.type === 'AgentMessage') {
        if (it.delivery !== undefined) inc(questions.delivery, word(it.delivery))
        if (Array.isArray(it.questions) && it.questions.length) {
          fact(at)
          inc(questions.itemsWithQuestions, `${who} ${it.questions.length}`)
          if (who === 'spawned') zero.questionsInSpawnedThreads++
          for (const q of it.questions) {
            keysOf(questions.questionKeys, q)
            inc(questions.optionsType, type(bag(q).options))
            for (const o of Array.isArray(bag(q).options) ? q.options : []) inc(questions.optionElement, `${type(o)} ${shape(o)}`)
          }
          if (asked) questions.twoAtOnce++
          asked = str(it.id) || null
          latestAsk = asked
          over = false
        }
      } else if (it.type === 'SubAgentActivity') {
        inc(items.subAgentKinds, `${who} ${word(it.kind)}`)
        if (it.kind === 'started' || it.kind === 'completed') fact(at)
      } else if (RAN.has(it.type)) {
        fact(at)
        if (it.type === 'CommandExecution') inc(items.parsedCmd, Array.isArray(it.parsed_cmd) && str(it.parsed_cmd[0]?.cmd) ? 'first cmd there' : 'no first cmd')
        if (it.type === 'Extension') inc(items.extensionKind, word(it.kind))
        if (it.type === 'McpToolCall') inc(items.mcp, `server:${type(it.server)} tool:${type(it.tool)}`)
        if (it.type === 'FileChange') inc(items.fileChangeType, type(it.changes))
      }
    }
  }
  if (asked) inc(questions.neverAnswered, `${who} ${over ? 'the file ends after the turn' : 'the file ends in the turn'}`)
  if (open) inc(turns.openAtEnd, who)
  inc(turns.contextCwdDiffers, `${who} ${[...cwds].filter(Boolean).length > 1 ? 'yes' : 'no'}`)
}

for (const file of files) {
  const parsed = []
  let stat
  try {
    for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!raw) continue
      try {
        parsed.push(JSON.parse(raw))
      } catch {
        // a line still being written
      }
    }
    stat = fs.statSync(file)
  } catch {
    all.unreadable++
    continue
  }
  if (parsed[0]?.type !== 'session_meta') {
    all.unreadable++
    continue
  }
  const first = bag(parsed[0].payload)
  const who = kindOf(first)
  inc(all.sources, sourceOf(first))
  inc(all.originators, word(first.originator))
  inc(all.cli, `${who} ${word(first.cli_version)}`)
  if (first.source === 'cli') zero.threadsFromTheTerminal++

  // How far the file's own times are behind what it last said.
  const last = Date.parse(parsed.at(-1)?.timestamp)
  if (!Number.isNaN(last)) {
    const minutes = (t) => Math.max(0, Math.floor((last - t) / 60_000))
    inc(behind.of, who)
    if (minutes(stat.mtimeMs) > 5) inc(behind.modifiedOver5Min, who)
    if (minutes(stat.ctimeMs) > 0) inc(behind.changedOver0Min, who)
    behind.modifiedMostMin = Math.max(behind.modifiedMostMin, minutes(stat.mtimeMs))
    behind.changedMostMin = Math.max(behind.changedMostMin, minutes(stat.ctimeMs))
  }
  for (const l of parsed) {
    if (l.type === 'turn_context') inc(all.approvalPolicy, `${who} ${word(l.payload?.approval_policy)}`)
    const error = l.payload?.type === 'task_complete' ? l.payload.error : undefined
    if (error === undefined || error === null) continue
    inc(turns.errorKeys, `${who} ${type(error)} ${shape(error)}`)
    inc(turns.errorMessageType, type(bag(error).message))
  }
  if (who === 'left out') continue

  // Its own lines: a copy of a parent's history is passed over.
  const start = first.subagent_history_start_ordinal
  const copied = parsed.filter((l, i) => i > 0 && Number.isInteger(start) && l.ordinal < start)
  const metas = parsed.filter((l) => l.type === 'session_meta')
  if (who === 'spawned') {
    inc(meta.historyStart, type(start))
    inc(meta.agentPathSegments, String(str(first.agent_path).split('/').filter(Boolean).length))
    inc(meta.copiedLines, copied.length === 0 ? '0' : copied.length < 50 ? 'under 50' : copied.length < 200 ? '50 to 199' : '200 or more')
    meta.abortedInCopy += copied.filter((l) => l.payload?.type === 'turn_aborted').length
  }
  inc(meta.secondMeta, `${who} ${metas.length === 1 ? 'none' : metas.slice(1).every((m) => m.payload?.id === first.parent_thread_id) ? "the parent's" : 'another'}`)
  inc(meta.parent, `${who} parent_thread_id:${type(first.parent_thread_id)}`)
  inc(meta.git, `${who} ${first.git ? 'git' : 'no git'}`)
  follow(parsed.slice(1).filter((l) => !copied.includes(l)), who, first)
}

const summary = { ran: new Date().toISOString().slice(0, 10), all, meta, turns, questions, items, tokens, silence, behind, zero }
fs.mkdirSync(out, { recursive: true })
fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n')
console.log(JSON.stringify(summary, null, 2))
