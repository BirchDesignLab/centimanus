// The command line for the records file: parse, call, print. Nothing here decides what a record
// is; records.ts does. Run it as `npm run records -- <command> ...`.
//
// Exit codes: 0 done (an unchanged write is done), 2 refused or wrong usage (the reason on
// stderr), 3 the write landed but the record is now split, or a read found it split, or an import
// landed a write split.
//
// `run` takes its input and output as arguments so a test can call it without a process.

import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { open } from './db.ts'
import { importFolder } from './import.ts'
import { add, drop, get, getById, history, list, projects, put, search } from './records.ts'
import type { Meta, Row, Written } from './records.ts'
import { scratchFor, scratchList, scratchSweep } from './scratch.ts'
import { branchOf, dataDir, projectOf, recordsFile } from './where.ts'

const USAGE = `records: one append-only file for what people and agents write

  put <kind> <name> [--over <id>[,<id>...]] [--file <path> | --text <text>] [--who <text>]
  add <kind> <name> [--file <path> | --text <text>] [--who <text>]
  drop <kind> <name> --over <id>[,<id>...]
  get <kind> <name> [--id <n>]
  list [kind] [--all] [--all-projects]
  history <kind> <name>
  search <words...> [--kind <k>] [--all] [--all-projects]
  projects
  import <folder> --kind <k> [--ext .md,.txt] [--dry]
  scratch [--label <l>] | scratch --list | scratch --sweep --older <days>

Every command takes --project <name> (default: the repository of the current folder) and
--db <file>. Reads take --json. A body comes from --file, --text, or standard input.
A put on a name that exists must say which version it writes over (--over <id>).
Nothing is ever updated or deleted.`

// ---------- the arguments ----------

const VALUE_FLAGS = new Set(['project', 'db', 'over', 'file', 'text', 'who', 'id', 'kind', 'ext', 'label', 'older'])
const BOOL_FLAGS = new Set(['json', 'all', 'all-projects', 'dry', 'list', 'sweep', 'help'])

export type Parsed = {
  command: string | null
  pos: string[]
  value: Record<string, string>
  flag: Set<string>
}

/** Splits an argument list into the command, its positional words and its flags. A refusal is a value. */
export function parseArgs(argv: string[]): { ok: true; parsed: Parsed } | { ok: false; error: string } {
  const pos: string[] = []
  const value: Record<string, string> = {}
  const flag = new Set<string>()
  let rest = false
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    if (rest || !a.startsWith('--') || a === '--') {
      if (!rest && a === '--') rest = true
      else pos.push(a)
      continue
    }
    const eq = a.indexOf('=')
    const key = a.slice(2, eq < 0 ? undefined : eq)
    if (BOOL_FLAGS.has(key)) {
      if (eq >= 0) return { ok: false, error: `--${key} takes no value` }
      flag.add(key)
    } else if (VALUE_FLAGS.has(key)) {
      const v = eq >= 0 ? a.slice(eq + 1) : argv[++i]
      if (v === undefined) return { ok: false, error: `--${key} needs a value` }
      value[key] = v
    } else return { ok: false, error: `unknown option --${key}` }
  }
  const command = pos.shift() ?? null
  return { ok: true, parsed: { command, pos, value, flag } }
}

/** "3" or "3,5" as ids; null when any part is not a whole number from 1. */
export function parseIds(text: string): number[] | null {
  const parts = text.split(',').map((p) => p.trim())
  if (parts.length === 0 || !parts.every((p) => /^[1-9][0-9]*$/.test(p))) return null
  return parts.map(Number)
}

// ---------- what the command line is given ----------

export type Io = {
  cwd: string
  now: () => number
  stdin: () => string | null
  out: (text: string) => void
  err: (text: string) => void
}

class Usage extends Error {}
function refuse(message: string): never {
  throw new Usage(message)
}

const when = (at: number): string => new Date(at).toISOString().replace(/\.\d+Z$/, 'Z')
const who = (r: Row): string => (typeof r.meta.who === 'string' && r.meta.who ? r.meta.who : '-')

