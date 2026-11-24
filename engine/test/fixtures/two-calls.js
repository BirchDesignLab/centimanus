export const meta = {
  name: 'two-calls',
  description: 'Two calls, one after the other',
}

const a = await agent('one', { label: 'first' })
const b = await agent('two', { label: 'second' })
return [a, b]
