// The writes and the reads of the records file.
//
// A record is (project, kind, name). A name is one of two shapes, and never both:
//
//   a versioned record  written with `put`, retired with `drop`. Each write names the version it
//                       writes over. The current versions ("heads") are the put and drop rows that
//                       no later row names as written over. Normally one. When two writers wrote
//                       over the same version there are two, the record is "split", both rows
//                       stay, and it stays split until a later write is over all of them.
//   a list              written with `add`. Every entry lands and none replaces another.
//
// Nothing is updated or deleted (db.ts holds that with triggers). A writer is never let write over
// a version it has not named, which is the whole point: it must have read the head to name it, so a
// plain overwrite cannot happen by accident, and a write that names a stale version lands beside
// the newer one and shows as a split instead of winning silently.
//
// A refusal is a value, not a throw: the writer is a person or an agent who needs the reason. Only
// a programmer error throws.

import crypto from 'node:crypto'
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { BUSY_MS } from './db.ts'

export const MAX_BODY_BYTES = 5 * 1024 * 1024
const KIND = /^[a-z][a-z0-9-]{0,31}$/
const MAX_NAME = 200
const SEARCH_LIMIT = 50

export type Meta = Record<string, unknown>
export type How = 'put' | 'add' | 'drop'

export type Written =
  | { ok: true; id: number; unchanged?: true; split?: undefined }
  | { ok: true; id: number; split: number[]; unchanged?: undefined }
  | { ok: false; refused: string; heads?: number[] }

export type Row = {
  id: number
  at: number
  project: string
  kind: string
  name: string
  how: How
  body: string
  sha: string
  meta: Meta
}

// `wait` is how long to wait for the file, default ten seconds.
export type Put = { project: string; root?: string | null; kind: string; name: string; body: string; over?: number[]; meta?: Meta; now: number; wait?: number }
export type Add = { project: string; root?: string | null; kind: string; name: string; body: string; meta?: Meta; now: number; wait?: number }
export type Drop = { project: string; root?: string | null; kind: string; name: string; over: number[]; meta?: Meta; now: number; wait?: number }

export type Got = { form: 'versioned'; heads: Row[]; split: boolean } | { form: 'list'; entries: Row[] }

export type Listed = {
  project: string
  kind: string
  name: string
  form: 'versioned' | 'list'
  count: number
  at: number
  head: number
  split: boolean
  dropped: boolean
}

export type Found = { id: number; at: number; project: string; kind: string; name: string; how: How; snippet: string }
export type ProjectRow = { name: string; root: string | null; firstAt: number; records: number }
export type HistoryRow = Row & { over: number[] }

type Raw = Record<string, unknown>

const sha256 = (text: string): string => crypto.createHash('sha256').update(text).digest('hex')

function rows(db: DatabaseSync, sql: string, ...params: SQLInputValue[]): Raw[] {
  return db.prepare(sql).all(...params) as Raw[]
}
function one(db: DatabaseSync, sql: string, ...params: SQLInputValue[]): Raw | null {
  return (db.prepare(sql).get(...params) as Raw | undefined) ?? null
}

function parseMeta(text: unknown): Meta {
  try {
    const v: unknown = JSON.parse(String(text))
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Meta) : {}
  } catch {
    return {}
  }
}

function toRow(r: Raw): Row {
  return { id: Number(r.id), at: Number(r.at), project: String(r.project), kind: String(r.kind), name: String(r.name), how: r.how as How, body: String(r.body), sha: String(r.sha), meta: parseMeta(r.meta) }
}

const ROW_SQL = 'select r.id, r.at, p.name as project, r.kind, r.name, r.how, r.body, r.sha, r.meta from records r join projects p on p.id = r.project_id'

// ---------- what a name may be ----------

/** The name as it will be kept (a backslash is a slash), or why it is not a name. */
export function cleanName(name: string): { ok: true; name: string } | { ok: false; refused: string } {
  const n = name.replace(/\\/g, '/')
  if (n.length < 1 || n.length > MAX_NAME) return { ok: false, refused: `a name is 1 to ${MAX_NAME} characters` }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(n)) return { ok: false, refused: 'a name holds no control characters' }
  return { ok: true, name: n }
}