function bodyOf(p: Parsed, io: Io): string {
  const { file, text } = p.value
  if (file !== undefined && text !== undefined) refuse('give --file or --text, not both')
  if (text !== undefined) return text
  if (file !== undefined) {
    try {
      return fs.readFileSync(path.resolve(io.cwd, file), 'utf8')
    } catch {
      return refuse(`cannot read ${file}`)
    }
  }
  const piped = io.stdin()
  if (piped === null) return refuse('no body: give --file or --text, or pipe the body in')
  return piped
}

function overOf(p: Parsed): number[] | undefined {
  if (p.value.over === undefined) return undefined
  return parseIds(p.value.over) ?? refuse('--over takes ids such as 4 or 4,5')
}

// The refusal of a write, with what the writer needs to do next.
function refusal(verb: string, kind: string, name: string, w: Extract<Written, { ok: false }>): string {
  if (w.heads?.length && verb === 'put' && w.refused.includes('already exists')) {
    return `${w.refused}.\nRead it with: records get ${kind} ${name}\nThen write over it: records put ${kind} ${name} --over ${w.heads.join(',')}`
  }
  if (w.heads?.length && verb === 'drop') return `${w.refused}.\nTo retire it: records drop ${kind} ${name} --over ${w.heads.join(',')}`
  return w.refused
}

function line(r: Row, extra = ''): string {
  return `id ${r.id}  ${when(r.at)}  ${r.how}  by ${who(r)}${extra}`
}

function json(io: Io, value: unknown): void {
  io.out(`${JSON.stringify(value, null, 2)}\n`)
}

