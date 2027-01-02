#!/usr/bin/env node
// Breaks one rule of the reducer at a time and checks that a test notices.
//
//   npm run mutants                 every mutant
//   npm run mutants -- --list       name them
//   npm run mutants -- --only <id>  one of them (a prefix will do)
//   npm run mutants -- --jobs <n>   n copies at once (default: the cores, at most 4)
//   npm run mutants -- --full       every server test file for every mutant, not only those that reach the reducer
//
// Each mutant is one find-and-replace in server/src/reduce.ts. The server is copied to
// sandbox/mutants/work-<i>, one copy per worker, and changed there, so the real file is never
// touched. A mutant is killed when the tests fail. One that survives is a rule no test holds,
// unless it carries an `accept` saying why the change makes no difference. The gate is "no
// unexplained survivor", not a score.
//
// Speed, without checking less. The workers take mutants from one queue and the lines are printed
// in list order. A mutant runs only the server test files that reach the reducer, found from the
// imports at startup; the baseline runs the same ones, and `--full` keeps every file for every mutant
// (it is the check on the import graph). A file that loads an installed package (the page's tests draw
// with vite and react) is left out without `--full`: the CI's mutants job installs none. A mutant's files run one at a time and stop at the first
// failure (node's runner has no bail option); the file that killed the last mutant goes first.
//
// No dependency, in the manner of sdd-kit's mutants.mjs. A `find` must match exactly once; a
// mutant that no longer matches is stale and fails the run, so the list keeps up with the code.

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const mutantsDir = path.join(root, 'sandbox', 'mutants')
const TARGET = 'server/src/reduce.ts'

