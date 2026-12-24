export const meta = {
  name: 'branch-review',
  description: 'A stand-in for the kit script of that name: one reviewer, whose answer is the result as it wrote it',
}

return JSON.parse(await agent(`Review ${args.base}..${args.head}`, { label: 'reviewer' }))
