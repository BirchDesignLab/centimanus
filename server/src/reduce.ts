import { backgroundTasks, describePlan, describeQuestion, describeTool, isWake, wakeEnded } from './describe.ts'
import { clip, firstLine, lastLine } from './text.ts'
import type { CodexLane, EngineRun, HookEvent, Need, NeedKind, SessionState } from './types.ts'

// Bump when the rules below change: the store then replays its journal through them.
// 7: a run the engine ended with a reason (a window, a taken checkout) is a failure, not the developer's end.
// 8: a brief stopped at LEFT (#110) is headed as one that left part of its brief, with what it left as the detail.
// 9: Codex threads opened by hand have rules of their own, and a lane says whether its turn is open.
// 10: a branch review's outcomes (12-23-26): findings left to adjudicate, an approval without its artifact,
//     a stray artifact; and a next this inbox does not know asks for the developer.
// 11: what a run's launch was to do once it is complete is kept.
// 12: a run's end by the engine's own break or an unkept result is a failure, an end this inbox does not know is said
//     so, and what the engine could not end (a call or a step left running) always needs the developer.
export const REDUCER_VERSION = 12

const text = (v: unknown): string => (typeof v === 'string' ? v : '')

export function fresh(id: string, at: number): SessionState {
  return {
    id,
    cwd: null,
    transcriptPath: null,
    title: null,
    model: null,
    permissionMode: null,
    status: 'idle',
    need: null,
    seenAt: 0,
    snoozeUntil: 0,
    forgottenAt: 0,
    lastPrompt: null,
    lastPromptAt: 0,
    lastMessage: null,
    lastMessageAt: 0,
    firstEventAt: at,
    lastEventAt: at,
    lastEvent: '',
    events: 0,
    turns: 0,
    turnStartedAt: 0,
    subagents: 0,
    background: [],
    backgroundIds: [],
    ended: false,
    endReason: null,
    engine: null,
    codex: null,
  }
}