// id, the rule it breaks, find, replace. `accept` marks a survivor that is understood.
const MUTANTS = [
  // The developer's own marks
  ['seen-mark', 'Marking a row seen records when', "if (name === 'Inbox.Seen') return { ...s, seenAt: at }", "if (name === 'Inbox.Seen') return { ...s, seenAt: 0 }"],
  ['unseen-mark', 'Marking a row unseen clears it', "if (name === 'Inbox.Unseen') return { ...s, seenAt: 0 }", "if (name === 'Inbox.Unseen') return { ...s, seenAt: at }"],
  ['snooze-until', 'A snooze lasts until the time given', "typeof e.until === 'number' ? e.until : 0", '0'],
  ['forget-mark', 'Forgetting a row records it', 'return { ...s, forgottenAt: at }', 'return { ...s, forgottenAt: 0 }'],

  // Bookkeeping on every event
  ['guess-ignored', "The app's next-prompt guess changes nothing", "if (name === 'SubagentStop' && !text(e.agent_type)) return s", 'if (false) return s'],
  ['event-unforgets', 'A new event brings a forgotten row back', 's.events += 1\n  s.forgottenAt = 0\n  if (!s.cwd', 's.events += 1\n  if (!s.cwd'],
  ['event-count', 'Every event is counted', 's.lastEvent = name\n  s.events += 1', 's.lastEvent = name\n  s.events += 0'],
  ['cwd-first-wins', 'The first folder seen is kept', 'if (!s.cwd && text(e.cwd))', 'if (text(e.cwd))'],
  ['transcript-main-only', "A subagent's transcript does not replace the session's", 'if (!agent && text(e.transcript_path))', 'if (text(e.transcript_path))'],
  ['mode-main-only', "A subagent's permission mode does not replace the session's", 'if (!agent && text(e.permission_mode))', 'if (text(e.permission_mode))'],
  ['title-kept', 'The title the prompt carries is kept', 'if (text(e.session_title)) s.title = text(e.session_title)', 'void 0'],

  // Raising and settling a need
  ['raise-keeps-since', 'The same need raised again keeps its first time', 'since: same ? old.since : at', 'since: at'],
  ['raise-keeps-confirmed', 'A confirmed prompt raised again stays confirmed', 'if (same && old.provisional === false) need.provisional = false', 'void 0'],
  ['settle-own-agent', "One agent's batch does not settle another agent's need", 'if (!n || n.agent !== agent) return', 'if (!n) return'],
  ['settle-waits-only', 'Only a permission, question or plan is settled by a batch', "if (n.kind !== 'permission' && n.kind !== 'question' && n.kind !== 'plan') return", 'void 0'],
  ['settle-same-tool', 'A result for another tool does not settle the need', 'if (tool && n.tool && n.tool !== tool) return', 'void 0'],
  ['stir-main-only', "A subagent's work does not restart the turn", "if (agent || s.status === 'working') return", "if (s.status === 'working') return"],
  ['stir-keeps-needs', 'Work after a stop does not clear a real need', "if (s.need && s.need.kind !== 'turn_end') return", 'void 0'],

  // Prompts
  ['prompt-main-only', "A subagent's prompt is not the developer's", "case 'UserPromptSubmit': {\n      if (agent) break", "case 'UserPromptSubmit': {"],
  ['prompt-starts-work', 'A prompt puts the session to work', "s.status = 'working'\n      s.turnStartedAt = at", 's.turnStartedAt = at'],
  ['prompt-clears-need', "A prompt clears the main thread's need", "if (s.need && s.need.agent === null) s.need = null\n      if (s.need) s.status = 'waiting'", "if (s.need) s.status = 'waiting'"],
  ['prompt-keeps-agent-need', "A prompt leaves a subagent's need standing", "if (s.need && s.need.agent === null) s.need = null\n      if (s.need) s.status = 'waiting'", 'if (s.need && s.need.agent === null) s.need = null'],
  ['wake-clears-task', 'A wake that says a task ended takes it out of what was left running', 'if (gone >= 0) {', 'if (false) {'],
  ['wake-not-a-turn', 'A background task reporting back is not a turn of the developer', 'if (!isWake(prompt)) {', 'if (true) {'],
  ['turn-count', 'Each prompt of the developer is a turn', 's.turns += 1\n        s.lastPrompt', 's.turns += 0\n        s.lastPrompt'],
  ['model-kept', 'The model the session starts with is kept', 'if (text(e.model)) s.model = text(e.model)\n      break', 'void 0\n      break'],

  // Tools that stop and wait
  ['question-on-pretool', 'A question raises a need as the tool starts', "case 'PreToolUse': {\n      const tool = text(e.tool_name)\n      if (tool === 'AskUserQuestion') {", "case 'PreToolUse': {\n      const tool = text(e.tool_name)\n      if (false) {"],
  ['pretool-stirs', 'Any other tool starting means the turn went on', '      } else stir()\n      break', '      }\n      break'],
  ['question-on-request', 'A permission request for a question is a question', "case 'PermissionRequest': {\n      const tool = text(e.tool_name)\n      if (tool === 'AskUserQuestion') {", "case 'PermissionRequest': {\n      const tool = text(e.tool_name)\n      if (false) {"],
  ['permission-provisional', 'A permission request starts unconfirmed', '{ tool, provisional: true }', '{ tool, provisional: false }'],
  ['denied-settles', 'A refusal settles the need', "case 'PermissionDenied':\n      settle(text(e.tool_name) || undefined)", "case 'PermissionDenied':"],
  ['result-settles', "A tool's result settles the need", "case 'PostToolUseFailure':\n      settle(text(e.tool_name) || undefined)\n      stir()", "case 'PostToolUseFailure':\n      stir()"],
  ['result-stirs', "A tool's result means the turn went on", "case 'PostToolUseFailure':\n      settle(text(e.tool_name) || undefined)\n      stir()", "case 'PostToolUseFailure':\n      settle(text(e.tool_name) || undefined)"],
  ['batch-settles', 'The batch coming back settles the need', "case 'PostToolBatch':\n      settle()\n      stir()", "case 'PostToolBatch':\n      stir()"],
  ['batch-stirs', 'The batch coming back means the turn went on', "case 'PostToolBatch':\n      settle()\n      stir()", "case 'PostToolBatch':\n      settle()"],

  // Notices
  ['notice-confirms', "The vendor's notice confirms a waiting prompt", ')) n.provisional = false', ')) n.provisional = true'],
  ['notice-raises', 'The notice alone raises a need', "else raise('permission', message || 'Waiting for your permission', message, { provisional: false })", 'else void 0'],
  ['elicitation-raises', 'A connected tool asking for input raises a question', "if (type === 'elicitation_dialog' || type === 'elicitation_url_dialog') {", 'if (false) {'],
  ['elicitation-clears', 'Its answer clears that question', "if (s.need && s.need.tool === 'elicitation') {", 'if (false) {'],
  ['agent-needs-input', 'An agent needing input raises a question', "} else if (type === 'agent_needs_input') {", '} else if (false) {'],

  // The end of a turn
  ['stop-main-only', "A subagent's stop is not the turn's end", "case 'Stop': {\n      if (agent) break", "case 'Stop': {"],
  ['stop-keeps-message', 'What the agent said last is kept', 's.lastMessage = message ? clip(message, 24000) : null\n      s.lastMessageAt = at\n      s.background', 's.lastMessage = null\n      s.lastMessageAt = at\n      s.background'],
  ['agent-holds-turn', 'An agent or workflow left running keeps the turn going', "if (running.some((t) => t.type !== 'shell')) {", 'if (false) {'],
  ['shell-holds-nothing', 'A shell left running does not hold the turn open', "if (running.some((t) => t.type !== 'shell')) {", 'if (running.length) {'],
  ['closing-question', 'A closing question is shown as the ask', "if (tail.endsWith('?') && tail !== headline) need.ask = tail", 'void 0'],
  ['failure-kind', 'A failed turn is a failure, not a finished turn', "kind: 'failure',\n        since: at,", "kind: 'turn_end',\n        since: at,"],
  ['failure-main-only', "A subagent's failure is not the session's", "case 'StopFailure': {\n      if (agent) break", "case 'StopFailure': {"],

  // Subagents and the end of a session
  ['agent-start-counted', 'A subagent starting is counted', 's.subagents += 1', 's.subagents += 0'],
  ['agent-stop-counted', 'A subagent stopping is taken off the count', 's.subagents = Math.max(0, s.subagents - 1)', 's.subagents = s.subagents'],
  ['agent-count-floor', 'The count never goes below zero', 's.subagents = Math.max(0, s.subagents - 1)', 's.subagents = s.subagents - 1'],
  ['end-marks-ended', 'A session ending is marked ended', 's.ended = true\n      s.endReason = text(e.reason) || null', 's.ended = false\n      s.endReason = text(e.reason) || null'],
  ['end-drops-waits', 'Nobody is left to answer a stopped agent', "if (s.need && s.need.kind !== 'turn_end' && s.need.kind !== 'failure') s.need = null", 'void 0'],
  ['end-keeps-last-word', 'What it said at the end still stands', "if (s.need && s.need.kind !== 'turn_end' && s.need.kind !== 'failure') s.need = null", 'if (s.need) s.need = null'],
  ['end-goes-idle', 'A session that ends with nothing pending is idle', "if (!s.need) s.status = 'idle'", 'void 0'],
  // A Codex lane
  ['codex-routed', "A Codex lane's facts go by the lane's rules", "if (name.startsWith('Codex.')) return codex(s, e, at)", "if (false) return codex(s, e, at)"],
  ['codex-lane-kept', 'What a lane said before is kept', 'const lane: CodexLane = s.codex ? { ...s.codex } : freshLane()', 'const lane: CodexLane = freshLane()'],
  ['codex-counted', 'Every fact of a lane is counted', 's.lastEventAt = at\n  s.events += 1\n  s.lastEvent', 's.lastEventAt = at\n  s.events += 0\n  s.lastEvent'],
  ['codex-last-event', "A lane's last fact is named", 's.events += 1\n  s.lastEvent = e.hook_event_name\n  s.forgottenAt', 's.events += 1\n  s.forgottenAt'],
  ['codex-unforgets', 'A new fact brings a forgotten lane back', "s.lastEvent = e.hook_event_name\n  s.forgottenAt = 0\n\n  switch (e.hook_event_name.slice('Codex.", "s.lastEvent = e.hook_event_name\n\n  switch (e.hook_event_name.slice('Codex."],
  ['codex-start-folder', 'A lane sits in the folder it works in', 'if (text(e.cwd)) s.cwd = text(e.cwd)\n      lane.repo', 'lane.repo'],
  ['codex-start-repo', 'The repository its roots name is kept', 'lane.repo = text(e.repo) || null', 'lane.repo = null'],
  ['codex-start-branch', 'The branch it started on is kept', 'lane.branch = text(e.branch) || null', 'lane.branch = null'],
  ['codex-start-works', 'A lane is at work from its start', "lane.branch = text(e.branch) || null\n      s.status = 'working'", 'lane.branch = text(e.branch) || null'],
  ['codex-start-unends', 'A start is not an end', "lane.branch = text(e.branch) || null\n      s.status = 'working'\n      s.ended = false", "lane.branch = text(e.branch) || null\n      s.status = 'working'", 'the start is the first line of a rollout, so nothing has ended the lane before it'],
  ['codex-start-time', 'Its time at work runs from its start', "s.ended = false\n      s.turnStartedAt = at\n      break\n\n    case 'context'", "s.ended = false\n      break\n\n    case 'context'"],
  ['codex-model', 'The model it runs on is kept', 'if (text(e.model)) s.model = text(e.model)\n      if (text(e.effort))', 'if (text(e.effort))'],
  ['codex-model-kept', 'An empty model keeps the one known', 'if (text(e.model)) s.model = text(e.model)\n      if (text(e.effort))', 's.model = text(e.model)\n      if (text(e.effort))'],
  ['codex-effort', 'The effort it runs at is kept', 'if (text(e.effort)) lane.effort = text(e.effort)', 'void 0'],
  ['codex-effort-kept', 'An empty effort keeps the one known', 'if (text(e.effort)) lane.effort = text(e.effort)', 'lane.effort = text(e.effort)'],
  ['codex-prompt-kept', 'The brief is kept as the prompt', 's.lastPrompt = clip(prompt, 8000)\n      s.lastPromptAt = at\n      s.turns += 1', 's.lastPromptAt = at\n      s.turns += 1'],
  ['codex-prompt-at', 'When the brief came is kept', 's.lastPromptAt = at\n      s.turns += 1', 's.turns += 1'],
  ['codex-prompt-turn', 'The brief is a turn', 's.turns += 1\n      s.title = heading', 's.turns += 0\n      s.title = heading'],
  ['codex-title-heading', "A lane is titled by its brief's heading", 's.title = heading(prompt) ?? (firstLine(prompt, 64) || null)', 's.title = firstLine(prompt, 64) || null'],
  ['codex-title-line', 'A brief with no heading titles it by its first line', 's.title = heading(prompt) ?? (firstLine(prompt, 64) || null)', 's.title = heading(prompt)'],
  ['codex-task-works', 'A task that starts puts the lane to work', "case 'task_started':\n      s.status = 'working'", "case 'task_started':"],
  ['codex-task-unends', 'A task that starts after an end puts the lane back to work', "s.status = 'working'\n      s.ended = false\n      if (!s.turnStartedAt)", "s.status = 'working'\n      if (!s.turnStartedAt)"],
  ['codex-task-keeps-start', 'A later task keeps the first start time', 'if (!s.turnStartedAt) s.turnStartedAt = at', 's.turnStartedAt = at'],
  ['codex-task-sets-start', 'A task with no start before it starts the clock', 'if (!s.turnStartedAt) s.turnStartedAt = at', 'void 0', 'every lane read has its start first, which sets the clock; this only covers a start that was pruned'],
  ['codex-tool', 'The last tool it ran is kept', 'if (text(e.tool)) lane.tool = text(e.tool)', 'void 0'],
  ['codex-tool-kept', 'An empty tool keeps the one known', 'if (text(e.tool)) lane.tool = text(e.tool)', 'lane.tool = text(e.tool)'],
  ['codex-duration', 'How long its task took is kept', "lane.durationMs = typeof e.durationMs === 'number' ? e.durationMs : null", 'lane.durationMs = null'],
  ['codex-complete-message', 'What it came to is kept', 's.lastMessage = message ? clip(message, 24000) : null\n      s.lastMessageAt = at\n      s.ended = true', 's.lastMessageAt = at\n      s.ended = true'],
  ['codex-complete-at', 'When it came to it is kept', 's.lastMessageAt = at\n      s.ended = true\n      s.endReason = error', 's.ended = true\n      s.endReason = error'],
  ['codex-complete-ends', 'A complete task ends the lane', 's.ended = true\n      s.endReason = error', 's.endReason = error'],
  ['codex-complete-reason', 'How it ended is kept', "s.endReason = error ? 'error' : 'complete'", 's.endReason = null'],
  ['codex-error-needs', 'A lane that ended on an error needs the developer', 's.need = error ? {', 's.need = false ? {'],
  ['codex-complete-clears', 'A lane that finished cleanly asks nothing', 'agent: null } : null\n      s.status = error', 'agent: null } : s.need\n      s.status = error', 'only a lane\'s end raises a need, and a codex exec lane ends once, so there is no need before it to clear'],
  ['codex-complete-idle', 'A lane that finished cleanly is idle', "s.status = error ? 'waiting' : 'idle'", "s.status = 'waiting'"],
  ['codex-error-waits', 'A lane that ended on an error is waiting', "s.status = error ? 'waiting' : 'idle'", "s.status = 'idle'"],
  // A run the engine started
  ["engine-routed", "An engine run's lines go by the engine's rules", "if (name.startsWith('Engine.')) return engine(s, e, at)", "if (false) return engine(s, e, at)"],
  ["engine-counted", "Every line of a run is counted", "s.lastEvent = e.hook_event_name\n  s.events += 1", "s.lastEvent = e.hook_event_name\n  s.events += 0"],
  ["engine-unforgets", "A new line brings a forgotten run back", "s.events += 1\n  s.forgottenAt = 0\n  const id =", "s.events += 1\n  const id ="],
  ["engine-start-works", "A run is at work from its start", "s.title = script || 'An engine run'\n      s.status = 'working'", "s.title = script || 'An engine run'"],
  ["engine-start-names", "A run is named by its script", "run.script = script || null", "run.script = null"],
  ["engine-start-folder", "A run sits in the folder it works in", "if (text(e.cwd)) s.cwd = text(e.cwd)\n      s.title = script", "s.title = script"],
  ["engine-repo", "The repo a run was checked in is kept", "run.repo = text(e.repo) || null", "run.repo = null"],
  ["engine-then-pr", "A launch that was to open a pull request is kept as that", "text(bag(e.launch).review) ? 'pr' :", "false ? 'pr' :"],
  ["engine-then-any", "A launch that was to push or to open one is kept, without which", "bag(e.launch).goesOn === true ? 'not said' : null", "null"],
  ["engine-task-starts", "The task at work is the one a workflow names", "if (label(e.task) !== null) run.task = label(e.task)", "void 0"],
  ["engine-task-ends", "A workflow's end clears the task it named", "if (label(e.task) !== null && label(e.task) === run.task) run.task = null", "void 0"],
  ["engine-task-own-end", "Only the end of the task at work clears it", "if (label(e.task) !== null && label(e.task) === run.task) run.task = null", "run.task = null"],
  ["engine-reserved-open", "A reserved call is open", "run.calls.push({ id, label: text(e.label) || 'agent', seat: text(e.seat), started: false })", "void 0"],
  ["engine-attempt-counted", "A reservation is counted as an attempt", "run.attempts += 1\n      run.calls.push(", "run.calls.push("],
  ["engine-start-marks", "A start marks its call started", "if (call) call.started = true", "void 0"],
  ["engine-start-own", "A start marks its own attempt only", "const call = run.calls.find((c) => c.id === id)", "const call = run.calls[0]"],
  ["engine-end-closes", "A call's end closes it", "run.calls = run.calls.filter((c) => c.id !== id)", "void 0"],
  ["engine-end-own", "An end closes its own attempt only", "run.calls = run.calls.filter((c) => c.id !== id)", "run.calls = []"],
  ["engine-session-claimed", "A seat's session id is claimed by the run", "run.sessions.length < 500) run.sessions.push(text(e.session))", "run.sessions.length < 500) void 0"],
  ["engine-session-once", "A session id is claimed once", "!run.sessions.includes(text(e.session)) && ", ""],
  ["engine-end-ends", "A run that ended is marked ended", "s.ended = true\n      s.endReason = run.how", "s.endReason = run.how"],
  ["engine-end-how", "How a run ended is kept", "s.ended = true\n      s.endReason = run.how", "s.ended = true\n      s.endReason = null"],
  ["engine-end-need", "A run's end raises what it asks of the developer", "s.need = end.need", "s.need = null"],
  ["engine-end-said", "What a run ended on is kept as its last word", "s.lastMessage = end.said\n      s.lastMessageAt = at", "s.lastMessage = end.said"],
  ["engine-end-status", "A run that asks nothing at its end is idle", "s.status = s.need ? 'waiting' : 'idle'\n      break\n    }\n  }\n  return s", "s.status = 'waiting'\n      break\n    }\n  }\n  return s"],
  ["engine-unknown-end", "An end the inbox does not know is a failure", "? how : 'threw'", "? how : 'returned'"],
  ["engine-precondition", "A run stopped at precondition needs the developer", "if (run.how === 'precondition') return failure(", "if (false) return failure("],
  ["engine-precondition-why", "Its reasons are kept from the line before", "s.lastMessage = (Array.isArray(e.reasons) ? e.reasons : [])", "s.lastMessage = ([])"],
  ["engine-threw", "A script that threw failed", "if (run.how === 'threw') return failure(", "if (false) return failure("],
  ["engine-capped", "A run ended at its cap needs the developer", "if (run.how === 'capped') return failure(", "if (false) return failure("],
  ["engine-interrupted", "A run the developer ended asks nothing", "return reason ? failure(`Ended by the engine: ${firstLine(reason, 200)}`, reason) : { need: null, said: 'Ended by the developer' }", "return reason ? failure(`Ended by the engine: ${firstLine(reason, 200)}`, reason) : failure('Ended', '')"],
  ["engine-interrupted-reason", "A run the engine ended, with a reason, needs the developer", "return reason ? failure(`Ended by the engine: ${firstLine(reason, 200)}`, reason) :", "return false ? failure(`Ended by the engine: ${firstLine(reason, 200)}`, reason) :"],
  ["engine-interrupted-says", "It says the engine's reason", "const reason = text(e.reason)\n", "const reason = text(e.reason) && 'ended'\n"],
  ["engine-no-reader", "A script with no reader only returned", "if (run.what === null) return { need: null, said: 'The script returned' }", "if (run.what === null) return { need: null, said: 'Complete' }"],
  ["engine-complete-quiet", "A complete run asks nothing", "if (run.next === null || run.next === 'nothing') return", "if (run.next === null) return"],
  ["engine-stop-asks", "A stop that wants an answer needs the developer", "return { need: { kind: 'question', since: at, headline: sentence,", "return { need: null && { kind: 'question', since: at, headline: sentence,"],
  ["engine-stop-task", "A stop says which task", "const where = run.stoppedTask !== null ? `Task ${run.stoppedTask} ` : ''", "const where = ''"],
  ["engine-stop-point", "A stop says where", "${run.stopPoint ? ` at ${run.stopPoint}` : ''}${tail}", "${tail}"],
  ["engine-stop-next", "A stop says what to do next", "detail: [text(outcome.problem), stray, NEXT[run.next] ?? '']", "detail: [text(outcome.problem), stray, '']"],
  ["engine-stop-why", "A stop says its reason", "detail: [text(outcome.problem), stray, NEXT[run.next] ?? '']", "detail: [stray, NEXT[run.next] ?? '']"],
  ["engine-review-known", "A review to adjudicate is a next the inbox knows", " || next === 'adjudicate' ? next : null", " ? next : null"],
  ["engine-review-adjudicate-says", "It says to rule on each finding, and that nothing is approved", "adjudicate: 'Rule on each finding the review left. It is not approved.'", "adjudicate: ''"],
  ["engine-review-left", "A review that was not approved is headed by the findings it left", "run.next === 'adjudicate' ? `Not approved: ${count(", "false ? `Not approved: ${count("],
  ["engine-review-blocking", "How many of them block is said", "`, ${outcome.residualBlocking} blocking` : ''", "'' : ''"],
  ["engine-review-blocking-unknown", "How many block is not said when it is not known", "typeof outcome.residualBlocking === 'number' ? `", "true ? `"],
  ["engine-review-fresh", "An approval that does not stand is headed so", "run.next === 'fresh-review' && !run.stopPoint ? 'Not approved", "false ? 'Not approved"],
  ["engine-review-fresh-stop", "A review that stopped at a point is headed by it", "run.next === 'fresh-review' && !run.stopPoint ?", "run.next === 'fresh-review' ?"],
  ["engine-review-stray", "A stray artifact is shown with its path", "detail: [text(outcome.problem), stray, NEXT[run.next] ?? '']", "detail: [text(outcome.problem), NEXT[run.next] ?? '']"],
  ["engine-review-minors", "A complete review says the minor findings it left", "const done = n('residual') ?", "const done = false ?"],
  ["engine-unknown-next", "A next the inbox does not know needs the developer", "if (run.next === null && next) {", "if (false) {"],
  ["engine-unknown-next-why", "It keeps the reason the engine gave", "detail: [text(outcome.problem), \"The engine may be newer", "detail: [\"The engine may be newer"],
  ["engine-left-heads", "A brief that left part of its brief is headed so, not as a question", "if (run.what === 'stopped' && run.stopPoint === 'LEFT') {", "if (false) {"],
  ["engine-left-says", "It says what was left", "text(outcome.problem) && `Left: ${text(outcome.problem)}`", "''"],
  ["engine-unended-call", "A call the engine could not end is counted", "if (e.unended === true) run.unended.push(run.calls.find((c) => c.id === id)?.label ?? 'agent')", "void 0"],
  ["engine-unended-call-only-true", "Only unended true counts for a call", "if (e.unended === true) run.unended.push(run.calls.find", "if (e.unended) run.unended.push(run.calls.find"],
  ["engine-unended-call-label", "A call is named by its own label", "run.calls.find((c) => c.id === id)?.label ?? 'agent'", "run.calls[0]?.label ?? 'agent'"],
  ["engine-unended-call-unknown", "A call that is not open is named agent", "?.label ?? 'agent')", "?.label ?? '')"],
  ["engine-unended-step", "A step the engine could not end is counted", "if (e.unended === true) run.unended.push(text(e.name) || 'step')", "void 0"],
  ["engine-unended-step-only-true", "Only unended true counts for a step", "if (e.unended === true) run.unended.push(text(e.name)", "if (e.unended) run.unended.push(text(e.name)"],
  ["engine-unended-step-name", "A step with no name is called step", "text(e.name) || 'step'", "text(e.name) || ''"],
  ["engine-broke", "The engine's own break is a failure", "if (how === 'broke') return failure(", "if (false) return failure("],
  ["engine-broke-known", "A broke end is kept as it is", "how === 'interrupted' || how === 'unkept' || how === 'broke' ? how", "how === 'interrupted' || how === 'unkept' ? how"],
  ["engine-unkept", "A result that could not be kept is a failure", "if (how === 'unkept') return failure(", "if (false) return failure("],
  ["engine-unkept-known", "An unkept end is kept as it is", "how === 'interrupted' || how === 'unkept' ||", "how === 'interrupted' ||"],
  ["engine-end-opening", "The engine's own opening words are taken off the headline", "text(e.error).startsWith(opening) ? text(e.error).slice(opening.length) : text(e.error)", "text(e.error)"],
  ["engine-end-detail", "The whole error is the detail of a break", "`The engine broke: ${why('the engine broke: ')}`, text(e.error))", "`The engine broke: ${why('the engine broke: ')}`, '')"],
  ["engine-end-no-reason", "An end with no error says so", "|| 'no reason given'\n  if (how === 'broke')", "|| ''\n  if (how === 'broke')"],
  ["engine-end-not-known", "An end this inbox does not know is said so", "if (!KNOWN_ENDS.has(how)) return failure(", "if (false) return failure("],
  ["engine-end-not-said", "An end with no how says so", "how ? `Ended in a way this inbox does not know: ${literalLine(how, 80)}` : 'Ended without saying how'", "`Ended in a way this inbox does not know: ${literalLine(how, 80)}`"],
  ["engine-end-newer", "An end this inbox does not know says the engine may be newer", "[text(e.error), \"The engine may be newer than the inbox. Read the run's journal.\"]", "[text(e.error)]"],
  ["engine-unended-asks", "What the engine could not end always needs the developer", "if (run.unended.length === 0) return end", "return end"],
  ["engine-unended-paragraph", "An end that asks keeps its kind and gets the paragraph", "detail: [end.need.detail, paragraph].filter(Boolean)", "detail: [end.need.detail].filter(Boolean)"],
  ["engine-unended-paragraph-kept", "An end that asks keeps its headline", "need: { ...end.need, detail:", "need: { ...end.need, headline: 'x', detail:"],
  ["engine-unended-quiet", "An end that asked nothing becomes a failure", "headline, detail: paragraph, agent: null }, said: headline }", "headline, detail: paragraph, agent: null }, said: end.said }"],
  ["engine-unended-count", "Several processes are counted", "run.unended.length === 1 ? 'one process' :", "true ? 'one process' :"],
  ["engine-unended-labels", "The paragraph names what was left, in order", "${run.unended.join(', ')}", "${run.unended.slice(0, 1).join(', ')}"],
  ["engine-unended-clear", "The paragraph gives the command that shows the checkout", "npm run engine -- clear ${id}", "npm run engine -- clear"],
  // A Codex thread the developer opened by hand
  ['thread-routed', "A thread's facts go by the thread's rules", 'default:\n      thread(s, lane, e, at)', 'default:\n      break'],
  ['thread-marked', 'Every fact of a thread says it is one', 'lane.thread = true\n\n  // The open question', '\n  // The open question'],
  ['thread-context-marked', "A thread's context says it is a thread", 'lane.thread = true\n        if (!s.cwd)', 'if (!s.cwd)'],
  ['thread-folder', 'A thread sits in the folder it was opened in', 's.cwd = text(e.cwd) || s.cwd', 'void 0'],
  ['thread-context-folder', 'With its opening gone, a context gives the folder', 'if (!s.cwd) s.cwd = text(e.cwd) || null', 'void 0'],
  ['thread-context-folder-unknown', 'A context gives the folder only when none is known', 'if (!s.cwd) s.cwd = text(e.cwd) || null', 's.cwd = text(e.cwd) || null'],
  ['thread-mode', 'Its approval policy is kept', 'if (text(e.mode)) s.permissionMode = text(e.mode)', 'void 0'],
  ['thread-repo', 'The repository its roots name is kept', 'lane.repo = text(e.repo) || lane.repo', 'void 0'],
  ['thread-branch', 'The branch it was opened on is kept', 'lane.branch = text(e.branch) || lane.branch', 'void 0'],
  ['thread-parent', 'A helper knows the thread that started it', 'lane.parent = text(e.parent) || null', 'void 0'],
  ['thread-name-title', 'A helper is titled by its name', 'if (text(e.name)) s.title = text(e.name)', 'void 0'],
  ['thread-turn-works', 'A turn that starts puts the thread to work', "case 'turn_started':\n      s.status = 'working'", "case 'turn_started':"],
  ['thread-turn-opens', 'A turn that starts is open', "s.status = 'working'\n      lane.open = true\n      s.need = null", "s.status = 'working'\n      s.need = null"],
  ['thread-turn-clears-need', 'A new turn clears what was asked of the developer', 'lane.open = true\n      s.need = null\n      lane.asked = null', 'lane.open = true\n      lane.asked = null'],
  ['thread-turn-clears-question', 'A new turn drops the open question', 's.need = null\n      lane.asked = null\n      lane.tool = null', 's.need = null\n      lane.tool = null'],
  ['thread-turn-clears-tool', 'A new turn drops the last tool', 'lane.tool = null\n      s.turnStartedAt = at', 's.turnStartedAt = at'],
  ['thread-turn-clock', 'Time at work runs from the start of each turn', 'lane.tool = null\n      s.turnStartedAt = at', 'lane.tool = null\n      s.turnStartedAt = s.turnStartedAt || at'],
  ['thread-prompt-kept', 'What the developer said is kept', 'if (prompt) s.lastPrompt = clip(prompt, 8000)', 'void 0'],
  ['thread-prompt-empty', 'A message with no words keeps the one before', 'if (prompt) s.lastPrompt = clip(prompt, 8000)', 's.lastPrompt = clip(prompt, 8000)'],
  ['thread-prompt-count', 'Each message of the developer is a turn', 's.turns += 1\n      s.lastPromptAt = at', 's.lastPromptAt = at'],
  ['thread-prompt-at', 'When the developer wrote is kept', 's.turns += 1\n      s.lastPromptAt = at', 's.turns += 1'],
  ['thread-title', 'A thread is titled by what the developer said', 'if (!s.title) s.title = threadTitle(prompt)', 'void 0'],
  ['thread-title-first', 'Only the first message titles it', 'if (!s.title) s.title = threadTitle(prompt)', 's.title = threadTitle(prompt)'],
  ['thread-title-files', 'Attached files are not its title', "prompt.startsWith('# Files mentioned by the user') ? /^## My request.*$/m.exec(prompt) : null", 'null'],
  ['thread-title-files-only', 'The request heading counts only under the files heading', "prompt.startsWith('# Files mentioned by the user') ?", 'true ?'],
  ['thread-message-answers', 'An ordinary message clears an open question', 'if (lane.asked) answered()', 'void 0'],
  ['thread-asked-raises', 'A question needs the developer', "s.need = { kind: 'question', since: at, headline: title ?", "s.need = null && { kind: 'question', since: at, headline: title ?"],
  ['thread-asked-waits', 'A thread with a question open is waiting', "agent: null }\n      s.status = 'waiting'\n      break\n    }\n\n    // A reply", 'agent: null }\n      break\n    }\n\n    // A reply'],
  ['thread-asked-id', 'The open question is remembered', 'lane.asked = { id: text(e.id), title }', 'void 0'],
  ['thread-asked-more', 'Further questions are counted in the headline', 'questions.length > 1 ?', 'false ?'],
  ['thread-asked-options', 'The options are listed', 'q.options.map((o) => `- ${text(o)}`)', '[]'],
  ['thread-answer-by-id', 'Only a reply to the open question answers it', '&& e.ids.includes(lane.asked.id)) answered()', ') answered()'],
  ['thread-answer-time', 'A reply moves when the developer last wrote', "case 'answered':\n      s.lastPromptAt = at", "case 'answered':"],
  ['thread-answer-forgets', 'An answered question is no longer open', 'lane.asked = null\n    s.need = null', 's.need = null'],
  ['thread-answer-clears', 'An answer clears the need', 'lane.asked = null\n    s.need = null', 'lane.asked = null'],
  ['thread-answer-resumes', 'An answer puts the thread back to work', "lane.asked = null\n    s.need = null\n    s.status = 'working'", 'lane.asked = null\n    s.need = null'],
  ['thread-end-closes', "A turn's end closes it", 'lane.open = false\n      s.lastMessageAt = at', 's.lastMessageAt = at'],
  ['thread-end-keeps-session', "A turn's end does not end the thread", 'lane.open = false\n      s.lastMessageAt = at', 'lane.open = false\n      s.ended = true\n      s.lastMessageAt = at'],
  ['thread-end-message-at', 'When Codex last spoke is kept', 's.lastMessageAt = at\n      s.lastMessage = message ?', 's.lastMessage = message ?'],
  ['thread-end-message', 'What Codex said last is kept', 's.lastMessage = message ? clip(message, 24000) : null\n      counted()', 's.lastMessage = null\n      counted()'],
  ['thread-end-turn', "A turn's end is the developer's move", 's.need = turnEnd(message, at)\n        // A question', "s.need = { ...turnEnd(message, at), kind: 'question' }\n        // A question"],
  ['thread-end-asks-question', 'A question still open is what the end asks', 'if (lane.asked?.title) s.need.ask = lane.asked.title', 'void 0'],
  ['thread-end-forgets', "A turn's end leaves no question open", "lane.asked = null\n      s.status = 'waiting'", "s.status = 'waiting'"],
  ['thread-end-waits', 'A turn that ended is waiting on the developer', "lane.asked = null\n      s.status = 'waiting'", 'lane.asked = null'],
  ['thread-error', 'A turn that ends on an error is a failure', 'if (error) {\n        s.need', 'if (false) {\n        s.need'],
  ['thread-tokens', 'The tokens so far are kept', "if (typeof e.tokens === 'number') lane.tokens = e.tokens", 'void 0'],
  ['thread-tokens-kept', 'A count not heard keeps the last', "if (typeof e.tokens === 'number') lane.tokens = e.tokens", 'lane.tokens = e.tokens as number'],
  ['thread-end-tokens', "A turn's end takes the count", 'counted()\n      if (error)', 'if (error)'],
  ['thread-stop-tokens', 'A stop takes the count', 'lane.asked = null\n      counted()', 'lane.asked = null'],
  ['thread-stop-closes', 'A stop closes the turn', "case 'turn_stopped':\n      lane.open = false", "case 'turn_stopped':"],
  ['thread-stop-idle', 'A stopped thread is idle', "lane.open = false\n      s.status = 'idle'", "lane.open = false\n      s.status = 'waiting'"],
  ['thread-stop-clears-need', 'A stop leaves no need', "s.status = 'idle'\n      s.need = null", "s.status = 'idle'"],
  ['thread-stop-clears-question', 'A stop drops the open question', 's.need = null\n      lane.asked = null\n      counted()', 's.need = null\n      counted()'],
  ['thread-tool', 'The last tool it ran is kept', 'lane.tool = text(e.tool) || lane.tool', 'void 0'],
  ['thread-tool-kept', 'An empty tool keeps the one known', 'lane.tool = text(e.tool) || lane.tool', 'lane.tool = text(e.tool)'],
  ['thread-lane-open-start', "A lane's turn is open from its start", "case 'start':\n      lane.open = true", "case 'start':"],
  ['thread-lane-open-task', "A lane's task opens its turn", "lane.open = true\n      break\n\n    case 'tool':", "break\n\n    case 'tool':"],
  ['thread-lane-closes', "A lane's complete task closes its turn", "s.status = error ? 'waiting' : 'idle'\n      lane.open = false", "s.status = error ? 'waiting' : 'idle'"],
].map(([id, rule, find, replace, accept]) => ({ id, rule, find, replace, accept }))

