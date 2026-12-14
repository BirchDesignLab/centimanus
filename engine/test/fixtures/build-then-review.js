export const meta = {
  name: 'build-then-review',
  description: 'A build call, then a review call',
}

const built = await agent('build it', { label: 'implementer' })
const checked = await agent('check it', { label: 'review' })
return { built, checked }
