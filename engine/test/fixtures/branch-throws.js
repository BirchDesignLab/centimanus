export const meta = {
  name: 'branch-throws',
  description: 'Three branches side by side; the script makes the middle one throw',
}

return await parallel([
  () => agent('a', { label: 'a' }),
  () => {
    throw new Error('the script threw this')
  },
  () => agent('b', { label: 'b' }),
])