const args = process.argv.slice(2)
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null
const full = args.includes('--full')
const jobsArg = args.includes('--jobs') ? Number(args[args.indexOf('--jobs') + 1]) : Math.min(os.availableParallelism(), 4)
if (!Number.isInteger(jobsArg) || jobsArg < 1) {
  console.error('--jobs wants a whole number of at least 1')
  process.exit(2)
}

if (args.includes('--list')) {
  for (const m of MUTANTS) console.log(`${m.id.padEnd(26)} ${m.rule}${m.accept ? `  (accepted: ${m.accept})` : ''}`)
  process.exit(0)
}

const NODE = process.execPath
const NODE_FLAGS = ['--disable-warning=ExperimentalWarning']
// A test file that hangs counts as a failure, so the mutant is killed, after this long.
const FILE_TIMEOUT_MS = 120_000

const chosen = only ? MUTANTS.filter((m) => m.id.startsWith(only)) : MUTANTS
const started = Date.now()

// The source is read from the real tree, line endings made plain, and each find checked before
// anything runs.
const source = fs.readFileSync(path.join(root, TARGET), 'utf8').replaceAll('\r\n', '\n')
const stale = new Map()
const runnable = []
for (const m of chosen) {
  const count = source.split(m.find).length - 1
  if (count === 1) runnable.push(m)
  else stale.set(m, count)
}

