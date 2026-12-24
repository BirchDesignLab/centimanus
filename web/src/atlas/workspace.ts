import { keyOf } from '../../../atlas/src/ids.ts'
import type { Ref } from '../../../atlas/src/ids.ts'
import { here, load, save, start } from '../../../atlas/src/nav/index.ts'
import type { Nav, Viewport } from '../../../atlas/src/nav/index.ts'
import { isThere, markers, named, opened, toReport } from './evidence.ts'
import type { Report } from './evidence.ts'
import { areas } from './relief.ts'
import type { Area, Point } from './relief.ts'

export const project = 'centimanus'
export const revision = '685fee20b43cbb0ffae30b8a9a192ef0ccdd02fc'
export const writers = [805, 1240, 1484, 1295, 1609, 2289] as const
export const change = { kind: 'change', change: '147', project, revision } as const
export const run = { ...change, kind: 'run', run: 'windows-45ms' } as const
export const result = { ...run, kind: 'result', result: 'w2' } as const
export const areaRef = (area: Area): Ref => ({ kind: 'area', project, area })

export const directory: Record<Area, { title: string; question: string; about: string; adjacent: Area[] }> = {
  atlas: {
    title: 'Atlas', question: 'Where did I leave off?',
    about: 'Atlas remembers the exact place you left to see the whole project. The version, run and result travel together, even if the branch moves.',
    adjacent: ['records', 'conductor'],
  },
  records: {
    title: 'Records', question: 'Can every writer finish?',
    about: 'Six writers share a database. A writer that had just finished could get the next turn before another got its first. Follow the change that gave the others a chance.',
    adjacent: ['compare', 'atlas'],
  },
  compare: {
    title: 'Compare', question: 'What changed the outcome?',
    about: 'Compare keeps an exact copy of each version and the recipe for each check. Repeating a check on two versions can separate a change in the product from a change in the test.',
    adjacent: ['records', 'engine'],
  },
  engine: {
    title: 'Engine', question: 'What happened during a run?',
    about: 'A run records its steps, attempts and stopping points. Its journal makes the path to an answer inspectable, including attempts that failed.',
    adjacent: ['wire', 'compare'],
  },
  wire: {
    title: 'Wire', question: 'Who owes an answer?',
    about: 'A question can reach a session and still be unresolved. Delivery, the reader and the answer are distinct facts. Look for the answer to the original request.',
    adjacent: ['engine', 'conductor'],
  },
  conductor: {
    title: 'Conductor', question: 'What can proceed together?',
    about: 'The plan records what each step needs. Conductor reads the work and the decisions already made to find steps that are ready, blocked or waiting on you.',
    adjacent: ['engine', 'atlas'],
  },
}

export function label(ref: Ref) {
  switch (ref.kind) {
    case 'project': return 'Whole system'
    case 'area': return directory[ref.area as Area].title
    case 'change': return 'Change #147'
    case 'run': return '45 ms run'
    case 'result': return 'Writer w2'
  }
}

// `ref` is there for a marker of something in the atlas's report: it opens that, and is no idea of its own.
export type Note = Point & { id: string; text: string; source?: string; ref?: string }
export type Entry = { id: string; subject: string; text: string; voice: 'You' | 'Reply' | 'Example' | 'Import' }
export type Board = { notes: Note[]; links: [string, string][]; paths: Point[][]; entries: Entry[] }
/** `report` is there for an evidence atlas: what `atlas since` found, as it was imported. */
export type Workspace = { id: string; name: string; nav: Nav; board: Board; flat: boolean; report?: Report }
export type Collection = { active: string; workspaces: Workspace[] }

export function blank(name: string, id: string): Workspace {
  const nav = start({ kind: 'project', project: id })
  return { name, id, nav, flat: false, board: { notes: [], links: [], paths: [], entries: [] } }
}

export function initial(): Collection {
  const example = blank('Centimanus', project)
  example.board.entries = [
    { id: 'intent', subject: keyOf(here(example.nav).ref), voice: 'Example', text: 'Let me explore the entire project without losing the result I was reading.' },
    { id: 'proposal', subject: keyOf(here(example.nav).ref), voice: 'Example', text: 'Keep my place → Explore the whole system → Return to writer w2' },
    { id: 'test', subject: keyOf(result), voice: 'Example', text: 'Writer w2 finished all 50 writes. Would the same be true if a seventh writer joined?' },
  ]
  return { active: project, workspaces: [example] }
}

/** The historical example, or a copy of it. A report of this very project is not. */
export const isExample = (file: Workspace): boolean => !file.report && here(file.nav).ref.project === project

/** An atlas of its own for a report, with a marker for each change at the points given. */
export function fromReport(report: Report, id: string, points: Point[], newId: (i: number) => string): Workspace {
  const notes: Note[] = markers(report).map((m, i) => ({ ...points[i] ?? { x: 0, y: 0 }, id: newId(i), ...m }))
  return { id, name: (report.program ?? report.project).slice(0, 60), nav: opened(report), flat: false, report, board: { notes, links: [], paths: [], entries: [] } }
}

