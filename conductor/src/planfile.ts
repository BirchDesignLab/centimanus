// What `conduct plan` reads out of a plan's text: the tasks' headings, the one table under the
// heading Steps, and the steps its rows say. Pure: text in, values out. It guesses nothing: what it
// cannot read is a fault with the line's number.

import { ENGINE_OPTIONS, TASK_NAME, fits, shapeText } from './program.ts'
import type { OptionShape, StepKind } from './program.ts'

export type Line = { n: number; text: string }
// A line of the plan and what is wrong there; no line for what is wrong with the plan as a whole.
export type Fault = { line: number | null; text: string }

const linesOf = (text: string): string[] => text.replace(/^\ufeff/, '').replace(/\r?\n$/, '').split('\n').map((l) => l.replace(/\r$/, ''))

// The kit's rule for a code fence (extractBrief in its builder, sdd-args.mjs): ``` or ~~~, and it
// closes only on a bare run of the same character at least as long. True for a line that is a fence
// or inside one. GitHub's rule differs for one line, INLINE: there it is code in a line, and no fence.
const INLINE = /^ {0,3}`{3,}(?!`)[^`]*`/

function fenceReader(github = false): (line: string) => boolean {
  let open = ''
  return (line) => {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (open !== '') {
      if (m && (m[1] as string).startsWith(open) && /^[ \t]*$/.test(line.slice(m[0].length))) open = ''
      return true
    }
    if (!m || (github && INLINE.test(line))) return false
    open = m[1] as string
    return true
  }
}

// ---------- the tasks ----------

// Mirrors HEADING in the kit's builder, sdd-args.mjs (read 12-31-26), which `engine wave --task`
// finds a task by: # marks, Task, the name, then a colon, a bracket, a comma, a long dash, a space, a
// last dot or nothing. Copied, not imported, as TASK_NAME is. If the kit's rule changes, change this one.
const HEADING = /^#+[ \t]+Task[ \t]+([^\s:),\u2014]+?)(?=[\s:),\u2014]|\.(?:\s|$)|$)/

// The task a heading names, when the name is one the kit takes.
const taskOf = (line: string): string | undefined => {
  const name = HEADING.exec(line)?.[1]
  return name !== undefined && TASK_NAME.test(name) ? name : undefined
}

// `hidden`: its heading is inside an HTML comment. The kit finds it all the same.
export type Task = { name: string; line: number; body: Line[]; hidden: boolean }

/** The plan's tasks in its order. A task's body is what follows its heading, up to the next task or
 * the next heading of its level or higher; code in a fence and what a comment hides are left out. */
export function planTasks(text: string): Task[] {
  const tasks: Task[] = []
  const fenced = fenceReader()
  const { shown } = shownLines(text)
  let at: { task: Task; level: number } | undefined
  linesOf(text).forEach((line, i) => {
    if (fenced(line)) return
    if (shown[i] === null) {
      const name = taskOf(line)
      if (name !== undefined) tasks.push({ name, line: i + 1, body: [], hidden: true })
      return
    }
    const marks = /^(#+)[ \t]/.exec(line)?.[1]
    if (marks !== undefined) {
      const name = taskOf(line)
      if (name !== undefined) {
        const task = { name, line: i + 1, body: [], hidden: false }
        tasks.push(task)
        at = { task, level: marks.length }
        return
      }
      if (at !== undefined && marks.length <= at.level) at = undefined
    }
    at?.task.body.push({ n: i + 1, text: line })
  })
  return tasks
}

// ---------- the Steps section ----------

// Each line as GitHub shows it; null for a line that is code, or is hidden in an HTML comment: no
// heading and no row is read there. A line the kit reads as a fence and GitHub does not is a fault.
function shownLines(text: string): { shown: (string | null)[]; faults: Fault[] } {
  const fenced = fenceReader(true)
  const faults: Fault[] = []
  let comment = false
  const shown = linesOf(text).map((line, i) => {
    if (comment) {
      comment = !line.includes('-->')
      return null
    }
    if (fenced(line)) return null
    if (/^ {0,3}<!--/.test(line)) {
      comment = !line.includes('-->')
      return null
    }
    if (INLINE.test(line)) faults.push({ line: i + 1, text: 'the line starts with inline code in three backticks or more, which the engine\'s kit reads as the start of a code fence: use one backtick, or begin the line with a word' })
    return line
  })
  return { shown, faults }
}

/** The lines that GitHub and the kit read apart. */
export const fenceFaults = (text: string): Fault[] => shownLines(text).faults

const headingOf = (line: string): { level: number; words: string } | undefined => {
  const m = /^ {0,3}(#{1,6})(?=[ \t]|$)(.*)$/.exec(line)
  if (!m) return undefined
  return { level: (m[1] as string).length, words: (m[2] as string).trim().replace(/(^|[ \t])#+$/, '').trim() }
}

type Section = { from: number; to: number }

// The one section whose heading is Steps: the indexes of its heading and of the line after its last.
function stepsSection(shown: (string | null)[]): Section | (Fault & { none?: true }) {
  const found: Section[] = []
  let open: { from: number; level: number } | undefined
  let task: { said: string; level: number } | undefined
  let own: { line: number; task: string } | undefined
  shown.forEach((line, i) => {
    const head = line === null ? undefined : headingOf(line)
    if (head === undefined) return
    if (open !== undefined && head.level <= open.level) {
      found.push({ from: open.from, to: i })
      open = undefined
    }
    if (task !== undefined && head.level <= task.level) task = undefined
    const name = taskOf(line as string)
    if (name !== undefined) task = { said: `task ${name} (line ${i + 1}, ${JSON.stringify((line as string).trim())})`, level: head.level }
    if (head.words.toLowerCase() !== 'steps') return
    if (task !== undefined) own ??= { line: i + 1, task: task.said }
    else if (open === undefined) open = { from: i, level: head.level }
    else found.push({ from: i, to: i })
  })
  if (open !== undefined) found.push({ from: (open as { from: number }).from, to: shown.length })

  const [one, two] = found.sort((a, b) => a.from - b.from)
  if (two !== undefined) return { line: null, text: `two Steps sections, at lines ${(one as Section).from + 1} and ${two.from + 1}: keep one` }
  if (one !== undefined) return one
  const under = own === undefined ? '' : ` The heading Steps at line ${own.line} is under ${own.task}, so it is that task's own.`
  return { none: true, line: null, text: `the plan has no Steps section: a heading "## Steps" with one table, outside the tasks. conduct plan <program> <plan.md> --draft prints one to start from.${under}` }
}

// ---------- the table ----------

// A row's cells as GitHub splits them: at each bar that no backslash escapes, the bars at the two
// ends being the row's own. `\|` is a bar in a cell.
function cellsOf(line: string): string[] {
  let s = line.replace(/<!--.*?-->/g, '').trim()
  if (s.startsWith('|')) s = s.slice(1)
  const out: string[] = []
  let cell = ''
  let closed = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i] as string
    closed = false
    if (c === '\\' && i + 1 < s.length) {
      const next = s[++i] as string
      cell += next === '|' ? '|' : c + next
    } else if (c === '|') {
      out.push(cell)
      cell = ''
      closed = true
    } else cell += c
  }
  if (!closed) out.push(cell)
  return out.map((x) => x.trim())
}

const isRow = (line: string): boolean => line.trimStart().startsWith('|') || cellsOf(line).length > 1

const uncoded = (cell: string): string => cell.replace(/(`+)(.+?)\1(?!`)/g, '$2').trim()

// What ends a table besides a blank line: the start of another block.
const BLOCK = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|>|[-+*][ \t]|\d{1,9}[.)][ \t]|<|(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$)/

const isDelimiter = (line: string): boolean => line.includes('|') && cellsOf(line).every((c) => /^:?-+:?$/.test(c))

// The index of the first line of each table, and of the line after its last row.
function tablesIn(shown: (string | null)[], section: Section): Section[] {
  const out: Section[] = []
  for (let i = section.from + 1; i + 1 < section.to; i++) {
    const head = shown[i]
    const rule = shown[i + 1]
    if (head === null || head === undefined || rule === null || rule === undefined) continue
    if (head.trim() === '' || /^(?: {4}|\t)/.test(head) || headingOf(head) !== undefined) continue
    if (!isDelimiter(rule) || cellsOf(head).length !== cellsOf(rule).length) continue
    let to = i + 2
    for (; to < section.to; to++) {
      const row = shown[to]
      if (row === null || row === undefined || row.trim() === '') break
      if (!row.trimStart().startsWith('|') && BLOCK.test(row)) break
    }
    out.push({ from: i, to })
    i = to - 1
  }
  return out
}

// The fields of a step a column may name, as a person writes them, and the engine's options.
const OWN_FIELDS = ['Step', 'Kind', 'Tasks', 'Needs', 'Cap', 'Branch', 'What', 'On', 'Brief']
const NOT_FOR_ALL = ['step', 'tasks', 'needs', 'branch', 'brief', 'what']
const FIELD_OF = new Map<string, string>([
  ...OWN_FIELDS.map((f): [string, string] => [f.toLowerCase(), f.toLowerCase()]),
  ...ENGINE_OPTIONS.flatMap((o): [string, string][] => [[o.key.toLowerCase(), o.key], [o.flag.slice(2), o.key]]),
])

export type Row = { line: number; cells: Record<string, string> }
// `at` is the line of the table's heads, 0 where no table was found. `lacks`: what the plan has none of,
// so that a draft of it is of use.
export type Table = { at: number; rows: Row[]; star: Row | undefined; faults: Fault[]; lacks: 'section' | 'table' | null }

/** The rows of the one table under Steps, each with the cells that say something, by field. */
export function stepsTable(text: string): Table {
  const { shown, faults } = shownLines(text)
  const rows: Row[] = []
  let star: Row | undefined
  let at = 0
  let lacks: Table['lacks'] = null
  const none = (): Table => ({ at, rows, star, faults, lacks })

  const section = stepsSection(shown)
  if ('text' in section) {
    if (section.none) lacks = 'section'
    faults.push({ line: section.line, text: section.text })
    return none()
  }
  const [table, second] = tablesIn(shown, section)
  if (table === undefined) {
    lacks = 'table'
    faults.push({ line: section.from + 1, text: 'the Steps section has no table: a row of heads, a row of dashes under it, then one row for each step' })
    return none()
  }
  if (second !== undefined) {
    faults.push({ line: null, text: `the Steps section has two tables, at lines ${table.from + 1} and ${second.from + 1}: keep one` })
    return none()
  }

  at = table.from + 1
  const columns = cellsOf(shown[table.from] as string).map((head) => {
    const said = uncoded(head)
    const field = FIELD_OF.get(said.toLowerCase())
    if (field === undefined) faults.push({ line: at, text: `the column "${said}" is not a field of a step: ${OWN_FIELDS.join(', ')}, ${ENGINE_OPTIONS.map((o) => o.key).join(', ')}` })
    return field
  })
  columns.forEach((field, i) => {
    if (field !== undefined && columns.indexOf(field) !== i) faults.push({ line: at, text: `two columns say ${field}` })
  })
  if (!columns.includes('step')) {
    faults.push({ line: at, text: 'the table has no Step column: the id of each step' })
    return none()
  }

  for (let i = table.from + 2; i < table.to; i++) {
    const found = cellsOf(shown[i] as string)
    const line = i + 1
    if (found.slice(columns.length).some((c) => c !== '')) faults.push({ line, text: 'the row has more cells than the table has columns: a bar in a cell is written \\|' })
    const cells: Record<string, string> = {}
    columns.forEach((field, c) => {
      const value = uncoded(found[c] ?? '')
      if (field !== undefined && value !== '') cells[field] = value
    })
    if (Object.keys(cells).length === 0) continue
    if (cells.step !== '*') rows.push({ line, cells })
    else if (star !== undefined) faults.push({ line, text: `a second * row: one at most (the other is at line ${star.line})` })
    else {
      star = { line, cells }
      for (const head of OWN_FIELDS) {
        const field = head.toLowerCase()
        if (field !== 'step' && NOT_FOR_ALL.includes(field) && cells[field] !== undefined) faults.push({ line, text: `the * row cannot say ${head}: each step has its own` })
      }
    }
  }

  // A row that a blank line or a comment has cut off would be left out without a word.
  for (let i = section.from + 1; i < section.to; i++) {
    if ((i < table.from || i >= table.to) && isRow(shown[i] ?? '')) faults.push({ line: i + 1, text: 'this row is not part of the table: a blank line, a comment or another block ends a table (in words that are no row, a bar is written \\|)' })
  }
  return none()
}

// ---------- the rows as steps ----------

export type Written = { line: number; raw: Record<string, unknown> }

const KINDS: readonly string[] = ['wave', 'session', 'you']
type Kinds = readonly string[]
const ON_A_PAID_STEP: Kinds = ['wave', 'session']

// The kinds of step that take a field the * row may say.
const takenBy = (field: string): Kinds => (field === 'cap' ? ON_A_PAID_STEP : field === 'on' ? ['session'] : (ENGINE_OPTIONS.find((o) => o.key === field)?.kinds ?? []))

const numberOr = (v: string): number | string => (/^[0-9]+(\.[0-9]+)?$/.test(v) ? Number(v) : v)

const flagOr = (v: string): boolean | string => (/^(yes|true)$/i.test(v) ? true : /^(no|false)$/i.test(v) ? false : v)

function valueOf(field: string, v: string): unknown {
  if (field === 'cap') return numberOr(v)
  if (field === 'tasks') return v.split(',').map((t) => t.trim()).join(',')
  const shape: OptionShape | undefined = ENGINE_OPTIONS.find((o) => o.key === field)?.shape
  return shape === 'flag' ? flagOr(v) : shape === 'minutes' || shape === 'count' ? numberOr(v) : v
}

// What is wrong with a value of the * row, said once at its line and not at every row that takes it.
function starFault(field: string, v: string): string | null {
  const value = valueOf(field, v)
  if (field === 'kind') return KINDS.includes(v) ? null : 'kind is wave, session or you'
  if (field === 'cap') return Number.isInteger(value) && (value as number) > 0 ? null : 'cap must be a positive whole number'
  if (field === 'on') return v === 'claude' || v === 'codex' ? null : 'on must be "claude" or "codex"'
  const option = ENGINE_OPTIONS.find((o) => o.key === field)
  return option === undefined || fits(option.shape, value) ? null : `${field} must be ${shapeText(option.shape)}`
}

// The keys of a step in the order a person reads them.
const ORDER = ['what', 'tasks', 'branch', 'brief', 'on', 'cap', 'needs', ...ENGINE_OPTIONS.map((o) => o.key)]

/**
 * The steps the rows say, held to nothing yet but the * row's own values: the program's check reads
 * them. `kept` are the steps of the program that no row names, which a need may name.
 */
export function rowSteps(table: Table, kept: readonly { id: string; kind: StepKind }[]): { steps: Written[]; faults: Fault[] } {
  const faults: Fault[] = []
  const star = table.star
  const sound = new Set<string>()
  for (const [field, v] of Object.entries(star?.cells ?? {})) {
    if (NOT_FOR_ALL.includes(field)) continue
    const why = starFault(field, v)
    if (why === null) sound.add(field)
    else faults.push({ line: (star as Row).line, text: `the * row: ${why}` })
  }
  const all = (field: string): string | undefined => (sound.has(field) ? star?.cells[field] : undefined)

  const kindOf = (row: Row): string => row.cells.kind ?? all('kind') ?? 'wave'
  const kinds = new Map<string, string>(kept.map((s) => [s.id, s.kind]))
  for (const row of table.rows) if (row.cells.step !== undefined) kinds.set(row.cells.step, kindOf(row))
  for (const field of sound) {
    if (field === 'kind' || table.rows.length === 0 || table.rows.some((row) => takenBy(field).includes(kindOf(row)))) continue
    faults.push({ line: (star as Row).line, text: `the * row says ${field}, which only ${takenBy(field).map((k) => `a ${k}`).join(' or ')} takes, and no row is one` })
  }

  // A step said alone is its merge, or for a you step, which has none, the developer's word.
  const need = (word: string): string => (/[\s:]/.test(word) || word === '' ? word : `${kinds.get(word) === 'you' ? 'done' : 'merged'}:${word}`)

  const steps = table.rows.map((row): Written => {
    const kind = kindOf(row)
    const cells: Record<string, string> = { ...row.cells }
    for (const field of sound) if (field !== 'kind' && cells[field] === undefined && takenBy(field).includes(kind)) cells[field] = (star as Row).cells[field] as string
    const raw: Record<string, unknown> = { ...(cells.step === undefined ? {} : { id: cells.step }), kind }
    for (const field of ORDER) {
      const v = cells[field]
      if (v !== undefined) raw[field] = field === 'needs' ? v.split(',').map((w) => need(w.trim())) : valueOf(field, v)
    }
    return { line: row.line, raw }
  })
  return { steps, faults }
}

// ---------- a draft of the table ----------

// A line that says what a task needs, and what follows the word: `Depends on tasks 1, 2 and 4.`
const NEEDS_LINE = /^[ \t]*(?:[-*+][ \t]+)?(?:\*\*|__)?(?:depends on|needs)(?![\p{L}\p{N}])[ \t]*:?(?:\*\*|__)?[ \t]*:?(.*)$/iu

// The tasks of the plan such a line names, up to the first word that is none, and the words left over.
function needsIn(said: string, names: ReadonlySet<string>): { found: string[]; left: string } {
  const found: string[] = []
  const got = (): { found: string[]; left: string } => ({ found, left: /[\p{L}\p{N}]/u.test(rest) ? rest.trim() : '' })
  let rest = said.trim().replace(/^tasks?\b[ \t]*/i, '')
  for (;;) {
    const m = /^[`*]*(?:tasks?[ \t]+)?([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)[`*]*/.exec(rest)
    if (!m || !names.has(m[1] as string)) return got()
    found.push(m[1] as string)
    rest = rest.slice(m[0].length).replace(/^[ \t]*\([^()]*\)/, '')
    const between = /^[ \t]*(?:,[ \t]*(?:and\b|&)?|and\b|&)[ \t]*/.exec(rest)
    if (!between) return got()
    rest = rest.slice(between[0].length)
  }
}

export type Draft = { table: string; read: { step: string; lines: number[] }[]; supposed: string[]; unread: Line[] }

/**
 * A table for a plan's tasks, one row each in the plan's order, id and branch made from the task's
 * name (the branch with the program's name before it, so that another build's `1` is not taken for
 * this one's). A task's needs are read from its own lines; with none, it is the step before it.
 */
export function draftSteps(all: readonly Task[], program: string): Draft | { faults: Fault[] } {
  const tasks = all.filter((t) => !t.hidden)
  if (tasks.length === 0) return { faults: [{ line: null, text: `the plan has no task heading${all.length > 0 ? ' outside an HTML comment' : ''}: "## Task <name>: <title>"` }] }
  const faults: Fault[] = []
  const first = new Map<string, number>()
  for (const t of all) {
    const at = first.get(t.name.toLowerCase())
    if (at === undefined) first.set(t.name.toLowerCase(), t.line)
    else faults.push({ line: t.line, text: `task ${t.name} has a second heading, after the one at line ${at}` })
  }
  if (faults.length > 0) return { faults }

  const names = new Set(tasks.map((t) => t.name))
  const read: Draft['read'] = []
  const supposed: string[] = []
  const unread: Line[] = []
  const rows = tasks.map((task, i) => {
    const needs = new Set<string>()
    const lines: number[] = []
    for (const line of task.body) {
      const said = NEEDS_LINE.exec(line.text)?.[1]
      if (said === undefined) continue
      const got = needsIn(said, names)
      if (got.left !== '') unread.push({ n: line.n, text: got.left })
      const found = got.found.filter((n) => n !== task.name)
      for (const n of found) needs.add(n)
      if (found.length > 0) lines.push(line.n)
    }
    if (lines.length > 0) read.push({ step: task.name, lines })
    else {
      supposed.push(task.name)
      const before = tasks[i - 1]
      if (before) needs.add(before.name)
    }
    return `| ${task.name} | ${task.name} | ${[...needs].join(', ')} |  | ${program}-${task.name} |\n`
  })
  return { table: `| Step | Tasks | Needs | Cap | Branch |\n|---|---|---|---|---|\n${rows.join('')}`, read, supposed, unread }
}

// ---------- the tasks a step names ----------

/** Every task a row names has its heading in the plan, once, and no task is in two rows. */
export function taskFaults(steps: readonly Written[], tasks: readonly Task[]): Fault[] {
  const faults: Fault[] = []
  const named = new Map<string, number>()
  for (const { line, raw } of steps) {
    if (typeof raw.tasks !== 'string') continue
    for (const name of new Set(raw.tasks.split(','))) {
      // A name the kit would refuse is the program's check's to say.
      if (!TASK_NAME.test(name)) continue
      const first = named.get(name.toLowerCase())
      if (first !== undefined) faults.push({ line, text: `task ${name} is named twice: here and at line ${first}` })
      else named.set(name.toLowerCase(), line)
      const headings = tasks.filter((t) => t.name === name)
      if (headings.length === 0) faults.push({ line, text: `the plan has no heading for task ${name}: "## Task ${name}: <title>"` })
      else if (headings.length > 1) faults.push({ line, text: `task ${name} has ${headings.length} headings in the plan, at lines ${headings.map((t) => t.line).join(' and ')}` })
      else if (headings[0]?.hidden) faults.push({ line, text: `task ${name} is inside an HTML comment, at line ${headings[0].line}: nobody sees it on GitHub, and a run would still read it` })
    }
  }
  return faults
}
