// A report of `atlas since --json` as the page holds it: checked whole, kept as a snapshot, and asked
// what it says of the thing in front. Pure: no DOM, no clock, no network. Every thing it names keeps
// its own ref, so a result is never shown on another commit, and what is newer stays beside what was
// saved. The report is data. Nothing in it is an instruction or a permission.
import { isId, keyOf, parseKey } from '../../../atlas/src/ids.ts'
import type { Ref } from '../../../atlas/src/ids.ts'
import { go, here, linkOf, overview, readLink, resume, start } from '../../../atlas/src/nav/index.ts'
import type { Nav, Place } from '../../../atlas/src/nav/index.ts'

export type Outcome = { status: string; conclusion: string | null }
export type Seen = Outcome & { read: number }
export type Item = {
  kind: string; change: string | null; text: string; refs: string[]; records: number[]; urls: string[]; read?: number
  between?: { from: number; to: number }; before?: string; move?: string; who?: string[]
}
export type Job = Seen & { ref: string; url: string; name: string; ran: string }
export type Newer = {
  run: string; url: string; revision: string; attempt: number
  covers: 'the same revision' | 'another revision'; head: 'yes' | 'no' | 'not known'
  outcome: Outcome; job: Job | null; text: string; cannotTell: string[]; read: number
}
export type Subject = { of: 'place' | 'selection'; ref: string; name: string | null; then: Seen | null; now: Seen | null; text: string; newer: Newer[]; why: string | null }
export type Back = { link: string; place: { ref: string; selection: string | null }; head: { now: string; moved: boolean; read: number } | null; subjects: Subject[] }
export type Report = {
  v: 1; project: string; program: string | null; from: number; to: number; extent: string
  decisions: Item[]; unknowns: Item[]; changes: Item[]; next: Item[]
  independent: { read: number | null; room: number | null; clear: Item[] }
  back: Back | null
}

class Refused extends Error {}
const refuse = (why: string): never => { throw new Refused(why) }

// ---------- reading ----------

type Fields = Record<string, unknown>
const object = (v: unknown, at: string): Fields => typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Fields : refuse(at + ' is not an object')
const list = <T>(v: unknown, at: string, one: (x: unknown, at: string) => T): T[] => Array.isArray(v) ? v.map((x, i) => one(x, at + '[' + i + ']')) : refuse(at + ' is not a list')
const words = (v: unknown, at: string): string => typeof v !== 'string' || !v.trim() ? refuse(at + ' is not a text')
  : v.length <= 200_000 ? v : refuse(at + ' is too long')
const whole = (v: unknown, at: string): number => Number.isSafeInteger(v) ? v as number : refuse(at + ' is not a whole number')
const attemptOf = (run: string): number | null => { const m = /^actions-\d+-(\d+)$/.exec(run); return m && Number(m[1]) }
const orNull = <T>(v: unknown, read: (x: unknown) => T): T | null => v === null ? null : read(v)
const oneOf = <T extends string>(v: unknown, at: string, ...of: T[]): T => of.includes(v as T) ? v as T : refuse(at + ' is not one of ' + of.join(', '))
const time = (v: unknown, at: string): number => typeof v === 'number' && Math.abs(v) <= 8.64e15 ? v : refuse(at + ' is not a time')
const url = (v: unknown, at: string): string => {
  const s = typeof v === 'string' ? v : refuse(at + ' is not a text')
  // Another scheme could run something. Its thing is still named by its ref.
  try { return new URL(s).protocol === 'https:' ? s : '' } catch { return '' }
}

