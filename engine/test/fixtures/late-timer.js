export const meta = {
  name: 'late-timer',
  description: 'Returns, and later calls a seat and starts a child from a callback nothing waits for',
}

// The test opens this gate only after the run has ended, so the late calls come after it whatever
// the machine's speed. A timer here was not enough: a slow disk write after the script returns can
// hold the event loop past any margin, and a due timer runs before the run marks itself closing.
globalThis.lateTimerGate.then(() => {
  agent('too late', { label: 'late' })
  workflow({ scriptPath: args.child }, {})
})
return 'done'
