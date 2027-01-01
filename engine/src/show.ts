// A launch as something to be looked at first, and then started as it was seen: `--show`, `--expect`
// and `--run-id-file` of brief, wave, review and continue. What a look prints, and the digest that holds a start
// to it. main.ts works the launch out, the same way for both. Nothing here starts, asks or writes anything.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Dispatched } from './kit.ts'
import { kitName, stampedProfile, waveTaskScript } from './kit.ts'
import type { RunOptions } from './launch.ts'
import { git, realOf } from './paths.ts'
import { pathsOf } from './preflight.ts'
import { modelsOf } from './runtime.ts'
import type { SeatMap } from './runtime.ts'
import { pingName } from './seats/claudeping.ts'
import type { Vendor } from './seats/vendors.ts'

// ---------- the three options ----------
// `seatsOnly`: with --show, of a wave or a brief: who would be paid and no more, for a step that cannot start
// yet (`SeatsOnly` below). Their parsers take it themselves, so any other command refuses it.
export type Gate = { show: boolean; seatsOnly?: true; expect?: string; runIdFile?: string }
export const noGate = (): Gate => ({ show: false })
export function wholeGate(g: Gate): Gate {
  if (g.seatsOnly && !g.show) throw new Error('--seats-only goes with --show, and starts nothing')
  return g
}

const DIGEST = /^[0-9a-f]{64}(?:\.[0-9a-f]{48}(?:\.ping)?)?$/

// Takes one of the three from a command's own parser, which hands it the value that follows. False for
// any other option. A parser asks for each option in its turn, so a value spelled like one stays a value.
export function takeGate(g: Gate, a: string, next: () => string): boolean {
  if (a === '--show') g.show = true
  else if (a === '--expect') {
    const v = next()
    if (!DIGEST.test(v)) throw new Error('--expect takes the digest that --show printed, whole')
    g.expect = v
  } else if (a === '--run-id-file') {
    const v = next()
    if (!v.trim()) throw new Error('--run-id-file needs the name of a file')
    g.runIdFile = path.resolve(v)
  } else return false
  if (g.show && (g.expect !== undefined || g.runIdFile !== undefined)) throw new Error('--show starts nothing, so --expect and --run-id-file are not given with it')
  return true
}

// ---------- the digest ----------
// All that makes a launch the one it is. `files`: each file its args name for the agents to read, with
// what is in it: a wave's task briefs are files, and only their paths are in the args.
export type Facts = {
  script: Array<string | null>
  args: unknown
  files: Array<[string, string | null]>
  seats: { map: SeatMap; dispatched: Dispatched | null; models: unknown }
  cap: number
  repo: string
  branch: string | null
  head: string | null
  follows: { run: string; answered: number; fresh: boolean } | null
  then: string | null
  options: Record<string, unknown>
  review: unknown // of a wave's branch before its pull request (review.ts); null when there is none to be
}

// Each field, in the digest's order, and what it is called when it is what differs.
const FIELDS: Array<[keyof Facts, string]> = [
  ['script', 'the script'], ['args', "the args (a brief's text and name, a wave's tasks, the answers)"], ['files', 'a file the args name'], ['seats', 'the seat map (vendor, model, effort)'],
  ['cap', 'the cap'], ['repo', 'the repo'], ['branch', 'the branch'], ['head', 'HEAD'], ['follows', 'the run it goes on from'], ['then', '--then'], ['options', "the launch's options"],
  ['review', 'the review before the pull request (its vendor, seats, script, plan, cap, options and where it goes)'],
]
const TAG = 4

// One form for one value: keys in order, and nothing for what is not there.
const canonical = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x)) ?? 'null'
const sha256 = (v: string | Buffer): string => createHash('sha256').update(v).digest('hex')

// The sha-256 of the one form of them all. After the dot, the first four characters of each field's
// own: they decide nothing, and are what a refusal goes by to name what differs.
export function launchDigest(f: Facts): string {
  const parts = FIELDS.map(([k]) => canonical(f[k]))
  return `${sha256(canonical(['centimanus launch 1', ...FIELDS.map(([k], i) => [k, parts[i]])]))}.${parts.map((p) => sha256(p).slice(0, TAG)).join('')}`
}

// Why a launch is not the one that was looked at: which fields differ, never what is in them. Null when it is.
export function differs(expected: string, f: Facts): string | null {
  const now = launchDigest(f)
  const [was, tags] = expected.split('.')
  const [is, own] = now.split('.') as [string, string]
  if (was === is) return null
  const named = tags === undefined ? [] : FIELDS.flatMap(([, name], i) => (tags.slice(i * TAG, (i + 1) * TAG) === own.slice(i * TAG, (i + 1) * TAG) ? [] : [name]))
  return `this is not the launch that was looked at: ${named.length ? `${named.join(', ')} ${named.length > 1 ? 'differ' : 'differs'}` : 'what differs cannot be told from the digest given'}. Nothing was started. Look again with --show`
}

