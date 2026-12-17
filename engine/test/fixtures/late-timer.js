export const meta = {
  name: 'late-timer',
  description: 'Returns, and a moment later calls a seat and starts a child from a timer nothing waits for',
}

// 300 ms, not less: the run marks itself closing a turn or two after the script returns, and a
// loaded CI runner can stall that long. The margin is the stall the test tolerates.
setTimeout(() => {
  agent('too late', { label: 'late' })
  workflow({ scriptPath: args.child }, {})
}, 300)
return 'done'
