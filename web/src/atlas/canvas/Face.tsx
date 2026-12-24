// A piece as it would look in the finished screen. All text here came from outside or from the person, and is
// drawn as text only. A control is a picture of one: it leads nowhere.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { clean, fit, LONGEST } from '../../../../atlas/src/canvas/index.ts'
import type { Kind, Piece } from '../../../../atlas/src/canvas/index.ts'
import { Icon } from '../Icons.tsx'
import type { IconName } from '../Icons.tsx'
import type { Mark } from './words.ts'

export type TextField = 'text' | 'label'
/** The texts a person rewrites in place. Which revision a result covers is a fact, and not theirs to write. */
export const texts: Record<Kind, readonly TextField[]> = {
  heading: ['text'], text: ['text'], result: ['text', 'label'], evidence: ['text', 'label'], action: ['text'],
}
export const ways: Record<string, IconName> = { 'saved place': 'next', 'whole project': 'map', evidence: 'file' }

type Props = { piece: Piece; cell: number; editing: TextField | null; editor: (field: TextField) => ReactNode }
export function Face({ piece, cell, editing, editor }: Props) {
  const { kind, texts: t } = piece
  const { host, cut } = useFit([kind, t.text, t.label, t.covers, piece.box.w, piece.box.h, cell, editing])
  const line = (field: TextField, className: string) => editing === field ? <div className={className}>{editor(field)}</div>
    : t[field] !== undefined && <div className={className} data-field={field}>{t[field]}</div>
  return <div ref={host} className={'cv-face cv-' + kind + (cut ? ' is-cut' : '')}>
    {(kind === 'result' || kind === 'evidence') && line('label', 'cv-label')}
    {kind === 'action' && <Icon name={ways[t.leads ?? ''] ?? 'go'} size={Math.round(Math.min(22, cell * .5))}/>}
    {line('text', 'cv-words')}
    {t.covers !== undefined && <div className="cv-covers"><i/>Covers <b>{t.covers}</b></div>}
    {cut && <span className="cv-cut" title="There is more text than room. Make it larger.">…</span>}
  </div>
}

// The words of a piece give way, never its label or the revision it covers. They
// are as large as its box allows, in a few steps, and never too small to read. What does not fit is cut, and that is shown.
const steps = [1, .86, .74, .64, .54]
function useFit(on: unknown[]) {
  const host = useRef<HTMLDivElement>(null), [cut, setCut] = useState(false)
  const measure = () => {
    const el = host.current
    if (!el) return
    const all = [el, ...el.querySelectorAll('.cv-words')], fits = () => all.every((e) => e.scrollHeight <= e.clientHeight + 1 && e.scrollWidth <= e.clientWidth + 1)
    const step = steps.find((s) => { el.style.setProperty('--fit', String(s)); return fits() })
    setCut(step === undefined)
  }
  useLayoutEffect(measure, on)
  // The typefaces may come after the first drawing.
  useEffect(() => {
    let on = true
    void document.fonts?.ready.then(() => { if (on) measure() })
    return () => { on = false }
  }, [])
  return { host, cut }
}

/** The signs that stand at a piece: four shapes, so that none hangs on its colour. */
export function Sign({ name }: { name: Mark['name'] }) {
  if (name === 'pinned') return <Icon name="pin" size={12}/>
  if (name === 'yours') return <Icon name="ink" size={12}/>
  return <svg aria-hidden="true" width="11" height="11" viewBox="0 0 12 12" stroke="currentColor" strokeWidth="1.2" fill="none">
    <path d="M6 .9 11.1 6 6 11.1.9 6Z" fill={name === 'choice' ? 'currentColor' : 'none'}/>
    {name === 'changed' && <path d="M6 .9V11.1L.9 6Z" fill="currentColor"/>}
  </svg>
}

/** The words that are being written, for whoever would take the field away. */
export type Written = {
  /** Whether they may be let go as they are. When not, the field takes the focus and says why. */
  may: () => boolean
  /** Lets them go now, before something else is taken in hand. */
  end: () => void
}
type Writing = {
  kind: Kind; field: TextField; was: string; label: string; required: boolean; written: RefObject<Written | null>
  /** How it ended: with other words, called off, or on to the next text of the piece. */
  start: () => void; hold: (text: string) => void; end: (text: string | undefined) => void; leave: (next?: boolean) => void
}
/** Why a text may not stand there, or null. An empty one is not refused: it leaves what was there. */
function refusal(kind: Kind, field: TextField, text: string): string | null {
  if (!text.trim() || fit(kind, field, text).ok) return null
  const over = text.length - LONGEST.text
  return over > 0 ? `Too long by ${over}. There is room for ${LONGEST.text} characters.` : 'This cannot stand here.'
}
/** As much of the words as there is room for. */
const roomOf = (text: string): string => clean(text.slice(0, LONGEST.text))
/**
 * A text rewritten where it stands. It is the person's from the start, and every way out but Esc keeps it. What is no
 * text is taken out as it is typed or pasted. While it is too long the field stays open, with the words in it, and what
 * there is room for is the design's as soon as the person turns to something off the canvas. With each key the design
 * has them in the hand, for a page that goes away with the canvas.
 */
export function Editor({ kind, field, was, label, required, written, start, hold, end, leave }: Writing) {
  const [text, write] = useState(was), now = useRef(was), off = useRef(false), box = useRef<HTMLTextAreaElement>(null), caret = useRef<number | null>(null)
  const first = useRef(was)
  const why = refusal(kind, field, text)
  const may = () => {
    const ok = refusal(kind, field, now.current) === null
    if (!ok) box.current?.focus()
    return ok
  }
  useEffect(() => {
    let over = false
    const finish = () => {
      if (over) return
      over = true
      const fits = roomOf(now.current)
      end(off.current || fits === was || required && !fits.trim() ? undefined : fits)
    }
    off.current = false
    start()
    written.current = { may, end: finish }
    box.current?.focus({ preventScroll: true })
    box.current?.select()
    return () => { written.current = null; finish() }
  }, [])
  useLayoutEffect(() => {
    const el = box.current!
    el.style.height = 'auto'
    el.style.height = el.scrollHeight + 'px'
    if (caret.current !== null) el.setSelectionRange(caret.current, caret.current)
    caret.current = null
  }, [text])
  const go = (next?: boolean) => { if (may()) leave(next) }
  return <>
    {why && <p className="cv-why" id="cv-why">{why}</p>}
    <textarea ref={box} rows={1} aria-label={label} aria-invalid={why !== null} aria-describedby={why ? 'cv-why' : undefined} value={text} spellCheck={false}
      onChange={(e) => {
        const typed = e.target.value, fine = clean(typed)
        // What was taken out stood before the caret, which stays after the same words.
        if (fine !== typed) caret.current = clean(typed.slice(0, e.target.selectionStart)).length
        write(fine)
        now.current = fine
        hold(required && !fine.trim() ? first.current : roomOf(fine))
      }}
      onBlur={(e) => {
        if (!refusal(kind, field, now.current)) leave()
        else if (!e.relatedTarget?.closest('.cv')) end(roomOf(now.current))
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape') { off.current = true; leave() }
        // The Enter that opened the field may still be held down.
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (!e.repeat) go() }
        if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); go(true) }
      }}/>
  </>
}
