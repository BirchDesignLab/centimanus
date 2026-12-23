// The command line. It is run from a clean copy of this code, never by npm and never from the folder it
// checks: `node --disable-warning=ExperimentalWarning <copy>/check/src/main.ts <command>`. Standard
// output has one line, a JSON object, whatever happens; what is for a person goes to standard error.
//
// `main` takes its folder, environment and output as arguments so a test can call it.

import { dataFolder } from '../../compare/src/where.ts'
import type { Env } from '../../compare/src/where.ts'
import { NAME } from './journal.ts'
import { apart, launcherOf } from './launcher.ts'
import { telling } from './receipt.ts'
import type { Receipt } from './receipt.ts'
import { register, resolve, run, status } from './run.ts'
import type { Overview, Registering, Seams, Where } from './run.ts'
import { placeOf, Refusal, rootOf } from './store.ts'

const USAGE = `check: one named check on the folder as it is now, and one receipt

  register <name> --recipe <file> [--root <dir>] [--leave <path>]...
                                    what would be approved, and its digest; it writes nothing
  register ... --approve <digest>   approves it, if it still has that digest
  run <name> [--root <dir>] [--id <id>]
                                    captures the folder, runs the check on that version, looks again
  status [<id>] [--root <dir>]      a receipt, or all there is; it only reads
  resolve <id> --gone [--root <dir>]
                                    your word that no process of an interrupted check is left

--root is the nearest folder at or above this one that has a .git, when it is not given. --recipe is read from it.
Exit 0: pass, and the folder still has those bytes. 1: fail. 2: refused, or its time was over before the
check began. 3: no verdict. 4: still at work. 5: pass, and the folder has changed or was not seen again.
Not in this version: installs, builds, sessions that start checks, hooks, a worker.`

type Shape = { values: string[]; flags: string[]; positional: 'one' | 'maybe'; need: string[] }
const COMMANDS: Record<string, Shape> = {
  register: { values: ['root', 'recipe', 'leave', 'approve'], flags: [], positional: 'one', need: ['recipe'] },
  run: { values: ['root', 'id'], flags: [], positional: 'one', need: [] },
  status: { values: ['root'], flags: [], positional: 'maybe', need: [] },
  resolve: { values: ['root'], flags: ['gone'], positional: 'one', need: ['gone'] },
}

type Asked = { command: string; name: string | undefined; value: Record<string, string>; leave: string[] }

function parse(argv: string[]): Asked {
  const wrong = (why: string): never => {
    throw new Refusal('usage', `${why}. --help says how`)
  }
  const [command, ...rest] = argv
  const shape = command !== undefined && Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined
  if (command === undefined || !shape) return wrong(command === undefined ? 'name a command' : `there is no command "${command}"`)
  const value: Record<string, string> = {}
  const leave: string[] = []
  const flags = new Set<string>()
  let name: string | undefined
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] as string
    if (!arg.startsWith('-')) {
      if (name !== undefined) wrong(`\`${command}\` takes one name, and "${arg}" is a second`)
      name = arg
      continue
    }
    const option = arg.slice(2)
    if (arg.startsWith('--') && shape.flags.includes(option)) flags.add(option)
    else if (arg.startsWith('--') && shape.values.includes(option)) {
      const given = rest[++i]
      if (given === undefined || given === '') return wrong(`${arg} needs a value`)
      if (option === 'leave') leave.push(given)
      else if (value[option] !== undefined) wrong(`${arg} is given twice`)
      else value[option] = given
    } else wrong(`\`${command}\` takes no ${arg}`)
  }
  if (name === undefined && shape.positional === 'one') wrong(`\`${command}\` needs ${command === 'resolve' ? 'an id' : 'the name of a check'}`)
  for (const id of [name, value.id]) if (id !== undefined && !NAME.test(id)) wrong(`"${id}" is no name: a letter or a digit, then letters, digits, ".", "_" and "-", 64 at most`)
  for (const need of shape.need) if (value[need] === undefined && !flags.has(need)) wrong(`\`${command}\` needs --${need}`)
  return { command, name, value, leave }
}

export type Io = { cwd: string; env: Env; out: (text: string) => void; err: (text: string) => void; stop: AbortSignal }
type Ending = { exit: number; body: object; text: string }

