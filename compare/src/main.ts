// The command line. Run it as `npm run compare -- <command>`. It parses and prints; compare.ts
// decides. Exit codes: 0 done (whatever the cells came to), 2 refused or wrong usage, with the
// reason on standard error.
//
// `main` takes its folder, environment and output as arguments so a test can call it.

import path from 'node:path'
import { shortSha } from './attempt.ts'
import type { Left } from './capture.ts'
import { ordinal } from './choice.ts'
import { chain, flat, inner, interruptedLine, now, onLine, pin, Refused, run, show, storeOf } from './compare.ts'
import type { Captured, Cell, Held, Listed, Outcome, Pick, RunRecord, Unit } from './compare.ts'
import type { Match } from './lineage.ts'
import type { Artifact } from './record.ts'
import type { Range } from './units.ts'
import { dataFolder } from './where.ts'
import type { Env } from './where.ts'

const USAGE = `compare: which changes, together, made a check fail

  pin   --root <dir> [--recipe <file>]    the start: capture now
  now   --root <dir> [--flat]             the finish: capture, and list the units since the start,
                                          each with what it requires (--flat: as one diff)
  chain --root <dir>                      the captures since the start; it takes none
  run   --root <dir> --a <units> --b <units> --recipe <file>
        [--hold <units> | --off <units>] [--on-top] [--twice] [--work <dir>]
                                          neither, A, B and both, with every other unit on
                                          --hold: with only these on beside
                                          --off: with every other unit on but these
                                          --on-top: one side requires the other: that other, and both
                                          --work: make the cells and run the installs under this folder
  show  --root <dir>                      the last run's table and where its traces are

<units> are numbers or names from the last \`now\`, comma separated and quoted: "#1,c4b12d". A
number may be bare (1), but six digits alone are a name. A name holds for as long as the pin does.
It can repeat: a change made, undone and made again has one name twice. #n always works.
--hold none holds nothing. A recipe's path is read from --root.
What compare writes goes under CENTIMANUS_DATA, else data/ in the main checkout. Cells are made there
too, or under the system's temporary folder when a node_modules or a package.json is above it.
CENTIMANUS_WORK names another folder for them, as --work does.`

const OPTIONS: Record<string, { values: string[]; flags: string[]; need: string[] }> = {
  pin: { values: ['root', 'recipe'], flags: [], need: ['root'] },
  now: { values: ['root'], flags: ['flat'], need: ['root'] },
  chain: { values: ['root'], flags: [], need: ['root'] },
  run: { values: ['root', 'a', 'b', 'hold', 'off', 'recipe', 'work'], flags: ['twice', 'on-top'], need: ['root', 'a', 'b', 'recipe'] },
  show: { values: ['root'], flags: [], need: ['root'] },
}

export type Io = { cwd: string; env: Env; out: (text: string) => void; err: (text: string) => void }

function parse(argv: string[]): { command: string; value: Record<string, string>; flags: Set<string> } {
  const [command, ...rest] = argv
  const shape = command === undefined ? undefined : OPTIONS[command]
  if (!command || !shape) throw new Refused(`${command ? `no command "${command}"` : 'name a command'}\n\n${USAGE}`)
  const value: Record<string, string> = {}
  const flags = new Set<string>()
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] as string
    const name = arg.startsWith('--') ? arg.slice(2) : ''
    if (shape.flags.includes(name)) flags.add(name)
    else if (shape.values.includes(name)) {
      const given = rest[++i]
      if (given === undefined) throw new Refused(`${arg} needs a value`)
      value[name] = given
    } else throw new Refused(`\`${command}\` takes no ${arg}`)
  }
  for (const name of shape.need) if (value[name] === undefined) throw new Refused(`\`${command}\` needs --${name}`)
  return { command, value, flags }
}

export function picks(text: string, flag: string): Pick[] {
  return text.split(',').map((part) => {
    const given = part.trim().toLowerCase()
    // Six digits alone are a name, for a name can be that. With its sign a number is always one.
    if (/^[0-9a-f]{6}$/.test(given)) return given
    const number = /^#?([1-9]\d*)$/.exec(given)?.[1]
    if (number === undefined) throw new Refused(`--${flag} is unit numbers or names from \`now\`, comma separated: not "${text}"`)
    return Number(number)
  })
}

// A file's line or a check's words may hold characters that move the cursor or colour the screen.
const plain = (text: string): string => text.replace(/[\t\r\n]+/g, ' ').replace(/\p{Cc}/gu, '')
const widest = (texts: string[]): number => texts.reduce((most, t) => Math.max(most, t.length), 0)

const short = (tree: string): string => tree.slice(0, 12)
const leftOut = (left: Left[]): string => (left.length ? `left out: ${left.map((l) => `${plain(l.path)} (${l.why})`).join(', ')}\n` : '')
const place = (u: Unit | Held): string => plain(`${u.path}:${u.line}`)