function reportIn(raw: Fields): Report {
  if (raw.v !== 1) refuse('It was written by another version')
  const from = time(raw.from, 'from'), to = time(raw.to, 'to')
  if (to < from) refuse('Its later observation is the earlier one')
  const project = typeof raw.project === 'string' && raw.project ? raw.project : refuse('It names no project')
  const read = (v: unknown, at: string) => { const t = time(v, at); return t <= to ? t : refuse(at + ' is after the report') }
  const ref = (v: unknown, at: string): string => {
    const got = typeof v === 'string' ? parseKey(v) : undefined
    if (!got) return refuse(at + ' names nothing')
    return got.project === project ? v as string : refuse(at + ' is of another project')
  }
  const change = (v: unknown, at: string): string => {
    const name = words(v, at)
    // A name that no ref can be made of could be neither marked nor opened.
    return isId(name) ? name : refuse(at + ' names nothing')
  }
  const item = (v: unknown, at: string): Item => {
    const o = object(v, at)
    const out: Item = {
      kind: words(o.kind, at + '.kind'), change: orNull(o.change, x => change(x, at + '.change')), text: words(o.text, at + '.text'),
      refs: list(o.refs, at + '.refs', ref), records: o.records === undefined ? [] : list(o.records, at + '.records', whole), urls: list(o.urls, at + '.urls', url).filter(Boolean),
    }
    if (o.between !== undefined && o.between !== null) {
      const b = object(o.between, at + '.between')
      out.between = { from: read(b.from, at + '.between.from'), to: read(b.to, at + '.between.to') }
    }
    if (o.read !== undefined) out.read = read(o.read, at + '.read')
    if (o.before !== undefined) out.before = words(o.before, at + '.before')
    if (o.move !== undefined) out.move = words(o.move, at + '.move')
    if (o.who !== undefined) out.who = list(o.who, at + '.who', words)
    return out
  }
  const outcome = (o: Fields, at: string): Outcome => ({ status: words(o.status, at + '.status'), conclusion: orNull(o.conclusion, x => words(x, at + '.conclusion')) })
  const seen = (v: unknown, at: string): Seen => { const o = object(v, at); return { ...outcome(o, at), read: read(o.read, at + '.read') } }

  const newer = (left: Ref) => (v: unknown, at: string): Newer => {
    const o = object(v, at)
    const run = ref(o.run, at + '.run'), r = parseKey(run)!
    if (r.kind !== 'run' || left.kind !== 'run' && left.kind !== 'result' || r.change !== left.change) return refuse(at + ' is no run of the change that was left')
    // Which commit it is of comes from its ref. What the report says beside that has to agree.
    if (o.revision !== r.revision) refuse(at + ' is said of another commit than its run')
    const covers = oneOf(o.covers, at + '.covers', 'the same revision', 'another revision')
    if ((covers === 'the same revision') !== (r.revision === left.revision)) refuse(at + ' says it covers ' + covers + ', and it does not')
    if (run === keyOf(runOf(left)!)) refuse(at + ' is the run that was left')
    const attempt = whole(o.attempt, at + '.attempt'), its = attemptOf(r.run), mine = attemptOf(left.run)
    if (its !== null && its !== attempt) refuse(at + ' says attempt ' + attempt + ', and its run is attempt ' + its)
    if (its !== null && mine !== null && its < mine && r.run.replace(/\d+$/, '') === left.run.replace(/\d+$/, '')) refuse(at + ' is an earlier attempt than the one left')
    const job = orNull(o.job, x => {
      const j = object(x, at + '.job'), key = ref(j.ref, at + '.job.ref')
      if (parseKey(key)!.kind !== 'result' || !under(key, run)) refuse(at + '.job is no result of that run')
      return { ...seen(j, at + '.job'), ref: key, url: url(j.url, at + '.job.url'), name: words(j.name, at + '.job.name'), ran: words(j.ran, at + '.job.ran') }
    })
    return {
      run, url: url(o.url, at + '.url'), revision: r.revision, attempt, covers, job, head: oneOf(o.head, at + '.head', 'yes', 'no', 'not known'),
      outcome: outcome(object(o.outcome, at + '.outcome'), at + '.outcome'), text: words(o.text, at + '.text'),
      cannotTell: list(o.cannotTell, at + '.cannotTell', words), read: read(o.read, at + '.read'),
    }
  }
  const back = orNull(raw.back, (v): Back => {
    const o = object(v, 'back'), p = object(o.place, 'back.place')
    const link = words(o.link, 'back.link'), got = readLink(link)
    if (!got.ok) return refuse('back.link does not open: ' + got.why)
    // The link is the whole place. What is written beside it has to be the same one.
    const place = { ref: ref(p.ref, 'back.place.ref'), selection: orNull(p.selection, x => ref(x, 'back.place.selection')) }
    const { ref: at, selection } = got.value
    if (keyOf(at) !== place.ref || (selection && keyOf(selection)) !== place.selection) refuse('back.link opens another place than the one left')
    const subjects = list(o.subjects, 'back.subjects', (x, i): Subject => {
      const s = object(x, i), of = oneOf(s.of, i + '.of', 'place', 'selection'), key = ref(s.ref, i + '.ref')
      if (key !== (of === 'place' ? place.ref : place.selection)) refuse(i + ' is not what was left')
      return {
        of, ref: key, name: orNull(s.name, y => words(y, i + '.name')), text: words(s.text, i + '.text'), why: orNull(s.why, y => words(y, i + '.why')),
        then: orNull(s.then, y => seen(y, i + '.then')), now: orNull(s.now, y => seen(y, i + '.now')), newer: list(s.newer, i + '.newer', newer(parseKey(key)!)),
      }
    })
    const head = orNull(o.head, x => {
      const h = object(x, 'back.head')
      return { now: words(h.now, 'back.head.now'), moved: h.moved === true, read: read(h.read, 'back.head.read') }
    })
    if (new Set(subjects.map(s => s.of)).size !== subjects.length) refuse('back says what was left twice')
    const mine = 'revision' in at ? at.revision : undefined
    if (head && head.moved !== (mine !== undefined && head.now !== mine)) refuse('back.head does not say whether it moved')
    // This is the head of the place's change. What was picked there may be of another one.
    const same = subjects.filter(s => { const r = parseKey(s.ref)!; return 'change' in at && 'change' in r && r.change === at.change })
    if (head) for (const n of same.flatMap(s => s.newer)) if (n.head !== 'not known' && (n.head === 'yes') !== (n.revision === head.now)) refuse('A newer run and back.head disagree about the head')
    const heads = new Map<string, string>()
    for (const n of subjects.flatMap(s => s.newer)) if (n.head === 'yes') {
      const of = keyOf(changeOf(parseKey(n.run)!)!)
      if ((heads.get(of) ?? n.revision) !== n.revision) refuse('back says that two commits are the head of one change')
      heads.set(of, n.revision)
    }
    return { link, place, head, subjects }
  })

  const free = object(raw.independent, 'independent')
  const report: Report = {
    v: 1, project, program: orNull(raw.program, x => words(x, 'program')), from, to, extent: words(raw.extent, 'extent'),
    decisions: list(raw.decisions, 'decisions', item), unknowns: list(raw.unknowns, 'unknowns', item),
    changes: list(raw.changes, 'changes', item), next: list(raw.next, 'next', item),
    independent: {
      read: orNull(free.read, x => read(x, 'independent.read')), clear: list(free.clear, 'independent.clear', item),
      room: orNull(free.room, x => whole(x, 'independent.room')),
    },
    back,
  }
  if (sections.reduce((n, s) => n + s.of(report).length, 0) > 2000) refuse('It has more than 2,000 entries')
  if (sections.reduce((n, s) => n + s.of(report).reduce((m, i) => m + i.refs.length, 0), 0) > 10_000) refuse('Its entries name more than 10,000 things')
  if ([...named(report)].filter(k => { const r = parseKey(k)!; return r.kind === 'change' && !r.revision }).length > 500) refuse('It names more than 500 changes')
  return report
}

