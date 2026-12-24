import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { keyOf } from '../../../atlas/src/ids.ts'
import type { Ref } from '../../../atlas/src/ids.ts'
import { back, forward, go, here, look, overview, resume } from '../../../atlas/src/nav/index.ts'
import type { Nav, Viewport } from '../../../atlas/src/nav/index.ts'
import { areas } from './relief.ts'
import type { Area, Point } from './relief.ts'
import { areaRef, blank, decode, directory, encode, initial, keep, label, link, project, propose, readReport, removeNote, result, storageKey, thoughts } from './workspace.ts'
import type { Board, Collection, Entry, Note, Proposal, Workspace } from './workspace.ts'
import { arrange, fit, focusOn, frame } from './geometry.ts'
import { defaultView, MapSurface } from './Map.tsx'
import type { Tool } from './Map.tsx'
import { Icon, Seal } from './Icons.tsx'
import type { IconName } from './Icons.tsx'
import { Details } from './Details.tsx'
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

function ToolButton({ icon, name, onClick, off = false, active, children }: {
  icon: IconName; name: string; onClick: () => void; off?: boolean; active?: boolean; children?: ReactNode
}) {
  return <button type="button" className="at-tool" title={name} aria-label={name} onClick={onClick} aria-pressed={active} disabled={off}>
    <Icon name={icon}/>{children}
  </button>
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
  const [thread, discuss] = useState(false)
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
  const [control, showControl] = useState(false)
  const [writer, chooseWriter] = useState(2)
  const reading = { before: control, compare: showControl, writer, choose: chooseWriter }
  const threadEnd = useRef<HTMLDivElement>(null)
  const file = collection.workspaces.find(w => w.id === collection.active)!
  const sample = here(file.nav).ref.project === project
  const { board, nav } = file, current = here(nav), focus = current.ref
  const note = board.notes.find(n => n.id === selected)
  const subject = note?.id ?? keyOf(focus)
  const title = note?.text.slice(0, 64) ?? (focus.kind === 'project' ? file.name : label(focus))
  const inDetail = focus.kind !== 'project'
  const open = inDetail || !!note || thread
  const selection = note?.id ?? subjectOf(focus)
  const entries = board.entries.filter(m => m.subject === subject)
  const subjectName = (key: string) => areas.includes(key as Area) ? directory[key as Area].title : board.notes.find(n => n.id === key)?.text ?? key
  const connected = board.links.flatMap(([a,b]) => a === selection ? [b] : b === selection ? [a] : [])
  const bounds = () => frame(field.current!.clientWidth, field.current!.clientHeight, file.flat)
  const spots = (count = 1, at?: Point) => arrange(board.notes, sample, count, current.viewport, bounds(), at)
  const center = () => spots()[0]!
  const setFile = (patch: Partial<Workspace>) => store(c => ({
    ...c, workspaces: c.workspaces.map(w => w.id === file.id ? { ...w, ...patch } : w),
  }))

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

  function dismiss() { modal(null); complain(''); copyState(false) }
  function mode(next: Tool) { choose(next); setLinked(null); tell('') }
  function navigate(n: Nav) {
    select(null); discuss(false); mode('move'); showControl(false); chooseWriter(2)
    setFile({ nav: n })
  }
  function view(viewport: Viewport) { setFile({ nav: look(nav, { viewport }) }) }
  function reset() {
    view(sample ? defaultView : fit([...board.notes, ...board.paths.flat(), ...(preview?.notes ?? [])], bounds()))
  }
  function zoomTo(ref: Ref) {
    const region = subjectOf(ref) as Area
    const deep = ref.kind === 'run' || ref.kind === 'result'
    const viewport = subjectOf(focus) === region && deep === (focus.kind === 'run' || focus.kind === 'result')
      ? current.viewport : focusOn(region, bounds(), deep)
    navigate(go(nav, ref, { area: ref.kind === 'area' ? null : region, viewport }))
  }
  function home() {
    navigate(look(overview(nav), { viewport: defaultView }))
  }
  function closePanel() {
    if (thread) discuss(false)
    else if (note) select(null)
    else if (inDetail) home()
  }
  function edit(next: Board) {
    remember(arr => [...arr.slice(-39), board])
    restore([]); setFile({ board: next })
  }
  function history(past: boolean) {
    const queue = past ? undo : redo, next = queue.at(-1)
    if (!next) return
    const take = past ? remember : restore, put = past ? restore : remember
    take(queue.slice(0, -1)); put(arr => [...arr, board])
    if (!next.notes.some(n => n.id === selected)) select(null)
    if (preview && !next.entries.some(m => m.id === preview.notes[0]?.source)) {
      stage(null); compare(false)
    }
    setFile({ board: next }); mode('move')
  }

  function switchTo(w: Workspace) {
    stage(null); compare(false); showControl(false); chooseWriter(2)
    store(c => ({ active: w.id, workspaces: c.workspaces.includes(w) ? c.workspaces : [...c.workspaces, w] }))
    select(null); discuss(false); mode('move'); remember([]); restore([]); dismiss()
  }
  function visit(key: string) {
    if (preview?.notes.some(n => n.id === key)) { tell('Drag to position, then keep the draft'); return }
    if (tool === 'link') {
      if (!linked) setLinked(key)
      else {
        if (key !== linked) edit(link(board, linked, key))
        mode('move')
      }
    } else if (areas.includes(key as Area)) zoomTo(areaRef(key as Area))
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
    // On a phone, let the new ideas use the space the thread will give back.
    const space = compact && !note && !inDetail ? field.current!.parentElement : null
    const f = space ? frame(space.clientWidth, space.clientHeight, file.flat) : bounds()
    const positions = arrange(board.notes, sample && !compact, count, current.viewport, f)
    stage(propose(m, positions, id)); compare(false); mode('move')
    if (compact) discuss(false)
  }
  function finish(accept: boolean) {
    if (accept && preview) { edit(keep(board, preview)); tell('Kept on the map · Undo to restore') }
    stage(null); compare(false)
  }
  function reposition(moved: Point & { id: string }) {
    const move = (n: Note) => n.id === moved.id ? { ...n, ...moved } : n
    if (preview?.notes.some(n => n.id === moved.id)) stage({ ...preview, notes: preview.notes.map(move) })
    else edit({ ...board, notes: board.notes.map(move) })
  }
  function message() {
    const text = entry[subject]?.trim()
    if (!text) return
    edit({ ...board, entries: [...board.entries, { id: id(), voice, text, subject }] })
    type({ ...entry, [subject]: '' })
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
        const report = readReport(raw)
        if (report) {
          if (report.length > 300) throw Error('This report has more than 300 entries. Use a smaller report.')
          const positions = spots(report.length, pt)
          const notes: Note[] = report.map((text, i) => ({ text, id: id(), ...positions[i]! }))
          edit({ ...board, notes: [...board.notes, ...notes] })
          tell('Added ' + notes.length + ' snapshot notes. Pan to explore.')
        } else {
          const saved = decode(raw)
          if (!saved || saved.workspaces.length !== 1) throw Error('Choose a saved atlas or an Atlas since report.')
          const restored = saved.workspaces[0]!
          if (collection.workspaces.some(w => w.id === restored.id)) {
            if (here(restored.nav).ref.project !== project) throw Error('That atlas is already here. Existing work has been preserved.')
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
        if (tool !== 'move') mode('move')
        else closePanel()
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault(); history(!e.shiftKey)
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === '?') modal('guide')
        else if (e.key === '0') reset()
        else if (e.key === '+' || e.key === '-' || e.key === '=') view({ ...current.viewport, zoom: Math.max(.38, Math.min(5, current.viewport.zoom * (e.key === '-' ? .76 : 1.32))) })
        else if (e.key.length === 1 && e.key.trim()) { e.preventDefault(); write(center(), e.key) }
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  const brief = [file.name, note?.text ?? label(focus), note ? '' : keyOf(focus),
    ...connected.map(i => 'Linked · ' + subjectName(i)),
    ...entries.map(m => m.voice + '\n' + m.text)].filter(Boolean).join('\n\n')
  const announce = tool === 'link' ? (linked ? 'Choose its other end · repeat a link to remove it' : 'Choose two things to connect')
    : tool === 'ink' ? 'Draw on the map · Esc to finish' : ''
  const panels: Record<Pop, string> = { guide: 'Using Atlas', create: 'New atlas', workspaces: 'Your atlases', idea: editing ? 'Edit idea' : 'New idea', brief: 'Project brief', import: 'Bring work in' }
  const modes = (name: Tool, text: string) => <ToolButton key={name} name={text} active={tool === name} onClick={() => mode(tool === name ? 'move' : name)} icon={name}><span>{text}</span></ToolButton>
  const source = board.entries.find(m => m.id === note?.source)

  return <main className={'atlas' + (day ? ' at-day' : '')}>
    <header className="at-mast">
      <div className="at-brand"><Seal/>Centimanus</div>
      <button type="button" className="at-name" aria-label="Your atlases" onClick={() => modal('workspaces')}><span>Atlas</span><Icon name="down" size={14}/></button>
      {file.id !== project && <span className="at-current">{file.name}</span>}
      <div className="at-actions">
        <ToolButton icon="undo" name="Undo" onClick={() => history(true)} off={!undo.length}/>
        <ToolButton icon="redo" name="Redo" onClick={() => history(false)} off={!redo.length}/>
        <i/>
        <ToolButton icon={day ? 'moon' : 'sun'} name={day ? 'Night face' : 'Day face'} onClick={() => theme(!day)}/>
        <button className="at-help" aria-label="Help" onClick={() => modal('guide')}>?</button>
        {location.protocol !== 'file:' && <a href="./" className="at-inbox"><Icon name="inbox"/><span>Inbox</span></a>}
      </div>
    </header>
    <div className={'at-stage' + (open ? ' with-panel' : '')}>
      <div className="at-field" ref={field}>
        <MapSurface key={file.id} file={file} day={day} tool={tool} linking={linked} selected={selection}
          reading={reading} inspect={() => zoomTo(result)} showGauge={!thread && !note && tool === 'move' && !preview}
          draft={before ? null : preview} reposition={reposition}
          view={view} visit={visit} edit={edit} write={write} add={add} drop={importFile}
          flatten={() => setFile({flat:!file.flat})} reset={reset}
          title={!open && !preview && current.viewport.zoom <= 1.1 && !board.notes.length && !board.paths.length} leave={() => { if (thread) discuss(false); else select(null) }}/>
        <div className="at-corner">
          {inDetail && <button className="at-action" onClick={home}><Icon name="map"/>Whole system</button>}
          {nav.left && <button className="at-action at-hot" onClick={() => navigate(resume(nav))}><Icon name="undo"/>Return to {label(nav.left.place.ref)}</button>}
          {!inDetail && !nav.left && sample && !open && <button className="at-action" onClick={() => zoomTo(result)}><Icon name="pin" size={15}/>Records · w2<Icon name="go" size={15}/></button>}
        </div>
        {!preview && <div className="at-local">{sample ? 'Historical example' : 'Saved locally'}</div>}
        {preview && <div className="at-review" role="group" aria-label="Proposal">
          <span className="at-kicker">Draft · {preview.notes.length}</span>
          <button className="at-action" onClick={() => compare(!before)}>{before ? 'Preview' : 'Before'}</button>
          <button className="at-inline" onClick={() => finish(false)}>Discard</button>
          <button className="at-action at-hot" onClick={() => finish(true)}>Keep</button>
        </div>}
        {warning && <div role="alert" className="at-warn">{warning}</div>}
        <div className="at-toast" role="status" hidden={!announce && !tip}>{announce || tip}</div>
      </div>
      {open && <aside className="at-panel" aria-label="Inspector">
        <div className="at-panel-head">
          <ToolButton icon="back" name="Back" off={nav.at === 0 && !thread && !note} onClick={() => thread || note ? closePanel() : navigate(back(nav))}/>
          <ToolButton icon="next" name="Forward" off={nav.at === nav.places.length - 1 || thread || !!note} onClick={() => navigate(forward(nav))}/>
          <span>{thread ? 'Thread' : note ? 'Idea' : label(focus)}</span>
          <ToolButton icon="close" name="Close panel" onClick={closePanel}/>
        </div>
        {thread ? <>
          <div className="at-scroll at-thread" ref={threadEnd}>
            <div className="at-kicker">Local thread</div><h2>{title}</h2>
            <p className="at-caption">Write a thought or paste a reply. Start a line for each idea. Connect them with → or -&gt; between spaces.</p>
            {entries.map(m => <article key={m.id} draggable onDragStart={e => {
              const selection = window.getSelection()?.toString().trim()
              e.dataTransfer.setData('text/plain', selection && m.text.includes(selection) ? selection : m.text)
              e.dataTransfer.setData('application/x-atlas', m.id)
            }}>
              <div className="at-row"><span className="at-kicker">{m.voice}</span><button className="at-inline" disabled={!!preview} onClick={() => tryOnMap(m)}><Icon name="pin" size={15}/>Try on map</button></div>
              <p>{m.text}</p>
            </article>)}
          </div>
          <div className="at-compose">
            <div className="at-row">
              <div className="at-segment">{(['You','Reply'] as const).map(kind => <button key={kind} aria-pressed={voice === kind} onClick={() => speak(kind)}>{kind}</button>)}</div>
              <button className="at-inline" onClick={() => modal('brief')}>View brief <Icon name="go" size={15}/></button>
            </div>
            <div className="at-entry">
              <textarea rows={3} maxLength={6000} value={entry[subject] ?? ''} onChange={e => type({ ...entry, [subject]: e.target.value })}
                onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) message() }}
                aria-label="Thread entry" placeholder={voice === 'You' ? 'Write a thought…' : 'Paste a reply…'}/>
              <ToolButton icon="add" name="Add to thread" off={!entry[subject]?.trim()} onClick={message}/>
            </div>
          </div>
        </> : <div className="at-scroll" key={subject}>
          {note ? <>
            <div className="at-kicker">Idea</div><p className="at-note-text">{note.text}</p>
            <div className="at-row"><button className="at-action" onClick={() => write(note, note.text, note.id)}>Edit idea</button>
              <ToolButton name="Remove idea" icon="trash" onClick={() => { edit(removeNote(board, note.id)); select(null); tell('Removed · Undo to restore') }}/></div>
            {source && <><div className="at-kicker at-related">From the thread · {source.voice}</div><p>{source.text}</p></>}
          </> : <Details focus={focus} go={zoomTo} reading={reading}/>}
          {connected.length > 0 && <><div className="at-kicker at-related">Your links</div>{connected.map(id => <button className="at-step" key={id} onClick={() => visit(id)}><span>{subjectName(id).slice(0, 70)}</span><Icon name="next"/></button>)}</>}
          <button className="at-inline at-related" onClick={() => modal('brief')}><Icon name="copy" size={15}/>Prepare a brief</button>
        </div>}
      </aside>}
    </div>
    <footer className="at-dock">
      <div className="at-group">
        <ToolButton icon="add" name="New atlas" onClick={() => { compose(''); modal('create') }}><span>New atlas</span></ToolButton>
        <ToolButton icon="file" name="Import" onClick={() => modal('import')}/>
      </div>
      <div className="at-group at-tools">
        {modes('move','Move')}
        <ToolButton name="Idea" icon="note" onClick={() => write(center())}><span>Idea</span></ToolButton>
        {modes('ink','Draw')}{modes('link','Link')}
      </div>
      <button type="button" aria-pressed={thread} className="at-talk" aria-label="Thread" onClick={() => { discuss(!thread); mode('move') }}>
        <Icon name="chat"/><span>Thread</span>{entries.length > 0 && <small>{entries.length}</small>}
      </button>
    </footer>
    {pop && <Modal key={pop} name={panels[pop]} close={dismiss}>
      {pop === 'workspaces' && <>
        {collection.workspaces.map(w => <button key={w.id} className="at-step" onClick={() => switchTo(w)}>
          <span><small>{here(w.nav).ref.project === project ? 'Example project' : 'Local project'}</small>{w.name}</span>{file.id === w.id && <Icon name="check"/>}
        </button>)}
        <div className="at-row at-related"><button className="at-action" onClick={exportFile}>Export current</button>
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
        <p>Drop a text file, Markdown note, saved atlas or <code>atlas since --json</code> report onto the map. Imported reports are snapshots. Files stay in this browser.</p>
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
        <p><b>Navigate.</b> Esc steps back. Use +, − and 0 for zoom. Undo edits with Ctrl or ⌘ Z. Find your workspaces and export a copy under Atlas.</p>
      </>}
    </Modal>}
  </main>
}
