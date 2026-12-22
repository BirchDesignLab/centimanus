// Running one cell: its tree checked out into a fresh folder of its own, then the recipe's build
// and check, each a new process with that folder to work in, a timeout, and only the environment
// the recipe names. A check says its verdict: its last line of standard output is a JSON object
// with "verdict": "pass" or "fail", and the exit code agrees (0 or 1). Anything else is "crashed",
// since Node exits 1 on an error nobody caught.

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { git, withScratch } from './git.ts'
import type { Store } from './git.ts'
import type { Recipe } from './recipe.ts'
import type { Env } from './where.ts'

export type Outcome = 'pass' | 'fail' | 'does not build' | 'timed out' | 'crashed' | 'differs between runs' | 'cannot be built' | 'not available'

// `note` is why there is no verdict. `beside` is what else the developer should know of the attempt.
export type Ran = { outcome: Outcome; note: string | null; beside: string[]; said: Record<string, unknown> | null; stdout: string; stderr: string }

const MAX_OUTPUT_MB = 4
const MAX_OUTPUT = MAX_OUTPUT_MB * 1024 * 1024
// How long the pipes may stay open after the process ended: a program it left behind can hold them.
const PIPE_GRACE_MS = 2000

type Exit = { code: number | null; timedOut: boolean; error: string | null; stdout: string; stderr: string; cut: string[] }

// By its full path: a bare name is looked for in the current folder first.
const TASKKILL = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe')

function killTree(pid: number): void {
  try {
    if (process.platform === 'win32') spawnSync(TASKKILL, ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 10_000, windowsHide: true })
    else process.kill(-pid, 'SIGKILL')
  } catch {
    // already gone
  }
}

function command(argv: string[], cwd: string, env: Env, timeoutMs: number): Promise<Exit> {
  return new Promise((resolve) => {
    const [program, ...args] = argv as [string, ...string[]]
    const out: Buffer[] = []
    const err: Buffer[] = []
    const cut = new Set<string>()
    let timedOut = false
    let done = false
    let grace: NodeJS.Timeout | undefined
    let timer: NodeJS.Timeout | undefined
    const finish = (code: number | null, error: string | null): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      clearTimeout(grace)
      resolve({ code, timedOut, error, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), cut: [...cut] })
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
    // "node" is the node compare runs on, whatever PATH the cell is left with.
    const file = program === 'node' ? process.execPath : program
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(file, args, { cwd, env: env as NodeJS.ProcessEnv, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] })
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
        finish(code, signal ? `ended by ${signal}` : null)
      }, PIPE_GRACE_MS)
    })
    child.on('close', (code, signal) => finish(code, signal ? `ended by ${signal}` : null))
    timer = setTimeout(() => {
      timedOut = true
      if (child.pid) killTree(child.pid)
      child.kill('SIGKILL')
    }, timeoutMs)
  })
}

/** Writes a tree's files into a folder that does not exist yet. */
export function checkout(store: Store, tree: string, folder: string): void {
  fs.mkdirSync(path.dirname(folder), { recursive: true })
  fs.mkdirSync(folder)
  withScratch(store, (index) => {
    const ask = { index, workTree: folder }
    git(store, ['read-tree', tree], ask)
    git(store, ['checkout-index', '-a', '-f', `--prefix=${folder.split(path.sep).join('/')}/`], ask)
  })
}

const lastLine = (s: string): string | null => s.trim().split('\n').at(-1)?.slice(0, 200) || null

// The object on the last line, when it gives a verdict.
function saidBy(stdout: string): (Record<string, unknown> & { verdict: 'pass' | 'fail' }) | null {
  try {
    const value = JSON.parse(stdout.trimEnd().split('\n').at(-1) ?? '') as Record<string, unknown> | null
    return value && (value.verdict === 'pass' || value.verdict === 'fail') ? (value as Record<string, unknown> & { verdict: 'pass' | 'fail' }) : null
  } catch {
    return null
  }
}

function judged(checked: Exit): Ran {
  const said = saidBy(checked.stdout)
  const ran = (outcome: Outcome, note: string | null): Ran => ({ outcome, note, beside: checked.cut.map((name) => `its ${name} was over ${MAX_OUTPUT_MB} MB and only its end was kept`), said, stdout: checked.stdout, stderr: checked.stderr })
  if (checked.timedOut) return ran('timed out', 'the check')
  if (checked.code === 0 && said?.verdict === 'pass') return ran('pass', null)
  if (checked.code === 1 && said?.verdict === 'fail') return ran('fail', null)
  if (checked.code === null) return ran('crashed', checked.error ?? 'the check was ended')
  const error = lastLine(checked.stderr)
  return ran('crashed', `exit ${checked.code}${said ? ` with the verdict "${said.verdict}"` : ' and no verdict line'}${error ? `: ${error}` : ''}`)
}

async function attempt(folder: string, recipe: Recipe, given: Env): Promise<Ran> {
  if (recipe.build) {
    const built = await command(recipe.build, folder, given, recipe.timeoutMs)
    const ran = (outcome: Outcome, note: string | null): Ran => ({ outcome, note, beside: [], said: null, stdout: built.stdout, stderr: built.stderr })
    if (built.timedOut) return ran('timed out', 'the build')
    if (built.code === null) return ran('crashed', `the build: ${built.error}`)
    if (built.code !== 0) return ran('does not build', lastLine(built.stderr))
  }
  return judged(await command(recipe.check, folder, given, recipe.timeoutMs))
}

// Whether the folder is gone. A program the check left behind can hold a file in it.
function removed(folder: string): boolean {
  try {
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    return true
  } catch {
    return false
  }
}

export async function runCell(store: Store, tree: string, folder: string, recipe: Recipe, env: Env): Promise<Ran> {
  const given: Env = {}
  for (const name of recipe.env) if (env[name] !== undefined) given[name] = env[name]
  // git run by a check stops here, and does not find a repository above the cells.
  given.GIT_CEILING_DIRECTORIES = path.dirname(folder)
  let ran: Ran
  try {
    checkout(store, tree, folder)
    ran = await attempt(folder, recipe, given)
  } catch (e) {
    removed(folder)
    throw e
  }
  return removed(folder) ? ran : { ...ran, beside: [...ran.beside, `its folder could not be removed: ${folder}`] }
}
