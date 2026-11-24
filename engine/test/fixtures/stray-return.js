export const meta = {
  name: 'stray-return',
  description: 'Leaves a promise that fails with nothing waiting for it, and returns at once',
}

Promise.reject(new Error('a stray failure'))
return 'done'
