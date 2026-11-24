// What is checked before a run's first paid call. It costs nothing and starts no seat. Every
// reason found is given, not only the first; any reason is "stopped at precondition".
//
// It knows three kinds of path in a script's args. An input must exist. An output's folder must
// exist or be creatable. A folder the run creates is created, and must be inside the worked repo
// and ignored by git, so nothing a run writes lands under the home folder or in a commit.

import fs from 'node:fs'
import path from 'node:path'
import { heldReason } from './checkout.ts'
import { git, within } from './paths.ts'
import type { SeatMap, SeatRule } from './runtime.ts'
import { ROOM_DEFAULTS, codexRoom } from './seats/room.ts'
import type { Limits, Room } from './seats/room.ts'

export type Guard = {
  data: string // the inbox's data folder
  cli: (seat: string) => string | null // the seat's program, or null when it is not found
  codexLimits: () => Limits | null
  // Tells the inbox to look at the run now. Absent: the inbox finds the run by its own loop.
  post?: (runId: string) => void
  now?: () => number
}

export type Launch = { script: string; args: unknown; seatMap: SeatMap; cap: number; cwd: string; runDir: string; seatNames: string[] }

export type Checked = {
  reasons: string[]
  top: string | null // the worked repo's top folder
  head: string | null
  branch: string | null
  seatMap: SeatMap // as settled for the whole run
  codex: Room | null // null when no rule gives Codex a seat
  fallback: boolean // Codex's seats went to the named fallback
  sameVendor: boolean // after settling, every seat is one vendor's
  marks: string[] // folders whose added files are marked at the run's end, relative to the top
}

type Paths = { inputs: string[]; outputs: string[]; makes: string[] }

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {})

// The kit's names: a task's args, and a wave's with a list of tasks.
export function pathsOf(args: unknown): Paths {
  const a = obj(args)
  const p: Paths = { inputs: [], outputs: [], makes: [] }
  const each = [a, ...(Array.isArray(a.tasks) ? a.tasks.map(obj) : [])]
  for (const t of each) {
    if (str(t.briefPath)) p.inputs.push(t.briefPath)
    if (str(t.reportPath)) p.outputs.push(t.reportPath)
  }
  for (const k of ['workDir', 'scratchRoot']) if (str(a[k])) p.makes.push(a[k] as string)
  return p
}

// The nearest folder that exists at or above a path.
function nearest(p: string): string | null {
  let at = path.resolve(p)
  for (;;) {
    if (fs.existsSync(at)) return at
    const up = path.dirname(at)
    if (up === at) return null
    at = up
  }
}
const creatable = (dir: string): boolean => {
  const n = nearest(dir)
  return n !== null && fs.statSync(n).isDirectory()
}

const rulesOf = (map: SeatMap): Array<[string, SeatRule]> => [['default', map.default ?? { seat: 'claude' }], ...Object.entries(map.rules ?? {})]

