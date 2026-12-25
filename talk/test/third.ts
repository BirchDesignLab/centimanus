// A third one who answers, made up: another id, another model, threads of its own that it keeps in a file,
// and no proposals. It asks nobody. It is here to show that one more needs an adapter and an entry in the
// list (`settings.ts`), and nothing else: no type names it, and no file of the page does.

import fs from 'node:fs'
import path from 'node:path'
import { oneLine } from '../src/look.ts'
import type { Provider, Run } from '../src/provider.ts'
import type { Entry } from '../src/settings.ts'

/** What its next answer does. */
export const does: { next: 'answers' | 'holds' | 'fails' } = { next: 'answers' }

export function createThird(file: string, open: boolean): Provider {
  const going = new Set<Run>()
  const threads = (): Record<string, number> => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, number> : {})
  return {
    id: 'third-one', name: 'Third', kind: 'model', at: 'Elsewhere', model: 'third-3', goes: 'Exactly this goes to Third, elsewhere, when you press Send.',
    can: { stop: true, resume: true },
    ready: () => (open ? { ready: true } : { ready: false, why: 'Third is not let through.' }),
    send(ask, tell) {
      const how = does.next, all = threads(), had = ask.thread
      does.next = 'answers'
      let over = false
      const end = (e: Parameters<typeof tell.ended>[0]): void => {
        if (over) return
        over = true
        going.delete(run)
        tell.ended(e)
      }
      const run: Run = { cancel: () => end({ how: 'cancelled' }), abandon: () => { over = true; going.delete(run) } }
      going.add(run)
      setImmediate(() => {
        if (over) return
        const id = had?.id ?? `third-${Object.keys(all).length + 1}`, turns = (all[id] ?? 0) + 1
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, JSON.stringify({ ...all, [id]: turns }))
        tell.thread(had ? 'resumed' : 'new', { id, createdAt: had?.createdAt ?? 7, tool: 1 }, { model: 'third-3', effort: 'none', version: '1' })
        tell.taken(`${id}:${turns}`)
        tell.event(1, { type: 'say', text: 'These are only words.' })
        if (how === 'fails') end({ how: 'failed', problem: 'turn failed', words: 'Third gave up on this answer.' })
        else if (how === 'answers') end({ how: 'done', last: 1 })
      })
      return run
    },
    async close() {
      for (const run of [...going]) run.abandon()
    },
  }
}

export const third: Entry = {
  id: 'third-one', live: true,
  make: ({ data, yes }) => createThird(path.join(data, 'third.json'), yes),
  look: ({ yes }) => oneLine('third-one', { what: 'second yes', is: yes ? 'ready' : 'missing', words: 'Made up.', fix: null }),
}