export function checkKind(kind: string): string | null {
  return KIND.test(kind) ? null : 'a kind is a lower-case word: a letter, then letters, digits or dashes, 32 characters at most'
}

function checkBody(body: string): string | null {
  return Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES ? `a body is 5 MB at most` : null
}

function checkProject(project: string): string | null {
  return project.length > 0 ? null : 'a project needs a name'
}

// ---------- the writes ----------

// Taking turns. A writer that commits and asks again at once gets the file again, since the others
// are asleep between tries: six writers with 45 ms writes went one after another, and two of six
// gave up with nothing written. So a connection that has held the file for BURST_MS in writes that
// followed closely on each other stays away for GIVE_MS before its next one. A pause of GIVE_MS or
// more between its writes is giving way already, so a lone write never waits.
//
// Measured on Windows, where a sleep lasts whole ticks of the clock: asked for 1 to 15 ms it lasts
// about 15.5 ms, asked for 20 ms about 31 ms. A waiter tries once a tick, so the one giving way
// stays for two. In 16 trials of 6 and 8 writers with 45 ms writes the longest wait was 1.2 to
// 3.2 s, against 2.2 to 7.1 s with one tick. Who gets in is not in order, and on a busier machine
// two ticks reached 7.3 s. With BURST_MS at 40 a slow write is a turn of its own and fast writes
// share one. A lone writer of 500 rows took about 1.3 s before and 2.2 s with this; giving way
// after every write made it 16 s.
const BURST_MS = 40
const GIVE_MS = 20

// How long each connection has held the file since it last gave way, and when it last let go.
const turns = new WeakMap<DatabaseSync, { held: number; at: number }>()

