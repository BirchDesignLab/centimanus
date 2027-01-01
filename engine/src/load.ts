import fs from 'node:fs'
import { hashOf } from './journal.ts'

// A workflow script is the format Claude Code's Workflow tool runs: an `export const meta` literal,
// then a body that uses agent(), parallel(), phase(), log(), args and workflow() as globals and may
// `return` at the top level. Wrapping the body in an async function makes it an ordinary module.
// The script's own text is not changed, so the same file still runs inside Claude Code.

function metaAt(src: string): number {
  const m = /^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/.exec(src)
  const skip = m ? m[0].length : 0
  return src.startsWith('export const meta', skip) ? skip : -1
}

// `steps`: the script is handed `step` too (runtime.ts, Own). Every other one is wrapped as it always was.
export function wrapScript(src: string, steps = false): string {
  const text = src.replace(/\r\n?/g, '\n')
  const at = metaAt(text)
  const close = at < 0 ? -1 : text.indexOf('\n}\n', at)
  if (close < 0) throw new Error('the script must open with an export const meta literal closed by a brace on its own line')
  const end = close + 3
  return `${text.slice(0, end)}export default async function __wf__(agent, parallel, phase, log, args, workflow, pipeline${steps ? ', step' : ''}) {\n${text.slice(end)}\n}\n`
}

export type Loaded = {
  meta: { name?: string; description?: string } | undefined
  hash: string
  run: (...fns: unknown[]) => Promise<unknown>
}

export async function loadWorkflow(file: string, steps = false): Promise<Loaded> {
  const bytes = fs.readFileSync(file)
  const mod = await import(`data:text/javascript;base64,${Buffer.from(wrapScript(bytes.toString('utf8'), steps)).toString('base64')}`)
  return { meta: mod.meta, hash: hashOf(bytes), run: mod.default }
}