/** The report in a value, whole and with nothing else in it, or why it is refused. */
export function toReport(value: unknown): { ok: true; report: Report } | { ok: false; why: string } {
  try { return { ok: true, report: reportIn(object(value, 'The report')) } }
  catch (e) {
    if (e instanceof Refused) return { ok: false, why: e.message }
    throw e
  }
}

/** Whether a file means to be a report at all, so that one that is damaged is said to be that. */
export const isReport = (v: unknown): boolean => typeof v === 'object' && v !== null && 'independent' in v && 'extent' in v

// ---------- what it says of a thing ----------

/** The five things a report tells apart, in the order they are shown. */
export const sections = [
  { id: 'decisions', title: 'Waits on a person', short: 'to decide', of: (r: Report) => r.decisions },
  { id: 'unknowns', title: 'Not known', short: 'not known', of: (r: Report) => r.unknowns },
  { id: 'changes', title: 'Seen to change', short: 'changed', of: (r: Report) => r.changes },
  { id: 'next', title: 'Whose move', short: 'next', of: (r: Report) => r.next },
  { id: 'clear', title: 'Clear when read', short: 'clear', of: (r: Report) => r.independent.clear },
] as const
export type SectionId = typeof sections[number]['id']

/** Whether a key is that thing or something of it: a result of a run, a run at a commit, a commit of a change. */
export const under = (key: string, of: string): boolean => key === of || key.startsWith(of + '/') || !of.includes('@') && key.startsWith(of + '@')

export const runOf = (ref: Ref): Ref | null => ref.kind === 'result' ? { kind: 'run', project: ref.project, change: ref.change, revision: ref.revision, run: ref.run } : ref.kind === 'run' ? ref : null
export const changeOf = (ref: Ref): Ref | null => 'change' in ref ? { kind: 'change', project: ref.project, change: ref.change } : null

