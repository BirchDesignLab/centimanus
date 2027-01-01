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
  unended?: boolean // the engine tried to end it, on an abort, a timeout or too much output, and it did not go
  tooMuch?: boolean // it printed more than `maxOutput` and was ended for it; what came up to there is kept
}

// How long a process is given to go after it was ended, before the engine says it could not.
export const END_WAIT_MS = 5000

// The environment a seat runs in: ours minus every agent variable, so a seat never inherits the
// session that launched it (base URLs, session ids, API keys). No API key is passed on: a seat
// uses the CLI's own login.
export function seatEnv(keep: string[] = [], from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  // Filter by name before reading a value, including Claude's token on a Codex check.
  for (const k of Object.keys(from)) {
    const up = k.toUpperCase()
    if (/^(CLAUDE|ANTHROPIC|OPENAI|CODEX)/.test(up) && !keep.includes(up)) continue
    out[k] = from[k]
  }
  return out
}

export class NotStartable extends Error {}

// Seats start without a shell. Remember the first Windows shim for the refusal, but keep
// looking for an .exe even in later folders on PATH.
export function which(name: string): string {
  const windows = process.platform === 'win32'
  const exts = windows ? [...(process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';'), ''] : ['']
  let shim: string | undefined
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const full = path.join(dir, name + ext)
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue
      if (!windows || ext.toLowerCase() === '.exe') return full
      shim ??= full
    }
  }
  if (shim) throw new NotStartable(`Found "${shim}", which the engine cannot start without a shell. Put ${name}.exe on PATH.`)
  throw new Error(`"${name}" was not found on PATH`)
}

export type ProcOptions = {
  cwd: string
  env: NodeJS.ProcessEnv
  // The name of a variable in `env` whose value is taken out of all that the process prints, before it
  // is kept, given on or returned.
  hide?: string
  input: string
  timeoutMs: number
  // The most bytes it may print, on both outputs together. One more and it is ended, and nothing after
  // that is kept, given on or written. No bound where it is not named.
  maxOutput?: number
  // Standard output is appended here chunk by chunk, so a call that dies leaves what it had.
  outFile?: string
  errFile?: string
  onStart?: (pid: number) => void
  onStdout?: (chunk: string) => void
  signal?: AbortSignal
  // How long an ended process is given to go. END_WAIT_MS unless a test says otherwise.
  endWaitMs?: number
  // How a process is ended. killTree unless a test says otherwise.
  kill?: (pid?: number) => void
  // For tests: the call is past its time when this settles, as at timeoutMs, so a test can say
  // when that is instead of guessing how long something takes.
  overdue?: Promise<unknown>
  // For tests: called once the engine has heard the process exit. From then on its id is not
  // signalled, so a test can wait for this instead of guessing when the engine hears it.
  onExit?: () => void
  // Called once both output pipes have closed and their files are closed: nothing more can come
  // from the process or anything it started. For a process given up on, that can be long after
  // the call came back.
  onClose?: () => void
}

// Takes a value out of a stream, also where it comes in pieces: an end of the text that may be the start
// of the value waits for what follows it.
export function hider(value: string | undefined): { text: (chunk: string) => string; rest: () => string } {
  let held = ''
  return {
    text(chunk) {
      if (!value) return chunk
      const all = (held + chunk).replaceAll(value, '[hidden]')
      let n = Math.min(value.length - 1, all.length)
      while (n > 0 && !value.startsWith(all.slice(-n))) n--
      held = all.slice(all.length - n)
      return all.slice(0, all.length - n)
    },
    rest() {
      const last = held
      held = ''
      return last
    },
  }
}

