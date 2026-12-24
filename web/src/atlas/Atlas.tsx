import { useEffect, useRef, useState } from 'react'
import type { DragEvent, ReactNode } from 'react'
import { keyOf, parseKey } from '../../../atlas/src/ids.ts'
import type { Ref } from '../../../atlas/src/ids.ts'
import { back, forward, go, here, look, overview, resume } from '../../../atlas/src/nav/index.ts'
import type { Nav, Viewport } from '../../../atlas/src/nav/index.ts'
import { areas } from './relief.ts'
import type { Area, Point } from './relief.ts'
import { areaRef, blank, decode, directory, encode, fromReport, initial, isExample, keep, label, link, project, propose, removeNote, result, storageKey, thoughts, within } from './workspace.ts'
import type { Board, Collection, Entry, Note, Proposal, Workspace } from './workspace.ts'
import { changeOf, isReport, isThere, markers, nameOf, placeLeft, returned, said, toReport, when } from './evidence.ts'
import { Evidence } from './Evidence.tsx'
import { arrange, fit, focusOn, frame, glance, upright } from './geometry.ts'
import { defaultView, MapSurface } from './Map.tsx'
import type { Tool } from './Map.tsx'
import { Icon, Seal } from './Icons.tsx'
import { ToolButton } from './ToolButton.tsx'
import { Details } from './Details.tsx'
import { Canvas } from './canvas/Canvas.tsx'
import { Thread } from './talk/Thread.tsx'
import { mapHears } from './talk/sight.ts'
import { useTalk } from './talk/useTalk.ts'
import './atlas.css'
import './panel.css'

type Pop = 'workspaces' | 'create' | 'idea' | 'guide' | 'brief' | 'import'
const id = () => crypto.randomUUID()
const subjectOf = (ref: Ref) => ref.kind === 'project' ? null : ref.kind === 'area' ? ref.area : 'records'

function read() {
  try {
    const raw = localStorage.getItem(storageKey)
    if (raw === null) return { stored: initial(), raw, warning: '' }
    const stored = decode(raw)
    if (stored) return { stored, raw, warning: '' }
    return { stored: initial(), warning: 'Saved data could not be read. It will be left untouched.' }
  } catch { return { stored: initial(), warning: 'Storage is unavailable. Edits last for this visit.' } }
}

function Modal({ name, close, children }: { name: string; close: () => void; children: ReactNode }) {
  const el = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = el.current!
    dialog.showModal()
    const input = dialog.querySelector<HTMLInputElement | HTMLTextAreaElement>('input,textarea')
    input?.focus()
    if (input && !input.readOnly && input.type !== 'file') input.setSelectionRange(input.value.length, input.value.length)
    return () => dialog.close()
  }, [])
  return <dialog className="at-dialog" ref={el} aria-label={name} onCancel={close} onClick={e => { if (e.target === el.current) close() }}>
    <section>
      <div className="at-row"><h2>{name}</h2><ToolButton icon="close" name="Close" onClick={close}/></div>
      {children}
    </section>
  </dialog>
}

