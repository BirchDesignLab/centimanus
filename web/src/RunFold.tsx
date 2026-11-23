import { useEffect, useMemo, useRef } from 'react'
import type { RefObject } from 'react'
import { FOLD_MS, foldAt, foldHeight, foldProgress, foldShapes } from './run/fold.ts'
import type { FoldShape } from './run/fold.ts'
import type { LineMarks, Point } from './run/line.ts'
import type { SectionMarks } from './run/section.ts'
import { cx } from './RunSection.tsx'

const closed = (pts: Point[]): string => (pts.length ? `${pts.map((q, i) => `${i ? 'L' : 'M'}${q.x.toFixed(1)},${q.y.toFixed(1)}`).join('')}Z` : '')

interface FoldProps {
  line: LineMarks
  section: SectionMarks
  // The face being arrived at.
  to: 'line' | 'section'
  // The tone a plot has on the section, as the section gives it.
  plotClass: (agentId: string, kind: string) => string
  // The picture's frame: its height follows the fold.
  frame: RefObject<HTMLDivElement | null>
  onDone: () => void
}

// The fold, drawn over the face being arrived at: every agent one shape, a ridge at one end and a
// plot at the other. It moves by setting the paths directly, so the page is not drawn again for
// each frame.
export function Fold({ line, section, to, plotClass, frame, onDone }: FoldProps) {
  const shapes = useMemo(() => foldShapes(line, section), [line, section])
  const svg = useRef<SVGSVGElement>(null)
  const done = useRef(onDone)
  done.current = onDone
  // 0 is the line and 1 is the section, whichever way the fold runs.
  const at = (p: number): number => (to === 'section' ? p : 1 - p)
  const lead = (s: FoldShape): number => foldProgress(s.lead, 0)
  const first = at(0)

  useEffect(() => {
    const el = svg.current
    const box = frame.current
    if (!el || !box) return
    const groups = [...el.querySelectorAll<SVGGElement>('g[data-shape]')]
    const start = performance.now()
    let raf = 0
    const step = (now: number): void => {
      const p = Math.min(1, (now - start) / FOLD_MS)
      const height = foldHeight(line, section, at(p))
      el.setAttribute('height', String(height))
      el.setAttribute('viewBox', `0 0 ${line.width} ${height}`)
      box.style.height = `${height}px`
      shapes.forEach((s, i) => {
        const g = groups[i]
        if (!g) return
        const q = to === 'section' ? foldProgress(s.lead, p) : 1 - foldProgress(s.lead, p)
        const d = closed(foldAt(s, q))
        const [ridge, plot] = [g.children[0] as SVGElement, g.children[1] as SVGElement]
        ridge.firstElementChild?.setAttribute('d', d)
        ridge.lastElementChild?.setAttribute('d', d)
        plot.setAttribute('d', d)
        ridge.style.opacity = String(1 - q)
        plot.style.opacity = String(q)
      })
      if (p < 1) raf = requestAnimationFrame(step)
      else {
        box.style.height = ''
        done.current()
      }
    }
    raf = requestAnimationFrame(step)
    return () => {
      cancelAnimationFrame(raf)
      box.style.height = ''
    }
    // One fold from start to end: what it was given when it began.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const height = foldHeight(line, section, first)
  return (
    <svg ref={svg} className="run__line run__fold" width={line.width} height={height} viewBox={`0 0 ${line.width} ${height}`} aria-hidden="true">
      {shapes.map((s) => {
        const q = to === 'section' ? lead(s) : 1 - lead(s)
        const d = closed(foldAt(s, q))
        return (
          <g key={s.agentId} data-shape="">
            <g className={cx('run__ridge', `run__ridge--${s.ridge?.tone ?? 'plain'}`)} style={{ opacity: 1 - q }}>
              <path className="run__fill" d={d} />
              <path className="run__edge" d={d} />
            </g>
            <path className={cx('run__plot', s.plot ? plotClass(s.agentId, s.plot.kind) : '')} d={d} style={{ opacity: q }} />
          </g>
        )
      })}
    </svg>
  )
}
