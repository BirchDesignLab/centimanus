export const meta = {
  name: 'labels',
  description: 'Calls under several labels, one with none, so a seat map has something to pick from',
}

const out = []
for (const label of args.labels) out.push(await agent(`say ${label}`, { label, model: 'opus', effort: 'high', phase: 'Ask' }))
out.push(await agent('no label'))
return out