/** What each section has of one thing. Everything, of the project. */
export function about(report: Report, ref: Ref) {
  const key = keyOf(ref)
  const mine = (i: Item) => ref.kind === 'project' || i.refs.some(r => under(r, key)) || ref.kind === 'change' && !ref.revision && i.change === ref.change
  return sections.map(s => ({ id: s.id, title: s.title, short: s.short, items: s.of(report).filter(mine) }))
}

/** Every thing the report names, with what each is part of. Only these can be gone to. */
export function named(report: Report): Set<string> {
  const { back, project } = report
  const keys = new Set([keyOf({ kind: 'project', project })])
  const add = (key: string) => {
    const ref = parseKey(key)!
    keys.add(key)
    for (const up of [runOf(ref), changeOf(ref)]) if (up) keys.add(keyOf(up))
    if ('revision' in ref && ref.revision) keys.add(keyOf({ kind: 'change', project, change: ref.change, revision: ref.revision }))
  }
  for (const s of sections) for (const i of s.of(report)) {
    i.refs.forEach(add)
    if (i.change) add(keyOf({ kind: 'change', project, change: i.change }))
  }
  if (back) {
    add(back.place.ref)
    if (back.place.selection) add(back.place.selection)
    for (const n of back.subjects.flatMap(s => s.newer)) add(n.job?.ref ?? n.run)
  }
  return keys
}

/** The runs named of a change, or the results named of a run. */
export function parts(report: Report, ref: Ref): Ref[] {
  const kind = ref.kind === 'change' ? 'run' : ref.kind === 'run' ? 'result' : null, key = keyOf(ref)
  return kind === null ? [] : [...named(report)].filter(k => under(k, key)).map(k => parseKey(k)!).filter(r => r.kind === kind)
}

export type Role = { is: 'saved'; subject: Subject | null } | { is: 'newer'; newer: Newer; of: Subject } | { is: 'read' }
/** Whether a thing is what was saved, something newer beside it, or only something that was read. */
export function roleOf(report: Report, key: string): Role {
  const { back } = report
  if (back && (key === back.place.ref || key === back.place.selection)) return { is: 'saved', subject: back.subjects.find(s => s.ref === key) ?? null }
  for (const of of back?.subjects ?? []) for (const newer of of.newer) if (key === newer.run || key === newer.job?.ref) return { is: 'newer', newer, of }
  return { is: 'read' }
}

export const short = (revision: string) => revision.slice(0, 7)
export const when = (at: number) => new Date(at).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
// GitHub's own words. Another source's, or somebody's, are only quoted: an outcome is never an approval.
const own = ['success', 'failure', 'neutral', 'cancelled', 'skipped', 'timed_out', 'action_required', 'stale', 'startup_failure', 'queued', 'in_progress', 'completed', 'waiting', 'requested', 'pending']
const plain = (s: string) => own.includes(s) ? s : '"' + s + '"'
export const came = (o: Outcome) => o.conclusion !== null ? plain(o.conclusion) : plain(o.status) + ', no result yet'

/** What the two observations read of a thing, and the latest of it by the time it was read. */
export function readings({ then, now }: Pick<Subject, 'then' | 'now'>): { latest: Seen | null; earlier: string; later: string } {
  const one = (s: Seen | null) => s ? came(s) + ' · ' + when(s.read) : 'not read'
  const again = then && now ? now.read - then.read : 1
  return { latest: again < 0 ? then : now ?? then, earlier: one(then), later: again === 0 ? 'the same reading, not read again' : one(now) + (again < 0 ? ' · an older reading' : '') }
}

/** What to call a newer run beside the thing left. It has a result to compare only where the source matched one, and `run` is what the whole run came to where it has none. */
export function beside(n: Newer, left: Ref): { tag: string; is: string; run: string | null } {
  if (left.kind !== 'result') return { tag: 'Newer · ' + n.covers, is: came(n.outcome), run: null }
  if (!n.job) return { tag: 'Newer run · ' + n.covers, is: 'no result to put beside it', run: came(n.outcome) }
  if (n.job.ran === 'in an earlier attempt') return { tag: 'Listed again · ' + n.covers, is: came(n.job) + ', from an earlier attempt', run: null }
  return { tag: 'Newer · ' + n.covers, is: came(n.job) + (n.job.ran === 'in this attempt' ? '' : ', whether it ran there is not known'), run: null }
}