// One session's state after one more event. Pure: the same journal always gives the same state.
//
// Every signal here is the vendor's own (a hook event), never a guess from output text. The order
// and fields were taken from real runs: see scripts/probes/README.md.
export function reduce(prev: SessionState | undefined, e: HookEvent, at: number): SessionState {
  const s: SessionState = prev ? { ...prev, need: prev.need ? { ...prev.need } : null, background: [...prev.background], backgroundIds: [...(prev.backgroundIds ?? [])] } : fresh(e.session_id, at)
  const name = e.hook_event_name

  // The developer's own marks on a row. They say nothing about the session itself.
  if (name === 'Inbox.Seen') return { ...s, seenAt: at }
  if (name === 'Inbox.Unseen') return { ...s, seenAt: 0 }
  if (name === 'Inbox.Snooze') return { ...s, snoozeUntil: typeof e.until === 'number' ? e.until : 0 }
  if (name === 'Inbox.Forget') return { ...s, forgottenAt: at }

  // A line of an engine run's own journal. The run is one session, and its rules are its own.
  if (name.startsWith('Engine.')) return engine(s, e, at)
  // A fact of a Codex lane's own rollout. The lane is one session, and its rules are its own.
  if (name.startsWith('Codex.')) return codex(s, e, at)

  // The desktop app's own helper. A few seconds after each turn it guesses the next prompt, and
  // that reports as a SubagentStop with an empty agent_type and no SubagentStart before it. It is
  // journaled and says nothing about the session. Seen in a real desktop session, 11-21-26.
  if (name === 'SubagentStop' && !text(e.agent_type)) return s

  // Null on the main thread, else the subagent the event came from.
  const agent = text(e.agent_id) || null
  s.lastEventAt = at
  s.lastEvent = name
  s.events += 1
  s.forgottenAt = 0
  if (!s.cwd && text(e.cwd)) s.cwd = text(e.cwd)
  if (!agent && text(e.transcript_path)) s.transcriptPath = text(e.transcript_path)
  if (!agent && text(e.permission_mode)) s.permissionMode = text(e.permission_mode)
  if (text(e.session_title)) s.title = text(e.session_title)

  const raise = (kind: NeedKind, headline: string, detail: string, extra: Partial<Need> = {}): void => {
    const old = s.need
    const same = old !== null && old.kind === kind && old.agent === agent && old.headline === headline
    const need: Need = { kind, headline, detail, agent, ...extra, since: same ? old.since : at }
    if (same && old.provisional === false) need.provisional = false
    s.need = need
    s.status = 'waiting'
  }

  // The stopped agent got its answer and moved on.
  const settle = (tool?: string): void => {
    const n = s.need
    if (!n || n.agent !== agent) return
    if (n.kind !== 'permission' && n.kind !== 'question' && n.kind !== 'plan') return
    if (tool && n.tool && n.tool !== tool) return
    s.need = null
    s.status = 'working'
  }

  // Work on the main thread after a stop: the turn went on by itself.
  const stir = (): void => {
    if (agent || s.status === 'working') return
    if (s.need && s.need.kind !== 'turn_end') return
    s.need = null
    s.status = 'working'
    s.ended = false
  }

  switch (name) {
    case 'SessionStart':
      if (agent) break
      s.ended = false
      s.endReason = null
      if (text(e.model)) s.model = text(e.model)
      break

    case 'UserPromptSubmit': {
      if (agent) break
      const prompt = text(e.prompt)
      s.ended = false
      s.endReason = null
      s.status = 'working'
      s.turnStartedAt = at
      if (s.need && s.need.agent === null) s.need = null
      if (s.need) s.status = 'waiting'
      // A background task reporting back arrives as a prompt too. It starts a turn, but it is not
      // something the developer said.
      // A wake that says a task ended takes it out of what was left running. Without this a
      // finished workflow stays listed until the next turn ends.
      const ended = wakeEnded(prompt)
      const gone = ended === null ? -1 : s.backgroundIds.indexOf(ended)
      if (gone >= 0) {
        s.background.splice(gone, 1)
        s.backgroundIds.splice(gone, 1)
      }
      if (!isWake(prompt)) {
        s.turns += 1
        s.lastPrompt = clip(prompt, 8000)
        s.lastPromptAt = at
      }
      break
    }

    case 'PreToolUse': {
      const tool = text(e.tool_name)
      if (tool === 'AskUserQuestion') {
        const d = describeQuestion(e.tool_input)
        raise('question', d.headline, d.detail, { tool })
      } else if (tool === 'ExitPlanMode') {
        const d = describePlan(e.tool_input)
        raise('plan', d.headline, d.detail, { tool })
      } else stir()
      break
    }

    case 'PermissionRequest': {
      const tool = text(e.tool_name)
      if (tool === 'AskUserQuestion') {
        const d = describeQuestion(e.tool_input)
        raise('question', d.headline, d.detail, { tool })
      } else if (tool === 'ExitPlanMode') {
        const d = describePlan(e.tool_input)
        raise('plan', d.headline, d.detail, { tool })
      } else {
        const d = describeTool(tool, e.tool_input)
        raise('permission', d.headline, d.detail, { tool, provisional: true })
      }
      break
    }

    case 'PermissionDenied':
      settle(text(e.tool_name) || undefined)
      break

    case 'PostToolUse':
    case 'PostToolUseFailure':
      settle(text(e.tool_name) || undefined)
      stir()
      break

    // Every call in the batch came back, allowed or refused.
    case 'PostToolBatch':
      settle()
      stir()
      break

    case 'Notification': {
      const type = text(e.notification_type)
      const message = text(e.message)
      if (type === 'permission_prompt') {
        // The vendor's own word that a prompt has been sitting unanswered.
        const n = s.need
        if (n && (n.kind === 'permission' || n.kind === 'question' || n.kind === 'plan')) n.provisional = false
        else raise('permission', message || 'Waiting for your permission', message, { provisional: false })
      } else if (type === 'elicitation_dialog' || type === 'elicitation_url_dialog') {
        raise('question', message || 'A connected tool is asking for input', message, { tool: 'elicitation' })
      } else if (type === 'elicitation_complete' || type === 'elicitation_response') {
        if (s.need && s.need.tool === 'elicitation') {
          s.need = null
          s.status = 'working'
        }
      } else if (type === 'agent_needs_input') {
        raise('question', message || 'An agent needs your input', message, { tool: 'agent' })
      }
      // idle_prompt, auth, quota and plugin notices are kept in the journal and change nothing:
      // Stop already says the turn ended, and says it sooner.
      break
    }

    case 'Stop': {
      if (agent) break
      const message = text(e.last_assistant_message)
      const running = backgroundTasks(e.background_tasks)
      s.lastMessage = message ? clip(message, 24000) : null
      s.lastMessageAt = at
      s.background = running.slice(0, 8).map((t) => `${t.type}: ${t.description}`)
      s.backgroundIds = running.slice(0, 8).map((t) => t.id)
      // An agent or workflow left running reports back and the turn goes on by itself, so nothing
      // is the developer's yet. A shell may be a server that never ends, so it holds nothing open.
      if (running.some((t) => t.type !== 'shell')) {
        if (s.need && s.need.agent === null) s.need = null
        s.status = s.need ? 'waiting' : 'working'
        break
      }
      s.need = turnEnd(message, at)
      s.status = 'waiting'
      break
    }

    case 'StopFailure': {
      if (agent) break
      const error = text(e.error) || 'unknown'
      s.need = {
        kind: 'failure',
        since: at,
        headline: `Stopped on an error: ${error.replaceAll('_', ' ')}`,
        detail: [text(e.error_details), text(e.last_assistant_message)].filter(Boolean).join('\n\n'),
        agent: null,
      }
      s.status = 'waiting'
      break
    }

    case 'SubagentStart':
      s.subagents += 1
      break

    case 'SubagentStop':
      s.subagents = Math.max(0, s.subagents - 1)
      break

    case 'SessionEnd':
      if (agent) break
      s.ended = true
      s.endReason = text(e.reason) || null
      s.subagents = 0
      s.background = []
      s.backgroundIds = []
      // Nobody is left to answer a stopped agent. What it said at the end still stands.
      if (s.need && s.need.kind !== 'turn_end' && s.need.kind !== 'failure') s.need = null
      if (!s.need) s.status = 'idle'
      break
  }

  return s
}

