// The canvas: a design that takes shape while an answer arrives, and that a person can take hold of meanwhile.
// It draws what the model says is seen and turns what hands do into the model's acts. It keeps no design of its
// own, and what arrives never takes the focus, scrolls the frame or moves what is held.
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { DragEvent as Dragged, KeyboardEvent as Key, PointerEvent as Pointer, ReactNode } from 'react'
import {
  add, BY_HAND, canDiscard, canRedo, canUndo, choices, choose, COLUMNS, discard, find, grab, hold, keep, leftOut, letGo, pin, redo, remove, retry, ROWS, same, see, set, standing,
  told, undo, withValue,
} from '../../../../atlas/src/canvas/index.ts'
import type { Box, Choice, Design, Field, Kind, Piece, Seen, Steps, Texts, Value } from '../../../../atlas/src/canvas/index.ts'
import { Icon, Seal } from '../Icons.tsx'
import type { IconName } from '../Icons.tsx'
import { relief } from '../relief.ts'
import { Act, QUIET } from './Act.tsx'
import { Editor, Face, Sign, texts, ways } from './Face.tsx'
import type { TextField, Written } from './Face.tsx'
import { beside, cellFor, moved, resized, reveal, roomFor } from './place.ts'
import type { Change } from './useCanvas.ts'
import { askOf, cutNotes, discardLabel, keepLabel, keepOff, kinds, marksOf, nameOf, news, NOBODY, notes, placeOf, spoken, stateLine } from './words.ts'
import './canvas.css'

type Props = {
  design: Design; change: Change
  picked: string | null; pick: (id: string | null) => void
  /** The person stopped a turn, and the design knows. The provider is still to be told. */
  onCancel: (turn: string, attempt: number) => void
  /** The person asks for a turn again. The provider is to be asked for this attempt. */
  onRetry: (turn: string, attempt: number) => void
  /** Nobody answers this conversation any more: there is nobody to cancel or to ask again, and nobody is told anything. */
  idle?: boolean
  /** A message is on its way and the design does not know of it yet. There is no Keep until it does; all else goes on. */
  held?: boolean
  day?: boolean
}
/** `free`: it moves with the pointer, and not the frame. `on`: it has begun to. */
type Drag = { id: string; pointer: number; what: 'move' | 'size'; x: number; y: number; box: Box; on: boolean; free: boolean; cx: number; cy: number }
type Edges = { left: number; top: number; right: number; bottom: number }
type Ghost = { id: string; what: 'move' | 'size'; dx: number; dy: number; to: Box }

const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
const signs: Record<ReturnType<typeof standing>['state'], IconName> = {
  none: 'note', arriving: 'more', waiting: 'minus', lost: 'link', failed: 'close', cancelled: 'close', whole: 'check', settled: 'check', aside: 'undo', stale: 'undo', replaced: 'undo',
}
const starts: { kind: Kind; size: { w: number; h: number }; texts: Texts; icon: IconName }[] = [
  { kind: 'heading', size: { w: 9, h: 2 }, texts: { text: 'A heading' }, icon: 'relief' },
  { kind: 'text', size: { w: 8, h: 2 }, texts: { text: 'Some words' }, icon: 'note' },
  { kind: 'action', size: { w: 7, h: 2 }, texts: { text: 'Whole project', leads: 'whole project' }, icon: 'go' },
]
const FILES = 'Files go on the map. None was read here.'
const HINT = 'Arrow keys move it, with Shift they resize it. Enter rewrites, P pins, Delete removes.'
const calls = (e: { ctrlKey: boolean; metaKey: boolean }) => e.ctrlKey || e.metaKey

