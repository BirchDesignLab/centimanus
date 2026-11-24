export const meta = {
  name: 'late-timer',
  description: 'Returns, and a moment later calls a seat and starts a child from a timer nothing waits for',
}

setTimeout(() => {
  agent('too late', { label: 'late' })
  workflow({ scriptPath: args.child }, {})
}, 30)
return 'done'