// The developer's move at the end of a turn: what was said first, and its closing line when that
// asks something. Claude's turns and a Codex thread's alike.
function turnEnd(message: string, at: number): Need {
  const headline = message ? firstLine(message) : 'Finished its turn'
  const tail = message ? lastLine(message) : ''
  const need: Need = { kind: 'turn_end', since: at, headline, detail: '', agent: null }
  if (tail.endsWith('?') && tail !== headline) need.ask = tail
  return need
}

// ---------- a run the engine started ----------
//
// The events are the lines of the run's own journal (the engine's shapes: engine/src/journal.ts
// and the plan's table), journaled under names that begin `Engine.`. A run is one row: it is at
// work from its start to its end, and its end says how it ended and, when a reader knew the
// script, what that means and what to do next. Nothing here is taken from an agent's words.

const freshRun = (): EngineRun => ({ script: null, repo: null, cap: null, then: null, attempts: 0, how: null, what: null, next: null, stopPoint: null, stoppedTask: null, task: null, calls: [], unended: [], sessions: [] })
const label = (v: unknown): string | null => (typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : null)
const bag = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {})
const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

// What the developer does about a result that is not simply done.
const NEXT: Record<string, string> = {
  answer: 'Answer it: run again with the same args and every answer so far, this one added.',
  rule: 'Rule on what is parked.',
  'new-wave': 'Start a new wave from the returned head and the carried lines.',
  'fresh-review': 'Run a fresh review. It is paid for again and can end the same way: if it does with the branch as it is, look at how the review is set up.',
  adjudicate: 'Rule on each finding the review left. It is not approved.',
}

