// Shared by the engine's tests: throwaway folders, a throwaway git checkout, and a guard that
// reads nothing of this machine.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Guard } from '../src/preflight.ts'
import type { Limits } from '../src/seats/room.ts'

export const FIXTURES = path.join(import.meta.dirname, 'fixtures')
export const fixture = (name: string): string => path.join(FIXTURES, name)

export const tmp = (name = 'engine-'): string => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), name)))

export function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

export type Repo = { dir: string; head: string; data: string; runDir: string; args: Record<string, unknown> }

// A checkout on `main` with one commit that ignores sandbox/, and a kit task's args as the kit's
// own builder writes them when told `--work-dir <repo>/sandbox/engine/run1/kit`: the brief is
// there, the report is not yet, and the work and scratch folders are named but not all made.
// (Shape taken from the builder's output, 11-24-26.)
export function repo(): Repo {
  const dir = tmp('engine-repo-')
  sh(dir, 'init', '-q', '-b', 'main', '.')
  fs.writeFileSync(path.join(dir, '.gitignore'), 'sandbox/\n')
  fs.writeFileSync(path.join(dir, 'README.md'), 'a repo\n')
  sh(dir, 'add', '.')
  sh(dir, 'commit', '-q', '-m', 'init')
  const head = sh(dir, 'rev-parse', 'HEAD')
  const f = (p: string) => p.replace(/\\/g, '/')
  const runDir = path.join(dir, 'sandbox', 'engine', 'run1')
  const work = path.join(runDir, 'kit')
  fs.mkdirSync(work, { recursive: true })
  fs.writeFileSync(path.join(work, 'task-1-brief.md'), '### Task 1: Add the widget\n\nDo it.\n')
  const args = {
    task: 1, title: 'Add the widget', repoDir: f(dir), branch: 'main', base: head,
    briefPath: f(path.join(work, 'task-1-brief.md')), reportPath: f(path.join(work, 'task-1-report.md')),
    workDir: f(work), scratchRoot: f(path.join(work, 'scratch')), runLabel: 'plan-t1',
  }
  return { dir, head, data: tmp('engine-data-'), runDir, args }
}

export const guard = (data: string, over: Partial<Guard> = {}): Guard => ({ data, cli: (seat) => `/bin/${seat}`, codexLimits: () => null, ...over })

const HOUR = 3_600_000
// Codex's figures as read at `now`: used percents, and how long ago they were written.
export const limits = (now: number, fiveHour: number, weekly: number, agoMs = 60_000, resetInMs = 2 * HOUR): Limits => ({
  at: now - agoMs,
  windows: [
    { usedPercent: fiveHour, windowMinutes: 300, resetsAt: now - agoMs + resetInMs },
    { usedPercent: weekly, windowMinutes: 10080, resetsAt: now - agoMs + 48 * HOUR },
  ],
})
