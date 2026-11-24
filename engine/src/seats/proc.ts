import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export type ProcResult = {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  started: boolean
  ms: number
  pid?: number
  aborted?: boolean // the engine ended it
  unended?: boolean // the engine tried to end it and it did not go
}

// How long a process is given to go after it was ended, before the engine says it could not.
export const END_WAIT_MS = 5000

// The environment a seat runs in: ours minus every agent variable, so a seat never inherits the
// session that launched it (base URLs, session ids, API keys). No API key is passed on: a seat
// uses the CLI's own login.
export function seatEnv(keep: string[] = [], from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(from)) {
    const up = k.toUpperCase()
    if (/^(CLAUDE|ANTHROPIC|OPENAI|CODEX)/.test(up) && !keep.includes(up)) continue
    out[k] = v
  }
  return out
}

// Full path of an executable on PATH. Seats are started without a shell, so nothing in a prompt or
// a schema is ever read as shell syntax.
export function which(name: string): string {
  const exts = process.platform === 'win32' ? (process.env.PATHEXT ?? '.EXE;.CMD').split(';') : ['']
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    for (const ext of ['', ...exts]) {
      const full = path.join(dir, name + ext)
      if (dir && fs.existsSync(full) && fs.statSync(full).isFile()) return full
    }
  }
  throw new Error(`"${name}" was not found on PATH`)
}

export type ProcOptions = {
  cwd: string
  env: NodeJS.ProcessEnv
  input: string
  timeoutMs: number
  // Standard output is appended here chunk by chunk, so a call that dies leaves what it had.
  outFile?: string
  errFile?: string
  onStart?: (pid: number) => void
  onStdout?: (chunk: string) => void
  signal?: AbortSignal
}

export function runProcess(cmd: string, args: string[], o: ProcOptions): Promise<ProcResult> {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const outFd = o.outFile ? fs.openSync(o.outFile, 'a') : null
    const errFd = o.errFile ? fs.openSync(o.errFile, 'a') : null
    // No shell: the arguments reach the program as they are.
    const child = spawn(cmd, args, { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let started = false
    let finished = false
    const timer = setTimeout(() => {
      timedOut = true
      killTree(child.pid)
    }, o.timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (d: string) => {
      stdout += d
      if (outFd !== null) fs.writeSync(outFd, d)
      o.onStdout?.(d)
    })
    child.stderr.on('data', (d: string) => {
      stderr += d
      if (errFd !== null) fs.writeSync(errFd, d)
    })
    let aborted = false
    let giveUp: NodeJS.Timeout | null = null
    const done = (code: number | null, extra = '', unended = false) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      if (giveUp) clearTimeout(giveUp)
      o.signal?.removeEventListener('abort', onAbort)
      for (const fd of [outFd, errFd]) if (fd !== null) fs.closeSync(fd)
      resolve({ code, stdout, stderr: stderr + extra, timedOut, started, ms: Date.now() - t0, pid: child.pid, aborted, unended })
    }
    // The engine is ending the run: this process and what it started are ended, by the tree. If
    // it has not gone in time, the call comes back saying so; nothing more is tried.
    const onAbort = (): void => {
      if (finished) return
      aborted = true
      killTree(child.pid)
      giveUp = setTimeout(() => done(null, '', true), END_WAIT_MS)
    }
    if (o.signal?.aborted) queueMicrotask(onAbort)
    else o.signal?.addEventListener('abort', onAbort, { once: true })
    child.on('spawn', () => {
      started = true
      if (child.pid !== undefined) o.onStart?.(child.pid)
    })
    child.on('error', (e) => done(null, String(e)))
    child.on('close', (code) => done(code))
    child.stdin.on('error', () => {})
    child.stdin.end(o.input)
  })
}

// Kills one process and its children by process id. Never by name: a name kills every process of
// that name on the machine.
export function killTree(pid?: number): void {
  if (!pid) return
  if (process.platform === 'win32') spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true })
  else {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // already gone
    }
  }
}

export function jsonLines(text: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (!t.startsWith('{')) continue
    try {
      out.push(JSON.parse(t))
    } catch {
      // not an event
    }
  }
  return out
}