function engine(prev: SessionState, e: HookEvent, at: number): SessionState {
  const s = prev
  const run: EngineRun = s.engine ? { ...s.engine, calls: s.engine.calls.map((c) => ({ ...c })), unended: [...(s.engine.unended ?? [])], sessions: [...s.engine.sessions] } : freshRun()
  s.engine = run
  s.lastEventAt = at
  s.lastEvent = e.hook_event_name
  s.events += 1
  s.forgottenAt = 0
  const id = `${text(e.key)}#${typeof e.attempt === 'number' ? e.attempt : 1}`

  switch (e.hook_event_name.slice('Engine.'.length)) {
    case 'run_start': {
      const script = text(e.script).split(/[\\/]/).pop() ?? ''
      run.script = script || null
      run.cap = typeof e.cap === 'number' ? e.cap : null
      // `launch` as engine/src/main.ts writes it: `review` is there with --then pr alone, `goesOn` with any --then.
      run.then = text(bag(e.launch).review) ? 'pr' : bag(e.launch).goesOn === true ? 'not said' : null
      if (text(e.cwd)) s.cwd = text(e.cwd)
      s.title = script || 'An engine run'
      s.status = 'working'
      s.ended = false
      s.turnStartedAt = at
      break
    }

    case 'preflight_ok':
      run.repo = text(e.repo) || null
      break

    // What stopped it before it started is kept for the end to say.
    case 'preflight_failed':
      s.lastMessage = (Array.isArray(e.reasons) ? e.reasons : []).filter((r): r is string => typeof r === 'string').slice(0, 20).join('\n') || null
      break

    // The task at work is the one a workflow's args name, from its start to its end.
    case 'workflow_start':
      if (label(e.task) !== null) run.task = label(e.task)
      break
    case 'workflow_end':
      if (label(e.task) !== null && label(e.task) === run.task) run.task = null
      break

    // A paid call is written down before it is started. Until its end it is open: started, or
    // only reserved, which means it may have run.
    case 'agent_reserved':
      run.attempts += 1
      run.calls.push({ id, label: text(e.label) || 'agent', seat: text(e.seat), started: false })
      break
    case 'agent_start': {
      const call = run.calls.find((c) => c.id === id)
      if (call) call.started = true
      break
    }
    case 'agent_end':
      // A call the engine could not end (engine/src/runtime.ts): its process may still be running.
      if (e.unended === true) run.unended.push(run.calls.find((c) => c.id === id)?.label ?? 'agent')
      run.calls = run.calls.filter((c) => c.id !== id)
      break
    case 'step_end':
      if (e.unended === true) run.unended.push(text(e.name) || 'step')
      break

    // The seat's own session id. A hook session under it is this run's seat, not a row of its own.
    case 'agent_session':
      if (text(e.session) && !run.sessions.includes(text(e.session)) && run.sessions.length < 500) run.sessions.push(text(e.session))
      break

    case 'run_end': {
      const how = text(e.how)
      run.how = how === 'returned' || how === 'threw' || how === 'precondition' || how === 'capped' || how === 'interrupted' || how === 'unkept' || how === 'broke' ? how : 'threw'
      const end = unendedAdded(run, e.session_id, at, ended(run, e, at, s.lastMessage ?? '', how))
      s.ended = true
      s.endReason = run.how
      s.need = end.need
      s.lastMessage = end.said
      s.lastMessageAt = at
      s.status = s.need ? 'waiting' : 'idle'
      break
    }
  }
  return s
}

const KNOWN_ENDS = new Set(['returned', 'threw', 'precondition', 'capped', 'interrupted'])

// What the engine could not end always asks for the developer, whatever the end said.
function unendedAdded(run: EngineRun, id: string, at: number, end: { need: Need | null; said: string }): { need: Need | null; said: string } {
  if (run.unended.length === 0) return end
  const paragraph = `The engine could not end: ${run.unended.join(', ')}. Its checkout may still be held. See it with: npm run engine -- clear ${id}`
  if (end.need) return { ...end, need: { ...end.need, detail: [end.need.detail, paragraph].filter(Boolean).join('\n\n') } }
  const headline = `${end.said}, but ${run.unended.length === 1 ? 'one process' : `${run.unended.length} processes`} may still be running`
  return { need: { kind: 'failure', since: at, headline, detail: paragraph, agent: null }, said: headline }
}

// The first line with words in it, as written and cut at max: a filename, an error code or an ending's name keeps its punctuation.
function literalLine(s: string, max: number): string {
  const first = s.split(/\r\n|\r|\n/).map((l) => l.trim()).find((l) => l !== '') ?? ''
  return first.length <= max ? first : `${first.slice(0, max - 1).trimEnd()}…`
}