// One copy per worker of what the tests need: the server, the page's wording helpers (tested from
// server/test, plain modules), the engine, the conductor, the atlas and the conversations (a test may import them), and the wire with the records it
// uses (the server starts it as a process).
const jobs = Math.max(1, Math.min(jobsArg, runnable.length))
fs.mkdirSync(mutantsDir, { recursive: true })
for (const d of fs.readdirSync(mutantsDir)) if (/^work(-\d+)?$/.test(d)) fs.rmSync(path.join(mutantsDir, d), { recursive: true, force: true })
const copies = Array.from({ length: jobs }, (_, i) => path.join(mutantsDir, `work-${i}`))
for (const dir of copies) {
  fs.mkdirSync(dir, { recursive: true })
  for (const sub of ['server', 'web/src', 'engine', 'wire', 'records', 'conductor', 'atlas', 'talk']) fs.cpSync(path.join(root, sub), path.join(dir, sub), { recursive: true })
  // The copy has no package.json of its own; without this Node would not treat .ts as modules.
  fs.writeFileSync(path.join(dir, 'package.json'), '{ "type": "module" }\n')
  fs.writeFileSync(path.join(dir, TARGET), source)
}

/** The files under the given folders of dir (relative, forward slashes) that pass `keep`. */
function listFiles(dir, folders, keep) {
  const found = []
  const walk = (d) => {
    for (const e of fs.readdirSync(path.join(dir, d), { withFileTypes: true })) {
      const rel = `${d}/${e.name}`
      if (e.isDirectory()) walk(rel)
      else if (keep(e.name)) found.push(rel)
    }
  }
  for (const f of folders) walk(f)
  return found.sort()
}