export function Canvas({ design, change, picked, pick, onCancel, onRetry, idle = false, held = false, day = false }: Props) {
  const hint = useId(), whyOff = useId(), root = useRef<HTMLElement>(null), scroll = useRef<HTMLDivElement>(null), sheet = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState({ cell: 0, fits: true, w: 0, h: 0 }), { cell, fits } = room, [ghost, setGhost] = useState<Ghost | null>(null)
  const [wantsBefore, compare] = useState(false), [peek, look] = useState<{ id: string; field: Choice['field'] } | null>(null)
  const [editing, edit] = useState<{ id: string; field: TextField } | null>(null)
  const [spokenNow, speak] = useState(''), [out, setOut] = useState(false), [listed, list] = useState(false)
  const [left, setLeft] = useState<Steps>({ undo: 0, redo: 0 })
  const drag = useRef<Drag | null>(null), inSight = useRef(true), resting = useRef(0), written = useRef<Written | null>(null)

  // What is said of the design is said of it with nothing in the hand, so that a press alone changes no word and no button.
  const rest = design.grip ? letGo(design) : design
  const stand = standing(rest), offered = canDiscard(rest), before = wantsBefore && offered
  const pieces = see(design, before), open = before ? [] : choices(design)
  const gone = open.filter((c) => c.field === 'piece' && c.mine === 'gone')
  const piece = pieces.find((p) => p.id === picked), asked = open.filter((c) => c.id === picked), ask = asked[0]
  const looking = ask && peek && peek.id === ask.id && peek.field === ask.field ? ask : undefined
  const said = [...cutNotes(rest, left), ...notes(rest)], line = stateLine(rest, idle), keeps = keepLabel(rest), discards = discardLabel(rest)

  // The frame's size hangs on the room there is and on nothing that arrives.
  useLayoutEffect(() => {
    const el = scroll.current!
    const measure = () => {
      const w = el.offsetWidth - 20, h = el.offsetHeight - 20, cell = cellFor(w, h, barOf(el)), fits = cell * COLUMNS <= w && cell * (ROWS + 1) <= h
      setRoom((was) => (was.w === w && was.h === h ? was : { cell, fits, w, h }))
    }
    const observer = new ResizeObserver(measure)
    measure()
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const pickedNow = useRef(picked)
  pickedNow.current = picked
  const elementOf = (id: string) => sheet.current?.querySelector<HTMLElement>('[data-piece="' + CSS.escape(id) + '"]') ?? null
  /** Where a place on the frame is on the screen. Of a piece on its way there, this is where it will be. */
  const screen = (b: Box): Edges => {
    const r = sheet.current!.getBoundingClientRect(), left = r.left + b.x * cell, top = r.top + b.y * cell
    return { left, top, right: left + b.w * cell, bottom: top + b.h * cell }
  }
  /** The part of the frame that holds these, scrolled into sight no further than it must. */
  function show(...parts: (Edges | null | undefined)[]) {
    const view = scroll.current!, at = view.getBoundingClientRect(), rects = parts.filter((r) => !!r)
    if (!rects.length) return
    const x = view.scrollLeft - at.left, y = view.scrollTop - at.top
    view.scrollTo({
      left: reveal(Math.min(...rects.map((r) => r.left)) + x, Math.max(...rects.map((r) => r.right)) + x, view.scrollLeft, view.clientWidth),
      top: reveal(Math.min(...rects.map((r) => r.top)) + y, Math.max(...rects.map((r) => r.bottom)) + y, view.scrollTop, view.clientHeight),
    })
    see_()
  }
  /** Whether the picked piece is out of sight, for the button that finds it. What it asks may be in sight without it. */
  function see_() {
    const el = pickedNow.current && elementOf(pickedNow.current), view = scroll.current?.getBoundingClientRect()
    if (!el || !view) { inSight.current = true; setOut(false); return }
    const seen = (el: Element | null | undefined) => {
      if (!el) return false
      const r = el.getBoundingClientRect()
      const w = Math.min(r.right, view.right) - Math.max(r.left, view.left), h = Math.min(r.bottom, view.bottom) - Math.max(r.top, view.top)
      return w > Math.min(24, r.width / 2) && h > Math.min(16, r.height / 2)
    }
    inSight.current = seen(el)
    setOut(!inSight.current && !seen(sheet.current?.querySelector('.cv-ask')))
  }
  // The room changed, for a thread that came or went: what was picked and in sight still is.
  const boxOf = (id: string | null) => pieces.find((p) => p.id === id)?.box ?? gone.find((c) => c.id === id)?.piece.box
  const drawnAt = useRef(cell), still = drawnAt.current !== cell
  useLayoutEffect(() => {
    drawnAt.current = cell
    const at = boxOf(picked)
    if (at && inSight.current && !drag.current) show(screen(at))
  }, [room])
  useLayoutEffect(see_, [picked, design, room, before])
  // What was just picked is wholly in sight, and with it what it asks. Only a pick scrolls for that, never an arrival.
  useEffect(() => {
    look(null)
    if (!picked || drag.current) return
    const frame = requestAnimationFrame(() => { if (!drag.current && sheet.current?.querySelector('.cv-ask')) bring(picked) })
    return () => cancelAnimationFrame(frame)
  }, [picked, before])
  function bring(id: string) {
    const card = sheet.current?.querySelector('.cv-ask')?.getBoundingClientRect(), at = elementOf(id)?.getBoundingClientRect()
    show(at, card)
    if (card) show(sheet.current!.querySelector('.cv-ask')!.getBoundingClientRect())
  }

  // Pieces that were never here before come in with one movement. One that comes back with undo does not.
  const known = useRef(new Map<string, number>()), first = useRef(true)
  const arriving = (id: string) => { const t = known.current.get(id); return t === undefined ? !first.current : performance.now() - t < 500 }
  useEffect(() => {
    for (const p of pieces) if (!known.current.has(p.id)) known.current.set(p.id, first.current ? -1e9 : performance.now())
    first.current = false
  })

  // What arrives is said once for all that came in a while, and only what the person has not done themselves.
  const heard = useRef(design), since = useRef(0)
  useEffect(() => {
    if (heard.current.turns === design.turns) { heard.current = design; return }
    since.current ||= performance.now()
    const wait = Math.max(0, Math.min(900, 2500 - (performance.now() - since.current)))
    const timer = setTimeout(() => {
      const words = news(heard.current, design, idle)
      heard.current = design
      since.current = 0
      if (words) speak(words)
    }, wait)
    return () => clearTimeout(timer)
  }, [design])

  // What a saved copy has no room for is looked at when the design has come to rest, by when the page has saved it. Said
  // aloud once, and not again for each step more.
  useEffect(() => {
    const timer = setTimeout(() => {
      const now = leftOut(design)
      if (same(now, left)) return
      if (!left.undo && !left.redo) speak(cutNotes(design, now).at(-1)!)
      setLeft(now)
    }, 700)
    return () => clearTimeout(timer)
  }, [design])

  const was = useRef(idle)
  useEffect(() => {
    if (idle && !was.current) speak(NOBODY)
    was.current = idle
  }, [idle])

  // What an act came to is said from the design that comes back, since the page may turn the act down. What arrives in
  // the meantime does not count: it never changes what is the person's own.
  const [act, tell] = useState<{ was: Design; words: (now: Design, done: boolean) => string | false } | null>(null)
  const after = (words: (now: Design, done: boolean) => string | false) => tell({ was: design, words })
  useEffect(() => {
    const words = act?.words(design, design.mine !== act.was.mine)
    if (words) speak(words)
  }, [act])

  // A button that did its work may be gone with it. The focus then goes to the picked piece, or to the frame.
  const focused = document.activeElement
  useLayoutEffect(() => {
    const now = document.activeElement
    if (!focused || focused === document.body || !lost(focused) || now !== document.body && now !== focused) return
    if (mine.current) ((picked && elementOf(picked)) || sheet.current)?.focus({ preventScroll: true })
  })
  const mine = useRef(false)
  useEffect(() => { mine.current = root.current!.contains(document.activeElement) })

  /** Whether the words that are being written may be let go as they are. If not, the field has the focus and says why. */
  const may = () => {
    const ok = written.current?.may() ?? true
    if (!ok) speak('The words are too long to leave.')
    return ok
  }
  /** An act of the person's. None takes away words that cannot be let go yet. */
  const does: Change = (to) => { if (may()) change(to) }

  // A button on the frame is often gone once it is pressed, and what lies under it is not what the second press of a
  // double click is for. That press, soon after and in the same place, does nothing, and takes no focus.
  const last = useRef({ x: 0, y: 0 }), spent = useRef({ x: 0, y: 0, when: -QUIET }), dead = useRef(false)
  const once = (act: () => void) => (when: number) => { spent.current = { ...last.current, when }; act() }
  function pressed(e: Pointer) {
    last.current = { x: e.clientX, y: e.clientY }
    dead.current = e.timeStamp - spent.current.when < QUIET && Math.hypot(e.clientX - spent.current.x, e.clientY - spent.current.y) < 24
  }

  // By hand: one pointer holds one piece, from the press on, so that nothing that arrives moves it from under the hand.
  // Nothing is the design's until it is let go, so to call it off is to let go.
  const point = (e: { clientX: number; clientY: number }) => {
    const r = sheet.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const aim = (g: Drag, e: { clientX: number; clientY: number }) => {
    const p = point(e), dx = p.x - g.x, dy = p.y - g.y
    return { dx, dy, to: (g.what === 'move' ? moved : resized)(g.box, dx / cell, dy / cell) }
  }
  /** `at`: where it is let go. The pointer may have come further than what was last drawn. */
  function stop(at?: { clientX: number; clientY: number }) {
    const g = drag.current, to = g?.on && at ? aim(g, at).to : undefined
    drag.current = null
    clearTimeout(resting.current)
    setGhost(null)
    if (!g) return
    change((d) => letGo(d, to))
    if (to && !same(to, g.box)) after((_, done) => done && (g.what === 'move' ? `Moved to ${placeOf(to)}.` : `Now ${to.w} by ${to.h}.`))
  }
  /** The frame has the pointer, so it hears of the second click too. What was clicked is what lies under it. */
  function twice(e: { clientX: number; clientY: number }) {
    if (dead.current) return
    const el = document.elementFromPoint(e.clientX, e.clientY), id = el?.closest<HTMLElement>('[data-piece]')?.dataset.piece, p = pieces.find((p) => p.id === id)
    if (p && !before && editing?.id !== p.id && may()) edit({ id: p.id, field: (el?.closest<HTMLElement>('[data-field]')?.dataset.field as TextField | undefined) ?? texts[p.kind][0]! })
  }
  const stopNow = useRef(stop)
  stopNow.current = stop
  function take(g: Drag) {
    g.on = true
    pick(g.id)
    look(null)
  }
  function down(e: Pointer<HTMLDivElement>) {
    const el = e.target as Element, id = el.closest<HTMLElement>('[data-piece]')?.dataset.piece ?? (el.closest('[data-size]') ? picked : null)
    if (e.button !== 0 || drag.current || dead.current || el.closest('textarea, button')) return
    if (!may()) { dead.current = true; return }
    const p = pieces.find((p) => p.id === id)
    if (!p) { if (!el.closest('.cv-ask')) pick(null); return }
    // The words that were being written are let go first: the hand holds one thing.
    if (written.current) { written.current.end(); edit(null) }
    const what = el.closest('[data-size]') ? 'size' : 'move', at = point(e)
    // On a frame that scrolls, a finger scrolls it, unless it is on what is picked or rests on a piece for a moment.
    const free = e.pointerType !== 'touch' || fits || p.id === picked
    drag.current = { id: p.id, pointer: e.pointerId, what, ...at, box: p.box, on: false, free: free && !before, cx: e.clientX, cy: e.clientY }
    if (!before) change((d) => grab(d, p.id, 'box'))
    if (!before && !free) resting.current = window.setTimeout(() => {
      const g = drag.current
      if (g && !g.on) { g.free = true; take(g); setGhost({ id: g.id, what: g.what, dx: 0, dy: 0, to: g.box }) }
    }, 320)
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  function to(e: { clientX: number; clientY: number }) {
    const g = drag.current
    if (!g) return
    const { dx, dy, to } = aim(g, e)
    if (!g.on) {
      if (Math.hypot(dx, dy) < 4) return
      if (!g.free) { clearTimeout(resting.current); return }
      take(g)
    }
    setGhost({ id: g.id, what: g.what, dx, dy, to })
  }
  function move(e: Pointer) {
    const g = drag.current
    if (!g || g.pointer !== e.pointerId) return
    g.cx = e.clientX
    g.cy = e.clientY
    to(e)
  }
  function up(e: Pointer) {
    const g = drag.current
    if (!g || g.pointer !== e.pointerId) return
    const tap = !g.on && Math.hypot(e.clientX - g.cx, e.clientY - g.cy) < 6
    // Pressed, moved and let go in one breath, no move may have been heard yet.
    to(e)
    stop(e)
    if (tap && g.what === 'move') pick(g.id)
  }
  useEffect(() => {
    // Heard before anything else: Esc calls a drag off and does only that. So does a second finger, wherever it is put.
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !drag.current?.on) return
      e.stopPropagation()
      e.preventDefault()
      stopNow.current()
    }
    const press = (e: PointerEvent) => { if (drag.current && e.pointerId !== drag.current.pointer) stopNow.current() }
    // Once a finger holds a piece, the browser does not scroll with it.
    const touch = (e: TouchEvent) => { if (drag.current?.on) e.preventDefault() }
    const el = sheet.current!
    window.addEventListener('keydown', key, true)
    window.addEventListener('pointerdown', press, true)
    el.addEventListener('touchmove', touch, { passive: false })
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('pointerdown', press, true)
      el.removeEventListener('touchmove', touch)
    }
  }, [])
  // A canvas that goes lets go of what it held.
  useEffect(() => () => { if (drag.current) { drag.current = null; change((d) => letGo(d)) } }, [])
  // Held near the edge of the view, a piece takes the view along.
  useEffect(() => {
    if (!ghost) return
    const view = scroll.current!, frame = requestAnimationFrame(() => {
      const g = drag.current, r = view.getBoundingClientRect()
      if (!g?.on) return
      const near = (at: number, low: number, high: number) => (at < low + 30 ? -8 : at > high - 30 ? 8 : 0), x = view.scrollLeft, y = view.scrollTop
      view.scrollBy(near(g.cx, r.left, r.right), near(g.cy, r.top, r.bottom))
      if (view.scrollLeft !== x || view.scrollTop !== y) to({ clientX: g.cx, clientY: g.cy })
    })
    return () => cancelAnimationFrame(frame)
  }, [ghost])

  // By keys. A run of arrows is one step, while it is held down or goes on within half a second.
  const run = useRef({ id: '', at: 0 })
  function keys(e: Key, p: Seen) {
    if (calls(e) || e.altKey || drag.current) return
    const a = arrows[e.key], act = (to: (d: Design) => Design) => { e.preventDefault(); if (!before) does(to) }
    // One press is one act, but for arrows. The key may have been held since it pressed a button that is gone.
    if (e.repeat && !a) { e.preventDefault(); return }
    if (a) {
      const again = run.current.id === p.id && (e.repeat || e.timeStamp - run.current.at < 500), to = (e.shiftKey ? resized : moved)(p.box, ...a)
      run.current = { id: p.id, at: e.timeStamp }
      act((d) => set(d, p.id, 'box', to, again))
      const sized = e.shiftKey
      // At the edge it stays where it is, and that is said too.
      if (!before) after((now) => { const b = see(now).find((q) => q.id === p.id)?.box; return !!b && (sized ? `${b.w} by ${b.h}` : placeOf(b)) })
      if (!before) show(screen(to))
    } else if (e.key === 'Enter' || e.key === 'F2') {
      e.preventDefault()
      if (!before && may()) edit({ id: p.id, field: texts[p.kind][0]! })
    } else if (e.key === 'Delete' || e.key === 'Backspace') act((d) => remove(d, p.id))
    else if (e.key.toLowerCase() === 'p') act((d) => pin(d, p.id, !p.pinned))
  }
  /** Keys that were pressed in here are not the page's: a letter on a piece writes no idea on the map. */
  function any(e: Key) {
    const typing = e.target instanceof HTMLTextAreaElement
    if (!typing && calls(e) && ['z', 'y'].includes(e.key.toLowerCase())) {
      e.preventDefault()
      does(e.key.toLowerCase() === 'y' || e.shiftKey ? redo : undo)
    } else if (e.key === 'Escape') {
      if (looking) look(null)
      else if (listed) list(false)
      else if (picked) pick(null)
      else return
    }
    e.stopPropagation()
  }

  // A browser opens a file that is dropped on a page, and the page is gone. So none is taken here, and nothing is read.
  // Words may still be dragged into the field that is being written in.
  const [files, setFiles] = useState(false), leaves = useRef(0)
  useEffect(() => () => clearTimeout(leaves.current), [])
  function dropped(e: Dragged) {
    const has = e.dataTransfer.types.includes('Files')
    e.stopPropagation()
    if (!has && e.target instanceof HTMLTextAreaElement) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'none'
    if (!has) return
    if (!files) speak(FILES)
    setFiles(true)
    clearTimeout(leaves.current)
    leaves.current = window.setTimeout(() => setFiles(false), 4000)
  }

  function insert(s: typeof starts[number]) {
    if (!may()) return
    const view = scroll.current!, r = sheet.current!.getBoundingClientRect(), v = view.getBoundingClientRect()
    const near = { x: (v.left + v.width / 2 - r.left) / cell, y: (v.top + v.height / 2 - r.top) / cell }
    const put = (d: Design) => add(d, s.kind, roomFor(s.size, see(d).map((p) => p.box), near), s.texts), id = BY_HAND + (design.made + 1)
    if (put(design) === design) { speak('There is no room for another piece.'); return }
    change(put)
    compare(false)
    pick(id)
    after((_, done) => done && `${kinds[s.kind]} added.`)
    requestAnimationFrame(() => { const el = elementOf(id); show(el?.getBoundingClientRect()); el?.focus({ preventScroll: true }) })
  }
  function go(id: string) {
    pick(id)
    requestAnimationFrame(() => { bring(id); elementOf(id)?.focus({ preventScroll: true }) })
  }
  function settle(c: Choice, which: 'mine' | 'theirs') {
    if (!may()) return
    look(null)
    change((d) => choose(d, c.id, c.field, which))
    after((_, done) => done && (which === 'mine' ? 'Yours stays.' : 'The answer’s is taken. Undo brings yours back.'))
  }
  const { turn } = stand
  function cancel() {
    if (!turn) return
    change((d) => told(d, { turn: turn.turn, attempt: turn.attempt, what: 'cancelled' }))
    onCancel(turn.turn, turn.attempt)
  }
  function again() {
    if (!turn) return
    change((d) => retry(d, turn.turn))
    onRetry(turn.turn, find(retry(design, turn.turn).turns, turn.turn)?.attempt ?? turn.attempt)
  }
  function finish(keepIt: boolean) {
    if (!may()) return
    if (!keepIt && !idle && stand.canCancel && turn?.events.length) onCancel(turn.turn, turn.attempt)
    change(keepIt ? keep : discard)
    compare(false)
    after((now, done) => done && (keepIt ? `Kept as revision ${now.mine.kept.n}.` : 'Put away. Undo brings it back.'))
  }

  const place = (b: Box) => ({ left: b.x * cell, top: b.y * cell, width: b.w * cell, height: b.h * cell })
  function drawn(p: Seen): ReactNode {
    const g = ghost?.id === p.id ? ghost : null, wish = looking?.id === p.id ? looking : undefined
    const shown: Piece = wish && wish.field !== 'piece' ? withValue(p, wish.field as Field, wish.theirs as Value) : p, at = place(shown.box)
    const now = !g ? at : g.what === 'move' ? { ...at, left: at.left + g.dx, top: at.top + g.dy } : { ...at, width: Math.max(cell, at.width + g.dx), height: Math.max(cell, at.height + g.dy) }
    // Pressed, it says of itself what it said before.
    const as = design.grip?.id === p.id ? see(rest, before).find((q) => q.id === p.id) : undefined
    const told = as ? { ...p, set: as.set, latest: as.latest, choices: as.choices } : p, marks = marksOf(told), writes = editing?.id === p.id ? editing.field : null, on = p.id === picked
    return <Fragment key={p.id}>
      {g && <div className="cv-target" style={place(g.to)}/>}
      <div data-piece={p.id} tabIndex={0} role={writes ? 'group' : 'button'} aria-pressed={writes ? undefined : on} aria-label={spoken(told)} aria-describedby={hint} style={now}
        className={['cv-piece', on && 'is-picked', g && 'is-held', writes && 'is-written', (told.set.length > 0 || p.pinned || p.byHand) && 'is-theirs-to-keep', arriving(p.id) && 'is-arriving',
          wish && 'is-theirs', wish?.field === 'piece' && 'is-leaving', (fits || on) && 'is-loose'].filter(Boolean).join(' ')}
        onFocus={(e) => { if (e.target === e.currentTarget && !drag.current && !on) { pick(p.id); show(screen(p.box)) } }}
        onKeyDown={(e) => { if (e.target === e.currentTarget) keys(e, p) }} onBlur={() => { run.current.id = '' }}>
        <Face piece={g?.what === 'size' ? { ...shown, box: g.to } : shown} cell={cell} editing={writes} editor={(field) => <Editor key={field} kind={p.kind} field={field} was={p.texts[field] ?? ''} written={written}
          label={`${kinds[p.kind]}, ${field === 'text' ? 'words' : 'label'}`} required={field === (p.kind === 'result' || p.kind === 'evidence' ? 'label' : 'text')}
          start={() => { pick(p.id); change((d) => grab(d, p.id, field)) }}
          hold={(text) => change((d) => (d.grip?.id === p.id && d.grip.field === field ? hold(d, text) : set(d, p.id, field, text, true)))}
          end={(text) => change((d) => (d.grip?.id === p.id && d.grip.field === field ? letGo(d, text) : text === undefined ? d : set(d, p.id, field, text, true)))}
          leave={(next) => {
            const other = next && texts[p.kind][texts[p.kind].indexOf(field) + 1]
            edit((was) => (was?.id !== p.id || was.field !== field ? was : other ? { id: p.id, field: other } : null))
          }}/>}/>
        {marks.length > 0 && !writes && <span className="cv-marks" aria-hidden="true">
          {wish ? <span className="cv-mark is-choice"><Sign name="choice"/><span>As the answer has it</span></span>
            : marks.map((m) => <span key={m.name} className={'cv-mark is-' + m.name} title={m.word}><Sign name={m.name}/><span>{m.word}</span></span>)}
        </span>}
      </div>
      {on && !before && !writes && !g && <div className="cv-size" data-size="" aria-hidden="true" style={{ left: now.left + now.width, top: now.top + now.height }}/>}
      {on && ask && !writes && !g && askCard(ask, p.box)}
    </Fragment>
  }
  /**
   * What the answer wants of the picked piece, beside it. It stays where it is while theirs is looked at, and also when
   * more arrives. Each way out has its own place, and theirs can be taken once it is looked at.
   */
  const spot = useRef({ key: '', at: { x: 0, y: 0 } })
  function askCard(c: Choice, at: Box): ReactNode {
    const words = askOf(c), size = { w: 296 / cell, h: (c.field === 'piece' ? 137 : c.field === 'box' ? 162 : 184) / cell }
    const key = JSON.stringify([c.id, c.field, at, cell, fits]), means = JSON.stringify([c.id, c.field, c.theirs])
    if (spot.current.key !== key) spot.current = { key, at: beside(at, size, pieces.filter((p) => p.id !== c.id).map((p) => p.box), !fits) }
    return <div className={'cv-ask is-' + (c.field === 'piece' || c.field === 'box' ? c.field : 'text')} role="group" aria-label="A choice about this piece"
      style={{ left: spot.current.at.x * cell, top: spot.current.at.y * cell, width: 296 }}>
      <p>{words.says}{asked.length > 1 && <small>1 of {asked.length}</small>}</p>
      {words.theirs && <p className="cv-wish">{words.theirs}</p>}
      <div className="cv-ways">
        <Act className="cv-button" means={'mine ' + means} act={once(() => settle(c, 'mine'))}>{words.mine}</Act>
        <Act className="cv-button" means={'look ' + means} aria-pressed={!!looking} act={once(() => look(looking ? null : { id: c.id, field: c.field }))}>{words.look}</Act>
        <Act className="cv-button is-hot is-take" means={!!looking + ' take ' + means} disabled={!looking} title={looking ? undefined : 'Look at it first'} act={once(() => settle(c, 'theirs'))}>{words.take}</Act>
      </div>
    </div>
  }
  const tool = (icon: IconName, name: string, act: () => void, more: { off?: boolean; on?: boolean; word?: string; wide?: string; why?: string; each?: boolean } = {}) =>
    <Act className="cv-tool" each={more.each} means={more.each ? name : name + ' ' + (piece?.id ?? '')} aria-label={name} title={more.why ?? name} disabled={more.off} aria-pressed={more.on} act={act}>
      <Icon name={icon} size={17}/>{more.word && <span>{more.word}{more.wide && <i aria-hidden="true">{more.wide}</i>}</span>}</Act>

  const off = offered || keeps ? keepOff(rest, idle, held) : null
  return <section ref={root} className={'cv' + (before ? ' is-before' : '')} aria-label="Canvas" onKeyDown={any} onPointerDownCapture={pressed}
    onMouseDownCapture={(e) => { if (dead.current) e.preventDefault() }} onDragEnter={dropped} onDragOver={dropped} onDrop={dropped}>
    {/* Every act has a place of its own, and one that is not there leaves it empty. */}
    <header className="cv-bar">
      <div className={'cv-state is-' + stand.state}>
        <Icon name={signs[stand.state]} size={16}/>
        <div>
          <p>{line}</p>
          {said.length > 0 && <small>{said.at(-1)}{said.length > 1 && <b> +{said.length - 1}</b>}</small>}
          <svg aria-hidden="true" width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4"><path d={listed ? 'M1 8 6 3l5 5' : 'M1 4l5 5 5-5'}/></svg>
          <Act className="cv-notes" means="line" aria-label="The whole line, and all that is noted" aria-expanded={listed} act={() => list(!listed)}/>
        </div>
        {listed && <ul className="cv-list" tabIndex={0} aria-label="What is said of the answer">{[line, ...(off ? [`Keep is off. ${off.why}`] : []), ...said].map((n, i) => <li key={i}>{n}</li>)}</ul>}
      </div>
      <div className="cv-turn">
        {stand.canCancel && !idle && <Act className="cv-button is-cancel" means={'cancel ' + turn?.turn} act={cancel}>Cancel</Act>}
        {stand.canRetry && !idle && <Act className="cv-button is-retry" means={'retry ' + turn?.turn + ' ' + turn?.attempt} act={again}>Retry</Act>}
      </div>
      <div className="cv-offer" role="group" aria-label="What is offered">
        {offered && <Act className="cv-button cv-flip" means="flip" aria-pressed={before} act={() => { if (may()) compare(!before) }}><span aria-hidden={!before}>Preview</span><span aria-hidden={before}>Before</span></Act>}
        {offered && <Act className="cv-button is-plain" means={discards} act={() => finish(false)}>{discards}</Act>}
        {(offered || keeps) && <Act className="cv-button is-hot" means={'keep ' + keeps} off={!!off} title={off?.why} aria-describedby={off ? whyOff : undefined} act={() => finish(true)}>
          {off ? <>Keep<small aria-hidden="true">{off.short}</small></> : keeps}</Act>}
      </div>
    </header>
    <div className="cv-room">
      <div className="cv-scroll" ref={scroll} onScroll={see_}>
        <div className="cv-frame" style={{ width: COLUMNS * cell, height: (ROWS + 1) * cell, ['--cell' as string]: cell + 'px' }}>
          <div className="cv-head" aria-hidden="true"><Seal/>Centimanus<i/><span>Atlas</span></div>
          <div className={'cv-sheet' + (ghost ? ' is-busy' : '') + (still ? ' is-still' : '')} ref={sheet} tabIndex={-1} role="group" aria-label={`The design, ${pieces.length} ${pieces.length === 1 ? 'piece' : 'pieces'}`}
            onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => stop()} onDoubleClick={twice} onContextMenu={(e) => { if (drag.current) e.preventDefault() }}>
            <Ground day={day}/>
            {cell > 0 && pieces.map(drawn)}
            {gone.map((c) => <Fragment key={c.id}>
              <Act data-piece={c.id} means={'gone ' + c.id} className={'cv-gone' + (looking?.id === c.id ? ' is-theirs' : '') + (c.id === picked ? ' is-picked' : '')} style={place(c.piece.box)}
                act={once(() => pick(c.id))}>{looking?.id === c.id ? <Face piece={c.piece} cell={cell} editing={null} editor={() => null}/> : <span><Sign name="choice"/>Left out: {nameOf(c.piece)}</span>}</Act>
              {c.id === picked && askCard(c, c.piece.box)}
            </Fragment>)}
            {!pieces.length && !gone.length && <p className="cv-empty">{before ? 'Before, there was nothing here.' : <>The screen<br/>takes shape here.</>}</p>}
          </div>
        </div>
      </div>
      {files && <p className="cv-files">{FILES}</p>}
      {out && <Act className="cv-button cv-find" means={'find ' + picked} act={once(() => { if (picked) go(picked) })}><Icon name="fit" size={15}/>Find <span>“{piece ? nameOf(piece) : 'it'}”</span></Act>}
    </div>
    <footer className="cv-foot">
      <div className="cv-tools" role="group" aria-label={piece ? 'The picked piece' : 'Add a piece'}>
        {before ? <span className="cv-name">Before is for looking. Preview is where things move.</span> : piece ? <>
          <span className="cv-name"><small>{kinds[piece.kind]}</small>{nameOf(piece)}</span>
          {tool('ink', 'Rewrite', () => { if (may()) edit({ id: piece.id, field: texts[piece.kind][0]! }) }, { word: 'Rewrite' })}
          {tool('pin', piece.pinned ? 'Unpin' : 'Pin: no answer changes it', () => does((d) => pin(d, piece.id, !piece.pinned)), { on: piece.pinned, word: piece.pinned ? 'Pinned' : 'Pin', wide: 'Pinned' })}
          {tool('trash', 'Remove', () => { if (may()) { change((d) => remove(d, piece.id)); after((_, done) => done && 'Removed. Undo brings it back.') } })}
          {piece.kind === 'action' && tool(ways[piece.texts.leads ?? ''] ?? 'go', `Leads to: ${piece.texts.leads ?? 'nowhere yet'}`, () => {
            if (!may()) return
            const all = Object.keys(ways), next = all[(all.indexOf(piece.texts.leads ?? '') + 1) % all.length]!
            change((d) => set(d, piece.id, 'leads', next))
            after((_, done) => done && `Leads to: ${next}.`)
          })}
        </> : <>
          <span className="cv-name">Add</span>
          {starts.map((s) => <Fragment key={s.kind}>{tool(s.icon, `Add a ${kinds[s.kind].toLowerCase()}`, () => insert(s), { word: kinds[s.kind] })}</Fragment>)}
        </>}
      </div>
      <div className="cv-tools">
        {open.length > 0 && <Act className="cv-tool is-asking" means="next choice" aria-label={`${open.length} ${open.length === 1 ? 'choice' : 'choices'} to make: show the next`} act={() => {
          const i = open.findIndex((c) => c.id === picked), next = open.slice(i + 1).find((c) => c.id !== picked) ?? open[0]!
          go(next.id)
        }}><Sign name="choice"/><b>{open.length}</b><span>to choose</span></Act>}
        {tool('undo', 'Undo', () => does(undo), { off: !canUndo(design), each: true, why: canUndo(design) || !design.cut.undo ? undefined : said[0] })}
        {tool('redo', 'Redo', () => does(redo), { off: !canRedo(design), each: true, why: said.find((n) => n.startsWith('Redo is off')) })}
      </div>
    </footer>
    <div id={hint} hidden>{HINT}</div>
    {off && <div id={whyOff} hidden>{off.why}</div>}
    <div className="cv-said" role="status">{spokenNow}</div>
  </section>
}

