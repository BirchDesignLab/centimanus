export const meta = {
  name: 'stray-rejection',
  description: 'Leaves a promise that fails with nothing waiting for it, then makes a call',
}

Promise.reject(new Error('a stray failure'))
return await agent('after', { label: 'after' })
