export const meta = {
  name: 'fan',
  description: 'Every label at once, side by side',
}

const got = await parallel(args.labels.map((label) => () => agent(`do ${label}`, { label })))
log(`fan returned ${JSON.stringify(got)}`)
return got