// What a run's end asks of the developer, and what it says. Returned is not passed: only a reader
// that knew the script says complete, and a script with no reader is only said to have returned.
function ended(run: EngineRun, e: HookEvent, at: number, reasons: string, how: string): { need: Need | null; said: string } {
  const failure = (headline: string, detail: string): { need: Need; said: string } => ({ need: { kind: 'failure', since: at, headline, detail, agent: null }, said: headline })
  // The engine's own words for these two (engine/src/runtime.ts RunEnd) are taken off the headline, not said twice.
  const why = (opening: string): string => literalLine(text(e.error).startsWith(opening) ? text(e.error).slice(opening.length) : text(e.error), 200) || 'no reason given'
  if (how === 'broke') return failure(`The engine broke: ${why('the engine broke: ')}`, text(e.error))
  if (how === 'unkept') return failure(`The script returned, but its result could not be kept: ${why("the script's result could not be kept: ")}`, text(e.error))
  if (!KNOWN_ENDS.has(how)) return failure(how ? `Ended in a way this inbox does not know: ${literalLine(how, 80)}` : 'Ended without saying how', [text(e.error), "The engine may be newer than the inbox. Read the run's journal."].filter(Boolean).join('\n\n'))
  if (run.how === 'precondition') return failure(`Stopped before it started: ${firstLine(reasons, 200) || 'no reason given'}`, reasons)
  if (run.how === 'threw') return failure(`The script failed: ${firstLine(text(e.error), 200) || 'no reason given'}`, text(e.error))
  if (run.how === 'capped') return failure(`Ended at its cap of ${count(run.cap ?? run.attempts, 'paid attempt', 'paid attempts')}`, 'The run was ended when it reached the cap it was given. Its script did not finish and returned nothing.')
  // The engine names a reason only when it ended the run itself (engine/src/runtime.ts); the developer's
  // Ctrl-C leaves none. A run the engine ended waits on the developer: to go on after a window resets,
  // or to see to a checkout that was taken.
  if (run.how === 'interrupted') {
    const reason = text(e.reason)
    return reason ? failure(`Ended by the engine: ${firstLine(reason, 200)}`, reason) : { need: null, said: 'Ended by the developer' }
  }

  const outcome = bag(e.outcome)
  const what = text(outcome.what)
  const next = text(e.next)
  run.what = what === 'complete' || what === 'parked' || what === 'stopped' ? what : null
  run.next = next === 'nothing' || next === 'answer' || next === 'rule' || next === 'new-wave' || next === 'fresh-review' || next === 'adjudicate' ? next : null
  run.stopPoint = text(outcome.stopPoint) || null
  run.stoppedTask = label(outcome.task)
  if (run.what === null) return { need: null, said: 'The script returned' }
  const n = (k: string): number => (typeof outcome[k] === 'number' ? (outcome[k] as number) : 0)
  // A newer engine may ask for something this inbox has no words for. That is said, never dropped.
  if (run.next === null && next) {
    const unknown = `Ended with a next step this inbox does not know: ${firstLine(next, 80)}`
    return { need: { kind: 'question', since: at, headline: unknown, detail: [text(outcome.problem), "The engine may be newer than the inbox. Read the run's result."].filter(Boolean).join('\n\n'), agent: null, tool: 'engine' }, said: unknown }
  }
  // The findings an approved review left are minor (engine/src/reader.ts): told, and nothing is asked.
  const done = n('residual') ? `Complete, with ${count(n('residual'), 'minor finding', 'minor findings')} left` : 'Complete'
  if (run.next === null || run.next === 'nothing') return { need: null, said: run.what === 'complete' ? done : `Ended ${run.what}` }

  const where = run.stoppedTask !== null ? `Task ${run.stoppedTask} ` : ''
  const parts = [n('questions') ? count(n('questions'), 'question', 'questions') : '', n('escalated') ? count(n('escalated'), 'escalation', 'escalations') : '', n('parked') ? `${n('parked')} parked` : ''].filter(Boolean)
  const tail = parts.length ? `: ${parts.join(', ')}` : ''
  // A brief whose seat said it left part of the brief (engine/src/reader.ts BRIEF_LEFT): not a question it asks.
  if (run.what === 'stopped' && run.stopPoint === 'LEFT') {
    const left = 'Returned with part of the brief not done'
    return { need: { kind: 'question', since: at, headline: left, detail: [text(outcome.problem) && `Left: ${text(outcome.problem)}`, 'Go on with it (continue, with an answer), or take what is done: its work is committed.'].filter(Boolean).join('\n\n'), agent: null, tool: 'engine' }, said: left }
  }
  // A review that was not approved, by its next: findings left after its one fix pass, or an approval that
  // does not stand. One that stopped at a point is headed by it, as any stop.
  const blocking = typeof outcome.residualBlocking === 'number' ? `, ${outcome.residualBlocking} blocking` : ''
  const review = run.next === 'adjudicate' ? `Not approved: ${count(n('residual'), 'finding', 'findings')} left${blocking}` : run.next === 'fresh-review' && !run.stopPoint ? 'Not approved: a fresh review is needed' : ''
  const stray = text(outcome.strayArtifact) && `The review reports a stray artifact, which stands for no approval. Delete it: ${text(outcome.strayArtifact)}`
  const headline = review ? review : run.what === 'parked' ? `${where}parked${tail}` : `${where}stopped${run.stopPoint ? ` at ${run.stopPoint}` : ''}${tail}`
  const sentence = headline.charAt(0).toUpperCase() + headline.slice(1)
  return { need: { kind: 'question', since: at, headline: sentence, detail: [text(outcome.problem), stray, NEXT[run.next] ?? ''].filter(Boolean).join('\n\n'), agent: null, tool: 'engine' }, said: sentence }
}

