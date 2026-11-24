export const meta = {
  name: 'child-late',
  description: 'Waits a moment, then makes one call',
}

await new Promise((r) => setTimeout(r, 50))
return await agent('late prompt', { label: 'late' })
