// Shared by the tests: a clean copy of this code to run from, a throwaway repository with a judge, and
// the command as a process of its own, which is how nearly every test sees it.

import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { test as nodeTest } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { git, picture, tmp, write } from '../../compare/test/helpers.ts'
import { pathToFileURL } from 'node:url'
import type { Drive } from './driver.ts'
import { keyOf } from '../src/journal.ts'
import type { Limits, Line } from '../src/journal.ts'
import type { Receipt } from '../src/receipt.ts'
import { status } from '../src/run.ts'
import { placeOf } from '../src/store.ts'

export { git, tmp, write }

const ROOT = path.resolve(import.meta.dirname, '..', '..')

/** A git checkout of the code as it stands here, clean, at a place of its own. */
export function copyOf(): string {
  const dir = tmp('check-copy')
  for (const part of ['compare/src', 'check/src']) fs.cpSync(path.join(ROOT, part), path.join(dir, part), { recursive: true })
  git(dir, 'init', '-q')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'copy')
  return dir
}
let shared: string | null = null
export const copy = (): string => (shared ??= copyOf())

// On Windows Node ends what it started as it ends, but for what it started apart from itself.
// Does what `a.txt` says. With a gate it says that it is there, and waits to go on.
export const JUDGE = `import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
const word = fs.readFileSync('a.txt', 'utf8').trim()
const more = fs.existsSync('b.txt') ? ', b.txt ' + fs.readFileSync('b.txt', 'utf8').trim() : ''
const say = (verdict, code) => { process.stdout.write(JSON.stringify({ verdict, summary: 'a.txt says ' + word + more }) + '\\n'); process.exitCode = code }
const gate = process.env.CHECK_GATE
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const there = (name, body) => { fs.writeFileSync(path.join(gate, name + '.new'), body); fs.renameSync(path.join(gate, name + '.new'), path.join(gate, name)) }
const [what, end] = word.split(' ')
if (what === 'holds' || what === 'sits') {
  // One whose parent is gone: no end of the judge's tree finds it. It has what the judge prints to, or the
  // cell as its folder, and not the other.
  const how = what === 'holds' ? { stdio: ['ignore', 'ignore', 'inherit'], cwd: gate } : { stdio: 'ignore' }
  // It says itself that it runs: from then on it has its folder. The judge does not end before that.
  const runs = "require('node:fs').writeFileSync(require('node:path').join(process.env.CHECK_GATE, 'runs'), ''); setTimeout(() => {}, 100000)"
  const born = "console.log(require('node:child_process').spawn(process.execPath, ['-e', " + JSON.stringify(runs) + "], { ..." + JSON.stringify(how) + ", windowsHide: true, detached: true }).pid); process.exit()"
  there('grandchild', String(spawnSync(process.execPath, ['-e', born], { stdio: ['ignore', 'pipe', 'inherit'] }).stdout))
  for (const until = Date.now() + 50000; !fs.existsSync(path.join(gate, 'runs')) && Date.now() < until;) pause(10)
  if (end === 'hangs') pause(100000)
} else if (gate) {
  // Where a test has a door, this and what it starts are each connected to it for as long as they run.
  const door = fs.existsSync(path.join(gate, 'door')) && JSON.stringify(fs.readFileSync(path.join(gate, 'door'), 'utf8'))
  const stays = door ? "require('node:net').connect(" + door + ").on('error', () => {}); " : ''
  if (door) await new Promise((resolve) => net.connect(JSON.parse(door), resolve).on('error', () => {}))
  // Not in the cell: there Windows would keep the cell whole, whatever this code does.
  if (word === 'parent') there('grandchild', String(spawn(process.execPath, ['-e', stays + 'setTimeout(() => {}, 50000)'], { cwd: gate, stdio: 'inherit', windowsHide: true, detached: process.platform === 'win32' }).pid))
  there('started-' + word, String(process.pid))
  for (const until = Date.now() + 50000; !fs.existsSync(path.join(gate, 'go')) && Date.now() < until;) pause(10)
  there('went-on', '')
}
if (word === 'hang') {
  // What an ended process leaves on Windows is this and an exit of 1.
  fs.writeSync(1, JSON.stringify({ verdict: 'fail' }) + '\\n')
  pause(50000)
}
else if (word === 'crash') throw new Error('it crashed')
else if (word === 'liar') say('pass', 1)
else if (word === 'rewrites') { fs.appendFileSync('check/judge.mjs', '\\n'); say('pass', 0) }
else if (word === 'litters') { fs.writeFileSync('../package.json', '{}'); say('pass', 0) }
else say(word === 'fail' ? 'fail' : 'pass', word === 'fail' ? 1 : 0)
`

