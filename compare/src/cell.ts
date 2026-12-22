// Running one cell: its tree checked out into a fresh folder of its own, then the recipe's build
// and check, each a new process with that folder to work in, a timeout, and only the environment
// the recipe names. Only exit 1 from the check is a failed check.

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { git, withScratch } from './git.ts'
import type { Store } from './git.ts'
import type { Recipe } from './recipe.ts'
import type { Env } from './where.ts'

export type Outcome = 'pass' | 'fail' | 'does not build' | 'timed out' | 'crashed' | 'differs between runs' | 'cannot be built' | 'not available'

export type Ran = { outcome: Outcome; note: string | null; stdout: string; stderr: string; buildMs: number; checkMs: number }

const MAX_OUTPUT = 4 * 1024 * 1024
// How long the pipes may stay open after the process ended: a program it left behind can hold them.
const PIPE_GRACE_MS = 2000

type Exit = { code: number | null; timedOut: boolean; error: string | null; stdout: string; stderr: string; ms: number }

function killTree(pid: number): void {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 10_000, windowsHide: true })
    else process.kill(-pid, 'SIGKILL')
  } catch {
    // already gone
  }
}

function command(argv: string[], cwd: string, env: Env, timeoutMs: number): Promise<Exit> {
  return new Promise((resolve) => {
    const started = Date.now()
    const [program, ...args] = argv as [string, ...string[]]
    const out: Buffer[] = []
    const err: Buffer[] = []
    let size = 0
    let timedOut = false
    let done = false
    let grace: NodeJS.Timeout | undefined
    let timer: NodeJS.Timeout | undefined
    const finish = (code: number | null, error: string | null): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      clearTimeout(grace)
      resolve({ code, timedOut, error, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), ms: Date.now() - started })
    }
    const take = (into: Buffer[]) => (d: Buffer) => {
      if (size < MAX_OUTPUT) into.push(d)
      size += d.length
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
    child.stdout?.on('data', take(out))
    child.stderr?.on('data', take(err))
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

/** Writes a tree's files into a new folder under `cells`. */
export function checkout(store: Store, tree: string, cells: string): string {
  fs.mkdirSync(cells, { recursive: true })
  const folder = fs.mkdtempSync(path.join(cells, `${tree.slice(0, 12)}-`))
  withScratch(store, (index) => {
    const ask = { index, workTree: folder }
    git(store, ['read-tree', tree], ask)
    git(store, ['checkout-index', '-a', '-f', `--prefix=${folder.split(path.sep).join('/')}/`], ask)
  })
  return folder
}

const lastLine = (s: string): string | null => s.trim().split('\n').at(-1)?.slice(0, 200) || null

export async function runCell(store: Store, tree: string, cells: string, recipe: Recipe, env: Env): Promise<Ran> {
  const folder = checkout(store, tree, cells)
  const given: Env = {}
  for (const name of recipe.env) if (env[name] !== undefined) given[name] = env[name]
  // git run by a check stops here, and does not find a repository above the cells.
  given.GIT_CEILING_DIRECTORIES = cells
  try {
    let buildMs = 0
    const ran = (outcome: Outcome, e: Exit, note: string | null, checkMs: number): Ran => ({ outcome, note, stdout: e.stdout, stderr: e.stderr, buildMs, checkMs })
    if (recipe.build) {
      const built = await command(recipe.build, folder, given, recipe.timeoutMs)
      buildMs = built.ms
      if (built.timedOut) return ran('timed out', built, 'the build', 0)
      if (built.error && built.code === null) return ran('crashed', built, `the build: ${built.error}`, 0)
      if (built.code !== 0) return ran('does not build', built, lastLine(built.stderr), 0)
    }
    const checked = await command(recipe.check, folder, given, recipe.timeoutMs)
    if (checked.timedOut) return ran('timed out', checked, 'the check', checked.ms)
    if (checked.code === 0) return ran('pass', checked, null, checked.ms)
    if (checked.code === 1) return ran('fail', checked, null, checked.ms)
    return ran('crashed', checked, checked.error ?? `exit ${checked.code}${lastLine(checked.stderr) ? `: ${lastLine(checked.stderr)}` : ''}`, checked.ms)
  } finally {
    try {
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    } catch {
      // A program the check left behind holds a file. The folder stays, under the data folder.
    }
  }
}
