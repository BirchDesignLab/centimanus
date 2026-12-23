// The command line. Run it as `npm run compare -- <command>`. It parses and prints; compare.ts
// decides. Exit codes: 0 done (whatever the cells came to), 2 refused or wrong usage, with the
// reason on standard error.
//
// `main` takes its folder, environment and output as arguments so a test can call it.

import path from 'node:path'
import type { Left } from './capture.ts'
import { inner, now, pin, Refused, run, show } from './compare.ts'
import type { Held, Pick, RunRecord } from './compare.ts'
import { dataFolder } from './where.ts'
import type { Env } from './where.ts'

const USAGE = `compare: which changes, together, made a check fail

  pin  --root <dir> [--recipe <file>]                the start: capture now
  now  --root <dir>                                  the finish: capture, and list the units since the start
  run  --root <dir> --a <units> --b <units> --recipe <file> [--twice]
  show --root <dir>                                  the last run's table and where its traces are

<units> are numbers or names from the last \`now\`, comma separated. The next \`now\` may give a
number to another unit; a name it does not know is refused. A recipe's path is read from --root.
What compare writes goes under CENTIMANUS_DATA, else data/ in the main checkout.`

const OPTIONS: Record<string, { values: string[]; flags: string[]; need: string[] }> = {
  pin: { values: ['root', 'recipe'], flags: [], need: ['root'] },
  now: { values: ['root'], flags: [], need: ['root'] },
  run: { values: ['root', 'a', 'b', 'recipe'], flags: ['twice'], need: ['root', 'a', 'b', 'recipe'] },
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

function picks(text: string, flag: string): Pick[] {
  return text.split(',').map((part) => {
    const given = part.trim().toLowerCase()
    // Six digits are a name: that many units would be numbered only in a list of 100,000.
    if (/^[0-9a-f]{6}$/.test(given)) return given
    if (!/^[1-9]\d*$/.test(given)) throw new Refused(`--${flag} is unit numbers or names from \`now\`, comma separated: not "${text}"`)
    return Number(given)
  })
}

// A file's line or a check's words may hold characters that move the cursor or colour the screen.
const plain = (text: string): string => text.replace(/[\t\r\n]+/g, ' ').replace(/\p{Cc}/gu, '')
const widest = (texts: string[]): number => texts.reduce((most, t) => Math.max(most, t.length), 0)

const short = (tree: string): string => tree.slice(0, 12)
const leftOut = (left: Left[]): string => (left.length ? `left out: ${left.map((l) => `${plain(l.path)} (${l.why})`).join(', ')}\n` : '')
const place = (u: Held): string => plain(`${u.path}:${u.line}`)

function unitLines(found: Held[]): string {
  if (!found.length) return 'nothing has changed since the start\n'
  const wide = widest(found.map(place))
  return found
    .map((u) => {
      const count = u.kind === 'hunk' ? `-${u.removed} +${u.added}` : u.kind === 'moved' ? `moved from ${plain(u.from ?? '')}` : u.kind
      return `${String(u.id).padStart(3)}  ${u.name}  ${place(u).padEnd(wide)}  ${count.padEnd(7)}  ${plain(u.hint)}`.trimEnd() + '\n'
    })
    .join('')
}

const sha = (hash: string): string => `(sha256 ${hash.slice(0, 12)})`

// What decided the verdicts, so two runs can be told to have been judged alike.
function judge({ judge: j }: RunRecord): string[] {
  const pinned = j.pinned.map((p) => `${plain(p.path)} ${p.sha256 === null ? '(in no cell)' : sha(p.sha256)}`)
  return [`judged by the recipe ${plain(j.recipe.path)} ${sha(j.recipe.sha256)}`, ...(pinned.length ? [`pinned: ${pinned.join(', ')}`] : [])]
}

function table(r: RunRecord): string {
  const named = (list: number[]): string => list.map((id) => `${id} ${place(r.units.find((u) => u.id === id) as Held)}`).join(', ')
  const wide = widest(r.cells.map((c) => c.outcome))
  const rows = r.cells.map((c) => {
    const says = plain([c.summary, c.note].filter((s) => s !== null).join('; '))
    return `${c.name.padEnd(7)}  ${(c.tree ? short(c.tree) : '-').padEnd(12)}  ${c.outcome.padEnd(wide)}  ${says}`.trimEnd()
  })
  return [
    `start tree ${short(r.start.tree)} (${r.start.at})`,
    `finish tree ${short(r.finish.tree)} (${r.finish.at})`,
    `A: ${named(r.a)}`,
    `B: ${named(r.b)}`,
    `held in every cell: ${r.held} units`,
    '',
    'cell     tree          outcome',
    ...rows,
    ...inner(r).map(({ side, path: file }) => `${side} alone may run somewhere it was not written for: ${plain(file)} has a unit of ${side} between two of ${side === 'A' ? 'B' : 'A'}`),
    ...(r.stopped ? [`stopped ${plain(r.stopped)}`] : []),
    '',
    `built in ${r.ms.build} ms, ran in ${r.ms.run} ms${r.twice ? ', each cell twice' : ''}`,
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
      const n = now(where)
      io.out(`start tree ${short(n.start.tree)}, finish tree ${short(n.finish.tree)}\n${unitLines(n.units)}${leftOut(n.left)}`)
    } else if (command === 'run') {
      const r = await run({ ...where, a: picks(value.a as string, 'a'), b: picks(value.b as string, 'b'), recipe: value.recipe as string, twice: flags.has('twice'), env: io.env })
      io.out(table(r))
    } else {
      const s = show(where)
      io.out(`${table(s.record)}${s.moved ? 'the worktree has moved on since that finish' : 'the worktree is as it was at that finish'}\n`)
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
