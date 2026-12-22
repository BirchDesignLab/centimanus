import type { HookEvent, TrailKind } from './types.ts'
import { clip, firstLine, oneLine } from './text.ts'

type Bag = Record<string, unknown>

const bag = (v: unknown): Bag => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Bag) : {})
const text = (v: unknown): string => (typeof v === 'string' ? v : '')

// One line saying what a tool call would do, and the evidence behind it.
export function describeTool(tool: string, input: unknown): { headline: string; detail: string } {
  const i = bag(input)
  const s = (k: string) => text(i[k])
  switch (tool) {
    case 'Bash':
    case 'PowerShell':
      return { headline: `Run: ${oneLine(s('command'), 140)}`, detail: [s('description'), s('command')].filter(Boolean).join('\n\n') }
    case 'Write':
      return { headline: `Write ${s('file_path')}`, detail: clip(s('content'), 4000) }
    case 'Edit':
      return { headline: `Edit ${s('file_path')}`, detail: `${s('file_path')}\n\nremove:\n${clip(s('old_string'), 1500)}\n\nadd:\n${clip(s('new_string'), 1500)}` }
    case 'NotebookEdit':
      return { headline: `Edit notebook ${s('notebook_path')}`, detail: clip(s('new_source'), 3000) }
    case 'Read':
      return { headline: `Read ${s('file_path')}`, detail: s('file_path') }
    case 'WebFetch':
      return { headline: `Fetch ${s('url')}`, detail: [s('url'), s('prompt')].filter(Boolean).join('\n\n') }
    case 'WebSearch':
      return { headline: `Search the web: ${oneLine(s('query'), 120)}`, detail: s('query') }
    case 'Agent':
    case 'Task':
      return { headline: `Start an agent: ${oneLine(s('description') || s('subagent_type'), 120)}`, detail: clip(s('prompt'), 4000) }
    default: {
      const m = /^mcp__(.+?)__(.+)$/.exec(tool)
      const name = m ? `${m[1]}: ${m[2]}` : tool || 'a tool'
      return { headline: `Use ${name}`, detail: clip(JSON.stringify(input ?? {}, null, 2), 4000) }
    }
  }
}

// AskUserQuestion's input: { questions: [{ question, header, options: [{ label, description }] }] }
export function describeQuestion(input: unknown): { headline: string; detail: string } {
  const questions = Array.isArray(bag(input).questions) ? (bag(input).questions as unknown[]) : []
  const blocks = questions.map((q) => {
    const b = bag(q)
    const options = Array.isArray(b.options) ? (b.options as unknown[]) : []
    const lines = options.map((o) => {
      const ob = bag(o)
      return `  - ${text(ob.label)}${text(ob.description) ? `: ${text(ob.description)}` : ''}`
    })
    return [text(b.question), ...lines].filter(Boolean).join('\n')
  })
  const first = text(bag(questions[0]).question)
  return { headline: first ? oneLine(first, 160) : 'Asked you a question', detail: blocks.join('\n\n') }
}

export function describePlan(input: unknown): { headline: string; detail: string } {
  const plan = text(bag(input).plan)
  return { headline: plan ? `Plan ready: ${firstLine(plan, 120)}` : 'A plan is ready for your approval', detail: clip(plan, 12000) }
}

// A prompt the harness wrote, not the developer: a background task reporting back, a scheduled wake.
export function isWake(prompt: string): boolean {
  // With or without attributes: a subagent handing back arrives as <agent-message from="...">,
  // a finished background task as <task-notification>. Both seen in a real desktop session.
  return /^\s*<[a-z][\w-]*(\s[^>]*)?>/i.test(prompt)
}

// Which of the trail's kinds an event is. `prompt` matters only for UserPromptSubmit.
export function trailKind(event: string, agent: string | null, prompt = ''): TrailKind {
  if (agent || event === 'SubagentStart' || event === 'SubagentStop') return 'agent'
  if (event.startsWith('Inbox.')) return 'you'
  // A Codex lane's brief came from whoever started it, not from the developer at this page. A
  // thread's messages and answers are the developer's own.
  if (event.startsWith('Codex.')) {
    if (event === 'Codex.tool' || event === 'Codex.ran') return 'tool'
    if (event === 'Codex.said') return 'you'
    if (event === 'Codex.asked' || event === 'Codex.answered') return 'need'
    return event === 'Codex.agent' ? 'agent' : 'turn'
  }
  if (event === 'UserPromptSubmit') return isWake(prompt) ? 'turn' : 'you'
  if (event === 'Stop' || event === 'StopFailure' || event === 'SessionStart' || event === 'SessionEnd') return 'turn'
  // The hooks send PreToolUse and PostToolUse only for the tools that stop and wait.
  if (event === 'PermissionRequest' || event === 'PermissionDenied' || event === 'Notification' || event === 'PreToolUse' || event === 'PostToolUse' || event === 'PostToolUseFailure') return 'need'
  return 'tool'
}