const counted = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`

function unitLine(u: Unit, wide: number, called = `${ordinal(u.id).padStart(4)}  ${u.name}`): string {
  const count = u.kind === 'hunk' ? `-${u.removed} +${u.added}` : u.kind === 'moved' ? `moved from ${plain(u.from ?? '')}` : u.kind
  return `${called}  ${place(u).padEnd(wide)}  ${count.padEnd(7)}  ${plain(u.hint)}`.trimEnd()
}

function chainLine(captures: Captured[]): string {
  return `the chain: ${counted(captures.length, 'capture')} with the start's, ${counted(captures.filter((c) => c.edge !== null).length, 'edge')} between those that differ`
}

// How a unit is called in a sentence: by its name, or its number where another has the name too.
const called = (u: { id: number; name: string }, units: { name: string }[]): string => (units.filter((x) => x.name === u.name).length > 1 ? ordinal(u.id) : u.name)

const LISTED = 5
/** Where else a unit could sit, in one sentence. Lines it takes out are counted in the file before it, lines it only puts in after. */
export function couldSit(u: Unit | Held, match: Match, name: string): string {
  const range = u.range as Range
  const [count, at] = range.oldCount ? [range.oldCount, range.oldAt + 1] : [range.newCount, range.newAt + 1]
  const [what, does] = [count === 1 ? 'line' : 'lines', !range.oldCount ? 'add' : range.newCount ? 'change' : 'remove']
  const from = (line: number): string => (count === 1 ? String(line) : `${line}-${line + count - 1}`)
  const all = match.up + match.down + 1
  const each = Array.from({ length: Math.min(all, LISTED) }, (_, i) => from(at - match.up + i))
  const places = all > LISTED ? `${what} ${from(at - match.up)} or any place down to ${from(at + match.down)}` : `either ${what} ${each.slice(0, -1).join(', ')} or ${each.at(-1)}`
  return `Unit ${name} could ${does} ${places}. Replay uses ${what} ${from(at)}.`
}

const LINEAGE = 'Lineage is reconstructed from snapshots. Unmarked matches may also have alternatives. This does not identify the writer.'

function chainLines(captures: Captured[], units: Listed[]): string {
  if (!units.length) return 'nothing has changed since the start\n'
  const wide = widest(units.map(place))
  const lines = captures
    .filter((c) => c.edge !== null)
    .flatMap((c) => [
      `capture ${c.number}, ${c.at}`,
      ...units
        .filter((u) => u.capture === c.number)
        .flatMap((u) => {
          const others = (ids: number[]): string => ids.map((id) => `${ordinal(id)} ${units[id - 1]?.name}`).join(', ')
          const under = [
            ...(u.requires.length ? [`requires ${others(u.requires)}`] : []),
            ...(u.match ? [couldSit(u, u.match, called(u, units))] : []),
            ...(u.depends.length ? [`depends on a match at unit ${others(u.depends)}`] : []),
          ]
          return [unitLine(u, wide), ...under.map((line) => `     ${line}`)]
        }),
    ])
  return `${lines.join('\n')}\n${LINEAGE}\n`
}

// One diff from the start to the finish, over more than one edge. `run` takes the units of the chain,
// so these have nothing it could take for one of those: no number and no name.
function flatLines(units: Unit[]): string {
  if (!units.length) return 'the finish is the start again\n'
  const wide = widest(units.map(place))
  return `${units.map((u) => unitLine(u, wide, '    -')).join('\n')}\nas one diff, to read: \`run\` takes the units of the chain, which \`now\` lists\n`
}

const FILES = 5
function captureLines({ steps, finish, readOnly }: ReturnType<typeof chain>): string {
  const lines = steps.map((c) => {
    const files = c.came?.files ?? []
    const names = [...files.slice(0, FILES).map(plain), ...(files.length > FILES ? [`${files.length - FILES} more`] : [])].join(', ')
    const what = c.number === 0 ? 'the start' : !c.came ? 'not listed' : c.edge === null ? 'as the one before' : `${counted(c.came.units, 'unit')} in ${counted(files.length, 'file')}: ${names}`
    return `${String(c.number).padStart(3)}  ${c.at}  ${what}`
  })
  const later = steps.filter((c) => !c.came).map((c) => c.number)
  const which = `${later.length > 1 ? 'captures' : 'capture'} ${later.join(', ')}`
  if (readOnly) {
    const unknown = later.length ? [`not listed: ${which}. What came with ${later.length > 1 ? 'them' : 'it'} was never written down in this older store, so it is not known`] : []
    return `${[...lines, finish === null ? 'it has no finish' : `its finish is capture ${finish}`, ...unknown].join('\n')}\n`
  }
  const runs = finish === null ? '`run` has no finish yet: `now` takes one' : `\`run\` takes the chain up to capture ${finish}`
  const warned = later.length ? [`not listed: ${which}. A \`now\` kept ${later.length > 1 ? 'them' : 'it'} and could not list the units, so \`run\` knows nothing of ${later.length > 1 ? 'them' : 'it'}. Run \`now\` again: it lists all there is, or says why it cannot`] : []
  return `${[...lines, runs, ...warned].join('\n')}\n`
}

