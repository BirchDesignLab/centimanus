export const meta = {
  name: 'child-stray',
  description: 'Makes one call, then leaves a promise failing with nothing waiting for it, and returns',
}

await agent('late prompt', { label: 'late' })
Promise.reject(new Error('a late stray'))
return 'stray left'
