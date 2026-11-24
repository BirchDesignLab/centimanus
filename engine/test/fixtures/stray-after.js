export const meta = {
  name: 'stray-after',
  description: 'Returns, and a moment later a promise fails with nothing waiting for it, after the run is over',
}

setTimeout(() => {
  Promise.reject(new Error('a failure after the run'))
}, 300)
return 'done'
