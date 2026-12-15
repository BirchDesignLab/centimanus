// One command for a wave of a plan's tasks: the kit is installed in the worked repo if it is not
// there, the wave's args are built by the kit's own builder, and the wave is run. What main.ts
// needs for that, and what is said when any kit run ends: what it came to, what it asks, and the
// command that goes on from it.
//
// The kit's source folder (the one holding scripts/install.mjs and scripts/sdd-args.mjs) is named
// with --kit or ONETOOL_KIT. Its two scripts are used as their own header comments describe them
// (tare 1.7.1, read 12-14-26): install.mjs --for <repo>, and sdd-args.mjs's exported build().

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Prior } from './continue.ts'

export type Then = 'push' | 'pr'
export type WaveOptions = {
  plan: string
  tasks: string
  repo: string
  name: string
  budget?: string
  carries?: string
  commit?: string
  kit: string | null
  // How many times a run whose calls failed is gone on from without asking: only the failed calls
  // are made again, so nothing is decided by it.
  retries: number
  then: Then | null
  rest: string[] // run's own options, passed on as they are
}

export const WAVE_USAGE = 'usage: npm run engine -- wave --plan <plan.md> --task <n[,m...]> --repo <dir> --cap <n> [--name <wave>] [--budget lean|standard|strict] [--carries <text|@file>] [--commit implementer|none|controller] [--kit <dir>] [--retries <n>] [--then push|pr] [run\'s options]'

const FLAGS_ALONE = new Set(['--default-context', '--fallback'])

export function parseWave(argv: string[], env: Record<string, string | undefined> = process.env, now = Date.now()): WaveOptions {
  const o: Partial<WaveOptions> & { rest: string[] } = { rest: [] }
  let retries = 1
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    const next = (): string => {
      const v = argv[++i]
      if (v === undefined) throw new Error(`${a} needs a value`)
      return v
    }
    if (a === '--plan') o.plan = path.resolve(next())
    else if (a === '--task') o.tasks = next()
    else if (a === '--repo') o.repo = path.resolve(next())
    else if (a === '--name') o.name = next()
    else if (a === '--budget') o.budget = next()
    else if (a === '--carries') o.carries = next()
    else if (a === '--commit') o.commit = next()
    else if (a === '--kit') o.kit = path.resolve(next())
    else if (a === '--retries') {
      retries = Number(next())
      if (!Number.isInteger(retries) || retries < 0 || retries > 5) throw new Error('--retries must be a whole number from 0 to 5')
    } else if (a === '--then') {
      const v = next()
      if (v !== 'push' && v !== 'pr') throw new Error(`--then must be push or pr, not "${v}"`)
      o.then = v
    } else if (a === '--cwd' || a === '--args') throw new Error(`${a} is not taken: a wave works in --repo, on the args the kit builds`)
    else if (a.startsWith('--')) {
      o.rest.push(a)
      if (!FLAGS_ALONE.has(a) && i + 1 < argv.length) o.rest.push(argv[++i] as string)
    } else throw new Error(`unexpected argument ${a}`)
  }
  if (!o.plan || !o.tasks || !o.repo) throw new Error(WAVE_USAGE)
  // Which names a task may have is the kit's to say: its builder refuses what it does not take.
  if (!/^[A-Za-z0-9._-]+(,[A-Za-z0-9._-]+)*$/.test(o.tasks)) throw new Error(`--task must be task names joined by commas, not "${o.tasks}"`)
  const name = o.name ?? `w${now.toString(36)}`
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/.test(name)) throw new Error(`--name must be letters, digits, dots, dashes and underscores, not "${name}"`)
  const kit = o.kit ?? (env.ONETOOL_KIT ? path.resolve(env.ONETOOL_KIT) : null)
  return { plan: o.plan, tasks: o.tasks, repo: o.repo, name, ...(o.budget ? { budget: o.budget } : {}), ...(o.carries ? { carries: o.carries } : {}), ...(o.commit ? { commit: o.commit } : {}), kit, retries, then: o.then ?? null, rest: o.rest }
}

export const installedKit = (repo: string): string => path.join(repo, '.claude', 'sdd-kit')

// The wave script installed in the worked repo, installed first when it is not there. Throws,
// saying why, when there is no kit to install from or the install did not leave one.
export function ensureKit(o: Pick<WaveOptions, 'kit' | 'repo'>, say: (line: string) => void): string {
  const script = path.join(installedKit(o.repo), 'sdd-wave.js')
  if (fs.existsSync(script)) return script
  if (!o.kit) throw new Error(`no kit is installed in ${o.repo}, and none is named to install from: name the kit's folder with --kit <dir> or ONETOOL_KIT`)
  const installer = path.join(o.kit, 'scripts', 'install.mjs')
  if (!fs.existsSync(installer)) throw new Error(`${o.kit} is not the kit's folder: it has no scripts/install.mjs`)
  const got = spawnSync(process.execPath, [installer, '--for', o.repo], { encoding: 'utf8', timeout: 120_000 })
  if (got.status !== 0 || !fs.existsSync(script)) throw new Error(`the kit could not be installed in ${o.repo}: ${(got.stderr || got.stdout || String(got.error ?? 'no output')).trim().split('\n').slice(-3).join(' ')}`)
  say(`the kit was installed in ${installedKit(o.repo)}`)
  return script
}

type Built = { warnings?: string[]; tasks?: Array<{ task: unknown; title?: unknown }>; wave?: { argsFile?: unknown } }

