// Gathers calls that come close together into one. The first call starts a window of `ms`; calls
// inside it join it; when it closes, `run` runs once. A steady stream still runs once a window,
// so a busy machine never keeps the page from fetching.
export function gather(run: () => void, ms: number): { (): void; cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null
  const call = (): void => {
    if (timer !== null) return
    timer = setTimeout(() => {
      timer = null
      run()
    }, ms)
  }
  call.cancel = (): void => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }
  return call
}
