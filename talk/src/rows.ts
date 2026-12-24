// Text that comes in pieces, cut into lines. Pure.

/** Text cut into lines at a line feed and nowhere else. A line that never ends is said to `over`, once. */
export function splitter(most: number, each: (line: string) => void, over: () => void): (chunk: Buffer) => void {
  const decoder = new TextDecoder()
  let rest = ''
  let done = false
  return (chunk) => {
    if (done) return
    const rows = (rest + decoder.decode(chunk, { stream: true })).split('\n')
    rest = rows.pop() ?? ''
    for (const row of rows) if (row.trim()) each(row)
    if (rest.length > most) {
      done = true
      rest = ''
      over()
    }
  }
}
