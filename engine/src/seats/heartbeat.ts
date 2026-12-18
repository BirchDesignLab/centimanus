// A running seat's heartbeat (#112): how many tools it has used so far and the last one's name,
// read from the vendor's own stream of events as it arrives. Never a tool's input or output, and
// never page text: a seat on `--web` reads outside pages.

export type Beat = { tools: number; last: string | null }

// Claude Code, `--output-format stream-json --verbose`: each `assistant` event's message content
// holds its `tool_use` blocks, each with an `id` and a `name` (captured 12-18-26,
// test/fixtures/claude/two-results.jsonl). The id is counted once, however often it is repeated.
export function claudeTools(e: Record<string, any>): Array<{ id: string; name: string }> {
  if (e?.type !== 'assistant' || !Array.isArray(e.message?.content)) return []
  const out: Array<{ id: string; name: string }> = []
  for (const c of e.message.content) {
    if (c?.type === 'tool_use' && typeof c.id === 'string' && typeof c.name === 'string') out.push({ id: c.id, name: c.name })
  }
  return out
}

// Codex `exec --json`: a tool is an item, started and completed under one id (sandbox/codex-probe/exec.jsonl,
// 11-22-26; the engine's own run folders, 12-16-26). A `file_change` comes only completed. Messages and
// reasoning are not tools. `mcp_tool_call` is in Codex's docs, not yet in a capture.
const CODEX_TOOLS: Record<string, string> = { command_execution: 'shell', file_change: 'edit', web_search: 'web search', mcp_tool_call: 'mcp' }

export function codexTools(e: Record<string, any>): Array<{ id: string; name: string }> {
  if ((e?.type !== 'item.started' && e?.type !== 'item.completed') || !e.item || typeof e.item.id !== 'string') return []
  const name = CODEX_TOOLS[e.item.type]
  return name ? [{ id: e.item.id, name }] : []
}

// Reads a stream chunk by chunk, a line at a time, and calls `beat` each time the count changes.
export function beatReader(read: (e: Record<string, any>) => Array<{ id: string; name: string }>, beat: (b: Beat) => void): (chunk: string) => void {
  let partial = ''
  const seen = new Set<string>()
  let last: string | null = null
  return (chunk) => {
    partial += chunk
    const cut = partial.lastIndexOf('\n')
    if (cut < 0) return
    const lines = partial.slice(0, cut).split('\n')
    partial = partial.slice(cut + 1)
    let changed = false
    for (const line of lines) {
      const t = line.trim()
      if (!t.startsWith('{')) continue
      let e: Record<string, any>
      try {
        e = JSON.parse(t)
      } catch {
        continue
      }
      for (const tool of read(e)) {
        if (seen.has(tool.id)) continue
        seen.add(tool.id)
        last = tool.name
        changed = true
      }
    }
    if (changed) beat({ tools: seen.size, last })
  }
}

// The line a heartbeat prints: elapsed time, tools so far and the last one's name.
export function beatLine(label: string, ms: number, b: Beat | null): string {
  const m = Math.floor(ms / 60_000)
  const elapsed = m >= 1 ? `${m}m` : `${Math.floor(ms / 1000)}s`
  const tools = b ? `${b.tools} tool${b.tools === 1 ? '' : 's'}${b.last ? `  last: ${b.last}` : ''}` : 'no tools yet'
  return `${label}  ${elapsed}  ${tools}`
}