/** What a scrollbar takes here, whether or not there is one now. */
function barOf(el: HTMLElement): number {
  const probe = document.createElement('div')
  probe.style.cssText = 'position: absolute; visibility: hidden; width: 90px; height: 90px; overflow: scroll'
  el.parentElement!.append(probe)
  const bar = probe.offsetWidth - probe.clientWidth
  probe.remove()
  return bar
}
const lost = (el: Element) => !el.isConnected || el.matches(':disabled')

/**
 * The relief under the screen, faint, as the map has it. It is the frame's ground and says nothing, so it is drawn
 * when the page has nothing better to do, and once for each face.
 */
const grounds = new Map<boolean, ImageData>()
function Ground({ day }: { day: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const draw = () => {
      const had = grounds.get(day), made = had ? null : relief({ flat: true, tall: false }, day)
      const image = had ?? new ImageData(made!.rgba, made!.cols, made!.rows), el = canvas.current!
      grounds.set(day, image)
      el.width = image.width
      el.height = image.height
      el.getContext('2d')?.putImageData(image, 0, 0)
    }
    if (grounds.has(day)) { draw(); return }
    const wait = requestIdleCallback(draw, { timeout: 3000 })
    return () => cancelIdleCallback(wait)
  }, [day])
  return <canvas ref={canvas} className="cv-ground" aria-hidden="true"/>
}
