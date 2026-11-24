export const meta = {
  name: 'parent-missing',
  description: 'Starts a child workflow whose file does not exist, and returns without waiting for it',
}

workflow({ scriptPath: args.child }, {})
return 'left early'
