// A process that runs one run has one catch for a promise the script left failing with nothing
// waiting for it, and only for the run's length: while the run goes, the run notes it and goes on.
// Once the run is over the catch is taken away, and the note with it, so one that fails later is
// Node's to handle as any other: said on stderr, and the process ends with an error.

import { message } from './runtime.ts'
import type { RunSpec } from './runtime.ts'

export type StrayCatch = { strays: NonNullable<RunSpec['strays']>; done: () => void }

export function catchStrays(): StrayCatch {
  let note: ((e: unknown) => void) | null = null
  // Before the run has its journal there is nothing to note it in: it is said.
  const onStray = (e: unknown): void => {
    if (note) note(e)
    else console.error(`a promise nothing waited for failed: ${message(e)}`)
  }
  process.on('unhandledRejection', onStray)
  return {
    strays: (n) => {
      note = n
    },
    done: () => {
      note = null
      process.off('unhandledRejection', onStray)
    },
  }
}