// A package loaded by its name: from 'vite', import('vite'), or load('vite') as the page's tests have it.
const PACKAGE = /(?:\bfrom\s*|\bimport\s*\(?\s*|\bload\s*\(\s*)['"](?!node:)@?[a-z][\w./-]*['"]/

/**
 * The test files that reach the reducer and load no package: those that import it, or import a module that does, by
 * any chain of relative imports (static, dynamic or re-export). Read from the unmutated copy.
 * The files that import it directly come first, the likeliest to fail first.
 */
function reaching(dir, tests) {
  const importers = new Map() // a module -> the files that import it
  for (const f of listFiles(dir, ['server', 'web/src', 'engine'], (n) => /\.(ts|mjs|js)$/.test(n))) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8')
    for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1]))
      if (!importers.has(target)) importers.set(target, new Set())
      importers.get(target).add(f)
    }
  }
  const seen = new Set([TARGET])
  const queue = [TARGET]
  while (queue.length) for (const f of importers.get(queue.shift()) ?? []) if (!seen.has(f)) (seen.add(f), queue.push(f))
  const hit = tests.filter((t) => seen.has(t) && !PACKAGE.test(fs.readFileSync(path.join(dir, t), 'utf8')))
  const direct = importers.get(TARGET) ?? new Set()
  return [...hit.filter((t) => direct.has(t)), ...hit.filter((t) => !direct.has(t))]
}