/** Runs one command line. Returns the exit code. */
export function run(argv: string[], io: Io): number {
  const parsed = parseArgs(argv)
  if (!parsed.ok) {
    io.err(`${parsed.error}\n`)
    return 2
  }
  const p = parsed.parsed
  if (p.flag.has('help')) {
    io.out(`${USAGE}\n`)
    return 0
  }
  if (!p.command) {
    io.err(`${USAGE}\n`)
    return 2
  }
  let db: DatabaseSync | null = null
  try {
    const place = projectOf(io.cwd)
    const project = p.value.project ?? place?.project ?? null
    const root = p.value.project === undefined || p.value.project === place?.project ? (place?.root ?? null) : null
    const needProject = (): string => project ?? refuse('no project: this folder is in no git repository. Pass --project <name>')
    const meta = (): Meta => {
      const m: Meta = {}
      if (p.value.who) m.who = p.value.who
      m.cwd = io.cwd
      m.worktree = place?.worktree ?? null
      m.branch = branchOf(io.cwd)
      return m
    }
    const file = p.value.db ? path.resolve(io.cwd, p.value.db) : recordsFile()
    const json_ = p.flag.has('json')
    const allProjects = p.flag.has('all-projects')
    const scope = (): string | undefined => (allProjects ? undefined : needProject())
    const arity = (n: number, shape: string): void => {
      if (p.pos.length !== n) refuse(`usage: records ${p.command} ${shape}`)
    }
    const known = ['put', 'add', 'drop', 'get', 'list', 'history', 'search', 'projects', 'import', 'scratch']
    if (!known.includes(p.command)) return refuse(`unknown command ${p.command}. Commands: ${known.join(', ')}`)
    // Checked before the file is opened: a wrong command line makes no file.
    if (p.command === 'put' || p.command === 'add') arity(2, '<kind> <name> [--file <path> | --text <text>]')
    if (p.command === 'drop') arity(2, '<kind> <name> --over <id>')
    if (p.command === 'get' || p.command === 'history') arity(2, '<kind> <name>')
    if (p.command === 'import') arity(1, '<folder> --kind <k>')
    if (p.command === 'projects') arity(0, '')
    if (p.command === 'search' && p.pos.length === 0) refuse('usage: records search <words...>')
    if (p.command === 'list' && p.pos.length > 1) refuse('usage: records list [kind]')
    if (p.command === 'scratch' && p.pos.length > 0) refuse('usage: records scratch [--label <l>] | --list | --sweep --older <days>')

    db = open(file)
    const [a = '', b = ''] = p.pos

    switch (p.command) {
      case 'put':
      case 'add':
      case 'drop': {
        const over = overOf(p)
        if (p.command === 'drop' && !over) refuse('drop needs --over <id>: the version it retires')
        if (p.command === 'add' && over) refuse('add takes no --over: a list entry never replaces another')
        const base = { project: needProject(), root, kind: a, name: b, meta: meta(), now: io.now() }
        const w: Written =
          p.command === 'drop'
            ? drop(db, { ...base, over: over ?? [] })
            : p.command === 'add'
              ? add(db, { ...base, body: bodyOf(p, io) })
              : put(db, { ...base, body: bodyOf(p, io), ...(over ? { over } : {}) })
        if (!w.ok) {
          io.err(`${refusal(p.command, a, b, w)}\n`)
          return 2
        }
        if (w.split) {
          io.out(`${p.command} ${a} ${b}: id ${w.id}\n`)
          io.err(`${a} ${b} is now split: two writers wrote over the same version. Current versions: ${w.split.join(', ')}. Read them, then write over all of them: records put ${a} ${b} --over ${w.split.join(',')}\n`)
          return 3
        }
        io.out(`${p.command} ${a} ${b}: id ${w.id}${w.unchanged ? ' (unchanged, nothing written)' : ''}\n`)
        return 0
      }

      case 'get': {
        const project_ = needProject()
        if (p.value.id !== undefined) {
          const ids = parseIds(p.value.id)
          if (!ids || ids.length !== 1) refuse('--id takes one id')
          const r = getById(db, ids[0] as number)
          if (!r || r.project !== project_ || r.kind !== a || r.name !== b.replace(/\\/g, '/')) refuse(`${p.value.id} is not a version of ${a} ${b}`)
          const row = r as Row
          if (json_) json(io, row)
          else {
            io.err(`${line(row)}\n`)
            io.out(row.body)
          }
          return 0
        }
        const got = get(db, { project: project_, kind: a, name: b })
        if (!got) refuse(`no record ${a} ${b} in ${project_}`)
        if (json_) {
          json(io, got)
          return got.form === 'versioned' && got.split ? 3 : 0
        }
        if (got.form === 'list') {
          for (const e of got.entries) {
            io.out(`--- ${line(e)}\n`)
            io.out(e.body.endsWith('\n') || e.body === '' ? e.body : `${e.body}\n`)
          }
          return 0
        }
        const heads = (got as Extract<typeof got, { form: 'versioned' }>).heads
        const newest = heads[0] as Row
        if (newest.how === 'drop') {
          io.err(`${a} ${b} was dropped: ${line(newest)}. To bring it back: records put ${a} ${b} --over ${heads.map((h) => h.id).join(',')} --text <body>\n`)
          return 2
        }
        const others = heads.slice(1).map((h) => h.id)
        io.err(`${line(newest)}${others.length ? `  split: also ${others.join(', ')}` : ''}\n`)
        io.out(newest.body)
        return others.length ? 3 : 0
      }

      case 'list': {
        const rows = list(db, { project: scope(), kind: a || undefined, all: p.flag.has('all') })
        if (json_) json(io, rows)
        else if (!rows.length) io.err('nothing recorded\n')
        else for (const r of rows) io.out(`${allProjects ? `${r.project}  ` : ''}${r.kind}  ${r.name}  ${r.count} ${r.form === 'list' ? (r.count === 1 ? 'entry' : 'entries') : r.count === 1 ? 'version' : 'versions'}  ${when(r.at)}  head ${r.head}${r.split ? '  split' : ''}${r.dropped ? '  dropped' : ''}\n`)
        return 0
      }

      case 'history': {
        const rows = history(db, { project: needProject(), kind: a, name: b })
        if (!rows.length) refuse(`no record ${a} ${b} in ${needProject()}`)
        if (json_) json(io, rows)
        else for (const r of rows) io.out(`${line(r)}${r.over.length ? `  over ${r.over.join(',')}` : ''}  ${r.sha.slice(0, 8)}\n`)
        return 0
      }

      case 'search': {
        const rows = search(db, { words: p.pos.join(' '), project: scope(), kind: p.value.kind, all: p.flag.has('all') })
        if (json_) json(io, rows)
        else if (!rows.length) io.err('nothing found\n')
        else for (const r of rows) io.out(`${r.id}  ${allProjects ? `${r.project}  ` : ''}${r.kind}  ${r.name}  ${r.snippet.replace(/\s+/g, ' ')}\n`)
        return 0
      }

      case 'projects': {
        const rows = projects(db)
        if (json_) json(io, rows)
        else for (const r of rows) io.out(`${r.name}  ${r.records} records  first ${when(r.firstAt)}  ${r.root ?? '-'}\n`)
        return 0
      }

      case 'import': {
        if (!p.value.kind) refuse('import needs --kind <k>')
        const folder = path.resolve(io.cwd, a)
        if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) refuse(`${a} is not a folder`)
        const exts = (p.value.ext ?? '.md,.txt').split(',').map((e) => (e.startsWith('.') ? e : `.${e}`))
        const r = importFolder({ db, folder, project: needProject(), root, kind: p.value.kind as string, exts, dry: p.flag.has('dry'), meta: meta(), now: io.now() })
        const verb = p.flag.has('dry') ? 'would ' : ''
        io.out(`${r.files} files: ${verb}add ${r.added}, ${verb}change ${r.changed}, same ${r.same}, skipped ${r.skipped.length}\n`)
        for (const s of r.skipped) io.out(`skipped ${s.name}: ${s.reason}\n`)
        if (r.split.length) {
          io.err(`${r.split.length} landed split, another writer wrote over the same version: ${r.split.join(', ')}\n`)
          return 3
        }
        return 0
      }

      case 'scratch': {
        if (p.flag.has('list')) {
          const rows = scratchList({ db, ...(scope() === undefined ? {} : { project: scope() as string }) })
          if (json_) json(io, rows)
          else for (const r of rows) io.out(`${r.id}  ${when(r.at)}  ${r.exists ? 'there' : 'gone '}  ${r.path}\n`)
          return 0
        }
        if (p.flag.has('sweep')) {
          const days = Number(p.value.older)
          if (p.value.older === undefined || !Number.isFinite(days) || days < 0) refuse('--sweep needs --older <days>')
          const rows = scratchSweep({ db, olderThanMs: days * 86_400_000, now: io.now() })
          if (json_) json(io, rows)
          else {
            for (const r of rows) io.out(`${r.path}\n`)
            io.err(`${rows.length} folder(s) older than ${days} days still exist. Nothing was removed; remove them yourself if you mean to.\n`)
          }
          return 0
        }
        const folder = scratchFor({ db, dataDir: dataDir(), project: needProject(), root, ...(p.value.label === undefined ? {} : { label: p.value.label }), meta: meta(), now: io.now() })
        io.out(`${folder}\n`)
        return 0
      }
    }
    return refuse(`unknown command ${p.command}`)
  } catch (e) {
    if (e instanceof Usage) {
      io.err(`${e.message}\n`)
      return 2
    }
    throw e
  } finally {
    db?.close()
  }
}

function readStdin(): string | null {
  if (process.stdin.isTTY) return null
  try {
    return fs.readFileSync(0, 'utf8')
  } catch {
    return null
  }
}

if (import.meta.main) {
  const code = run(process.argv.slice(2), {
    cwd: process.cwd(),
    now: Date.now,
    stdin: readStdin,
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
  })
  // Left to end by itself so what was written to a pipe is not cut off.
  process.exitCode = code
}
