import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent as Key, PointerEvent as Pointer } from 'react'
import { here } from '../../../atlas/src/nav/index.ts'
import type { Viewport } from '../../../atlas/src/nav/index.ts'
import { areas, relief, project, summit } from './relief.ts'
import type { Area, Point } from './relief.ts'
import { frame, move, screen, sight, slip, under, upright } from './geometry.ts'
import type { Box } from './geometry.ts'
import { directory, project as example } from './workspace.ts'
import type { Board, Proposal, Workspace } from './workspace.ts'
import { islands } from './islands.ts'
import { Gauge } from './Gauge.tsx'
import type { Reading } from './Details.tsx'
import { Compass, Icon } from './Icons.tsx'
import './map.css'

export type Tool = 'move' | 'ink' | 'link'
type Grab = { start: Point; view: Viewport; back: Viewport[]; id?: string; off?: Point; span?: number; ink?: Point[] }
type Held = Point & { id: string }
type Props = {
  file: Workspace; day: boolean; tool: Tool; selected: string | null; linking: string | null
  view: (v: Viewport) => void; edit: (b: Board) => void; visit: (id: string) => void
  write: (pt: Point) => void; add: (pt: Point, text: string, source?: string) => void
  drop: (file: File, pt: Point) => void; flatten: () => void; reset: () => void
  reading: Reading; inspect: () => void; showGauge: boolean
  // `again`: the arrow keys go on with the movement they were in, which is one step to undo.
  draft: Proposal | null; reposition: (item: Held, again?: boolean) => void
  title: boolean; leave: () => void
  // What is to be in sight, the view shown for it, and how the map asks for that view.
  aim?: Held[]; shown?: Viewport; turn?: (v: Viewport) => void
}

const pos = (pt: Point): CSSProperties => ({ left: pt.x, top: pt.y })
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const mid = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
const anchor = (id: string) => areas.includes(id as Area)
const arrows: Record<string, Point> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } }
export const defaultView = { x: 0, y: 0, zoom: 1 }
const nothing: Held[] = []

// What covers the map, in the map's own pixels.
function covers(map: HTMLElement): Box[] {
  const at = map.getBoundingClientRect()
  return [...map.parentElement!.querySelectorAll('.at-review, .at-corner > *, .at-scale, .at-angle, .at-local, .at-warn')]
    .filter(el => getComputedStyle(el).visibility !== 'hidden')
    .map(el => el.getBoundingClientRect()).filter(b => b.width > 0)
    .map(b => ({ x: b.x - at.x, y: b.y - at.y, w: b.width, h: b.height }))
}

// Interpolate navigation only. Wheel, pointer and keyboard changes track input directly.
function useCamera(target: Viewport, step: number) {
  const [v, show] = useState(target)
  const last = useRef(step)
  useLayoutEffect(() => {
    const changed = step !== last.current
    last.current = step
    if (!changed || matchMedia('(prefers-reduced-motion: reduce)').matches ||
        (target.x === v.x && target.y === v.y && target.zoom === v.zoom)) {
      show(target)
      return
    }
    let frame = 0
    const start = performance.now()
    function fly(now: number) {
      const p = Math.min(1, Math.max(0, (now - start) / 510))
      const t = p * p * (3 - 2 * p)
      const mix = (a: number, b: number) => a + (b - a) * t
      show({ x: mix(v.x, target.x), y: mix(v.y, target.y), zoom: mix(v.zoom, target.zoom) })
      if (p < 1) frame = requestAnimationFrame(fly)
    }
    frame = requestAnimationFrame(fly)
    return () => cancelAnimationFrame(frame)
  }, [target, step])
  return v
}