const allTests = listFiles(copies[0], ['server/test'], (n) => n.endsWith('.test.ts'))
const narrow = reaching(copies[0], allTests)
const chosenTests = full || narrow.length === 0 ? allTests : narrow
console.log(`${jobs} worker${jobs === 1 ? '' : 's'}, ${chosenTests.length} of ${allTests.length} server test files per mutant${full ? ' (--full)' : ': ' + chosenTests.map((t) => t.replace('server/test/', '')).join(' ')}`)

// The baseline: the test files a mutant is run on, in the first copy. The others do not touch the
// reducer or need a package, and the Tests job runs them.
const base = spawnSync(NODE, [...NODE_FLAGS, '--test', '--test-reporter=spec', ...chosenTests], { cwd: copies[0], encoding: 'utf8' })
if (base.status !== 0) {
  const at = base.stdout.indexOf('failing tests:')
  console.error((at === -1 ? base.stdout + base.stderr : base.stdout.slice(at)).slice(0, 4000))
  console.error('The tests fail before any mutant is applied. Fix that first.')
  process.exit(1)
}

/** Runs one test file; resolves true when it passes. */
function runFile(cwd, file) {
  return new Promise((resolve) => {
    const child = spawn(NODE, [...NODE_FLAGS, file], { cwd, stdio: 'ignore', windowsHide: true })
    const timer = setTimeout(() => child.kill('SIGKILL'), FILE_TIMEOUT_MS)
    child.on('error', () => (clearTimeout(timer), resolve(false)))
    child.on('exit', (code) => (clearTimeout(timer), resolve(code === 0)))
  })
}

