// What a page keeps for a canvas: the design and the picked piece. It is kept above the canvas, so both are
// still there when the canvas, or the thread beside it, was put away and comes back.
import { useState } from 'react'
import type { Design } from '../../../../atlas/src/canvas/index.ts'

export type Change = (to: (d: Design) => Design) => void
export function useCanvas(first: () => Design) {
  const [design, change] = useState(first), [picked, pick] = useState<string | null>(null)
  return { design, change: change as Change, picked, pick }
}