export type World = { root: string; data: string; temp: string; gate: string; env: NodeJS.ProcessEnv }

/** A repository with a judge, its recipe and `a.txt`, and folders of its own for the data and for what is temporary. */
export function world(over: { files?: Record<string, string>; recipe?: Record<string, unknown> } = {}): World {
  const [root, data, temp, gate] = [tmp('check-repo'), tmp('check-data'), tmp('check-temp'), tmp('check-gate')]
  const recipe = { check: ['node', 'check/judge.mjs'], pinned: ['check/judge.mjs'], env: ['CHECK_GATE'], timeoutMs: 60_000, ...over.recipe }
  const files = { 'a.txt': 'pass\n', 'check/judge.mjs': JUDGE, 'check/recipe.json': JSON.stringify(recipe), ...over.files }
  for (const [name, body] of Object.entries(files)) write(root, name, body)
  git(root, 'init', '-q')
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'start')
  const env: NodeJS.ProcessEnv = { ...process.env, CENTIMANUS_DATA: data, TEMP: temp, TMP: temp, TMPDIR: temp }
  delete env.NODE_OPTIONS
  delete env.NODE_TEST_CONTEXT
  return { root, data, temp, gate, env }
}

export type Said = { code: number | null; json: Record<string, unknown>; err: string; ms: number }
export type Going = { child: ChildProcess; done: Promise<Said>; pid: number; said: () => string }

const undoing = new AsyncLocalStorage<Set<() => void>>()
/** What is undone as this test ends, however it does: a process that is left would keep its file from ending. */
export const undo = (job: () => void): void => void undoing.getStore()?.add(job)

/** A test whose processes end with it, also when it fails or its time is over. */
export function test(name: string, job: () => Promise<void>): void {
  // Long, for a machine that runs the whole suite at once.
  void nodeTest(name, { timeout: 120_000 }, async (t) => {
    const jobs = new Set<() => void>()
    const all = (): void => jobs.forEach((undone) => undone())
    t.signal.addEventListener('abort', all, { once: true })
    try {
      await undoing.run(jobs, job)
    } finally {
      all()
    }
  })
}

/** Starts the command. What it says on standard output has to be one line, a JSON object with its own exit in it. */
export function start(w: World, args: string[], over: { env?: NodeJS.ProcessEnv; cwd?: string; program?: string; ipc?: boolean } = {}): Going {
  const from = performance.now()
  const program = over.program ?? path.join(copy(), 'check', 'src', 'main.ts')
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', program, ...args], { cwd: over.cwd ?? w.root, env: { ...w.env, ...over.env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', ...(over.ipc ? (['ipc'] as const) : [])] })
  undo(() => child.kill('SIGKILL'))
  let [out, err] = ['', '']
  child.stdout?.setEncoding('utf8').on('data', (d: string) => void (out += d))
  child.stderr?.setEncoding('utf8').on('data', (d: string) => void (err += d))
  const done = new Promise<Said>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code) => {
      const ms = Math.round(performance.now() - from)
      if (!out) return resolve({ code, json: {}, err, ms })
      try {
        assert.match(out, /^\{[^\n]*\}\n$/, 'one line and no more')
        const json = JSON.parse(out) as Record<string, unknown>
        assert.deepEqual([json.v, json.exit], [1, code])
        resolve({ code, json, err, ms })
      } catch (e) {
        reject(new Error(`${(e as Error).message}\n${out}\n${err}`))
      }
    })
  })
  done.catch(() => {})
  return { child, done, pid: child.pid as number, said: () => err }
}
export const cli = async (w: World, ...args: string[]): Promise<Said> => await start(w, args).done