// ---------- a Codex lane ----------
//
// The events are facts from the rollout Codex writes for a `codex exec` (codex.ts, from a capture
// of 59 real rollouts: scripts/probes/codex-rollouts.mjs), journaled under names that begin
// `Codex.`. A lane is one row: at work from its start until its one task is complete. Whoever
// started it reads what it came to, so a lane that finished needs nobody; one that failed does.

const freshLane = (): CodexLane => ({ repo: null, branch: null, effort: null, tool: null, durationMs: null, thread: false, open: false, parent: null, asked: null, tokens: null })

// The brief's own heading, when it has one: "# Lane GN-A: ..." is a better title than its first line.
function heading(prompt: string): string | null {
  const m = /^#{1,3}\s+(.+)$/m.exec(prompt)
  return m && m[1] ? firstLine(m[1], 80) : null
}

function codex(prev: SessionState, e: HookEvent, at: number): SessionState {
  const s = prev
  const lane: CodexLane = s.codex ? { ...s.codex } : freshLane()
  s.codex = lane
  s.lastEventAt = at
  s.events += 1
  s.lastEvent = e.hook_event_name
  s.forgottenAt = 0

  switch (e.hook_event_name.slice('Codex.'.length)) {
    case 'start':
      lane.open = true
      if (text(e.cwd)) s.cwd = text(e.cwd)
      lane.repo = text(e.repo) || null
      lane.branch = text(e.branch) || null
      s.status = 'working'
      s.ended = false
      s.turnStartedAt = at
      break

    case 'context':
      if (text(e.model)) s.model = text(e.model)
      if (text(e.effort)) lane.effort = text(e.effort)
      // Only a thread's context says its folder and approval policy. The folder is taken when the
      // thread's opening is gone and no other is known.
      if (e.mode !== undefined) {
        lane.thread = true
        if (!s.cwd) s.cwd = text(e.cwd) || null
        if (text(e.mode)) s.permissionMode = text(e.mode)
      }
      break

    case 'prompt': {
      const prompt = text(e.prompt)
      s.lastPrompt = clip(prompt, 8000)
      s.lastPromptAt = at
      s.turns += 1
      s.title = heading(prompt) ?? (firstLine(prompt, 64) || null)
      break
    }

    case 'task_started':
      s.status = 'working'
      s.ended = false
      if (!s.turnStartedAt) s.turnStartedAt = at
      lane.open = true
      break

    case 'tool':
      if (text(e.tool)) lane.tool = text(e.tool)
      break

    case 'task_complete': {
      const message = text(e.message)
      const error = text(e.error)
      lane.durationMs = typeof e.durationMs === 'number' ? e.durationMs : null
      s.lastMessage = message ? clip(message, 24000) : null
      s.lastMessageAt = at
      s.ended = true
      s.endReason = error ? 'error' : 'complete'
      s.need = error ? { kind: 'failure', since: at, headline: `Codex stopped on an error: ${firstLine(error, 160)}`, detail: [error, message].filter(Boolean).join('\n\n'), agent: null } : null
      s.status = error ? 'waiting' : 'idle'
      lane.open = false
      break
    }

    // Every other fact is a thread's.
    default:
      thread(s, lane, e, at)
  }
  return s
}