export function runProcess(cmd: string, args: string[], o: ProcOptions): Promise<ProcResult> {
  return new Promise((resolve) => {
    const t0 = Date.now()
    // Each file is closed once, and only when nothing more can come for it: a number closed while
    // a pipe still delivers can be handed to another file, which would then get this output.
    let outFd: number | null = null
    let errFd: number | null = null
    const closeOut = (): void => {
      if (outFd !== null) fs.closeSync(outFd)
      outFd = null
    }
    const closeErr = (): void => {
      if (errFd !== null) fs.closeSync(errFd)
      errFd = null
    }
    // Nothing was started: the files are closed, and the call says so, so the ordinary retry for a
    // process that could not be started applies.
    const unstarted = (e: unknown): void => {
      closeOut()
      closeErr()
      resolve({ code: null, stdout: '', stderr: String(e), timedOut: false, started: false, ms: Date.now() - t0 })
    }
    let child: ReturnType<typeof spawn>
    try {
      if (o.outFile) outFd = fs.openSync(o.outFile, 'a')
      if (o.errFile) errFd = fs.openSync(o.errFile, 'a')
      // No shell: the arguments reach the program as they are.
      child = spawn(cmd, args, { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false })
    } catch (e) {
      unstarted(e)
      return
    }
    const stdoutPipe = child.stdout as NonNullable<typeof child.stdout>
    const stderrPipe = child.stderr as NonNullable<typeof child.stderr>
    const stdinPipe = child.stdin as NonNullable<typeof child.stdin>
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let started = false
    let finished = false
    let aborted = false
    let tooMuch = false
    let printed = 0
    // The process itself has exited. Its pipes may stay open for longer, held by something it
    // started; its id is not signalled after this, as it may name another process by then.
    let exited = false
    let ending = false
    let giveUp: NodeJS.Timeout | null = null
    // Ends the process by its tree, once, however many reasons there are. If it has not gone in
    // time, the call comes back saying so; nothing more is tried. The same for a run being ended
    // and for a call past its time.
    const end = (): void => {
      if (ending) return
      ending = true
      if (!exited) {
        if (o.kill) o.kill(child.pid)
        else killTree(child.pid, () => {
          // Windows can deny taskkill even for our own child. Its handle still names
          // only that child. Keep the same deadline for it and any pipes left open.
          if (!exited && !finished) child.kill()
        })
      }
      giveUp = setTimeout(() => done(null, '', true), o.endWaitMs ?? END_WAIT_MS)
    }
    const overdue = (): void => {
      if (finished) return
      timedOut = true
      end()
    }
    const timer = setTimeout(overdue, o.timeoutMs)
    void o.overdue?.then(overdue, overdue)
    stdoutPipe.setEncoding('utf8')
    stderrPipe.setEncoding('utf8')
    const secret = o.hide === undefined ? undefined : o.env[o.hide]
    const [outText, errText] = [hider(secret), hider(secret)]
    const fits = (d: string): boolean => {
      if (o.maxOutput === undefined) return true
      printed += Buffer.byteLength(d)
      if (tooMuch || printed <= o.maxOutput) return !tooMuch
      tooMuch = true
      end()
      return false
    }
    const onOut = (d: string): void => {
      if (!d || !fits(d)) return
      stdout += d
      if (outFd !== null) fs.writeSync(outFd, d)
      o.onStdout?.(d)
    }
    const onErr = (d: string): void => {
      if (!d || !fits(d)) return
      stderr += d
      if (errFd !== null) fs.writeSync(errFd, d)
    }
    stdoutPipe.on('data', (d: string) => onOut(outText.text(d)))
    stdoutPipe.on('end', () => onOut(outText.rest()))
    stderrPipe.on('data', (d: string) => onErr(errText.text(d)))
    stderrPipe.on('end', () => onErr(errText.rest()))
    let open = 2
    const pipeClosed = (): void => {
      open -= 1
      if (open === 0) o.onClose?.()
    }
    stdoutPipe.on('close', () => {
      closeOut()
      pipeClosed()
    })
    stderrPipe.on('close', () => {
      closeErr()
      pipeClosed()
    })
    const done = (code: number | null, extra = '', unended = false) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      if (giveUp) clearTimeout(giveUp)
      o.signal?.removeEventListener('abort', onAbort)
      if (unended) {
        // What it left may hold the pipes open for a long time. They no longer keep the engine up;
        // what still arrives goes on into this call's own files, closed when the pipes close.
        for (const h of [stdoutPipe, stderrPipe, stdinPipe] as unknown as Array<{ unref?: () => void }>) h.unref?.()
        child.unref()
      } else {
        closeOut()
        closeErr()
      }
      resolve({ code, stdout, stderr: stderr + extra, timedOut, started, ms: Date.now() - t0, pid: child.pid, aborted, unended, ...(tooMuch ? { tooMuch } : {}) })
    }
    const onAbort = (): void => {
      if (finished) return
      aborted = true
      end()
    }
    if (o.signal?.aborted) queueMicrotask(onAbort)
    else o.signal?.addEventListener('abort', onAbort, { once: true })
    child.on('spawn', () => {
      started = true
      if (child.pid !== undefined) o.onStart?.(child.pid)
    })
    child.on('exit', () => {
      exited = true
      o.onExit?.()
    })
    child.on('error', (e) => done(null, String(e)))
    child.on('close', (code) => done(code))
    stdinPipe.on('error', () => {})
    stdinPipe.end(o.input)
  })
}

// How long the helper that ends a tree on Windows is given before it is ended itself.
const KILL_HELPER_MS = 10_000

type KillHelper = {
  on(event: 'error', listener: () => void): void
  on(event: 'close', listener: (code: number | null) => void): void
  kill(): void
  unref(): void
}

function endHelper(helper: KillHelper): void {
  try {
    helper.kill()
  } catch {
    // A helper may already be gone. Still try the others.
  }
}

export function makeTaskkill(start: (pid: number) => KillHelper, onExit: (end: () => void) => void) {
  // The timers die with the engine. One synchronous exit hook ends any helpers still open
  // through their own child handles, even if the engine exits right after starting one.
  const open = new Set<KillHelper>()
  onExit(() => {
    for (const helper of open) endHelper(helper)
  })
  return (pid: number, onFailure?: () => void): void => {
    let helper: KillHelper
    try {
      helper = start(pid)
    } catch {
      onFailure?.()
      return
    }
    helper.on('error', () => {})
    open.add(helper)
    const bound = setTimeout(() => endHelper(helper), KILL_HELPER_MS)
    bound.unref()
    helper.on('close', code => {
      open.delete(helper)
      clearTimeout(bound)
      if (code !== 0) onFailure?.()
    })
    helper.unref()
  }
}

const taskkill = process.platform === 'win32' ? makeTaskkill(
  pid => spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }),
  end => process.on('exit', end),
) : undefined

// Kills one process and its children by process id. Never by name: a name kills every process of
// that name on the machine. On Windows a helper does it. A helper that fails to start or hangs
// neither throws nor keeps the engine up.
export function killTree(pid?: number, onFailure?: () => void): void {
  if (!pid) return
  if (taskkill) {
    taskkill(pid, onFailure)
  } else {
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
