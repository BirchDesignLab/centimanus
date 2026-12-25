// Made-up providers and a stand-in for the server's side of a choice, for the tests and the offline mockup. No
// program is started and no model is called. The third one is nobody's: whatever holds for it holds for one that
// is added later.
import type { Provider, Shown } from './providers.ts'

const goes = (who: string) => `Made up. With a real one, exactly this would go to ${who} when you press Send.`
export const three: readonly Provider[] = [
  { id: 'claude', name: 'Claude', at: 'Anthropic', goes: goes('Claude, at Anthropic,'), scope: '', kind: 'model', model: null, can: { propose: true, stop: true, resume: true }, ready: true, why: '' },
  { id: 'codex', name: 'Codex', at: 'OpenAI', goes: goes('Codex, at OpenAI,'), scope: '', kind: 'model', model: null, can: { propose: true, stop: true, resume: true }, ready: true, why: '' },
  { id: 'sample-three', name: 'Sample three', at: 'this machine', goes: goes('Sample three, on this machine,'), scope: '', kind: 'model', model: 'small-words', can: { propose: false, stop: true, resume: false }, ready: true, why: '' },
]

export type Told = { turn: string; provider: string; text: string; answer: string }
export type Asked = { provider: string; text: string; design: unknown; include?: readonly string[]; unseen?: readonly string[]; digest?: string }
type Preview = { ok: true; provider: string } & Shown
export type Sent = { ok: true; turn: string } | ({ ok: false; code: 'unseen turns' | 'other text' } & Omit<Preview, 'ok'>) | { ok: false; code: 'nobody' }

/** Not a digest anybody should trust: only another one for another text. */
export function digestOf(text: string): string {
  let out = ''
  for (let k = 0; k < 8; k++) {
    let h = 0x811c9dc5 ^ k * 0x9e3779b1
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
    out += (h >>> 0).toString(16).padStart(8, '0')
  }
  return out
}
/** One conversation, by the rules the page and the server agreed on. */
export function standIn(all: readonly Provider[]) {
  const turns: Told[] = [], seen = new Map<string, Set<string>>(), sent: { provider: string; shared: string }[] = []
  function preview({ provider, text, design, include = [] }: Asked): Preview {
    const its = seen.get(provider), unseen = turns.filter((t) => !its?.has(t.turn)), along = unseen.filter((t) => include.includes(t.turn))
    const rows = [
      { message: text }, { design },
      ...along.map((t) => ({ earlier: { asked: t.text, 'answered by': all.find((p) => p.id === t.provider)?.name ?? t.provider, answer: t.answer } })),
      ...(unseen.length > along.length ? [{ 'left out': `${unseen.length - along.length} of ${unseen.length} earlier messages of this conversation` }] : []),
    ]
    const shared = text.trim() ? rows.map((r) => JSON.stringify(r)).join('\n') : null
    return { ok: true, provider, shared, digest: shared === null ? null : digestOf(shared), thread: its ? 'resumed' : 'new', unseen: unseen.map((t) => t.turn), included: shared === null ? [] : along.map((t) => t.turn) }
  }
  return {
    turns, sent, preview,
    send(m: Asked, answer: string): Sent {
      if (!all.some((p) => p.id === m.provider && p.ready)) return { ok: false, code: 'nobody' }
      const { ok: _, ...p } = preview(m)
      if (p.unseen.length && (!m.include || m.digest === undefined || m.unseen?.join() !== p.unseen.join())) return { ok: false, code: 'unseen turns', ...p }
      if (m.digest !== undefined && m.digest !== p.digest) return { ok: false, code: 'other text', ...p }
      const turn = 't' + (turns.length + 1)
      seen.set(m.provider, new Set([...seen.get(m.provider) ?? [], ...p.included, turn]))
      turns.push({ turn, provider: m.provider, text: m.text, answer })
      sent.push({ provider: m.provider, shared: p.shared ?? '' })
      return { ok: true, turn }
    },
  }
}