// ---------- a Codex thread the developer opened ----------
//
// Facts of a thread's rollout (scripts/probes/codex-threads.mjs, 12-22-26), under names of their
// own. A thread is one row: at work while a turn runs, the developer's move when it ends. It does
// not end. A question it asks does not stop it, so it stands while the tools go on, until a reply, a
// message or the turn's end.

function thread(s: SessionState, lane: CodexLane, e: HookEvent, at: number): void {
  // A thread older than the journal keeps has lost its opening, so every fact says what it is.
  lane.thread = true

  // The open question has its answer.
  const answered = (): void => {
    lane.asked = null
    s.need = null
    s.status = 'working'
  }
  const counted = (): void => {
    if (typeof e.tokens === 'number') lane.tokens = e.tokens
  }

  switch (e.hook_event_name.slice('Codex.'.length)) {
    case 'opened':
      s.cwd = text(e.cwd) || s.cwd
      lane.repo = text(e.repo) || lane.repo
      lane.branch = text(e.branch) || lane.branch
      lane.parent = text(e.parent) || null
      // Only a helper has a name. What it was told cannot be read, so the name is its title.
      if (text(e.name)) s.title = text(e.name)
      break

    case 'turn_started':
      s.status = 'working'
      lane.open = true
      s.need = null
      lane.asked = null
      lane.tool = null
      s.turnStartedAt = at
      break

    case 'said': {
      const prompt = text(e.prompt)
      // A message of pictures alone has no words: what was said before stays.
      if (prompt) s.lastPrompt = clip(prompt, 8000)
      s.turns += 1
      s.lastPromptAt = at
      if (!s.title) s.title = threadTitle(prompt)
      if (lane.asked) answered()
      break
    }

    case 'asked': {
      const questions = (Array.isArray(e.questions) ? e.questions : []).map(bag)
      const title = firstLine(text(questions[0]?.title), 160)
      const more = questions.length > 1 ? ` (and ${questions.length - 1} more)` : ''
      const blocks = questions.map((q) => [text(q.title), ...(Array.isArray(q.options) ? q.options.map((o) => `- ${text(o)}`) : [])].join('\n'))
      lane.asked = { id: text(e.id), title }
      s.need = { kind: 'question', since: at, headline: title ? `${title}${more}` : 'Asked you a question', detail: clip(blocks.join('\n\n'), 12000), agent: null }
      s.status = 'waiting'
      break
    }

    // A reply to some other question changes nothing but when the developer last wrote.
    case 'answered':
      s.lastPromptAt = at
      if (lane.asked && Array.isArray(e.ids) && e.ids.includes(lane.asked.id)) answered()
      break

    case 'turn_ended': {
      const message = text(e.message)
      const error = text(e.error)
      lane.open = false
      s.lastMessageAt = at
      s.lastMessage = message ? clip(message, 24000) : null
      counted()
      if (error) {
        s.need = { kind: 'failure', since: at, headline: `Codex stopped on an error: ${firstLine(error, 160)}`, detail: [error, message].filter(Boolean).join('\n\n'), agent: null }
      } else {
        s.need = turnEnd(message, at)
        // A question still open is what the developer is asked.
        if (lane.asked?.title) s.need.ask = lane.asked.title
      }
      lane.asked = null
      s.status = 'waiting'
      break
    }

    case 'turn_stopped':
      lane.open = false
      s.status = 'idle'
      s.need = null
      lane.asked = null
      counted()
      break

    case 'ran':
      lane.tool = text(e.tool) || lane.tool
      break
  }
}

// What a thread is called: the first line of what the developer said. The app puts attached files
// first, under its own heading, and the developer's words after them under "## My request".
export function threadTitle(prompt: string, max = 64): string | null {
  const request = prompt.startsWith('# Files mentioned by the user') ? /^## My request.*$/m.exec(prompt) : null
  return firstLine(request ? prompt.slice(request.index + request[0].length) : prompt, max) || null
}