export function link(board: Board, a: string, b: string): Board {
  if (a === b) return board
  const match = ([x, y]: [string, string]) => (x === a && y === b) || (x === b && y === a)
  const links: Board['links'] = board.links.some(match) ? board.links.filter(l => !match(l)) : [...board.links, [a, b]]
  return { ...board, links }
}

export function removeNote(board: Board, id: string): Board {
  return { ...board, notes: board.notes.filter(n => n.id !== id), links: board.links.filter(pair => !pair.includes(id)) }
}

export type Proposal = Pick<Board, 'notes' | 'links'>

// Line breaks separate thoughts. Only explicit arrows create connections.
// Keep prose with many lines together rather than silently dropping the rest.
export function thoughts(text: string): string[][] {
  const rows = text.trim().split(/\r?\n/).filter(s => s.trim()).map(line =>
    line.trim().replace(/^[-*•]\s+/, '').split(/\s+(?:→|->)\s+/).map(s => s.trim()).filter(Boolean))
  return rows.flat().length > 12 ? [[text.trim()]] : rows
}

export function propose(entry: Entry, points: Point[], newId: () => string): Proposal {
  const notes: Note[] = [], links: Board['links'] = []
  for (const row of thoughts(entry.text)) {
    let prior: string | undefined
    for (const text of row) {
      const id = newId(), p = points[notes.length]
      if (!p) throw Error('Missing position for a proposed note')
      notes.push({ ...p, id, text, source: entry.id })
      if (prior) links.push([prior, id])
      prior = id
    }
  }
  return { notes, links }
}

export function keep(board: Board, draft: Proposal): Board {
  return { ...board, notes: [...board.notes, ...draft.notes], links: [...board.links, ...draft.links] }
}

export const storageKey = 'centimanus.atlas.v1'
export function encode(collection: Collection): string {
  return JSON.stringify({ ...collection, workspaces: collection.workspaces.map(w => ({ ...w, nav: save(w.nav) })) })
}
const near = .38, far = 5
/** A view as close as the map's own buttons go. The place a report was left at may be closer. */
export const within = (v: Viewport): Viewport => ({ ...v, zoom: Math.max(near, Math.min(far, v.zoom)) })
const point = (v: Point) => Number.isFinite(v?.x) && Number.isFinite(v?.y)
const text = (s: unknown): s is string => typeof s === 'string' && s.length > 0
function validRef(ref: Ref, id: string, seen: Set<string> | null) {
  if (ref.project !== id) return false
  // An evidence atlas goes only to what its report names.
  if (seen) return seen.has(keyOf(ref))
  if (ref.kind === 'project') return true
  if (id !== project) return false
  if (ref.kind === 'area') return areas.includes(ref.area as Area)
  return [change, run, result].some(r => keyOf(r) === keyOf(ref))
}

export function decode(raw: string): Collection | null {
  try {
    const files = JSON.parse(raw) as { active: string; workspaces: (Omit<Workspace, 'nav'> & { nav: string })[] }
    if (!text(files.active) || !files.workspaces.some(w => w.id === files.active)) return null
    const workspaces = files.workspaces.map(w => {
      const b = w.board, loaded = load(w.nav)
      if (!text(w.name) || !text(w.id) || typeof w.flat !== 'boolean' || !loaded.ok) throw Error()
      const nav = loaded.value, owner = here(nav).ref.project
      const held = w.report === undefined ? null : toReport(w.report)
      if (held && !held.ok) throw Error()
      const report = held?.report, seen = report ? named(report) : null
      // An imported copy of the example has its own file id but keeps the historical refs.
      if (report ? owner !== report.project : owner !== w.id && owner !== project) throw Error()
      for (const place of [...nav.places, ...(nav.left ? [nav.left.place] : [])]) {
        // The place a report was left at keeps its own view, however close.
        const exact = report && isThere(report, { places: [place], at: 0, left: null })
        if (!validRef(place.ref, owner, seen) || !exact && within(place.viewport).zoom !== place.viewport.zoom) throw Error()
      }
      if (!b.notes.every(n => text(n.id) && !areas.includes(n.id as Area) && point(n) && text(n.text) && (n.source === undefined || text(n.source)) && (n.ref === undefined || seen?.has(n.ref)))) throw Error()
      const ids = new Set(b.notes.map(n => n.id))
      if (ids.size !== b.notes.length) throw Error()
      if (owner === project && !report) for (const key of areas) ids.add(key)
      if (!b.entries.every(e => text(e.id) && text(e.subject) && text(e.text) && ['You', 'Reply', 'Import', 'Example'].includes(e.voice))) throw Error()
      const sources = new Set(b.entries.map(e => e.id))
      if (sources.size !== b.entries.length || b.notes.some(n => n.source && !sources.has(n.source))) throw Error()
      if (!b.paths.every(p => p.length >= 2 && p.every(point))) throw Error()
      if (!b.links.every(l => Array.isArray(l) && l.length === 2 && l[0] !== l[1] && l.every(id => ids.has(id)))) throw Error()
      return { ...w, nav, ...(report ? { report } : {}) }
    })
    if (new Set(workspaces.map(w => w.id)).size !== workspaces.length) return null
    return { active: files.active, workspaces }
  } catch { return null }
}
