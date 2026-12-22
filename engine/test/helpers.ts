// Shared by the engine's tests: throwaway folders, a throwaway git checkout, and a guard that
// reads nothing of this machine.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after } from 'node:test'
import { pathToFileURL } from 'node:url'
import type { Guard } from '../src/preflight.ts'
import type { Limits, SignInOptions } from '../src/seats/room.ts'

export const FIXTURES = path.join(import.meta.dirname, 'fixtures')
export const fixture = (name: string): string => path.join(FIXTURES, name)

// Every folder made here is removed when the test file ends, as far as it can be: one still held, by a
// process on its way out, is left and fails nothing. The hook is only for a test file's own process:
// fixtures/alone.ts imports this too, and a hook there would write a test report into its answer.
const made: string[] = []
if (/\.test\.ts$/.test(process.argv[1] ?? '')) {
  after(() => {
    for (const dir of made) {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
      } catch {
        // Held or refused: left for the system to clear.
      }
    }
  })
}
export const tmp = (name = 'engine-'): string => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), name)))
  made.push(dir)
  return dir
}

export function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 }).trim()
}

export type Repo = { dir: string; head: string; data: string; runDir: string; args: Record<string, unknown> }

// The kit's own args builder (fixtures/kit: copied from the kit, see its README). It has no
// types, so it is imported by its address; importing it runs nothing.
type Built = { tasks: Array<{ args: Record<string, unknown> }>; wave?: { args: Record<string, unknown> } }
const kit = (await import(pathToFileURL(path.join(FIXTURES, 'kit', 'scripts', 'sdd-args.mjs')).href)) as { build: (o: Record<string, unknown>) => Built }
export const KIT_INSTALLED = path.join(FIXTURES, 'kit', 'installed')

// A plan's tasks, as the builder is handed them.
const PLAN = '# The plan\n\n### Task 1: Add the widget\n\nDo it.\n\n### Task 2: Wire the widget\n\nThen this.\n'

// The kit's builder, told `--kit` and `--work-dir`, so it reads nothing under the home folder.
// `wave`: one wave's args for tasks 1 and 2 instead of task 1's.
export function kitArgs(dir: string, work: string, wave?: string): Record<string, unknown> {
  const plan = path.join(work, 'plan.md')
  fs.mkdirSync(work, { recursive: true })
  fs.writeFileSync(plan, PLAN)
  const built = kit.build({ kit: KIT_INSTALLED, plan, task: wave ? '1,2' : '1', repo: dir, workDir: work, label: 'plan', force: true, ...(wave ? { wave } : {}) })
  return wave ? (built.wave as { args: Record<string, unknown> }).args : (built.tasks[0] as { args: Record<string, unknown> }).args
}

// A checkout on `main` with one commit that ignores sandbox/, and a kit task's args as the kit's
// own builder writes them when told `--work-dir <repo>/sandbox/engine/run1/kit`: the brief is
// there, the report is not yet, and the work and scratch folders are named but not all made. The
// builder also leaves its plan and its own copy of the args there, which git ignores.
export function repo(): Repo {
  const dir = tmp('engine-repo-')
  sh(dir, 'init', '-q', '-b', 'main', '.')
  fs.writeFileSync(path.join(dir, '.gitignore'), 'sandbox/\n')
  fs.writeFileSync(path.join(dir, 'README.md'), 'a repo\n')
  sh(dir, 'add', '.')
  sh(dir, 'commit', '-q', '-m', 'init')
  const head = sh(dir, 'rev-parse', 'HEAD')
  const runDir = path.join(dir, 'sandbox', 'engine', 'run1')
  const args = kitArgs(dir, path.join(runDir, 'kit'))
  return { dir, head, data: tmp('engine-data-'), runDir, args }
}

// scripts/probes/signin-status.mjs, 12-17-26: codex.txt and codex-empty.txt, claude.txt.
// Claude's signed-in exit 0 is from the Claude Code CLI reference, under auth status.
export const signedIn: SignInOptions = {
  env: {},
  proc: async (_, args) => ({
    started: true, timedOut: false, ms: 1, code: 0,
    stdout: args[0] === 'auth' ? '{"loggedIn":true}' : '',
    stderr: args[0] === 'login' ? 'Logged in using ChatGPT\n' : '',
  }),
}
export const guard = (data: string, over: Partial<Guard> = {}): Guard => ({ data, cli: (seat) => `/bin/${seat}`, signIn: signedIn, codexLimits: () => null, ...over })

const HOUR = 3_600_000
// Codex's figures as read at `now`: used percents, and how long ago they were written.
export const limits = (now: number, fiveHour: number, weekly: number, agoMs = 60_000, resetInMs = 2 * HOUR): Limits => ({
  at: now - agoMs,
  windows: [
    { usedPercent: fiveHour, windowMinutes: 300, resetsAt: now - agoMs + resetInMs },
    { usedPercent: weekly, windowMinutes: 10080, resetsAt: now - agoMs + 48 * HOUR },
  ],
})
