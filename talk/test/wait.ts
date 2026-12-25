// How a test waits. Every wait has an end of its own, well before the 60 seconds after which the runner gives a
// test up, and says what did not come and what had been heard. It is over with its test as well: one that goes on
// after that keeps the process of its file from ending, and then nobody is told which test it was.

import { afterEach } from 'node:test'

/** The real ones, also in a test that has the clock in its own hand. */
const { setTimeout: later, clearTimeout: never } = globalThis

export const WAIT_MS = 20_000
const POLL_MS = 5
const open = new Set<() => void>()
afterEach(() => { for (const stop of [...open]) stop() })

type How = {
  /** What had come by then, for whoever reads that it did not come. */
  heard?: () => unknown
  /** Where whoever has news calls everybody in it. Without it the wait looks again every few milliseconds. */
  waits?: Set<() => void>
  ms?: number
}
const said = (heard: How['heard']): string => {
  if (!heard) return ''
  try {
    const all = JSON.stringify(heard()) ?? 'nothing'
    return ` Heard by then: ${all.length > 4000 ? `(the end of it) ${all.slice(-4000)}` : all}`
  } catch (e) {
    return ` What was heard by then cannot be read: ${(e as Error).message}`
  }
}

/** Waits until `look` finds something, and gives it back. What `look` throws ends the wait. */
export function wait<T>(what: string, look: () => T | undefined | null | false, { heard, waits, ms = WAIT_MS }: How = {}): Promise<T> {
  const p = new Promise<T>((resolve, reject) => {
    let poll: NodeJS.Timeout | undefined
    let over = false
    const end = (then: () => void): void => {
      if (over) return
      over = true
      never(timer)
      never(poll)
      waits?.delete(again)
      open.delete(stop)
      then()
    }
    const looked = (): void => {
      try {
        const found = look()
        if (found) end(() => resolve(found))
      } catch (e) {
        end(() => reject(e as Error))
      }
    }
    const again = (): void => {
      looked()
      if (!over && !waits) poll = later(again, POLL_MS)
    }
    const stop = (): void => end(() => reject(new Error(`The test was over while it waited for ${what}.`)))
    const timer = later(() => {
      // A machine that was held up may have the news and not have told it.
      looked()
      end(() => reject(new Error(`It did not come in ${ms / 1000} s: ${what}.${said(heard)}`)))
    }, ms)
    open.add(stop)
    waits?.add(again)
    again()
  })
  // One that nobody waits on any more is no fault of the file.
  p.catch(() => {})
  return p
}

/** The same for something that is promised. */
export function within<T>(what: string, promised: Promise<T>, heard?: () => unknown): Promise<T> {
  const waits = new Set<() => void>()
  let got: { is: T } | { no: unknown } | null = null
  const tell = (): void => { for (const w of [...waits]) w() }
  promised.then((is) => { got = { is }; tell() }, (no: unknown) => { got = { no }; tell() })
  const p = wait(what, () => got, { waits, ...(heard ? { heard } : {}) }).then((g) => {
    if ('no' in g) throw g.no
    return g.is
  })
  p.catch(() => {})
  return p
}
