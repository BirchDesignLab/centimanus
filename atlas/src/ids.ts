// What every part of the atlas calls the same thing by. Pure, and it imports nothing, so a page can
// use it as well as a command.
//
// A Ref names one thing and says nothing about where it was found. An area is not part of a change's
// name: one change may be shown under several areas, or be moved, and it is still that change. The
// area somebody came through belongs to their route, not to the ref.
//
// A revision is the full id of a commit, never a branch: a branch moves. A change with no revision
// is the change itself, whatever its head is now; it never means "the newest one". A run and a result
// always name the revision they were made on. A run's id is unique in the project, a result's only in
// its run, so two results of one name on two revisions are two refs.

export type ProjectRef = { kind: 'project'; project: string }
export type AreaRef = { kind: 'area'; project: string; area: string }
export type ChangeRef = { kind: 'change'; project: string; change: string; revision?: string }
export type RunRef = { kind: 'run'; project: string; change: string; revision: string; run: string }
export type ResultRef = { kind: 'result'; project: string; change: string; revision: string; run: string; result: string }
export type Ref = ProjectRef | AreaRef | ChangeRef | RunRef | ResultRef

const REVISION = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
export const isRevision = (s: string): boolean => REVISION.test(s)

// An id is any text that survives being written in an address: not empty, no half of a character, and
// not one of the two names an address takes for a step.
export const isId = (s: unknown): s is string => {
  if (typeof s !== 'string' || s === '' || s === '.' || s === '..') return false
  // Not by a call to `encodeURIComponent` that may throw: the page's bundler takes one away whose value is not used.
  return !/\p{Surrogate}/u.test(s)
}

/** An id as an address writes it. The apostrophe too: a browser writes it so in a query, and an id has one text. */
export const encodeId = (id: string): string => encodeURIComponent(id).replaceAll("'", '%27')

function part(s: string, what: string): string {
  if (!isId(s)) throw new TypeError(`not a ${what} id: ${JSON.stringify(s)}`)
  return encodeId(s)
}

function at(revision: string): string {
  if (!isRevision(revision)) throw new TypeError(`not the full id of a commit: ${JSON.stringify(revision)}`)
  return `@${revision}`
}

/**
 * The one text of a ref: equal refs give equal keys and different refs give different ones.
 *   p/<project>   p/<project>/a/<area>   p/<project>/c/<change>[@<revision>]
 *   p/<project>/c/<change>@<revision>/r/<run>[/o/<result>]
 * Throws on a ref that holds something that is not an id or not a revision.
 */
export function keyOf(ref: Ref): string {
  const project = `p/${part(ref.project, 'project')}`
  if (ref.kind === 'project') return project
  if (ref.kind === 'area') return `${project}/a/${part(ref.area, 'area')}`
  const change = `${project}/c/${part(ref.change, 'change')}`
  if (ref.kind === 'change') return ref.revision === undefined ? change : change + at(ref.revision)
  const run = `${change}${at(ref.revision)}/r/${part(ref.run, 'run')}`
  return ref.kind === 'run' ? run : `${run}/o/${part(ref.result, 'result')}`
}

const read = (s: string | undefined): string | undefined => {
  if (s === undefined) return undefined
  try {
    const id = decodeURIComponent(s)
    return isId(id) ? id : undefined
  } catch {
    return undefined
  }
}

function refOf(key: string): Ref | undefined {
  const [p, rawProject, kind, rawName, r, rawRun, o, rawResult, ...more] = key.split('/')
  const project = read(rawProject)
  if (p !== 'p' || project === undefined || more.length > 0) return undefined
  if (kind === undefined) return { kind: 'project', project }
  if (kind === 'a') {
    const area = read(rawName)
    return area === undefined || r !== undefined ? undefined : { kind: 'area', project, area }
  }
  if (kind !== 'c' || rawName === undefined) return undefined
  const [rawChange, revision, ...rest] = rawName.split('@')
  const change = read(rawChange)
  if (change === undefined || rest.length > 0 || (revision !== undefined && !isRevision(revision))) return undefined
  if (r === undefined) return revision === undefined ? { kind: 'change', project, change } : { kind: 'change', project, change, revision }
  const run = read(rawRun)
  if (r !== 'r' || run === undefined || revision === undefined) return undefined
  if (o === undefined) return { kind: 'run', project, change, revision, run }
  const result = read(rawResult)
  return o !== 'o' || result === undefined ? undefined : { kind: 'result', project, change, revision, run, result }
}

/** The ref a key names, or undefined. Only the text keyOf writes is a key, so one ref has one address. */
export function parseKey(key: string): Ref | undefined {
  const ref = refOf(key)
  return ref !== undefined && keyOf(ref) === key ? ref : undefined
}

export const sameRef = (a: Ref, b: Ref): boolean => keyOf(a) === keyOf(b)