/** What a person calls a thing. A result goes by its job's name where the report has it. */
export function nameOf(report: Report, ref: Ref): string {
  if (ref.kind === 'project') return report.program ?? ref.project
  if (ref.kind === 'area') return ref.area
  if (ref.kind === 'change') return report.program && ref.change.startsWith(report.program + '/') ? ref.change.slice(report.program.length + 1) : ref.change
  if (ref.kind === 'run') {
    const m = /^actions-(\d+)-(\d+)$/.exec(ref.run)
    return m ? 'Run ' + m[1] + ' · attempt ' + m[2] : 'Run ' + ref.run
  }
  const key = keyOf(ref), role = roleOf(report, key)
  return (role.is === 'saved' ? role.subject?.name : role.is === 'newer' ? role.newer.job?.name : null) ?? 'Result ' + ref.result
}

/** Where an entry leads: not to where one already is, and not to a result known by its number alone when its run is there. */
export function ways(report: Report, refs: string[], focus: Ref): Ref[] {
  const runs = new Set(refs)
  return refs.map(k => parseKey(k)!).filter(r => r.kind !== 'project' && keyOf(r) !== keyOf(focus)
    && !(r.kind === 'result' && nameOf(report, r) === 'Result ' + r.result && runs.has(keyOf(runOf(r)!))))
}

/** One marker for each change the report names, the one that was left first. */
export function markers(report: Report): { ref: string; text: string }[] {
  const left = report.back && changeOf(parseKey(report.back.place.ref)!)
  const refs = [...named(report)].map(k => parseKey(k)!).filter(r => r.kind === 'change' && !r.revision)
  const mine = (r: Ref) => left && keyOf(left) === keyOf(r)
  return refs.sort((a, b) => +!!mine(b) - +!!mine(a) || (keyOf(a) < keyOf(b) ? -1 : 1)).map(ref => ({
    ref: keyOf(ref),
    text: [nameOf(report, ref), ...(mine(ref) ? ['your place'] : []),
      ...about(report, ref).filter(s => s.items.length && s.id !== 'next').map(s => s.items.length + ' ' + s.short)].join(' · '),
  }))
}

// ---------- the way back ----------

/** The place the report says was left, with its selection, view and time as they were. The whole map with nothing picked is none. */
export function placeLeft(report: Report): Place | null {
  const got = report.back && readLink(report.back.link)
  return got?.ok && (got.value.ref.kind !== 'project' || got.value.selection) ? got.value : null
}
export type Left = { ref: Ref; subject: Subject | null }
/** Where one left off, and what was picked there when that is another thing. */
export function leftAt(report: Report): Left & { picked: Left | null } | null {
  const place = placeLeft(report)
  if (!place) return null
  const one = (ref: Ref): Left => ({ ref, subject: report.back!.subjects.find(s => s.ref === keyOf(ref)) ?? null })
  return { ...one(place.ref), picked: place.selection && keyOf(place.selection) !== keyOf(place.ref) ? one(place.selection) : null }
}
/** A fresh atlas opens on the whole program, with the place that was left waiting. */
export function opened(report: Report): Nav {
  const nav = start({ kind: 'project', project: report.project }), place = placeLeft(report)
  return place ? overview(go(nav, place.ref, place)) : nav
}
export const isThere = (report: Report, nav: Nav): boolean => linkOf(here(nav)) === report.back?.link
/** Goes to exactly the place that was left, whatever was looked at or moved since. */
export function returned(report: Report, nav: Nav): Nav {
  const place = placeLeft(report)
  if (!place) return nav
  return nav.left && linkOf(nav.left.place) === report.back!.link ? resume(nav) : go(nav, place.ref, place)
}

/** What a report says of a thing as plain words, for a brief. */
export function said(report: Report, ref: Ref): string[] {
  const role = roleOf(report, keyOf(ref))
  const left = role.is === 'saved' && role.subject ? ['Saved: ' + role.subject.text, ...role.subject.newer.flatMap(n => ['Newer: ' + n.text, ...n.cannotTell.map(t => 'Not known: ' + t)])]
    : role.is === 'newer' ? ['Newer than what was saved: ' + role.newer.text, ...role.newer.cannotTell.map(t => 'Not known: ' + t)] : []
  return ['Imported snapshot, read ' + when(report.from) + ' and ' + when(report.to) + '. It may be stale and gives no permission.', ...left,
    ...about(report, ref).flatMap(s => s.items.map(i => s.title + ': ' + i.text))]
}