export function MapSurface({ file, reading, inspect, showGauge, draft, reposition, day, tool, selected, linking, view, edit, visit, write, add, drop, flatten, reset, title, leave, aim = nothing, shown = here(file.nav).viewport, turn }: Props) {
  const coast = useRef<HTMLCanvasElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null), host = useRef<HTMLDivElement>(null)
  const [size, resize] = useState({ w: 0, h: 0, tall: false })
  const [ink, sketch] = useState<Point[]>([])
  const [moving, place] = useState<Held | null>(null)
  const [over, highlight] = useState<Area | null>(null)
  const [dragging, setDragging] = useState(false)
  const grip = useRef<Grab | null>(null), pointers = useRef(new Map<number, Point>())
  const held = useRef<Held | null>(null), pressed = useRef(false)
  const hold = (to: Held | null) => { held.current = to; place(to) }
  const { board, nav, flat } = file, sample = here(nav).ref.project === example
  const { w, h, tall } = size, f = frame(w, h, flat, tall)
  const v = useCamera(shown, nav.at), k = v.zoom * f.unit
  const slips = draft ? [...board.notes, ...draft.notes] : board.notes
  const origin = screen({ x: 0, y: 0 }, v, f)
  const px = (pt: Point) => screen(pt, v, f)
  const world = (pt: Point) => px(project(pt, f))
  const point = (e: { clientX: number; clientY: number }) => {
    const rect = host.current!.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }
  const at = (p: Point) => under(p, v, f)

  const measure = () => {
    const el = host.current!, { clientWidth: w, clientHeight: h } = el, stage = el.closest('.at-stage') ?? el
    const tall = upright(stage.clientWidth, stage.clientHeight)
    resize(was => was.w === w && was.h === h && was.tall === tall ? was : { w, h, tall })
  }
  // A panel that opens is measured with it. The observer hears of the rest, a frame later.
  useLayoutEffect(measure)
  useLayoutEffect(() => {
    const el = host.current!
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const el = canvas.current!
    if (!w || !h || el.hidden) return
    const ctx = el.getContext('2d')
    if (!ctx) return
    const { rgba, cols, rows } = relief({ flat, tall }, day)
    el.width = cols
    el.height = rows
    ctx.putImageData(new ImageData(rgba, cols, rows), 0, 0)
  }, [flat, tall, day, !!w, !!h, !sample && !!slips.length])

  useEffect(() => {
    const el = host.current!
    function wheel(e: WheelEvent) {
      if (e.target instanceof Element && e.target.closest('.at-map-ui')) return
      e.preventDefault()
      const p = point(e)
      const delta = Math.max(-250, Math.min(250, e.deltaY * (e.deltaMode ? 18 : 1)))
      view(move(v, f, p, p, v.zoom * Math.exp(-delta * .00185)))
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  })
  // The map shows the saved view, turned aside as little as it takes to have a draft, or else the note
  // that was picked, in sight. That is worked out from the saved view when one of them or the space
  // changes, and it ends when the person moves the view themselves, by hand or by key.
  const saved = here(nav).viewport, last = useRef<{ draft: Proposal | null; notes: Board['notes'] } | null>(null)
  const see = (points: Point[], from: Viewport) => sight(points, from, f, covers(host.current!))
  useLayoutEffect(() => {
    const kept = !draft && last.current?.draft?.notes[0]
    // A size that is not drawn yet comes round again. A draft just kept has not gone: it stays where it is seen.
    if (!w || !h || w !== host.current!.clientWidth || h !== host.current!.clientHeight || kept && board.notes.includes(kept)) return
    turn?.(see(aim, saved))
  }, [w, h, tall, flat, aim.map(n => n.id).join()])
  const follow = (p: Point) => {
    const to = see([p], shown)
    if (to !== shown) view(to)
  }

  // What has the focus as this is drawn may be taken away or switched off by it. Then the focus goes
  // on to the first new piece, or to the map. Anything else that lets go of the focus is left alone.
  const focused = document.activeElement
  useLayoutEffect(() => {
    const was = last.current, now = document.activeElement, { notes } = board
    last.current = { draft, notes }
    const gone = focused && focused !== document.body && (!focused.isConnected || focused.matches(':disabled'))
    if (!was || !gone || pressed.current || (now !== document.body && now !== focused)) return
    const added = draft && !was.draft ? draft.notes[0] : notes[was.notes.length]
    const piece = added && host.current!.querySelector<HTMLElement>('[data-item="' + CSS.escape(added.id) + '"]')
    const next = piece ?? host.current!
    next.focus({ preventScroll: true })
  }, [board.notes, draft])

  // Each arrow key moves the piece for good. Held down, or pressed again before half a second is over, it is one movement.
  const stroke = useRef({ id: '', at: 0 })
  function nudge(e: Key, id: string) {
    const a = arrows[e.key]
    if (!a) return
    e.preventDefault()
    // A key that was held as the focus came here, or through a drag, began something else.
    if (grip.current || e.repeat && stroke.current.id !== id) return
    const again = stroke.current.id === id && (e.repeat || e.timeStamp - stroke.current.at < 500)
    stroke.current = { id, at: e.timeStamp }
    const p = offsets.get(id)!, to = at({ x: p.x + a.x * 16, y: p.y + a.y * 16 })
    reposition({ id, ...to }, again)
    follow(to)
  }

  const offsets = new Map<string, Point>()
  if (sample) for (const id of areas) offsets.set(id, px(summit(id, f)))
  for (const n of slips) offsets.set(n.id, world(moving?.id === n.id ? moving : n))
  useLayoutEffect(() => {
    // Once for a frame, however often the map is worked out before it.
    const frame = requestAnimationFrame(() => {
      if (coast.current) islands(coast.current, [...offsets.values()], origin, w, h, v.zoom, flat, day)
    })
    return () => cancelAnimationFrame(frame)
  }, [sample, board.notes, moving, draft, v, w, h, flat, day])
  function slipPosition(id: string): CSSProperties {
    const p = offsets.get(id)!
    const { w: width, h: height } = slip(w, v.zoom), right = w - width / 2 - 8
    // Keep a readable label at the edge without moving its anchor, unless it would come over another.
    const x = p.x < 0 || p.x > w ? p.x : Math.max(width / 2 + 8, Math.min(right, p.x))
    const over = x !== p.x && slips.some(n => {
      const o = offsets.get(n.id)!
      return Math.abs(o.y - p.y) < height && Math.abs(o.x - x) < width && Math.abs(o.x - x) < Math.abs(o.x - p.x)
    })
    return { top: p.y, left: over ? p.x : x, width }
  }
  const depth = here(nav).ref.kind
  const instrument = showGauge && (depth === 'run' || depth === 'result')
  const active = instrument ? null : over ?? (selected && anchor(selected) ? selected as Area : null)
  const related = active ? directory[active].adjacent : []
  const path = (a: string, b: string, hint: boolean) => {
    const x = offsets.get(a), y = offsets.get(b)
    if (!x || !y) return null
    const p = mid(x, y)
    return <path key={a + ':' + b} className={hint ? 'at-route' : 'at-connection'} d={'M' + x.x + ' ' + x.y + ' Q' + p.x + ' ' + (p.y - Math.min(106, distance(x, y) * .24)) + ' ' + y.x + ' ' + y.y} />
  }
  // Nothing is saved until a drag ends, so letting go of what is held puts it back where it was.
  const cancel = () => {
    if (!grip.current) return
    grip.current = null; pointers.current.clear(); sketch([]); hold(null); setDragging(false)
  }
  useEffect(() => {
    // Heard before anything else: Esc calls a drag off and does only that. So does a finger put down off the map.
    const key = (e: KeyboardEvent) => {
      const g = grip.current
      if (e.key !== 'Escape' || !g) return
      e.stopPropagation()
      // A pan goes back to what was shown, and leaves what was saved.
      const [was, seen] = g.back
      if (!held.current && !g.ink) { view(was!); if (seen !== was) turn?.(seen!) }
      cancel()
    }
    const lift = () => { pressed.current = false }
    const press = (e: PointerEvent) => {
      const el = e.target as Element
      pressed.current = true
      if (!host.current!.contains(el) || el.closest('.at-map-ui')) cancel()
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('pointerdown', press, true)
    window.addEventListener('pointerup', lift, true)
    window.addEventListener('pointercancel', lift, true)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('pointerdown', press, true)
      window.removeEventListener('pointerup', lift, true)
      window.removeEventListener('pointercancel', lift, true)
    }
  })
  function begin(e: Pointer<HTMLDivElement>) {
    if (e.button !== 0 || !(e.target instanceof Element) || e.target.closest('.at-map-ui')) return
    const id = e.target.closest<HTMLElement>('[data-item]')?.dataset.item
    const p = point(e), note = slips.find(n => n.id === id), back = [saved, shown]
    stroke.current.id = ''
    pointers.current.set(e.pointerId, p)
    e.currentTarget.setPointerCapture(e.pointerId)
    const [one, two] = pointers.current.values()
    if (one && two) {
      grip.current = { start: mid(one, two), view: v, back, span: Math.max(5, distance(one, two)) }
      hold(null); sketch([])
    } else if (id || tool !== 'ink') {
      grip.current = { id, start: p, view: v, back, off: note ? { x: note.x - at(p).x, y: note.y - at(p).y } : undefined }
    }
    else grip.current = { start: p, view: v, back, ink: [at(p)] }
  }
  function drag(e: Pointer<HTMLDivElement>) {
    const g = grip.current, p = point(e)
    if (!g || !pointers.current.has(e.pointerId)) return
    pointers.current.set(e.pointerId, p)
    const [one, two] = pointers.current.values()
    if (g.span && one && two) {
      view(move(g.view, f, g.start, mid(one, two), g.view.zoom * distance(one, two) / g.span))
      return
    }
    if (!dragging && distance(p, g.start) < 4) return
    setDragging(true)
    if (g.ink) {
      if (g.ink.length < 5000) g.ink.push(at(p))
      sketch([...g.ink])
    } else if (g.id && g.off && tool !== 'link') {
      // A piece let go past the edge would be lost to sight. It stops there.
      const size = slip(w, v.zoom), to = world({ x: at(p).x + g.off.x, y: at(p).y + g.off.y })
      const stop = (n: number, half: number, span: number) => Math.max(Math.min(half, span / 2), Math.min(Math.max(span - half, span / 2), n))
      hold({ id: g.id, ...at({ x: stop(to.x, size.w / 2, w), y: stop(to.y, size.h / 2, h) }) })
    } else if (tool !== 'link' || !g.id) view(move(g.view, f, g.start, p, g.view.zoom))
  }
  function end(e: Pointer<HTMLDivElement>) {
    const g = grip.current
    if (!g || !pointers.current.has(e.pointerId)) return
    const p = point(e), to = held.current
    cancel()
    if (g.span) return
    if (g.ink?.length && g.ink.length > 1) edit({ ...board, paths: [...board.paths, g.ink] })
    else if (to) reposition(to)
    else if (distance(g.start, p) < 5) {
      if (g.id) visit(g.id)
      else if (tool === 'move') leave()
    }
  }
  const cw = (tall ? 900 : 1200) * k, ch = (tall ? 1200 : 900) * k
  const home = !board.notes.length && !board.paths.length && !sample
  return <div ref={host} tabIndex={-1} role="group" aria-label="Map" className={'at-map at-tool-' + tool + (v.zoom < .8 ? ' at-far' : '') + (dragging ? ' at-dragging' : '')}
    onPointerDown={begin} onPointerMove={drag} onPointerUp={end} onPointerCancel={cancel}
    onKeyUp={e => {
      // A piece reached with Tab is shown, wherever it is.
      const p = e.key === 'Tab' && offsets.get((e.target as HTMLElement).dataset.item ?? '')
      if (p) follow(at(p))
    }}
    onDoubleClick={e => {
      if (tool === 'move' && !(e.target as Element).closest('button, .at-map-ui')) write(at(point(e)))
    }}
    onDragOver={e => e.preventDefault()} onDrop={e => {
      e.preventDefault()
      const pt = at(point(e)), data = e.dataTransfer, file = data.files[0]
      if (file) drop(file, pt)
      else if (data.getData('text/plain').trim()) add(pt, data.getData('text/plain').trim(), data.getData('application/x-atlas') || undefined)
    }}>
    <div className="at-grid" style={{ backgroundPosition: origin.x + 'px ' + origin.y + 'px' }}/>
    {!sample && slips.length > 0 && <canvas ref={coast} className="at-sites" aria-hidden="true"/>}
    <canvas hidden={!sample && !!slips.length} ref={canvas} aria-hidden="true" className={'at-land' + (!sample ? ' at-quiet' : instrument ? ' at-muted' : '')} style={{ width: cw, height: ch, left: origin.x - cw / 2, top: origin.y - ch / 2 }}/>
    <svg className="at-lines" width="100%" height="100%" aria-hidden="true">
      {active && related.map(id => path(active, id, true))}
      {board.links.map(([a, b]) => path(a, b, false))}
      {draft?.links.map(([a, b]) => path(a, b, true))}
      {[...board.paths, ink].map((pts, i) => pts.length > 1 && <polyline key={i} points={pts.map(p => { const t = world(p); return t.x + ',' + t.y }).join(' ')}/>)}
    </svg>
    {title && <div className="at-heading">
      <div className="at-kicker">{sample ? 'Centimanus  /  Example' : 'Personal atlas'}</div>
      <h1>{sample ? <>Whole <em>system</em></> : file.name}</h1>
    </div>}
    {home && title && tool === 'move' && <button type="button" className="at-map-ui at-begin" onClick={() => write(at({ x: w / 2, y: h / 2 }))}>
      <Icon name="add" size={31}/><span>Start anywhere.</span><small>Write a thought or drop a file</small>
    </button>}
    {instrument && <Gauge {...reading} at={{ x: w / 2, y: h * .47 }} size={Math.min(w * .88, h * .79, 655)}
      result={depth === 'result'} inspect={inspect}/>}
    {sample && !instrument && areas.map((id, i) => {
      const p = offsets.get(id)!
      const lead = tall ? 23 : (id === 'records' ? 44 : 32)
      const edge = w < 606 ? 46 : 69
      const dx = Math.max(-edge, Math.min(edge, Math.max(edge - p.x, Math.min(0, w - edge - p.x))))
      return <button key={id} type="button" data-item={id} aria-label={directory[id].title}
        onFocus={() => highlight(id)} onBlur={() => highlight(null)} onMouseEnter={() => highlight(id)} onMouseLeave={() => highlight(null)}
        onClick={e => { if (e.detail === 0) visit(id) }}
        style={{ ...pos(p), '--stem': lead + 'px', '--shift': dx + 'px' } as CSSProperties}
        className={'at-pin' + (selected === id || linking === id ? ' is-picked' : '') + (id === 'records' ? ' is-records' : '')}>
        <span className="at-pin-line"/><span className="at-beacon"/>
        <span className="at-placard"><span className="at-number">{'0' + (i + 1)}</span>{directory[id].title}</span>
      </button>
    })}
    {slips.map(n => <button type="button" data-item={n.id} key={n.id} style={slipPosition(n.id)}
      className={'at-slip' + (draft?.notes.includes(n) ? ' is-draft' : '') + (moving?.id === n.id ? ' is-held' : '') + (selected === n.id || linking === n.id ? ' is-picked' : '')}
      onClick={e => { if (e.detail === 0) visit(n.id) }}
      onKeyDown={e => nudge(e, n.id)} onBlur={() => { stroke.current.id = '' }}
      onKeyUp={e => { if (arrows[e.key]) stroke.current.at = e.timeStamp }}
      ><span className="at-kicker">{draft?.notes.includes(n) ? 'Draft' : n.source ? 'From thread' : 'Idea'}</span><span>{n.text}</span></button>)}
    <button className="at-map-ui at-angle" type="button" onClick={flatten} aria-label={flat ? 'Show relief' : 'Show topographic plan'}>
      <Compass tall={tall}/><span><Icon name={flat ? 'relief' : 'map'} size={15}/>{flat ? 'Relief' : 'Top down'}</span>
    </button>
    <div className="at-map-ui at-scale">
      <button type="button" aria-label="Zoom out" disabled={v.zoom <= .38} onClick={() => view({ ...v, zoom: Math.max(.38, v.zoom / 1.32) })}><Icon name="minus"/></button>
      <output>{Math.round(v.zoom * 100)}%</output>
      <button type="button" aria-label="Zoom in" disabled={v.zoom >= 5} onClick={() => view({ ...v, zoom: Math.min(5, v.zoom * 1.32) })}><Icon name="add"/></button>
      <button type="button" aria-label={sample ? 'Reset view' : 'Fit my work'} title={sample ? 'Reset view' : 'Fit my work'} onClick={reset}><Icon name="fit"/></button>
    </div>
  </div>
}
