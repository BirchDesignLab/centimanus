export const meta = {
  name: 'parent',
  description: 'Runs the same child script twice with the same prompt',
}

phase('Children')
const a = await workflow({ scriptPath: args.child }, { task: 1 })
const b = await workflow({ scriptPath: args.child }, { task: 2 })
return [a, b]
