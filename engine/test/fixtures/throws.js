export const meta = {
  name: 'throws',
  description: 'A script that throws after one call',
}

await agent('one', { label: 'only' })
throw new Error('the script gave up')