/** What a command that has ended said, once it is held to the exit it has to have. */
export function held(r: Said, exit: number): Receipt {
  assert.equal(r.code, exit, `${JSON.stringify(r.json)}\n${r.err}`)
  return r.json as unknown as Receipt
}
/** The same for a run, a process of its own, or for a status, which is asked here. */
export const ends = async (w: World, exit: number, ...args: string[]): Promise<Receipt> => held(await (args[0] === 'run' ? cli(w, ...args) : asked(w, args)), exit)

/** A receipt as `status` works it out, without a look at the copy each time, and what it left of the store. */
export async function looked(w: World, id: string): Promise<[exit: number, evidence: string, freshness: string, why: string]> {
  const before = picture(storeOf(w))
  const r = status({ at: placeOf(fs.realpathSync.native(w.root), w.data), env: {}, say: () => {}, stop: new AbortController().signal, seams: {} }, id) as Receipt
  assert.deepEqual(picture(storeOf(w)), before, 'a status leaves the store byte for byte')
  return [r.exit, r.evidence, r.freshness, r.why ?? '']
}

export async function refused(w: World, code: string, ...args: string[]): Promise<string> {
  const r = await asked(w, args)
  assert.deepEqual([r.code, r.json.refused], [2, code], `${JSON.stringify(r.json)}\n${r.err}`)
  assert.equal(typeof r.json.why, 'string')
  return r.json.why as string
}

/** Registers the world's recipe as it is, and approves it. */
export async function approve(w: World, name = 'judge', ...more: string[]): Promise<void> {
  const args = ['register', name, '--recipe', 'check/recipe.json', ...more]
  const { json } = await asked(w, args)
  assert.equal(typeof json.approve, 'string', JSON.stringify(json))
  held(await asked(w, [...args, '--approve', json.approve as string]), 0)
}

/** The same with other limits, which no flag gives. */
export async function approveWith(w: World, limits: Partial<Limits>, name: string): Promise<void> {
  const args = ['register', name, '--recipe', 'check/recipe.json']
  const { json } = await drive(w, { limits }, args).done
  held(await drive(w, { limits }, [...args, '--approve', json.approve as string]).done, 0)
}

export function storeOf(w: World): string {
  const [key, ...more] = fs.readdirSync(path.join(w.data, 'check-1'))
  assert.ok(key !== undefined && !more.length)
  return path.join(w.data, 'check-1', key)
}
export const journalOf = (w: World): string => path.join(storeOf(w), 'journal.jsonl')
/** The lines of the journal, without a half one a test left there. */
export const linesOf = (w: World): Line[] =>
  fs.readFileSync(journalOf(w), 'utf8').split('\n').flatMap((l) => {
    try {
      return [JSON.parse(l) as Line]
    } catch {
      return []
    }
  })
export const kindsOf = (w: World, id: string): string[] => linesOf(w).filter((l) => 'id' in l && l.id === id).map((l) => l.kind)
export const lineOf = (w: World, id: string, kind: string): Record<string, unknown> | undefined => linesOf(w).find((l) => 'id' in l && l.id === id && l.kind === kind) as Record<string, unknown> | undefined
export const interruptedAs = (w: World, id: string): unknown[] => [lineOf(w, id, 'interrupted')?.during, lineOf(w, id, 'interrupted')?.child]
export const cells = (w: World): string[] => fs.readdirSync(path.join(storeOf(w), 'cells'))
export const runDir = (w: World, id: string): string => path.join(storeOf(w), 'runs', keyOf(id))