function registered(r: Registering): Ending {
  const what = 'would' in r ? r.would : r.registered
  const { recipe, judge, policy, limits, argv, env } = what
  const text = [
    `${what.name}, for ${what.root}`,
    `  recipe: ${recipe.path} (sha256 ${recipe.sha256})`,
    ...judge.map((f) => `  judge: ${f.path} (sha256 ${f.sha256})`),
    `  runs: ${argv.join(' ')}`,
    `  is given of the environment: ${env.join(', ') || 'nothing'}`,
    `  leaves out: ${[...policy.exclude.map((p) => `what the pattern ${p} matches`), ...policy.leave].join(', ') || 'nothing that is not ignored'}`,
    `  limits: ${limits.captureMs} ms for a capture, ${limits.checkMs} ms for the check, ${limits.totalMs} ms for all`,
    'would' in r ? `nothing is written. To approve just this, the same command with --approve ${r.approve}` : `approved: revision ${r.revision}`,
  ]
  return { exit: 0, body: { v: 1, exit: 0, ...r }, text: `${text.join('\n')}\n` }
}

const receipt = (r: Receipt): Ending => ({ exit: r.exit, body: r, text: telling(r) })

function overview(o: Overview): Ending {
  const text = [
    ...(o.damaged === undefined ? [] : [`the journal is damaged: ${o.damaged}`]),
    `registered: ${o.registrations.map((r) => `${r.name} (revision ${r.revision})`).join(', ') || 'nothing'}`,
    ...o.unfinished.map((u) => `unfinished: ${u.id}, ${u.status} since ${u.since}`),
    ...o.blocked.map((b) => `nothing new starts until it is known that ${b.id} left no process: ${b.resolve}`),
    ...o.last.map((r) => `${r.id}  ${r.check}  ${r.status}  ${r.outcome ?? '-'}  ${r.freshness}  exit ${r.exit}`),
  ]
  return { exit: 0, body: { v: 1, exit: 0, ...o }, text: `${text.join('\n')}\n` }
}

async function answer(argv: string[], io: Io, seams: Seams): Promise<Ending> {
  // Before anything else: what this code is, for every command.
  const launcher = launcherOf(io.env)
  if (argv.includes('--help')) return { exit: 0, body: { v: 1, exit: 0 }, text: `${USAGE}\n` }
  const { command, name, value, leave } = parse(argv)
  const root = rootOf(io.cwd, value.root)
  apart(root)
  const w: Where = { at: placeOf(root, dataFolder(io.env)), env: io.env, say: (line) => io.err(`check: ${line}\n`), stop: io.stop, seams }
  if (command === 'status') {
    const s = status(w, name)
    return 'status' in s ? receipt(s) : overview(s)
  }
  const asked = name as string
  if (command === 'register') return registered(await register(w, { name: asked, recipe: value.recipe as string, leave, ...(value.approve === undefined ? {} : { approve: value.approve }) }))
  if (command === 'run') return receipt(await run(w, { name: asked, launcher, ...(value.id === undefined ? {} : { id: value.id }) }))
  const { resolved } = await resolve(w, asked)
  return { exit: 0, body: { v: 1, exit: 0, resolved }, text: `${resolved} is resolved: nothing of it is left, by your word\n` }
}

export async function main(argv: string[], io: Io, seams: Seams = {}): Promise<number> {
  let end: Ending
  try {
    end = await answer(argv, io, seams)
  } catch (e) {
    const why = (e as Error).message
    // Anything that is no refusal is a fault: it says nothing of the check.
    const [exit, code] = e instanceof Refusal ? [2, e.code] : [3, 'failed']
    end = { exit, body: { v: 1, exit, refused: code, why }, text: `${code}: ${why}\n` }
  }
  io.err(end.text.replace(/^(?=.)/, 'check: '))
  io.out(`${JSON.stringify(end.body)}\n`)
  return end.exit
}

/** The command as a process of its own: Ctrl+C, a closed terminal and a termination stop what it does, and it still answers. */
export async function entry(argv: string[], seams: Seams = {}): Promise<void> {
  const stopping = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) if (signal !== 'SIGBREAK' || process.platform === 'win32') process.on(signal, () => stopping.abort())
  // Once both are written: a child that could not be ended would keep this process here.
  let ending = false
  const end = (code: number, out: string): void => {
    if (ending) return
    ending = true
    process.stderr.write('', () => process.stdout.write(out, () => process.exit(code)))
  }
  // Whoever reads what this says can be gone. That ends nothing, and a fault is no verdict: Node's own end of either is 1.
  for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {})
  for (const fault of ['uncaughtException', 'unhandledRejection'] as const) {
    process.on(fault, (e: unknown) => {
      const why = e instanceof Error ? e.message : String(e)
      process.stderr.write(`check: failed: ${why}\n`)
      end(3, `${JSON.stringify({ v: 1, exit: 3, refused: 'failed', why })}\n`)
    })
  }
  let out = ''
  const code = await main(argv, { cwd: process.cwd(), env: process.env, out: (t) => void (out += t), err: (t) => void process.stderr.write(t), stop: stopping.signal }, seams)
  end(code, out)
}

if (import.meta.main) await entry(process.argv.slice(2))