const SHOWN = 10

const sha = (hash: string): string => `(sha256 ${hash.slice(0, 12)})`

// What decided the verdicts, so two runs can be told to have been judged alike.
function judge({ judge: j }: RunRecord): string[] {
  const pinned = j.pinned.map((p) => `${plain(p.path)} ${p.sha256 === null ? '(in no cell)' : sha(p.sha256)}`)
  return [`judged by the recipe ${plain(j.recipe.path)} ${sha(j.recipe.sha256)}`, ...(pinned.length ? [`pinned: ${pinned.join(', ')}`] : [])]
}

// What was found above the cells, and what it can do to one.
function aboveLine(found: string): string {
  const does = path.basename(found) === 'package.json' ? "Node and npm can take it for a cell's own" : 'a module no cell holds can be found there'
  return `warning: ${plain(found)} is above the cells, so ${does} and nothing records it. Set CENTIMANUS_WORK (or --work) to a folder with no node_modules and no package.json above it to avoid this`
}

// The outcomes of a cell whose build and check were never started.
const IDLE: Outcome[] = ['cannot be built', 'not available', 'does not install']

// What --twice came to. A cell that cannot be there is not run at all, not once and not twice.
function twice(r: RunRecord): string {
  const idle = r.cells.filter((c) => IDLE.includes(c.outcome)).length
  const asked = r.top ? 2 : 4
  return `asked to run each cell twice: ${r.cells.length - idle} of ${asked} were${idle ? `, ${idle} not run at all` : ''}${r.stopped ? ', and the run stopped at the next' : ''}`
}

// What a cell ran on and what its build made, each by its digest: under --twice both, where they differ.
function madeOf({ attempts }: Cell): string {
  const [first, second] = attempts
  if (!first) return ''
  const digest = (a: Artifact): string => (a.sha256 === null ? a.kind : shortSha(a.sha256))
  const artifacts = first.artifacts.map((a, i) => {
    const again = second?.artifacts[i]
    return `${plain(a.path)} ${digest(a)}${again && digest(again) !== digest(a) ? ` then ${digest(again)}` : ''}`
  })
  return [...(first.layer ? [`layer ${shortSha(first.layer.key)}`] : []), ...artifacts].join(', ')
}

function table(r: RunRecord): string {
  const low = r.top === 'A' ? 'B' : 'A'
  // With units off a cell can still hold what the finish does: a change and the change back, say.
  const equal = r.cells.filter((c) => c.tree === r.finish.tree).map((c) => c.name)
  const finish = equal.length ? `, and still ${equal.length > 1 ? 'the cells' : 'the cell'} ${equal.join(' and ')} ${equal.length > 1 ? 'are' : 'is'} the finish` : r.stopped ? '' : ', so no cell is the finish'
  const named = (list: number[]): string => list.map((id) => `${ordinal(id)} ${place(r.units.find((u) => u.id === id) as Held)}`).join(', ')
  // What is held may be hundreds of units: run.json has them all.
  const some = (list: number[]): string => `${named(list.slice(0, SHOWN))}${list.length > SHOWN ? ` and ${list.length - SHOWN} more` : ''}`
  const sides = [...r.a, ...r.b]
  const marked = [...r.units].filter((u) => (u.match || u.depends.length) && (sides.includes(u.id) || r.s.includes(u.id)))
  marked.sort((x, y) => Number(sides.includes(y.id)) - Number(sides.includes(x.id)))
  const name = (id: number): string => called(r.units.find((u) => u.id === id) as Held, r.units)
  const matches = marked.slice(0, SHOWN).flatMap((u) => [
    ...(u.match ? [couldSit(u, u.match, name(u.id))] : []),
    ...(u.depends.length ? [`Unit ${name(u.id)} depends on a match at unit ${u.depends.map(name).join(', ')}.`] : []),
  ])
  const wide = widest(r.cells.map((c) => c.outcome))
  const rows = r.cells.map((c) => {
    const says = plain([c.summary, c.note].filter((s) => s !== null).join('; '))
    const row = `${c.name.padEnd(7)}  ${(c.tree ? short(c.tree) : '-').padEnd(12)}  ${c.outcome.padEnd(wide)}  ${says}`.trimEnd()
    const under = madeOf(c)
    return under ? `${row}\n         ${under}` : row
  })
  return [
    ...r.above.map(aboveLine),
    ...(r.work === storeOf(r) ? [] : [`cells made in ${plain(r.work)}`]),
    `start tree ${short(r.start.tree)} (${r.start.at})`,
    `finish tree ${short(r.finish.tree)} (${r.finish.at})`,
    `A: ${named(r.a)}`,
    `B: ${named(r.b)}`,
    ...(r.requires.a.length ? [`A requires: ${some(r.requires.a)}`] : []),
    ...(r.requires.b.length ? [`B requires: ${some(r.requires.b)}`] : []),
    ...(r.top ? [`${low} is on in both versions: ${r.top} is made on ${low}, so it is never on alone`, `other edits held in both: ${counted(r.held, 'unit')}`] : [`held in every cell: ${counted(r.held, 'unit')}`]),
    ...(r.off.length ? [`off in every cell: ${counted(r.off.length, 'unit')}${finish}: ${some(r.off)}`] : []),
    '',
    'cell     tree          outcome',
    ...rows,
    ...inner(r).map(({ side, path: file }) => `${side} alone may run somewhere it was not written for: ${plain(file)} has a unit of ${side} between two of ${side === 'A' ? 'B' : 'A'}`),
    ...matches,
    ...(marked.length > SHOWN ? [`and ${marked.length - SHOWN} more such units: run.json has them all`] : []),
    ...(marked.length ? [LINEAGE] : []),
    ...(r.stopped ? [`stopped ${plain(r.stopped)}`] : []),
    '',
    `built in ${r.ms.build} ms, ran in ${r.ms.run} ms`,
    ...(r.twice ? [twice(r)] : []),
    ...judge(r),
    `traces: ${r.dir}`,
    '',
  ].join('\n')
}

