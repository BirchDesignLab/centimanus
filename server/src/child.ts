// The one place in the server that starts the engine for go.ts, and with it the only one through which
// the page can spend money. It decides nothing: go.ts says what is started and when. The conductor's
// own command, which is free, is run here too.
//
// Each is `process.execPath` with a file of this checkout and a list of arguments, never a shell. A
// question (a look, a folder, a stop) is waited for and ended when it takes too long. A START is a
// process of its own: detached, its output in two files, so that it goes on when the server ends.
//
// NO TEST STARTS THE REAL ENGINE. In a test the engine's place is taken by a stand-in that is named; with
// none, or with the real one named, nothing is started.

import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT } from './config.ts'

const ENGINE_ENTRY = path.join(ROOT, 'engine', 'src', 'main.ts')
const CONDUCTOR_ENTRY = path.join(ROOT, 'conductor', 'src', 'main.ts')
const NODE = '--disable-warning=ExperimentalWarning'
const MAX_OUTPUT = 4 * 1024 * 1024

// What a question came to. `started` false: no process was made, and `stderr` says why.
export type Ran = { started: boolean; code: number | null; stdout: string; stderr: string; timedOut: boolean }
// `exited`: its exit code once it has ended, null when a signal ended it.
export type Started = { ok: true; pid: number; exited: Promise<number | null> } | { ok: false; error: string }

export interface Engine {
  ask(args: string[], timeoutMs: number): Promise<Ran>
  start(args: string[], files: { out: string; err: string }): Promise<Started>
}

const inATest = (): boolean => process.env.NODE_TEST_CONTEXT !== undefined || /\.test\.[cm]?[jt]sx?$/i.test(process.argv[1] ?? '')

// The file to run in the engine's place. Any copy of the real one counts as the real one.
function entryOf(standIn: string | undefined): { entry: string } | { error: string } {
  const entry = path.resolve(standIn ?? ENGINE_ENTRY)
  if (inATest() && /[\\/]engine[\\/]src[\\/]/i.test(entry)) return { error: 'a test never starts the real engine: give it a stand-in' }
  return { entry }
}

function ask(entry: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<Ran> {
  return new Promise((resolve) => {
    let done = false
    const finish = (r: Ran): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(r)
    }
    let child: ReturnType<typeof execFile> | null = null
    // The child's own timeout ends it; this one answers even if something it started holds its pipes open.
    const timer = setTimeout(() => {
      child?.kill()
      finish({ started: true, code: null, stdout: '', stderr: '', timedOut: true })
    }, timeoutMs + 1000)
    timer.unref()
    try {
      child = execFile(process.execPath, [NODE, entry, ...args], { cwd: ROOT, env, timeout: timeoutMs, maxBuffer: MAX_OUTPUT, windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) => {
        const e = err as { code?: unknown; killed?: boolean } | null
        const over = e?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
        finish({ started: child?.pid !== undefined, code: e ? (typeof e.code === 'number' ? e.code : null) : 0, stdout, stderr: over ? 'it said more than 4 MB' : stderr, timedOut: !over && e?.killed === true })
      })
      child.stdin?.on('error', () => {})
      child.stdin?.end()
    } catch (e) {
      finish({ started: false, code: null, stdout: '', stderr: e instanceof Error ? e.message : String(e), timedOut: false })
    }
  })
}

/** The engine's commands, on this data folder. `standIn`: what runs in the engine's place. Never throws. */
export function engineChild(data: string, standIn?: string): Engine {
  const env = (): NodeJS.ProcessEnv => ({ ...process.env, CENTIMANUS_DATA: data })
  return {
    async ask(args, timeoutMs) {
      const e = entryOf(standIn)
      if ('error' in e) return { started: false, code: null, stdout: '', stderr: e.error, timedOut: false }
      return ask(e.entry, args, env(), timeoutMs)
    },
    async start(args, files) {
      const e = entryOf(standIn)
      if ('error' in e) return { ok: false, error: e.error }
      const open: number[] = []
      try {
        // Never over a file that is there: it is another start's.
        for (const f of [files.out, files.err]) open.push(fs.openSync(f, 'wx', 0o600))
        const child = spawn(process.execPath, [NODE, e.entry, ...args], { cwd: ROOT, env: env(), detached: true, stdio: ['ignore', open[0], open[1]], windowsHide: true, shell: false })
        const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))
        return await new Promise<Started>((resolve) => {
          child.once('error', (err) => resolve({ ok: false, error: err.message }))
          child.once('spawn', () => {
            child.unref()
            resolve({ ok: true, pid: child.pid as number, exited })
          })
        })
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      } finally {
        for (const fd of open) fs.closeSync(fd)
      }
    },
  }
}

/** The conductor's commands that are free (`done`, `rule`, `plan`, `fix`): they write to the records file they are given. */
export const conductorChild =
  (data: string, timeoutMs = 20_000) =>
  (args: string[], ms = timeoutMs): Promise<Ran> =>
    ask(CONDUCTOR_ENTRY, args, { ...process.env, CENTIMANUS_DATA: data }, ms)