// What woke the session, when the harness says so in a <summary>.
export function wakeSummary(prompt: string): string {
  const m = /<summary>([\s\S]*?)<\/summary>/.exec(prompt)
  const raw = m ? (m[1] ?? '') : prompt.replace(/<[^>]+>/g, ' ')
  return oneLine(raw.replaceAll('&gt;', '>').replaceAll('&lt;', '<').replaceAll('&quot;', '"').replaceAll('&amp;', '&'), 140)
}

export interface BackgroundTask {
  id: string
  type: string
  description: string
}

// The task a wake says has finished: its <task-id>, when its <status> is one of the three endings
// seen (completed, failed, killed, over 52 real wakes). The id is the one Stop gave the task in
// background_tasks, for a shell, a subagent and a workflow alike. Null for anything else.
export function wakeEnded(prompt: string): string | null {
  if (!/^\s*<task-notification>/.test(prompt)) return null
  const id = /<task-id>([^<]+)<\/task-id>/.exec(prompt)?.[1]?.trim()
  const status = /<status>([^<]*)<\/status>/.exec(prompt)?.[1]?.trim()
  return id && (status === 'completed' || status === 'failed' || status === 'killed') ? id : null
}

// Stop's background_tasks: [{ id, type: "shell" | "subagent" | ..., status, description }]
export function backgroundTasks(v: unknown): BackgroundTask[] {
  if (!Array.isArray(v)) return []
  return v
    .map((t) => bag(t))
    .filter((t) => text(t.status) === '' || text(t.status) === 'running')
    .map((t) => ({ id: text(t.id), type: text(t.type) || 'task', description: oneLine(text(t.description) || text(t.command), 120) }))
}

// One line for the trail: what this event was.
export function summarize(e: HookEvent): string {
  switch (e.hook_event_name) {
    case 'UserPromptSubmit': {
      const p = text(e.prompt)
      return isWake(p) ? `Woken: ${wakeSummary(p)}` : `You: ${firstLine(p, 140)}`
    }
    case 'PreToolUse':
    case 'PermissionRequest':
    case 'PermissionDenied':
    case 'PostToolUse':
    case 'PostToolUseFailure': {
      const tool = text(e.tool_name)
      if (tool === 'AskUserQuestion') return describeQuestion(e.tool_input).headline
      if (tool === 'ExitPlanMode') return describePlan(e.tool_input).headline
      return describeTool(tool, e.tool_input).headline
    }
    case 'PostToolBatch': {
      const calls = Array.isArray(e.tool_calls) ? (e.tool_calls as unknown[]) : []
      const names = calls.map((c) => text(bag(c).tool_name)).filter(Boolean)
      return names.length ? `Ran ${names.join(', ')}` : 'Ran a batch of tools'
    }
    case 'Notification':
      return [text(e.notification_type), text(e.message)].filter(Boolean).join(': ')
    case 'Stop':
    case 'SubagentStop':
      return firstLine(text(e.last_assistant_message), 140) || 'Finished'
    case 'StopFailure':
      return [text(e.error), text(e.error_details)].filter(Boolean).join(': ')
    case 'SubagentStart':
      return text(e.agent_type) || 'agent'
    case 'SessionStart':
      return text(e.source)
    case 'SessionEnd':
      return text(e.reason)
    case 'Codex.start':
      return ['Codex lane started', text(e.branch)].filter(Boolean).join(' on ')
    case 'Codex.context':
      return [text(e.model), text(e.effort)].filter(Boolean).join(' at ')
    case 'Codex.prompt':
      return `Brief: ${firstLine(text(e.prompt), 140)}`
    case 'Codex.task_started':
      return 'Codex at work'
    case 'Codex.task_complete':
    case 'Codex.turn_ended':
      return text(e.error) ? `Stopped on an error: ${firstLine(text(e.error), 140)}` : firstLine(text(e.message), 140) || 'Finished'
    case 'Codex.tool':
    case 'Codex.ran':
      return text(e.tool)
    case 'Codex.opened':
      return 'Codex thread opened'
    case 'Codex.turn_started':
      return 'Turn started'
    case 'Codex.said':
      return text(e.prompt) ? `You: ${firstLine(text(e.prompt), 140)}` : 'You sent a message with no words'
    case 'Codex.asked': {
      const first = text(bag(Array.isArray(e.questions) ? e.questions[0] : null).title)
      return first ? `Asked: ${firstLine(first, 140)}` : 'Asked you a question'
    }
    case 'Codex.answered':
      return text(e.answer) ? `You answered: ${firstLine(text(e.answer), 140)}` : 'You answered a question'
    case 'Codex.turn_stopped':
      return 'Stopped by you'
    case 'Codex.agent':
      return `${text(e.name) || 'A helper'} ${e.what === 'completed' ? 'finished' : 'started'}`
    case 'Inbox.Snooze':
      return typeof e.until === 'number' ? `until ${new Date(e.until).toLocaleTimeString()}` : ''
    default:
      return ''
  }
}