// Async only for the checkout: whether its owner lives is asked of the owner's pipe.
export async function preflight(o: Launch, g: Guard): Promise<Checked> {
  const now = (g.now ?? Date.now)()
  const reasons: string[] = []
  const a = obj(o.args)

  if (!fs.existsSync(o.script)) reasons.push(`the script does not exist: ${o.script}`)
  if (!Number.isInteger(o.cap) || o.cap < 1) reasons.push('the cap on paid attempts must be a whole number of 1 or more')

  // ---------- seats, settled once for the whole run ----------
  let seatMap = o.seatMap
  let codex: Room | null = null
  let fallback = false
  if (rulesOf(seatMap).some(([, r]) => r.seat === 'codex')) {
    const s = seatMap.codex ?? {}
    codex = codexRoom(g.codexLimits(), now, { fiveHourMax: s.fiveHourMax ?? ROOM_DEFAULTS.fiveHourMax, weeklyMax: s.weeklyMax ?? ROOM_DEFAULTS.weeklyMax, maxAgeHours: s.maxAgeHours ?? ROOM_DEFAULTS.maxAgeHours })
    if (!codex.ok) {
      const to = s.fallback
      if (to) {
        fallback = true
        const swap = (r: SeatRule): SeatRule => (r.seat === 'codex' ? to : r)
        seatMap = { ...seatMap, default: seatMap.default ? swap(seatMap.default) : undefined, rules: Object.fromEntries(Object.entries(seatMap.rules ?? {}).map(([k, r]) => [k, swap(r)])) }
      } else reasons.push(`${codex.why}, and the seat map names no fallback for Codex's seats`)
    }
  }
  const rules = rulesOf(seatMap)
  for (const [name, r] of rules) {
    if (!o.seatNames.includes(r.seat)) {
      reasons.push(`the seat map's rule "${name}" names a seat that does not exist: "${r.seat}"`)
      continue
    }
    // A script written for Claude names a Claude model and effort for each call, and a Claude rule
    // may leave them to it. Any other seat ignores the script's model, so its rule must say both,
    // or the seat would run on whatever that vendor's own settings default to.
    if (r.seat !== 'claude' && (!str(r.model) || !str(r.effort))) reasons.push(`the seat map's rule "${name}" gives a seat to "${r.seat}" without naming both a model and an effort`)
  }
  for (const seat of new Set(rules.map(([, r]) => r.seat))) {
    if (o.seatNames.includes(seat) && g.cli(seat) === null) reasons.push(`the "${seat}" command-line program was not found on PATH`)
  }
  const sameVendor = new Set(rules.map(([, r]) => r.seat)).size === 1

  // ---------- the checkout ----------
  const found = git(o.cwd, ['rev-parse', '--show-toplevel'])
  const top = found.ok && found.out ? path.resolve(found.out) : null
  let head: string | null = null
  let branch: string | null = null
  if (!top) reasons.push(`the worked folder is not a git checkout: ${o.cwd}`)
  else {
    const held = await heldReason(g.data, top)
    if (held) reasons.push(held)
    const status = git(top, ['status', '--porcelain'])
    if (!status.ok) reasons.push(`git status failed: ${status.out}`)
    else if (status.out) reasons.push(`the tree is not clean: ${status.out.split('\n').length} path(s) changed or untracked, the first "${status.out.split('\n')[0]?.trim()}"`)
    const h = git(top, ['rev-parse', 'HEAD'])
    head = h.ok ? h.out : null
    const b = git(top, ['branch', '--show-current'])
    branch = b.ok ? b.out : null
    if (str(a.branch) && a.branch !== branch) reasons.push(`the args expect branch "${a.branch}" and the checkout is on "${branch ?? 'no branch'}"`)
    // A task already built by hand names the head it left; otherwise the run starts at its base.
    const expected = str(obj(a.implemented).head) ? (obj(a.implemented).head as string) : str(a.base) ? a.base : null
    if (expected && head && !head.startsWith(expected) && !expected.startsWith(head)) reasons.push(`the args expect HEAD ${expected.slice(0, 12)} and the checkout is at ${head.slice(0, 12)}`)
  }

  // ---------- paths ----------
  const p = pathsOf(o.args)
  for (const f of p.inputs) if (!fs.existsSync(f)) reasons.push(`an input does not exist: ${f}`)
  for (const f of p.outputs) if (!creatable(path.dirname(f))) reasons.push(`an output's folder cannot be made: ${path.dirname(f)}`)
  const inside = [...p.makes, o.runDir]
  for (const d of inside) {
    if (!top) continue
    if (!within(top, d)) reasons.push(`a folder the run writes to is outside the worked repo: ${d}`)
    else if (!git(top, ['check-ignore', '-q', '--', path.relative(top, path.resolve(d)) || '.']).ok) reasons.push(`a folder the run writes to is not ignored by git: ${d}`)
    else if (!creatable(d)) reasons.push(`a folder the run writes to cannot be made: ${d}`)
  }
  if (!reasons.length) for (const d of p.makes) fs.mkdirSync(d, { recursive: true })

  const marks = top ? [...new Set([...p.makes, o.runDir].filter((d) => within(top, d)).map((d) => path.relative(top, path.resolve(d)).replace(/\\/g, '/')))] : []
  return { reasons, top, head, branch, seatMap, codex, fallback, sameVendor, marks }
}

export type Added = { path: string; mark: 'work' | 'scripts' | null }

// Every file the run's commits added, with a mark on any under a work folder or under scripts/.
// It reports and does not rule. Null when git could not say.
export function addedFiles(top: string, from: string, marks: string[]): { to: string; files: Added[] } | null {
  const to = git(top, ['rev-parse', 'HEAD'])
  if (!to.ok) return null
  if (to.out === from) return { to: to.out, files: [] }
  const diff = git(top, ['diff', '--name-only', '--diff-filter=A', from, to.out])
  if (!diff.ok) return null
  const files = diff.out.split('\n').filter(Boolean).map((f): Added => ({
    path: f,
    mark: marks.some((m) => f === m || f.startsWith(`${m}/`)) ? 'work' : f.startsWith('scripts/') ? 'scripts' : null,
  }))
  return { to: to.out, files }
}
