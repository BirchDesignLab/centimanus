export const meta = {
  name: 'bad-phase',
  description: 'Makes a call whose phase cannot be written to the journal',
}

return await agent('one', { label: 'only', phase: 1n })