function nap(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

// Lets the others in first when it is this connection's turn to, for `wait` at most. Returns what
// still counts against it.
function giveWay(db: DatabaseSync, wait: number): number {
  const last = turns.get(db)
  if (!last || performance.now() - last.at >= GIVE_MS) return 0
  if (last.held < BURST_MS) return last.held
  nap(Math.min(GIVE_MS, wait))
  return 0
}

// Takes the write lock. SQLite keeps no queue for it, and its own wait sleeps longer and longer
// between tries (up to a tenth of a second), so with eight writers hammering one file a writer
// could sleep through every free moment for the whole ten seconds: 4 to 12 writes of 4,000 gave up
// with the file's own wait, 0 to 2 with the short random waits below, in the same total time
// (probe records-writers). So the file's own wait is switched off for this one statement and the
// tries are made here, for as long as the file's wait would have been.
function lock(db: DatabaseSync, giveUp: number): void {
  db.exec('pragma busy_timeout = 0')
  try {
    for (;;) {
      try {
        db.exec('begin immediate')
        return
      } catch (e) {
        if (!/locked|busy/i.test(String(e)) || Date.now() > giveUp) throw e
        nap(1 + Math.floor(Math.random() * 4))
      }
    }
  } finally {
    db.exec(`pragma busy_timeout = ${BUSY_MS}`)
  }
}

// Runs `f` as one write: all it writes lands or none of it, and no other writer gets between. Called
// while this database is in a transaction already, `f` just runs as part of that one, so several adds
// can be made as one write. `wait` covers the giving way and the tries for the lock together.
export function transaction<T>(db: DatabaseSync, wait: number, f: () => T): T {
  if (db.isTransaction) return f()
  const giveUp = Date.now() + wait
  const held = giveWay(db, wait)
  lock(db, giveUp)
  const taken = performance.now()
  try {
    const r = f()
    db.exec('commit')
    return r
  } catch (e) {
    try {
      db.exec('rollback')
    } catch {
      // the error ended the transaction already
    }
    throw e
  } finally {
    const at = performance.now()
    turns.set(db, { held: held + (at - taken), at })
  }
}

// The project's id, made on first use. `root` is only a note of where its main checkout was last
// seen, so it may change (the projects table has no append-only rule).
function projectId(db: DatabaseSync, name: string, root: string | null | undefined, now: number): number {
  db.prepare('insert into projects (name, root, first_at) values (?, ?, ?) on conflict(name) do nothing').run(name, root ?? null, now)
  const row = one(db, 'select id, root from projects where name = ?', name)
  if (!row) throw new Error(`project ${name} was not made`)
  if (root && row.root !== root) db.prepare('update projects set root = ? where id = ?').run(root, row.id as number)
  return Number(row.id)
}

type Head = { id: number; how: How; sha: string }

function headsIn(db: DatabaseSync, pid: number, kind: string, name: string): Head[] {
  return rows(
    db,
    `select r.id, r.how, r.sha from records r
     where r.project_id = ? and r.kind = ? and r.name = ? and r.how in ('put', 'drop')
       and not exists (select 1 from overs o where o.over_id = r.id)
     order by r.id`,
    pid,
    kind,
    name,
  ).map((r) => ({ id: Number(r.id), how: r.how as How, sha: String(r.sha) }))
}

function shapeIn(db: DatabaseSync, pid: number, kind: string, name: string): 'none' | 'versioned' | 'list' | 'mixed' {
  const r = one(
    db,
    `select exists (select 1 from records where project_id = ?1 and kind = ?2 and name = ?3 and how = 'add') as list,
            exists (select 1 from records where project_id = ?1 and kind = ?2 and name = ?3 and how <> 'add') as versioned`,
    pid,
    kind,
    name,
  )
  const list = Boolean(r?.list)
  const versioned = Boolean(r?.versioned)
  return list && versioned ? 'mixed' : list ? 'list' : versioned ? 'versioned' : 'none'
}

function insert(db: DatabaseSync, pid: number, w: { kind: string; name: string; how: How; body: string; sha: string; meta?: Meta; now: number }, over: number[]): number {
  const res = db
    .prepare('insert into records (at, project_id, kind, name, how, body, sha, meta) values (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(w.now, pid, w.kind, w.name, w.how, w.body, w.sha, JSON.stringify(w.meta ?? {}))
  const id = Number(res.lastInsertRowid)
  const link = db.prepare('insert into overs (record_id, over_id) values (?, ?)')
  for (const o of over) link.run(id, o)
  return id
}

function version(db: DatabaseSync, w: Put & { how: 'put' | 'drop' }): Written {
  const badKind = checkKind(w.kind)
  if (badKind) return { ok: false, refused: badKind }
  const name = cleanName(w.name)
  if (!name.ok) return name
  const badBody = checkBody(w.body)
  if (badBody) return { ok: false, refused: badBody }
  const badProject = checkProject(w.project)
  if (badProject) return { ok: false, refused: badProject }
  const over = [...new Set(w.over ?? [])]
  if (over.some((o) => !Number.isInteger(o) || o < 1)) return { ok: false, refused: 'over names records by their ids, which are whole numbers from 1' }
  const sha = sha256(w.body)

  return transaction(db, w.wait ?? BUSY_MS, (): Written => {
    const pid = projectId(db, w.project, w.root, w.now)
    const shape = shapeIn(db, pid, w.kind, name.name)
    if (shape === 'list' || shape === 'mixed') return { ok: false, refused: `${w.kind} ${name.name} is a list: it takes add, not ${w.how}` }
    const heads = headsIn(db, pid, w.kind, name.name)
    const headIds = heads.map((h) => h.id)

    if (over.length === 0) {
      if (w.how === 'drop') return { ok: false, refused: 'a drop names the version it retires: pass over', ...(heads.length ? { heads: headIds } : {}) }
      if (heads.length > 0) return { ok: false, refused: `${w.kind} ${name.name} already exists: its current version${heads.length > 1 ? 's are' : ' is'} ${headIds.join(', ')}. Read ${heads.length > 1 ? 'them' : 'it'} and write over ${heads.length > 1 ? 'all of them' : 'it'}`, heads: headIds }
      return { ok: true, id: insert(db, pid, { ...w, name: name.name, sha }, []) }
    }

    if (heads.length === 0) return { ok: false, refused: `${w.kind} ${name.name} has no version to write over: write it first without over` }
    for (const o of over) {
      const r = one(db, `select 1 as found from records where id = ? and project_id = ? and kind = ? and name = ? and how in ('put', 'drop')`, o, pid, w.kind, name.name)
      if (!r) return { ok: false, refused: `${o} is not a version of ${w.kind} ${name.name}`, heads: headIds }
    }
    const only = heads[0]
    // The second writer's meta (who, branch) is not kept when the body is the same, on purpose: an
    // import run twice must write nothing, and the body is what is being protected.
    if (w.how === 'put' && heads.length === 1 && only && over.length === 1 && over[0] === only.id && only.how === 'put' && only.sha === sha) return { ok: true, id: only.id, unchanged: true }

    const id = insert(db, pid, { ...w, name: name.name, sha }, over)
    const now = headsIn(db, pid, w.kind, name.name).map((h) => h.id)
    return now.length > 1 ? { ok: true, id, split: now } : { ok: true, id }
  })
}

export function put(db: DatabaseSync, w: Put): Written {
  return version(db, { ...w, how: 'put' })
}

export function drop(db: DatabaseSync, w: Drop): Written {
  return version(db, { ...w, how: 'drop', body: '' })
}

/** An entry in a list: always lands, nothing is written over. */
export function add(db: DatabaseSync, w: Add): Written {
  const badKind = checkKind(w.kind)
  if (badKind) return { ok: false, refused: badKind }
  const name = cleanName(w.name)
  if (!name.ok) return name
  const badBody = checkBody(w.body)
  if (badBody) return { ok: false, refused: badBody }
  const badProject = checkProject(w.project)
  if (badProject) return { ok: false, refused: badProject }
  const sha = sha256(w.body)
  return transaction(db, w.wait ?? BUSY_MS, (): Written => {
    const pid = projectId(db, w.project, w.root, w.now)
    const shape = shapeIn(db, pid, w.kind, name.name)
    if (shape === 'versioned' || shape === 'mixed') return { ok: false, refused: `${w.kind} ${name.name} is a versioned record: it takes put, not add` }
    return { ok: true, id: insert(db, pid, { ...w, name: name.name, how: 'add', sha }, []) }
  })
}

// ---------- the reads ----------

function projectIdOf(db: DatabaseSync, project: string): number | null {
  const r = one(db, 'select id from projects where name = ?', project)
  return r ? Number(r.id) : null
}

/** A record as it stands: a versioned record's heads, newest first, or a list's entries in order. Null when there is none. */
export function get(db: DatabaseSync, q: { project: string; kind: string; name: string }): Got | null {
  const name = q.name.replace(/\\/g, '/')
  const pid = projectIdOf(db, q.project)
  if (pid === null) return null
  const shape = shapeIn(db, pid, q.kind, name)
  if (shape === 'none') return null
  if (shape === 'list' || shape === 'mixed') {
    return { form: 'list', entries: rows(db, `${ROW_SQL} where r.project_id = ? and r.kind = ? and r.name = ? and r.how = 'add' order by r.id`, pid, q.kind, name).map(toRow) }
  }
  const ids = headsIn(db, pid, q.kind, name).map((h) => h.id)
  const heads = ids.reverse().map((id) => getById(db, id))
  return { form: 'versioned', heads: heads.filter((r): r is Row => r !== null), split: ids.length > 1 }
}

export function getById(db: DatabaseSync, id: number): Row | null {
  const r = one(db, `${ROW_SQL} where r.id = ?`, id)
  return r ? toRow(r) : null
}

/** Every entry of a list name, across one project or all of them, oldest first. */
export function entries(db: DatabaseSync, q: { project?: string; kind: string; name: string }): Row[] {
  const sql = `${ROW_SQL} where r.kind = ? and r.name = ? and r.how = 'add'${q.project === undefined ? '' : ' and p.name = ?'} order by r.id`
  return (q.project === undefined ? rows(db, sql, q.kind, q.name) : rows(db, sql, q.kind, q.name, q.project)).map(toRow)
}

/** One line per name. Dropped names are left out unless `all`. */
export function list(db: DatabaseSync, q: { project?: string; kind?: string; all?: boolean } = {}): Listed[] {
  const where: string[] = []
  const params: SQLInputValue[] = []
  if (q.project !== undefined) {
    where.push('p.name = ?')
    params.push(q.project)
  }
  if (q.kind !== undefined) {
    where.push('r.kind = ?')
    params.push(q.kind)
  }
  const filter = where.length ? `where ${where.join(' and ')}` : ''
  const names = rows(
    db,
    `select p.name as project, r.project_id, r.kind, r.name, count(*) as n, max(r.at) as at, max(r.id) as last, max(r.how = 'add') as is_list
     from records r join projects p on p.id = r.project_id ${filter}
     group by r.project_id, r.kind, r.name order by p.name, r.kind, r.name`,
    ...params,
  )
  const headRows = rows(
    db,
    `select r.project_id, r.kind, r.name, r.id, r.how from records r join projects p on p.id = r.project_id
     ${filter ? `${filter} and` : 'where'} r.how in ('put', 'drop') and not exists (select 1 from overs o where o.over_id = r.id)`,
    ...params,
  )
  const heads = new Map<string, { id: number; how: string }[]>()
  for (const h of headRows) {
    const key = `${h.project_id}\u0000${h.kind}\u0000${h.name}`
    const at = heads.get(key) ?? []
    at.push({ id: Number(h.id), how: String(h.how) })
    heads.set(key, at)
  }
  const out: Listed[] = []
  for (const n of names) {
    const isList = Boolean(n.is_list)
    const mine = heads.get(`${n.project_id}\u0000${n.kind}\u0000${n.name}`) ?? []
    const dropped = !isList && mine.length > 0 && mine.every((h) => h.how === 'drop')
    if (dropped && !q.all) continue
    out.push({
      project: String(n.project),
      kind: String(n.kind),
      name: String(n.name),
      form: isList ? 'list' : 'versioned',
      count: Number(n.n),
      at: Number(n.at),
      head: isList ? Number(n.last) : Math.max(...mine.map((h) => h.id)),
      split: !isList && mine.length > 1,
      dropped,
    })
  }
  return out
}

/** Every row of one name in order, each with the ids it was written over. */
export function history(db: DatabaseSync, q: { project: string; kind: string; name: string }): HistoryRow[] {
  const name = q.name.replace(/\\/g, '/')
  const found = rows(db, `${ROW_SQL} where p.name = ? and r.kind = ? and r.name = ? order by r.id`, q.project, q.kind, name).map(toRow)
  const overs = rows(db, `select o.record_id, o.over_id from overs o join records r on r.id = o.record_id join projects p on p.id = r.project_id where p.name = ? and r.kind = ? and r.name = ? order by o.record_id, o.over_id`, q.project, q.kind, name)
  const byId = new Map<number, number[]>()
  for (const o of overs) {
    const at = byId.get(Number(o.record_id)) ?? []
    at.push(Number(o.over_id))
    byId.set(Number(o.record_id), at)
  }
  return found.map((r) => ({ ...r, over: byId.get(r.id) ?? [] }))
}

/** The words as FTS5 phrases, so punctuation in a search is read as text and never as syntax. */
export function quoteWords(words: string): string {
  // A NUL or other control character in an FTS5 phrase raises an error, so they are dropped first.
  return words
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => `"${w.replace(/"/g, '""')}"`)
    .join(' ')
}

/** Matches over name and body, current versions and list entries unless `all`, newest first. */
export function search(db: DatabaseSync, q: { words: string; project?: string; kind?: string; all?: boolean }): Found[] {
  const match = quoteWords(q.words)
  if (!match) return []
  const where = ['records_text match ?']
  const params: SQLInputValue[] = [match]
  if (q.project !== undefined) {
    where.push('p.name = ?')
    params.push(q.project)
  }
  if (q.kind !== undefined) {
    where.push('r.kind = ?')
    params.push(q.kind)
  }
  if (!q.all) where.push(`(r.how = 'add' or (r.how = 'put' and not exists (select 1 from overs o where o.over_id = r.id)))`)
  const found = rows(
    db,
    `select r.id, r.at, p.name as project, r.kind, r.name, r.how, snippet(records_text, 1, '[', ']', '...', 12) as snippet
     from records_text join records r on r.id = records_text.rowid join projects p on p.id = r.project_id
     where ${where.join(' and ')} order by r.id desc limit ${SEARCH_LIMIT}`,
    ...params,
  )
  return found.map((r) => ({ id: Number(r.id), at: Number(r.at), project: String(r.project), kind: String(r.kind), name: String(r.name), how: r.how as How, snippet: String(r.snippet) }))
}

export function projects(db: DatabaseSync): ProjectRow[] {
  return rows(db, 'select p.name, p.root, p.first_at, (select count(*) from records r where r.project_id = p.id) as n from projects p order by p.name').map((r) => ({ name: String(r.name), root: r.root === null ? null : String(r.root), firstAt: Number(r.first_at), records: Number(r.n) }))
}