// Behind the digest of a look that said a ping may come first. A start with none of it makes no ping
// (preflight.ts): in a terminal a look is never too old by itself, and Claude's figures get so meanwhile.
const PING = '.ping'
export const withPing = (digest: string, said: boolean): string => (said ? `${digest}${PING}` : digest)
export const saidPing = (expected: string): boolean => expected.endsWith(PING)

// Every option of a launch, but for those whose content is a field of its own. What is left out is
// named here, so an option added later is in the digest without anybody thinking of it.
export function optionsOf(o: RunOptions, more: Record<string, unknown> = {}): Record<string, unknown> {
  const { script: _script, args: _args, seats: _seats, cwd: _cwd, cap: _cap, ...rest } = o
  return { ...rest, addDirs: o.addDirs.map((d) => path.resolve(d)), ...(o.runDir === undefined ? {} : { runDir: path.resolve(o.runDir) }), ...more }
}

const fileHash = (file: string): string | null => {
  try {
    return sha256(fs.readFileSync(file))
  } catch {
    return null
  }
}

// The facts as they are now. The script, the files, the branch and HEAD are read anew each time.
export function factsNow(o: { script: string; args: unknown; map: SeatMap; dispatched: Dispatched | null; cap: number; cwd: string; follows: Facts['follows']; then: string | null; options: Record<string, unknown>; review: unknown }): Facts {
  const wave = o.args !== null && typeof o.args === 'object' && Array.isArray((o.args as { tasks?: unknown }).tasks)
  const task = wave ? waveTaskScript(o.script, o.args).path : null
  const said = (args: string[]): string | null => {
    const got = git(o.cwd, args)
    return got.ok && got.out ? got.out : null
  }
  const inputs = [...new Set(pathsOf(o.args, stampedProfile(task ?? o.script), kitName(o.script)).inputs.map((f) => path.resolve(o.cwd, f)))].sort()
  return {
    script: [fileHash(o.script), ...(task ? [fileHash(task)] : [])],
    args: o.args, files: inputs.map((f) => [f, fileHash(f)]), seats: { map: o.map, dispatched: o.dispatched, models: modelsOf(o.map, o.dispatched) }, cap: o.cap,
    repo: realOf(o.cwd), branch: said(['branch', '--show-current']), head: said(['rev-parse', 'HEAD']),
    follows: o.follows, then: o.then, options: o.options, review: o.review,
  }
}

// ---------- what a look prints ----------
export type Look = {
  digest: string
  title: string
  // What the start passes as --name to be the same launch: a wave's has the time in it when none is given.
  name: string | null
  repo: string
  branch: string | null
  head: string | null
  // The most paid attempts the yes covers: the run's own, and those of the review that may come after it.
  cap: number
  // `answered`: at most this many of its calls, up to the first one that differs.
  follows: { run: string; answered: number } | null
  then: string | null
  wait: boolean
  seats: string[]
  problems: string[]
  notes: string[]
  notChecked: string[]
  // Whether each vendor with a seat, in the run or in the review after it, has room now: by the check of a launch,
  // whatever --wait says, and with what one call is allowed left, so that the first call does not wait. `until`: when
  // its window resets, in ms, where that is known.
  room: Array<{ vendor: Vendor; ok: boolean; why: string | null; until: number | null }>
}

// What `--show --seats-only` prints. `seats` and `cap` are those of a look, by the same code. `problems`: why
// they cannot be told, or what in the options would refuse the launch. There is no digest: it holds no start.
// `small`: the most small calls beside the cap that a start held to its look (--expect), the runs that go on from
// it by themselves and its review can make; 0 where no Claude seat and no fallback on Claude is in any of them.
export type SeatsOnly = Pick<Look, 'seats' | 'problems'> & { cap: number | null; small: number | null }

// How long after a look its start may still be made: the ten minutes the inbox's ticket is good for
// (TICKET_MS in server/src/go.ts; a test holds the two the same).
export const LOOK_GOOD_MS = 10 * 60_000

// What Claude's figures leave to the start, since a look makes no ping. `ageMin`: null when there are none.
// `now`: they are too old as the look is made; else they will be within the time the look is good for.
// `falls`: Claude has no seat yet, and has one if the seats go to the fallback at the start.
export const pingNote = (ageMin: number | null, now: boolean, falls = false): string =>
  `${ageMin === null ? "Nothing is known of Claude's windows" : `Claude's figures are ${ageMin} min old`}: ${falls ? 'a start whose seats go to the fallback' : 'the start'} ${now && !falls ? `first makes one small paid ${pingName()} call` : `may make one small paid ${pingName()} call first,`} for newer ones, not counted in the cap, and goes by what they show`
