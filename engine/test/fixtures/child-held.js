export const meta = {
  name: 'child-held',
  description: 'Waits at the barrier the test holds, then makes one call',
}

await globalThis.__engineBarrier
return await agent('held prompt', { label: 'held' })
