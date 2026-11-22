// Token totals from the text of one transcript. Pure: it takes text, reads no file.
// A reply is one message.id; the transcript writes it on several lines as it streams,
// so only the last line of each id counts.

export interface ModelUsage {
  replies: number
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export interface Usage {
  replies: number
  models: Record<string, ModelUsage>
}

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const empty = (): ModelUsage => ({ replies: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })

export function readUsage(text: string): Usage {
  const last = new Map<string, { model: string; usage: Record<string, unknown> }>()
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      continue
    }
    if (!isObject(parsed) || parsed.type !== 'assistant') continue
    const message = parsed.message
    if (!isObject(message) || typeof message.id !== 'string' || !isObject(message.usage)) continue
    last.set(message.id, { model: typeof message.model === 'string' ? message.model : 'unknown', usage: message.usage })
  }
  const out: Usage = { replies: 0, models: Object.create(null) as Record<string, ModelUsage> }
  for (const { model, usage } of last.values()) {
    const m = (out.models[model] ??= empty())
    m.replies += 1
    m.input += count(usage.input_tokens)
    m.output += count(usage.output_tokens)
    m.cacheRead += count(usage.cache_read_input_tokens)
    m.cacheWrite += count(usage.cache_creation_input_tokens)
    out.replies += 1
  }
  return out
}

export function addUsage(a: Usage, b: Usage): Usage {
  const out: Usage = { replies: a.replies + b.replies, models: Object.create(null) as Record<string, ModelUsage> }
  for (const side of [a, b]) {
    for (const [name, u] of Object.entries(side.models)) {
      const m = (out.models[name] ??= empty())
      m.replies += u.replies
      m.input += u.input
      m.output += u.output
      m.cacheRead += u.cacheRead
      m.cacheWrite += u.cacheWrite
    }
  }
  return out
}

export function totalTokens(u: Usage): number {
  let sum = 0
  for (const m of Object.values(u.models)) sum += m.input + m.output + m.cacheRead + m.cacheWrite
  return sum
}
