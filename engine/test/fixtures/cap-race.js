export const meta = {
  name: 'cap-race',
  description: 'One call, then two branches that compete for the last paid attempt',
}

const first = await agent('one', { label: 'first' })
log(`first got ${JSON.stringify(first)}`)
const got = await parallel([
  () => agent('two', { label: 'left' }).then((v) => {
    log(`left got ${JSON.stringify(v)}`)
    return v
  }),
  () => agent('three', { label: 'right' }).then((v) => {
    log(`right got ${JSON.stringify(v)}`)
    return v
  }),
])
log(`parallel returned ${JSON.stringify(got)}`)
return got