/** Waits for something that has to come. The time is only there so a test that is wrong ends. */
export async function until<T>(what: string, look: () => T | null | undefined | false, going?: Going): Promise<T> {
  let over: Said | null = null
  going?.done.then((s) => (over = s), () => {})
  for (const end = Date.now() + 90_000; ; await sleep(15)) {
    const found = look()
    if (found) return found
    if (over) throw new Error(`it ended before ${what}: ${JSON.stringify(over)}`)
    if (Date.now() > end) throw new Error(`never came: ${what}`)
  }
}
const saidAt = (w: World, name: string): string | false => fs.existsSync(path.join(w.gate, name)) && fs.readFileSync(path.join(w.gate, name), 'utf8')
/** The judge's own process, once it waits at the gate. */
export const judging = async (w: World, word: string, going?: Going): Promise<number> => Number(await until(`the judge of ${word}`, () => saidAt(w, `started-${word}`), going))
export const grandchild = (w: World): number => Number(saidAt(w, 'grandchild'))
export const open = (w: World): void => write(w.gate, 'go', '')
/**
 * Where the judge and what it starts stay connected while they run: the system closes that as each ends.
 * It tells one that has ended from another program with its id, which Windows gives again within seconds,
 * so `isThere` is only for a process that has not been ended yet, or that is watched as it ends.
 */
export async function doorOf(w: World): Promise<{ came: () => number; left: () => number }> {
  const at = process.platform === 'win32' ? `\\\\.\\pipe\\check-${crypto.randomUUID()}` : path.join(w.gate, 'd')
  const on = new Set<net.Socket>()
  let came = 0
  const server = net.createServer((one) => {
    came++
    on.add(one)
    one.on('error', () => {}).on('close', () => on.delete(one)).resume()
  })
  await new Promise<void>((resolve) => server.listen(at, resolve))
  undo(() => {
    server.close()
    for (const one of on) one.destroy()
  })
  write(w.gate, 'door', at)
  return { came: () => came, left: () => on.size }
}
export const isThere = (pid: number): boolean => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}
/** Ends a process the way nothing can catch, and waits until it is gone. */
export async function kill(going: Going): Promise<void> {
  going.child.kill('SIGKILL')
  await going.done
}

export type Driven = Going & { held: Promise<void>; tell: (what: 'go' | 'SIGINT' | 'SIGTERM' | 'throw') => void }
/** The command with what a test may give it. `held` comes when it stands at the moment it was to stop at. */
export function drive(w: World, how: Drive, args: string[], over: { env?: NodeJS.ProcessEnv; copy?: string } = {}): Driven {
  const going = start(w, [path.join(over.copy ?? copy(), 'check', 'src', 'main.ts'), JSON.stringify(how), ...args], { ...over, program: path.join(import.meta.dirname, 'driver.ts'), ipc: true })
  const held = new Promise<void>((resolve, reject) => {
    going.child.once('message', () => resolve())
    going.done.then((s) => reject(new Error(`it ended before ${how.hold}: ${JSON.stringify(s)}`)), reject)
  })
  held.catch(() => {})
  return { ...going, held, tell: (what) => void going.child.send(what) }
}

/** The command in this process, for the many that only read or refuse: the copy's own code, and no start of a process for each. */
export async function asked(w: World, args: string[], over: { env?: Record<string, string | undefined>; cwd?: string } = {}): Promise<Said> {
  const { main } = (await import(pathToFileURL(path.join(copy(), 'check', 'src', 'main.ts')).href)) as typeof import('../src/main.ts')
  let [out, err] = ['', '']
  const code = await main(args, { cwd: over.cwd ?? w.root, env: { ...w.env, ...over.env }, out: (t) => void (out += t), err: (t) => void (err += t), stop: new AbortController().signal })
  const json = JSON.parse(out) as Record<string, unknown>
  assert.deepEqual([out.split('\n').length, json.exit], [2, code], out)
  return { code, json, err, ms: 0 }
}