export function Atlas() {
  const [boot] = useState(read)
  const saved = useRef(boot.raw ?? null)
  const [collection, store] = useState<Collection>(boot.stored)
  const [warning, warn] = useState(boot.warning)
  const [day, theme] = useState(false)
  const [tool, choose] = useState<Tool>('move')
  const [pop, modal] = useState<Pop | null>(null)
  const [linked, setLinked] = useState<string | null>(null)
  const [selected, select] = useState<string | null>(null)
  const [asked, discuss] = useState(false)
  const [summary, summarize] = useState(true)
  const [draft, compose] = useState('')
  const [entry, type] = useState<Record<string, string>>({})
  const [voice, speak] = useState<'You' | 'Reply'>('You')
  const [target, setTarget] = useState<Point>(defaultView)
  const [editing, setEditing] = useState<string | null>(null)
  const [tip, tell] = useState('')
  const [problem, complain] = useState('')
  const [copied, copyState] = useState(false)
  const [undo, remember] = useState<Board[]>([])
  const [redo, restore] = useState<Board[]>([])
  const field = useRef<HTMLDivElement>(null)
  const [preview, stage] = useState<Proposal | null>(null)
  const [before, compare] = useState(false)
  // The hand moves of the draft that is up, and what the arrow keys last made of the draft or the map.
  const [moves, trace] = useState<{ past: Proposal[]; next: Proposal[] }>({ past: [], next: [] })
  const stroke = useRef<Board | Proposal | null>(null)
  const offer = (p: Proposal | null) => { stage(p); compare(false); trace({ past: [], next: [] }) }
  const [control, showControl] = useState(false)
  const [writer, chooseWriter] = useState(2)
  const reading = { before: control, compare: showControl, writer, choose: chooseWriter }
  const threadEnd = useRef<HTMLDivElement>(null)
  const file = collection.workspaces.find(w => w.id === collection.active)!
  const sample = isExample(file), { board, nav, report } = file
  const current = here(nav), focus = current.ref
  const called = (ref: Ref) => report ? nameOf(report, ref) : label(ref)
  const note = board.notes.find(n => n.id === selected)
  // The map can be turned aside to have a draft or the picked note in sight. The saved view stays.
  const [aside, turn] = useState<Viewport | null>(null)
  const looking = aside ?? current.viewport, aim = preview && !before ? preview.notes : note ? [note] : []
  const subject = note?.id ?? keyOf(focus)
  const title = note?.text.slice(0, 64) ?? (focus.kind === 'project' ? file.name : called(focus))
  const inDetail = focus.kind !== 'project'
  // The conversation of this atlas, and its design, which stands in the place of the map while it is shown.
  // The map is not taken from under a hand that is on it, or from the keyboard.
  const held = useRef(false)
  const talk = useTalk(file.id, focus.project, asked, () => held.current || !!field.current?.contains(document.activeElement)), designing = talk.showing
  const thread = asked && !talk.aside
  // Beside a design only the thread has the panel: what is picked on the map is out of sight with the map.
  const open = thread || !designing && (inDetail || !!note || !!report && summary)
  // An evidence atlas: the change looked at, its marker on the map, and the place its report was left at.
  const change = changeOf(focus), mark = report && change ? board.notes.find(n => n.ref === keyOf(change)) : undefined
  const left = report ? placeLeft(report) : null, there = !!report && isThere(report, nav)
  const selection = note?.id ?? (report ? mark?.id ?? null : subjectOf(focus))
  const dated = sample && !thread && !note && (focus.kind === 'run' || focus.kind === 'result')
  // Two atlases can hold one thing. What is typed about it in one stays there.
  const unsent = file.id + ' ' + subject, shown = open ? subject : ''
  const panel = useRef<HTMLDivElement>(null), seen = useRef(shown)
  const entries = board.entries.filter(m => m.subject === subject)
  const subjectName = (key: string) => areas.includes(key as Area) ? directory[key as Area].title : board.notes.find(n => n.id === key)?.text ?? key
  const connected = board.links.flatMap(([a,b]) => a === selection ? [b] : b === selection ? [a] : [])
  // As the map draws it: the stage says which way it lies, a panel only how much is left.
  const bounds = () => {
    const map = field.current!, stage = map.parentElement!
    return frame(map.clientWidth, map.clientHeight, file.flat, upright(stage.clientWidth, stage.clientHeight))
  }
  // The map as the panel will leave it. It is measured, since where the panel goes hangs on the window.
  const beside = () => {
    const stage = field.current!.parentElement!, shut = !stage.classList.contains('with-panel')
    stage.classList.add('with-panel')
    const f = bounds()
    if (shut) stage.classList.remove('with-panel')
    return f
  }
  const spots = (count = 1, at?: Point) => arrange(board.notes, sample, count, looking, bounds(), at)
  const center = () => spots()[0]!
  const setFile = (patch: Partial<Workspace>) => store(c => ({
    ...c, workspaces: c.workspaces.map(w => w.id === file.id ? { ...w, ...patch } : w),
  }))

  useEffect(() => {
    const letGo = () => { held.current = false }
    window.addEventListener('pointerup', letGo, true)
    window.addEventListener('pointercancel', letGo, true)
    return () => { window.removeEventListener('pointerup', letGo, true); window.removeEventListener('pointercancel', letGo, true) }
  }, [])
  useEffect(() => { document.title = file.name + ' · Atlas' }, [file.name])
  useEffect(() => {
    if (boot.warning || collection === boot.stored) return
    function persist() {
      try {
        const raw = encode(collection)
        if (raw === saved.current) return
        if (localStorage.getItem(storageKey) !== saved.current) {
          warn('Another tab saved changes. Export this atlas before reloading.')
          return
        }
        localStorage.setItem(storageKey, raw)
        saved.current = raw
        warn('')
      } catch { warn('Storage is full or unavailable. Export a copy to keep your edits.') }
    }
    const timer = window.setTimeout(persist, 120)
    window.addEventListener('pagehide', persist)
    return () => { clearTimeout(timer); window.removeEventListener('pagehide', persist) }
  }, [collection, boot])
  useEffect(() => {
    if (!tip) return
    const timer = setTimeout(() => tell(''), 3400)
    return () => clearTimeout(timer)
  }, [tip])
  useEffect(() => {
    if (thread && threadEnd.current) threadEnd.current.scrollTop = threadEnd.current.scrollHeight
  }, [thread, subject, entries.length])

  // A step taken in the panel takes the button it was on away. The panel keeps the keyboard's place,
  // and the map has it when the panel closes.
  useEffect(() => {
    if (seen.current !== shown && document.activeElement === document.body) {
      const inField = (what: string) => field.current!.querySelector<HTMLElement>(what)
      const to = shown ? panel.current : inField('.at-map') ?? inField('.cv-piece.is-picked') ?? inField('.cv-sheet')
      to?.focus({ preventScroll: true })
    }
    seen.current = shown
  }, [shown])

  function dismiss() { modal(null); complain(''); copyState(false) }
  function mode(next: Tool) { choose(next); setLinked(null); tell('') }
  function navigate(n: Nav) {
    select(null); discuss(false); mode('move'); showControl(false); chooseWriter(2)
    turn(null); setFile({ nav: n })
  }
  function view(viewport: Viewport) { turn(null); setFile({ nav: look(nav, { viewport }) }) }
  function reset() {
    view(sample ? defaultView : report ? glance([...board.notes, ...(preview?.notes ?? [])], board.paths.flat(), bounds(), open ? 0 : 42)
      : fit([...board.notes, ...board.paths.flat(), ...(preview?.notes ?? [])], bounds()))
  }
  function zoomTo(ref: Ref) {
    if (report) {
      // Its marker comes to the middle, closer for a run or a result. The report names no area.
      const change = changeOf(ref), at = change && board.notes.find(n => n.ref === keyOf(change))
      const near = at ? fit([at], bounds()) : within(current.viewport)
      navigate(go(nav, ref, { viewport: at && ref.kind !== 'change' ? { ...near, zoom: 2.45 } : near }))
      return
    }
    const region = subjectOf(ref) as Area
    const deep = ref.kind === 'run' || ref.kind === 'result'
    const viewport = subjectOf(focus) === region && deep === (focus.kind === 'run' || focus.kind === 'result')
      ? current.viewport : focusOn(region, bounds(), deep)
    navigate(go(nav, ref, { area: ref.kind === 'area' ? null : region, viewport }))
  }
  function home() {
    summarize(true)
    navigate(look(overview(nav), { viewport: report ? glance(board.notes, board.paths.flat(), beside()) : defaultView }))
  }
  function closePanel() {
    if (thread) discuss(false)
    else if (note) select(null)
    else if (inDetail) home()
    else summarize(false)
  }
  function edit(next: Board) {
    remember(arr => [...arr.slice(-39), board])
    restore([]); setFile({ board: next })
  }
  function history(past: boolean) {
    // A draft's own moves go first. A move clears the map's redo, so what is there was undone after them.
    const step = past ? moves.past.at(-1) : redo.length ? undefined : moves.next.at(-1)
    if (step && preview) {
      trace(past ? { past: moves.past.slice(0, -1), next: [...moves.next, preview] }
        : { past: [...moves.past, preview], next: moves.next.slice(0, -1) })
      stage(step); compare(false)
      return
    }
    const queue = past ? undo : redo, next = queue.at(-1)
    if (!next) return
    const take = past ? remember : restore, put = past ? restore : remember
    take(queue.slice(0, -1)); put(arr => [...arr, board])
    if (!next.notes.some(n => n.id === selected)) select(null)
    // The view stayed where a kept draft was seen. Without its pieces nothing holds it there.
    if (!aim.length && next.notes.length < board.notes.length) turn(null)
    if (preview && !next.entries.some(m => m.id === preview.notes[0]?.source)) {
      offer(null)
    }
    setFile({ board: next }); mode('move')
  }

  // Undo goes to what is in sight: the design has steps of its own.
  function step(past: boolean) {
    if (talk.steps === 'map') history(past)
    else if (talk.steps && past) talk.undo()
    else if (talk.steps) talk.redo()
  }
  function turnTo(view: 'map' | 'design') {
    talk.session.show(view); mode('move')
    if (talk.covered) discuss(false)
  }

  function switchTo(w: Workspace) {
    offer(null); turn(null); showControl(false); chooseWriter(2)
    store(c => ({ active: w.id, workspaces: c.workspaces.includes(w) ? c.workspaces : [...c.workspaces, w] }))
    select(null); discuss(false); mode('move'); remember([]); restore([]); dismiss(); summarize(true)
  }
  function visit(key: string) {
    const marked = board.notes.find(n => n.id === key)?.ref
    if (preview?.notes.some(n => n.id === key)) { tell('Drag to position, then keep the draft'); return }
    if (tool === 'link') {
      if (!linked) setLinked(key)
      else {
        if (key !== linked) edit(link(board, linked, key))
        mode('move')
      }
    } else if (areas.includes(key as Area)) zoomTo(areaRef(key as Area))
    else if (marked) zoomTo(parseKey(marked)!)
    else { discuss(false); select(key); mode('move') }
  }
  function write(pt: Point, text = '', replacing: string | null = null) {
    setTarget(pt); compose(text); setEditing(replacing); modal('idea')
  }
  function add(pt: Point, text: string, source?: string) {
    const content = text.trim()
    if (!content || content.length > 24000) { tell('A thought needs 1 to 24,000 characters.'); return }
    const entry = board.entries.find(e => e.id === source)
    const n: Note = { x: pt.x, y: pt.y, id: id(), text: content, ...(entry ? { source: entry.id } : {}) }
    edit({ ...board, notes: [...board.notes, n] })
    mode('move')
  }
  function tryOnMap(m: Entry) {
    const count = thoughts(m.text).flat().length
    if (!count) return
    const compact = window.matchMedia('(max-width: 760px) and (min-height: 541px)').matches
    if (designing) talk.session.show('map')
    // On a phone, let the new ideas use the space the thread will give back.
    const space = compact && !note && !inDetail ? field.current!.parentElement : null
    const f = space ? frame(space.clientWidth, space.clientHeight, file.flat) : bounds()
    const positions = arrange(board.notes, sample && !compact, count, current.viewport, f)
    offer(propose(m, positions, id)); mode('move')
    if (compact || talk.covered) discuss(false)
  }
  function finish(accept: boolean) {
    if (accept && preview) { edit(keep(board, preview)); tell('Kept on the map · Undo to restore') }
    offer(null)
  }
  // `again`: the arrow keys go on with one movement, which is one step to undo, unless anything else came between.
  function reposition(moved: Point & { id: string }, again = false) {
    const move = (n: Note) => n.id === moved.id ? { ...n, ...moved } : n
    const mine = preview?.notes.some(n => n.id === moved.id) ? preview : null
    const more = again && stroke.current === (mine ?? board)
    if (mine) {
      const next = { ...mine, notes: mine.notes.map(move) }
      if (!more) { trace({ past: [...moves.past.slice(-39), mine], next: [] }); restore([]) }
      stage(next); stroke.current = next
    } else {
      const next = { ...board, notes: board.notes.map(move) }
      if (more) setFile({ board: next })
      else edit(next)
      stroke.current = next
    }
  }
  function message() {
    const text = entry[unsent]?.trim()
    if (!text) return
    edit({ ...board, entries: [...board.entries, { id: id(), voice, text, subject }] })
    type({ ...entry, [unsent]: '' })
  }
  function exportFile() {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([encode({ active: file.id, workspaces: [file] })], { type: 'application/json' }))
    link.download = 'atlas-' + file.id + '.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 5000)
  }
  async function importFile(input: File, pt: Point) {
    try {
      if (input.size > 2_000_000) throw Error('Choose a file under 2 MB.')
      const raw = await input.text()
      if (/\.json$/i.test(input.name)) {
        let data: unknown
        try { data = JSON.parse(raw) } catch { throw Error('This file is not whole JSON.') }
        if (isReport(data)) {
          const got = toReport(data)
          if (!got.ok) throw Error('This report was not opened. ' + got.why + '.')
          // An atlas of its own, so that it is never mixed with ideas or with another report.
          const now = beside(), f = frame(now.w, now.h, false, now.tall)
          const points = arrange([], false, markers(got.report).length, defaultView, f)
          const opened = fromReport(got.report, id(), points, () => id())
          switchTo({ ...opened, nav: look(opened.nav, { viewport: glance(points, [], f) }) })
          tell('Opened as an atlas of its own')
        } else {
          const saved = decode(raw)
          if (!saved || saved.workspaces.length !== 1) throw Error('Choose a saved atlas or an Atlas since report.')
          const restored = saved.workspaces[0]!
          if (collection.workspaces.some(w => w.id === restored.id)) {
            if (!isExample(restored)) throw Error('That atlas is already here. Existing work has been preserved.')
            switchTo({ ...restored, id: id(), name: restored.name + ' · imported' })
          } else switchTo(restored)
        }
      } else if (/\.(md|txt)$/i.test(input.name) && raw.trim() && raw.length <= 24000) add(pt, raw)
      else throw Error('Choose a text or Markdown file with 1–24,000 characters, or an Atlas JSON file.')
      dismiss()
    } catch (e) {
      modal('import'); complain(e instanceof Error ? e.message : 'Cannot read this file.')
    }
  }

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (pop || e.isComposing || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
      if (e.key === 'Escape') {
        if (tool !== 'move' && !designing) mode('move')
        else if (thread || !designing) closePanel()
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault(); step(!e.shiftKey)
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === '?') modal('guide')
        // The other keys are the map's, and it is not in sight.
        else if (!mapHears({ designing, covered: talk.covered }, e.target instanceof Element && !!e.target.closest('.tk'))) return
        else if (e.key === '0') reset()
        else if (e.key === '+' || e.key === '-' || e.key === '=') view({ ...looking, zoom: Math.max(.38, Math.min(5, looking.zoom * (e.key === '-' ? .76 : 1.32))) })
        else if (e.key.length === 1 && e.key.trim()) { e.preventDefault(); write(center(), e.key) }
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  const brief = [file.name, note?.text ?? called(focus), note ? '' : keyOf(focus), ...(report && !note ? said(report, focus) : []),
    ...connected.map(i => 'Linked · ' + subjectName(i)),
    ...entries.map(m => m.voice + '\n' + m.text)].filter(Boolean).join('\n\n')
  const announce = designing ? '' : tool === 'link' ? (linked ? 'Choose its other end · repeat a link to remove it' : 'Choose two things to connect')
    : tool === 'ink' ? 'Draw on the map · Esc to finish' : ''
  const panels: Record<Pop, string> = { guide: 'Using Atlas', create: 'New atlas', workspaces: 'Your atlases', idea: editing ? 'Edit idea' : 'New idea', brief: 'Project brief', import: 'Bring work in' }
  const modes = (name: Tool, text: string) => <ToolButton key={name} name={text} active={tool === name} onClick={() => mode(tool === name ? 'move' : name)} icon={name}><span>{text}</span></ToolButton>
  const source = board.entries.find(m => m.id === note?.source)

  const written = entries.map(m => <article key={m.id} draggable onDragStart={e => {
    const selection = window.getSelection()?.toString().trim()
    e.dataTransfer.setData('text/plain', selection && m.text.includes(selection) ? selection : m.text)
    e.dataTransfer.setData('application/x-atlas', m.id)
  }}>
    <div className="at-row"><span className="at-kicker">{m.voice}</span><button className="at-inline" disabled={!!preview} onClick={() => tryOnMap(m)}><Icon name="pin" size={15}/>Try on map</button></div>
    <p>{m.text}</p>
  </article>)

  // The map takes a file that is dropped on it. Anywhere else a browser would open it in the place of the page.
  const refuse = (e: DragEvent) => {
    if (e.defaultPrevented || !e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'none'
  }
  return <main className={'atlas' + (day ? ' at-day' : '')} onDragOver={refuse} onDrop={refuse}>
    <header className="at-mast">
      <div className="at-brand"><Seal/>Centimanus</div>
      <button type="button" className="at-name" aria-label="Your atlases" onClick={() => modal('workspaces')}><span>Atlas</span><Icon name="down" size={14}/></button>
      {file.id !== project && <span className="at-current">{file.name}</span>}
      <div className="at-actions">
        <ToolButton icon="undo" name="Undo" onClick={() => step(true)} off={!talk.steps || (designing ? !talk.canUndo : !undo.length && !moves.past.length)}/>
        <ToolButton icon="redo" name="Redo" onClick={() => step(false)} off={!talk.steps || (designing ? !talk.canRedo : !redo.length && !moves.next.length)}/>
        <i/>
        <ToolButton icon={day ? 'moon' : 'sun'} name={day ? 'Night face' : 'Day face'} onClick={() => theme(!day)}/>
        <button className="at-help" aria-label="Help" onClick={() => modal('guide')}>?</button>
        {location.protocol !== 'file:' && <a href="./" className="at-inbox"><Icon name="inbox"/><span>Inbox</span></a>}
      </div>
    </header>
    {/* It stands for as long as it is so, and has room of its own: what it lay over could not be pressed. */}
    {(warning || talk.now.warning && !(thread && talk.talking)) && <div role="alert" className="at-warn">{warning || talk.now.warning}</div>}
    <div className={'at-stage' + (open ? ' with-panel' : '') + (thread && talk.talking ? ' with-talk' : '')}>
      <div className="at-field" ref={field} onPointerDownCapture={() => { held.current = true }}>
        {designing ? <Canvas key={talk.now.current} design={talk.now.design!} change={talk.session.change} picked={talk.now.picked} pick={talk.session.pick} day={day} held={talk.held} idle={talk.idle}
          onCancel={(turn, attempt) => void talk.session.stopped(turn, attempt)} onRetry={(turn, attempt) => void talk.session.retried(turn, attempt)}/> : <>
        <MapSurface key={file.id} file={file} day={day} tool={tool} linking={linked} selected={selection}
          reading={reading} inspect={() => zoomTo(result)} showGauge={dated && tool === 'move' && !preview}
          draft={before ? null : preview} reposition={reposition}
          aim={aim} shown={looking} turn={v => turn(v === current.viewport ? null : v)}
          view={view} visit={visit} edit={edit} write={write} add={add} drop={importFile}
          flatten={() => setFile({flat:!file.flat})} reset={reset}
          title={!open && !preview && current.viewport.zoom <= 1.1 && !board.notes.length && !board.paths.length} leave={() => { if (thread) discuss(false); else select(null) }}/>
        <div className="at-corner">
          {inDetail && <button className="at-action" onClick={home}><Icon name="map"/>{report ? 'What changed' : 'Whole system'}</button>}
          {report && left && !there && <button className="at-action at-hot" onClick={() => navigate(returned(report, nav))}><Icon name="undo"/>Return to {left.ref.kind === 'project' ? 'where you were' : called(left.ref)}</button>}
          {report && !open && <button className="at-action" onClick={() => summarize(true)}><Icon name="file" size={15}/>What changed</button>}
          {!report && nav.left && <button className="at-action at-hot" onClick={() => navigate(resume(nav))}><Icon name="undo"/>Return to {label(nav.left.place.ref)}</button>}
          {!inDetail && !nav.left && sample && !open && <button className="at-action" onClick={() => zoomTo(result)}><Icon name="pin" size={15}/>Records · w2<Icon name="go" size={15}/></button>}
        </div>
        {!preview && <div className={'at-local' + (dated || report && !open ? ' is-dated' : '')}>{sample ? 'Historical example' : report ? 'Snapshot · ' + when(report.to) : 'Saved locally'}</div>}
        {preview && <div className="at-review" role="group" aria-label="Proposal">
          <span className="at-kicker">Draft · {preview.notes.length}</span>
          <button className="at-action" onClick={() => compare(!before)}>{before ? 'Preview' : 'Before'}</button>
          <button className="at-inline" onClick={() => finish(false)}>Discard</button>
          <button className="at-action at-hot" onClick={() => finish(true)}>Keep</button>
        </div>}
        </>}
        <div className="at-toast" role="status" hidden={!announce && !tip}>{announce || tip}</div>
      </div>
      {open && <aside className="at-panel" aria-label="Inspector">
        <div className="at-panel-head">
          <ToolButton icon="back" name="Back" off={nav.at === 0 && !thread && !note} onClick={() => thread || note ? closePanel() : navigate(back(nav))}/>
          <ToolButton icon="next" name="Forward" off={nav.at === nav.places.length - 1 || thread || !!note} onClick={() => navigate(forward(nav))}/>
          <span>{thread ? 'Thread' : note ? 'Idea' : report && !inDetail ? 'What changed' : called(focus)}</span>
          <ToolButton icon="close" name="Close panel" onClick={closePanel}/>
        </div>
        {thread && talk.talking ? <Thread key={file.id} session={talk.session} now={talk.now} subject={subject} label={title} day={when}
          local={entries.length > 0 && <details className="tk-local"><summary>Written here · {entries.length}</summary>{written}</details>}/> : thread ? <>
          <div className="at-scroll at-thread" ref={threadEnd}>
            <div className="at-kicker">Local thread</div><h2>{title}</h2>
            {talk.now.who?.why && <p className="at-caption">{talk.now.who.why}</p>}
            <p className="at-caption">Write a thought or paste a reply. Start a line for each idea. Connect them with → or -&gt; between spaces.</p>
            {written}
          </div>
          <div className="at-compose">
            <div className="at-row">
              <div className="at-segment">{(['You','Reply'] as const).map(kind => <button key={kind} aria-pressed={voice === kind} onClick={() => speak(kind)}>{kind}</button>)}</div>
              <button className="at-inline" onClick={() => modal('brief')}>View brief <Icon name="go" size={15}/></button>
            </div>
            <div className="at-entry">
              <textarea rows={3} maxLength={6000} value={entry[unsent] ?? ''} onChange={e => type({ ...entry, [unsent]: e.target.value })}
                onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) message() }}
                aria-label="Thread entry" placeholder={voice === 'You' ? 'Write a thought…' : 'Paste a reply…'}/>
              <ToolButton icon="add" name="Add to thread" off={!entry[unsent]?.trim()} onClick={message}/>
            </div>
          </div>
        </> : <div className="at-scroll" key={subject} ref={panel} tabIndex={-1}>
          {note ? <>
            <div className="at-kicker">Idea</div><p className="at-note-text">{note.text}</p>
            <div className="at-row"><button className="at-action" onClick={() => write(note, note.text, note.id)}>Edit idea</button>
              <ToolButton name="Remove idea" icon="trash" onClick={() => { edit(removeNote(board, note.id)); select(null); tell('Removed · Undo to restore') }}/></div>
            {source && <><div className="at-kicker at-related">From the thread · {source.voice}</div><p>{source.text}</p></>}
          </> : report ? <Evidence report={report} focus={focus} go={zoomTo} back={() => navigate(returned(report, nav))} there={there}
            marker={focus.kind === 'change' && change ? { on: !!mark, toggle: () => edit(mark ? removeNote(board, mark.id) : { ...board, notes: [...board.notes, { ...center(), id: id(), text: markers(report).find(m => m.ref === keyOf(change))?.text ?? called(change), ref: keyOf(change) }] }) } : null}/>
            : <Details focus={focus} go={zoomTo} reading={reading}/>}
          {connected.length > 0 && <><div className="at-kicker at-related">Your links</div>{connected.map(id => <button className="at-step" key={id} onClick={() => visit(id)}><span>{subjectName(id).slice(0, 70)}</span><Icon name="next"/></button>)}</>}
          <button className="at-inline at-related" onClick={() => modal('brief')}><Icon name="copy" size={15}/>Prepare a brief</button>
        </div>}
      </aside>}
    </div>
    <footer className={'at-dock' + (talk.has ? ' has-switch' : '')}>
      <div className="at-group">
        <ToolButton icon="add" name="New atlas" onClick={() => { compose(''); modal('create') }}><span>New atlas</span></ToolButton>
        <ToolButton icon="file" name="Import" onClick={() => modal('import')}/>
      </div>
      <div className="at-group at-tools">{!designing && !talk.covered && <>
        {modes('move','Move')}
        <ToolButton name="Idea" icon="note" onClick={() => write(center())}><span>Idea</span></ToolButton>
        {modes('ink','Draw')}{modes('link','Link')}
      </>}</div>
      <div className="tk-side">
        {talk.has && <div className="at-segment tk-switch" role="group" aria-label="What is in sight">
          <button type="button" aria-pressed={!designing && !talk.covered} onClick={() => turnTo('map')}>Map</button>
          <button type="button" aria-pressed={designing && !talk.covered} onClick={() => turnTo('design')}>Design{talk.now.unseen && <span className="tk-new">new</span>}</button>
        </div>}
        <button type="button" aria-pressed={thread} className="at-talk" aria-label={talk.arriving ? 'Thread, an answer is arriving' : 'Thread'} onClick={() => { if (talk.aside) talk.bring(); else discuss(!thread); mode('move') }}>
          <Icon name="chat"/><span>Thread</span>{talk.arriving ? <small><Icon name="more" size={16}/></small> : !talk.now.heard.turns.length && entries.length > 0 && <small>{entries.length}</small>}
        </button>
      </div>
      <div className="tk-aloud" role="status">{talk.now.spoken && <span key={talk.now.spoken.line}>{talk.now.spoken.text}</span>}</div>
    </footer>
    {pop && <Modal key={pop} name={panels[pop]} close={dismiss}>
      {pop === 'workspaces' && <>
        {collection.workspaces.map(w => <button key={w.id} className="at-step" onClick={() => switchTo(w)}>
          <span><small>{w.report ? 'Evidence · ' + when(w.report.from) + ' to ' + when(w.report.to) : isExample(w) ? 'Example project' : 'Local project'}</small>{w.name}</span>{file.id === w.id && <Icon name="check"/>}
        </button>)}
        <div className="at-row at-related"><button className="at-action" onClick={exportFile}>Export current</button>
          <button className="at-action" onClick={() => modal('import')}>Import</button>
          <button className="at-action at-hot" onClick={() => { compose(''); modal('create') }}>New atlas</button></div>
      </>}
      {(pop === 'idea' || pop === 'create') && <form onSubmit={e => {
        e.preventDefault()
        if (!draft.trim()) return
        if (pop === 'create') switchTo(blank(draft.trim(), id()))
        else {
          if (editing) edit({ ...board, notes: board.notes.map(n => n.id === editing ? { ...n, text: draft.trim() } : n) })
          else add(target, draft)
          dismiss()
        }
      }}>
        {pop === 'idea' ? <textarea aria-label="Idea text" placeholder="What are you thinking?" value={draft} onChange={e => compose(e.target.value)} rows={6} maxLength={24000}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit() } }}/>
          : <input aria-label="Atlas name" placeholder="Name your project" maxLength={60} value={draft} onChange={e => compose(e.target.value)}/>}
        <div className="at-row"><button className="at-inline" type="button" onClick={dismiss}>Cancel</button>
          <button className="at-action at-hot" disabled={!draft.trim()}>{pop === 'create' ? 'Create atlas' : editing ? 'Keep edit' : 'Place idea'}<Icon name="next"/></button></div>
      </form>}
      {pop === 'import' && <>
        <p>Drop a text file, Markdown note, saved atlas or <code>atlas since --json</code> report onto the map. A report opens as an atlas of its own, on what changed and where you left off. Files stay in this browser.</p>
        <input type="file" aria-label="Choose local file" accept=".txt,.md,.json" onChange={e => { const f = e.target.files?.[0]; if (f) void importFile(f, center()) }}/>
        {problem && <p role="alert">{problem}</p>}
      </>}
      {pop === 'brief' && <>
        <p>Take the subject, its links and its thread into a conversation. Nothing is sent automatically.</p>
        <textarea aria-label="Brief" readOnly rows={9} value={brief} onFocus={e => e.currentTarget.select()}/>
        <div className="at-row"><button className="at-action at-hot" onClick={async () => {
          try { await navigator.clipboard.writeText(brief); copyState(true) }
          catch { complain('Select the text above and copy it with your keyboard.') }
        }}><Icon name={copied ? 'check' : 'copy'}/>{copied ? 'Copied' : 'Copy brief'}</button></div>
        {problem && <p role="alert">{problem}</p>}
      </>}
      {pop === 'guide' && <>
        <p><b>Explore.</b> Drag the map to pan. Pinch or scroll to zoom. Open Records and follow the change down to writer w2. Whole system keeps your place.</p>
        <p><b>Create.</b> Type anywhere, double-click a spot, or drop a text file. Drag ideas or move them with the arrow keys. Choose Link and pick two items. Repeat to unlink. Use 0 to fit a personal map.</p>
        <p><b>Discuss.</b> Open a thread for the current subject. Add notes or pasted replies. Try a draft on the map, drag the pieces into place, then keep or discard it. Copy a brief to take into your next session.</p>
        <p><b>Come back.</b> Import a report from <code>atlas since --json</code>. Follow a marker down to its runs and results. What you saved stays as it was, with newer evidence beside it. Return opens the exact place you left.</p>
        <p><b>Navigate.</b> Esc steps back. Use +, − and 0 for zoom. Undo edits with Ctrl or ⌘ Z. Find your workspaces and export a copy under Atlas.</p>
      </>}
    </Modal>}
  </main>
}