// The wave's args, built by the kit's own builder, in a work folder of the wave's own inside the
// worked repo. Returns the args file.
export async function buildWave(o: WaveOptions, say: (line: string) => void): Promise<string> {
  if (!o.kit) throw new Error("the wave's args are built by the kit's own builder: name the kit's folder with --kit <dir> or ONETOOL_KIT")
  const builder = path.join(o.kit, 'scripts', 'sdd-args.mjs')
  if (!fs.existsSync(builder)) throw new Error(`${o.kit} is not the kit's folder: it has no scripts/sdd-args.mjs`)
  if (!fs.existsSync(o.plan)) throw new Error(`the plan does not exist: ${o.plan}`)
  const mod = (await import(pathToFileURL(builder).href)) as { build?: (o: Record<string, unknown>) => Built }
  if (typeof mod.build !== 'function') throw new Error(`${builder} exports no build(): this kit is not one the wave command knows how to ask`)
  const workDir = path.join(o.repo, 'sandbox', 'sdd', `${path.basename(o.plan, path.extname(o.plan))}-${o.name}`)
  const r = mod.build({
    kit: installedKit(o.repo), plan: o.plan, task: o.tasks, repo: o.repo, wave: o.name, workDir,
    ...(o.budget ? { budget: o.budget } : {}), ...(o.carries ? { carries: o.carries } : {}), ...(o.commit ? { commit: o.commit } : {}),
  })
  for (const w of r.warnings ?? []) say(`the kit warns: ${w}`)
  for (const t of r.tasks ?? []) say(`task ${String(t.task)}${typeof t.title === 'string' ? `: ${t.title}` : ''}`)
  const file = r.wave?.argsFile
  if (typeof file !== 'string' || !fs.existsSync(file)) throw new Error("the kit's builder returned no wave args file")
  return file
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

// What a run that ended came to, what it asks, and the command that goes on from it. Pure.
export function whatNow(p: Prior): string[] {
  const go = `npm run engine -- continue ${p.runId}`
  const failed = p.failed > 0 ? [`${p.failed} call(s) failed in it; going on makes only those again: ${go}`] : []
  if (p.how !== 'returned') {
    if (p.how === 'capped') return [`it ended at its cap of ${p.cap} paid attempt(s). To go on with more: ${go} --cap <n>`]
    return [`it ended ${p.how}. To go on from where it was: ${go}`]
  }
  const out = p.outcome
  if (!out) return []
  const where = out.task === undefined ? '' : `task ${String(out.task)}`
  if (out.what === 'complete') return [`complete${typeof out.head === 'string' ? `, at HEAD ${out.head.slice(0, 12)}` : ''}`]
  const result = path.join(p.runDir, 'result.json')
  if (p.next === 'new-wave' || out.what === 'parked') {
    return [`${where || 'it'} is parked with ${String(out.parked ?? 0)} item(s) to rule on: ${result}`, `to run the tasks not done, leaving it parked: ${go}`]
  }
  const r = obj(p.result)
  const stop = Object.keys(obj(r.stop)).length ? obj(r.stop) : r
  const lines = [`stopped${where ? ` at ${where}` : ''}${typeof out.stopPoint === 'string' ? `, at ${out.stopPoint}` : ''}`]
  if (typeof out.problem === 'string') lines.push(`  it says: ${out.problem}`)
  for (const q of strings(stop.questions)) lines.push(`  it asks: ${q}`)
  if (Number(out.escalated ?? 0) > 0 || Number(out.parked ?? 0) > 0) lines.push(`  ${String(out.escalated ?? 0)} escalated and ${String(out.parked ?? 0)} parked item(s) are in ${result}`)
  if (failed.length) return [...lines, ...failed]
  const fixer = typeof out.stopPoint === 'string' && /^fixer-r/.test(out.stopPoint)
  lines.push(fixer ? `to go on, with a ruling on each item written into the args: ${go} --args <file>` : `to go on: ${go} --answer "<your answer>"`)
  return lines
}

// What is done with a wave that came out complete, named when it was launched: its branch pushed,
// and with `pr` a pull request opened from its commits. Never a merge. Returns what was done, or
// throws saying what was not.
export function afterWave(then: Then, repo: string, say: (line: string) => void, run: (cmd: string, args: string[]) => { status: number | null; out: string } = runIn(repo)): void {
  const branch = run('git', ['branch', '--show-current'])
  if (branch.status !== 0 || !branch.out) throw new Error('the wave is complete, and its branch cannot be read, so nothing was pushed')
  const pushed = run('git', ['push', '-u', 'origin', branch.out])
  if (pushed.status !== 0) throw new Error(`the wave is complete, and its branch ${branch.out} was not pushed: ${pushed.out.split('\n').slice(-2).join(' ')}`)
  say(`pushed ${branch.out}`)
  if (then !== 'pr') return
  const pr = run('gh', ['pr', 'create', '--fill', '--head', branch.out])
  if (pr.status !== 0) throw new Error(`${branch.out} is pushed, and no pull request was opened: ${pr.out.split('\n').slice(-2).join(' ')}`)
  say(`opened ${pr.out.split('\n').at(-1) ?? 'a pull request'}`)
}

const runIn = (cwd: string) => (cmd: string, args: string[]): { status: number | null; out: string } => {
  const got = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 120_000 })
  return { status: got.status, out: `${got.stdout ?? ''}${got.stderr ?? ''}`.trim() || String(got.error ?? '') }
}