export async function main(argv: string[], io: Io): Promise<number> {
  try {
    if (!argv.length) throw new Refused(`name a command\n\n${USAGE}`)
    if (argv.includes('--help')) {
      io.out(`${USAGE}\n`)
      return 0
    }
    const { command, value, flags } = parse(argv)
    const where = { root: path.resolve(io.cwd, value.root as string), data: dataFolder(io.env), say: (line: string) => io.err(`compare: ${line}\n`) }
    if (command === 'pin') {
      const p = pin({ ...where, ...(value.recipe === undefined ? {} : { recipe: value.recipe }) })
      io.out(`pinned the start: tree ${short(p.start.tree)}\n${leftOut(p.left)}`)
    } else if (command === 'now') {
      const told = (n: { start: { tree: string }; finish: { tree: string }; captures: Captured[]; left: Left[] }, lines: string): void =>
        io.out(`start tree ${short(n.start.tree)}, finish tree ${short(n.finish.tree)}\n${chainLine(n.captures)}\n${lines}${leftOut(n.left)}`)
      if (flags.has('flat')) {
        const n = flat(where)
        told(n, n.listed ? chainLines(n.captures, n.listed) : flatLines(n.units))
      } else {
        const n = now(where)
        told(n, chainLines(n.captures, n.units))
      }
    } else if (command === 'chain') {
      io.out(captureLines(chain(where)))
    } else if (command === 'run') {
      const beside = (flag: 'hold' | 'off'): Pick[] | undefined => (value[flag] === undefined ? undefined : value[flag].trim() === 'none' ? [] : picks(value[flag], flag))
      const [hold, off] = [beside('hold'), beside('off')]
      const work = value.work ?? io.env.CENTIMANUS_WORK
      const r = await run({ ...where, ...(work ? { work: path.resolve(io.cwd, work) } : {}), a: picks(value.a as string, 'a'), b: picks(value.b as string, 'b'), ...(hold && { hold }), ...(off && { off }), onTop: flags.has('on-top'), recipe: value.recipe as string, twice: flags.has('twice'), env: io.env })
      io.out(table(r))
    } else {
      const s = show(where)
      const cut = s.interrupted.slice(-SHOWN)
      const more = s.interrupted.length - cut.length
      io.out(`${table(s.record)}${cut.map((i) => `${interruptedLine(i)}\n`).join('')}${more ? `and ${more} older: executions.jsonl has them all\n` : ''}${s.on ? `${onLine(s.on)}\n` : ''}${s.moved === null ? 'whether the worktree has moved on since that finish is not known: to look would write in the older store' : s.moved ? 'the worktree has moved on since that finish' : 'the worktree is as it was at that finish'}\n`)
    }
    return 0
  } catch (e) {
    io.err(`compare: ${(e as Error).message}\n`)
    return 2
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2), { cwd: process.cwd(), env: process.env, out: (t) => void process.stdout.write(t), err: (t) => void process.stderr.write(t) })
}
