// Starting a recipe's commands: a program and its arguments, never a shell, with a timeout and only
// the environment it is given. `node` is the Node compare runs on and `npm` is the npm that came
// with it, whatever PATH a cell is left with.

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { Refused } from './git.ts'
import type { Env } from './where.ts'

export const MAX_OUTPUT_MB = 4
const MAX_OUTPUT = MAX_OUTPUT_MB * 1024 * 1024
// How long the pipes may stay open after the process ended: a program it left behind can hold them.
const PIPE_GRACE_MS = 2000

// `killed`: there only when it was ended before its own end. `all`: it and all it started were seen to end.
// `held`: there only when something still had what it prints to a while after its end.
export type Exit = { code: number | null; timedOut: boolean; error: string | null; stdout: string; stderr: string; cut: string[]; ms: number; killed?: 'all' | 'unsure'; held?: true }

/** What a caller may have of a command as it runs. `started` is told its process as soon as there is one, and must not throw. `stop` ends it, and all it started, before its time. */
export type Hand = { started?: (pid: number) => void; stop?: AbortSignal }

// By its full path: a bare name is looked for in the current folder first.
const TASKKILL = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe')

/** The npm that came with a Node: its program file and its version. It is beside the Node on Windows, and under `../lib` where Linux and macOS keep it. */
export function npmOf(node: string = process.execPath): { cli: string; version: string } {
  const beside = path.dirname(node)
  const homes = [path.join(beside, 'node_modules', 'npm'), path.join(beside, '..', 'lib', 'node_modules', 'npm')]
  const clis = homes.map((home) => path.join(home, 'bin', 'npm-cli.js'))
  const found = clis.findIndex((cli) => fs.statSync(cli, { throwIfNoEntry: false })?.isFile())
  try {
    if (found >= 0) return { cli: clis[found] as string, version: (JSON.parse(fs.readFileSync(path.join(homes[found] as string, 'package.json'), 'utf8')) as { version: string }).version }
  } catch {
    // said below
  }
  throw new Refused(`the recipe names "npm", and there is no npm beside this Node (neither ${clis.join(' nor ')}): name the program by its full path instead`)
}

/** A recipe's command as it is started: `node` and `npm` are the ones compare runs on. */
export function resolved(argv: string[], node: string = process.execPath): string[] {
  const [program, ...args] = argv
  if (program === 'node') return [node, ...args]
  if (program === 'npm') return [node, npmOf(node).cli, ...args]
  return argv
}

// Gives whether the system said that all of it was ended.
function killTree(pid: number): boolean {
  try {
    if (process.platform === 'win32') return spawnSync(TASKKILL, ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 10_000, windowsHide: true }).status === 0
    return process.kill(-pid, 'SIGKILL')
  } catch {
    return false // already gone
  }
}

/** Starts a command, written as `resolved` gives it, and waits for its end. */
export function command(argv: string[], cwd: string, env: Env, timeoutMs: number, hand: Hand = {}): Promise<Exit> {
  return new Promise((resolve) => {
    const [program, ...args] = argv as [string, ...string[]]
    const started = performance.now()
    const out: Buffer[] = []
    const err: Buffer[] = []
    const cut = new Set<string>()
    let timedOut = false
    let done = false
    let killed: Exit['killed']
    let held = false
    let grace: NodeJS.Timeout | undefined
    let timer: NodeJS.Timeout | undefined
    const finish = (code: number | null, error: string | null): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      clearTimeout(grace)
      hand.stop?.removeEventListener('abort', end)
      resolve({ code, timedOut, error, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), cut: [...cut], ms: Math.round(performance.now() - started), ...(killed && { killed }), ...(held && { held }) })
    }
    // The end is what is kept: the verdict is the last line.
    const take = (into: Buffer[], name: string) => {
      let size = 0
      return (d: Buffer): void => {
        into.push(d)
        size += d.length
        while (into.length > 1 && size > MAX_OUTPUT) {
          size -= (into.shift() as Buffer).length
          cut.add(name)
        }
      }
    }
    let child: ReturnType<typeof spawn>
    const end = (): void => {
      if (child.exitCode !== null || child.signalCode !== null || !child.pid) return
      killed = killTree(child.pid) ? 'all' : 'unsure'
      child.kill('SIGKILL')
    }
    try {
      child = spawn(program, args, { cwd, env: env as NodeJS.ProcessEnv, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) {
      finish(null, (e as Error).message)
      return
    }
    child.stdout?.on('data', take(out, 'standard output'))
    child.stderr?.on('data', take(err, 'standard error'))
    child.on('error', (e) => finish(null, e.message))
    child.on('exit', (code, signal) => {
      // It ended in time, whatever is still holding its pipes.
      clearTimeout(timer)
      grace = setTimeout(() => {
        child.stdout?.destroy()
        child.stderr?.destroy()
        // Something it started still had them.
        held = true
        if (killed) killed = 'unsure'
        finish(code, signal ? `ended by ${signal}` : null)
      }, PIPE_GRACE_MS)
    })
    child.on('close', (code, signal) => finish(code, signal ? `ended by ${signal}` : null))
    timer = setTimeout(() => {
      timedOut = true
      end()
    }, timeoutMs)
    if (child.pid) hand.started?.(child.pid)
    hand.stop?.addEventListener('abort', end, { once: true })
    if (hand.stop?.aborted) end()
  })
}

export const lastLine = (s: string): string | null => s.trim().split('\n').at(-1)?.slice(0, 200) || null

/** What a recipe's command is given of the environment: the names the recipe has, and where git stops looking above `folder`. */
export function environment(names: string[], env: Env, folder: string): Env {
  const given: Env = {}
  for (const name of names) if (env[name] !== undefined) given[name] = env[name]
  // git run by a check stops here, and does not find a repository above the cells.
  given.GIT_CEILING_DIRECTORIES = path.dirname(folder)
  return given
}