// What came of each mutant, true when a test failed. Lines are printed in list order as the ones
// before them are known.
const outcome = new Map()
let next = 0
let printed = 0
function flush() {
  while (printed < chosen.length) {
    const m = chosen[printed]
    if (stale.has(m)) console.log(`stale     ${m.id}  (find matches ${stale.get(m)} times)`)
    else if (!outcome.has(m)) return
    else if (outcome.get(m)) console.log(`killed    ${m.id}`)
    else if (m.accept) console.log(`accepted  ${m.id}  (${m.accept})`)
    else console.log(`SURVIVED  ${m.id}  ${m.rule}`)
    printed += 1
  }
}
flush()

async function worker(dir) {
  const target = path.join(dir, TARGET)
  let order = [...chosenTests]
  while (next < runnable.length) {
    const m = runnable[next++]
    fs.writeFileSync(target, source.replace(m.find, () => m.replace))
    let killed = false
    for (const [i, f] of order.entries()) {
      if (await runFile(dir, f)) continue
      killed = true
      order = [f, ...order.slice(0, i), ...order.slice(i + 1)]
      break
    }
    outcome.set(m, killed)
    flush()
  }
  fs.writeFileSync(target, source)
}
await Promise.all(copies.map(worker))

const survived = runnable.filter((m) => !outcome.get(m) && !m.accept)
const accepted = runnable.filter((m) => !outcome.get(m) && m.accept)
const killed = runnable.filter((m) => outcome.get(m)).length
console.log(`\n${chosen.length} mutants: ${killed} killed, ${accepted.length} accepted, ${survived.length} survived, ${stale.size} stale`)
if (survived.length) console.log(`No test holds: ${survived.map((m) => m.id).join(', ')}`)
console.log(`${Math.round((Date.now() - started) / 1000)} s`)
process.exit(survived.length || stale.size ? 1 : 0)
