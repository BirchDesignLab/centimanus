// The command in a process of its own, as `main.ts` starts it, with what only the code's own arguments
// can give: limits, places, another program for a look, and a stop at a named moment until it is told to
// go on. It is told by messages: `go`, or a signal to raise in it. No command reads any of this.

import { pathToFileURL } from 'node:url'
import type { Moment, Seams } from '../src/run.ts'

export type Drive = { hold?: Moment; limits?: Seams['limits']; look?: string }

const [main, json, ...args] = process.argv.slice(2) as [string, string, ...string[]]
const { entry } = (await import(pathToFileURL(main).href)) as typeof import('../src/main.ts')
const { hold, ...seams } = JSON.parse(json) as Drive

let go = (): void => {}
process.on('message', (m: string) => {
  if (m === 'go') go()
  else if (m === 'throw') throw new Error('thrown where nothing catches it')
  else process.emit(m as 'SIGINT')
})
await entry(args, {
  ...seams,
  at: async (moment) => {
    if (moment !== hold) return
    const told = new Promise<void>((resolve) => (go = resolve))
    process.send?.(moment)
    await told
  },
})
