export const meta = {
  name: 'parent-unawaited',
  description: 'Starts a child workflow and returns without waiting for it',
}

workflow({ scriptPath: args.child }, { task: 1 })
return 'left early'
