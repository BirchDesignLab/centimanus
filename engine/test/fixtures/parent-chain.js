export const meta = {
  name: 'parent-chain',
  description: 'Starts one child, and a second once the first is done, and returns without waiting for either',
}

workflow({ scriptPath: args.a }, {}).then(() => workflow({ scriptPath: args.b }, {}))
return 'left early'
