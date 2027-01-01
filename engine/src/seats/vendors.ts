// What each vendor is and can: one row a vendor (#124). The rest of the engine asks the row and never
// compares with a vendor's name; engine/test/vendors.test.ts holds every file to that and names the few
// that may. How a vendor's program is started and read is its adapter's own (claude.ts, codex.ts).
//
// It imports nothing that reads a row back, so the rows are there whichever file loads first.

import type { Fallback, SeatRule } from '../runtime.ts'
import { claudeEffort, codexEffort } from './effort.ts'
import type { ProcResult } from './proc.ts'
import type { Budget, Refusal } from './room.ts'
import { CLAUDE_BRIEF_EFFORT, CLAUDE_BUILD, CLAUDE_FALLBACK, CLAUDE_MODEL, CLAUDE_SEAT, CLAUDE_TIERS, CODEX_BUILD, CODEX_EFFORT, CODEX_FALLBACK, CODEX_HEAD_SEAT, CODEX_MODEL, CODEX_REVIEW_SEAT, CODEX_TIERS, PING_MODEL, MODEL_TIERS } from './tiers.ts'
import type { TierModels, ModelTier } from './tiers.ts'

export type VendorRow = {
  name: string // as it is printed
  program: string // on PATH; a seat of this vendor has the same name, and its program is found by it
  signIn: {
    ask: string[] // what the program is asked, which costs nothing, to learn whether it is signed in
    env: string[] // the agent variables it is given for that
    // Whether the answer says signed in; null when it says neither. It may throw on one it cannot read.
    says: (r: ProcResult) => boolean | null
    // A variable that signs a call in by itself, in this process or set for the user (room.ts). Null: none.
    token: string | null
    login: string // the command a person signs in with
    check: string // and the one that shows whether they are
  }
  // How its windows are read. `live`: its account is asked, free, whenever they are looked at, so figures
  // that are not known, or too old, are a no at a launch and for a hold. `last call`: only a call shows
  // them, so what the last one left is gone by, and figures that are not known let the next one start.
  room: 'live' | 'last call'
  // An account of its may have a weekly window and no five-hour one. Only the printed `room` line reads it
  // (room.ts): a launch and a hold take a weekly window alone from any live vendor, whatever this says.
  weeklyAlone: boolean
  budget: Budget // the defaults, under limits.json and a run's own seat map
  effort: (model: string | undefined, effort: string | undefined) => string | undefined // as its program is given it
  scriptModel: boolean // takes the model a script asks for when the seat's rule names none
  commitsInWorktree: boolean // its seat can commit in a linked worktree; where not, the engine does (seatcommit.ts)
  readOnlyRuns: boolean // its read-only seat can still run a command, one that writes nothing
  web: string // what a seat that reads the web reads it with
  // A call refused for usage, so that nothing ran.
  wall: {
    is: (r: Refusal) => boolean
    reset: (r: Refusal) => number | null // the reset the refusal itself names, ms
    clock: (r: Refusal) => { hour: number; minute: number } | null // or the time of day in its words
  }
  // What its program says of a call. What it does not say is null in the books: not known, not zero.
  // Only a test reads `dollars` and `context`: the books take what the call itself said.
  reports: { dollars: boolean; refusals: boolean; context: boolean }
  tiers: TierModels // which of its models fills each tier (tiers.ts)
  // The models the engine names for it by itself (tiers.ts). A rule with no model leaves it to the kit;
  // one that names a tier is filled from `tiers`.
  // `review` and `headCheck` are read of Codex's row alone (defaults.ts).
  models: {
    build: SeatRule
    review: SeatRule
    headCheck: SeatRule
    brief: { model: string; effort: string }
    // Where its seats go for the rest of a run when it has no room and --fallback asked for that (#102): in a
    // kit script, and in a brief. --fallback writes it in the seat map, and from there on only the map is read.
    fallback: { kit: Fallback; brief: Fallback }
    ping: string | null // the small paid call that brings its figures up to date (claudeping.ts). Null: none.
  }
}

// Claude's sign-in for unattended jobs (`claude setup-token`).
export const CLAUDE_TOKEN = 'CLAUDE_CODE_OAUTH_TOKEN'

// `signIn`: scripts/probes/signin-status.mjs, 12-17-26. Both CLIs document exit 0 for signed in. Exit 1
// can also be a broken check. Only the captured signed-out replies say signed out.
//
// `budget`: the reserves are from 12-14-26 (window-costs.mjs and Codex's own figures that day). Codex on
// the 20 dollar plan: a session moved its five-hour window 4 points at the median, 21 at the
// ninetieth percentile, 46 at most; a day of them moved the weekly 36. Claude on the Max plan: a
// call moved the five-hour window 0 to 2 points, one of 53 moved it 14.
const ROWS = {
  claude: {
    name: 'Claude',
    program: 'claude',
    signIn: {
      ask: ['auth', 'status'],
      env: [],
      says: (r) => {
        const status = JSON.parse(r.stdout)
        if (r.code === 0 && status?.loggedIn === true) return true
        return r.code === 1 && status?.loggedIn === false ? false : null
      },
      token: CLAUDE_TOKEN,
      login: 'claude auth login',
      check: 'claude auth status',
    },
    room: 'last call',
    weeklyAlone: false,
    budget: { fiveHourMax: 90, weeklyMax: 90, reserve: 3, weeklyReserve: 1, pingAfterMin: 60 },
    effort: claudeEffort,
    scriptModel: true,
    commitsInWorktree: true,
    readOnlyRuns: false,
    web: 'WebFetch and WebSearch, with Read, Glob and Grep, and no Bash, Edit or Write',
    // By the seat's `wall`, which claude.ts sets from a `rate_limit_event` whose status is "rejected"
    // (documented: the Agent SDK TypeScript reference, SDKRateLimitEvent; not captured). Its words are
    // not read: none are documented.
    wall: { is: (r) => r.wall !== undefined, reset: (r) => r.wall?.until ?? null, clock: () => null },
    reports: { dollars: true, refusals: true, context: true },
    tiers: CLAUDE_TIERS,
    models: { build: CLAUDE_BUILD, review: CLAUDE_SEAT, headCheck: CLAUDE_SEAT, brief: { model: CLAUDE_MODEL, effort: CLAUDE_BRIEF_EFFORT }, fallback: { kit: CODEX_FALLBACK, brief: { seat: 'codex', model: CODEX_MODEL, effort: CODEX_EFFORT } }, ping: PING_MODEL },
  },
  codex: {
    name: 'Codex',
    program: 'codex',
    signIn: {
      ask: ['login', 'status'],
      env: ['CODEX_HOME'],
      says: (r) => {
        if (r.code === 0) return true
        return r.code === 1 && /^Not logged in\r?$/m.test(r.stderr) ? false : null
      },
      token: null,
      login: 'codex login',
      check: 'codex login status',
    },
    room: 'live',
    weeklyAlone: true,
    budget: { fiveHourMax: 90, weeklyMax: 90, reserve: 20, weeklyReserve: 3 },
    effort: (_model, effort) => codexEffort(effort),
    scriptModel: false,
    commitsInWorktree: false,
    readOnlyRuns: true,
    web: "Codex's live web search, read-only sandbox",
    // By its own words when the account's window is used up, from a real run's journal (12-14-26):
    // "You've hit your usage limit. Upgrade to Pro (...), visit ... to purchase more credits or try
    // again at 2:20 PM."
    wall: {
      is: (r) => typeof r.error === 'string' && /usage limit/i.test(r.error),
      reset: () => null,
      clock: (r) => {
        const m = /try again at (\d{1,2}):(\d{2})\s*([AP]M)/i.exec(r.error ?? '')
        return m && { hour: (Number(m[1]) % 12) + (/p/i.test(m[3] as string) ? 12 : 0), minute: Number(m[2]) }
      },
    },
    reports: { dollars: false, refusals: false, context: true },
    tiers: CODEX_TIERS,
    models: { build: CODEX_BUILD, review: CODEX_REVIEW_SEAT, headCheck: CODEX_HEAD_SEAT, brief: { model: CODEX_MODEL, effort: CODEX_EFFORT }, fallback: { kit: CLAUDE_FALLBACK, brief: CLAUDE_FALLBACK }, ping: null },
  },
} satisfies Record<string, VendorRow>

export type Vendor = keyof typeof ROWS
export const VENDORS: Record<Vendor, VendorRow> = ROWS
export const VENDOR_NAMES = Object.keys(ROWS) as Vendor[]
export const isVendor = (seat: unknown): seat is Vendor => typeof seat === 'string' && Object.hasOwn(ROWS, seat)
// Those whose account is asked live, by the row, and whether one is.
export type LiveVendor = { [V in Vendor]: (typeof ROWS)[V]['room'] extends 'live' ? V : never }[Vendor]
export const isLive = (vendor: Vendor): vendor is LiveVendor => VENDORS[vendor].room === 'live'
// The row of a seat by its name; null for one that is no vendor's, as a seat map may name.
export const rowOf = (seat: string): VendorRow | null => (isVendor(seat) ? VENDORS[seat] : null)
// A vendor's tiers in words, by their models or their own efforts: "probe and small x, build y, top z".
// A tier with none is left out.
export function tiersText(row: VendorRow, by: 'model' | 'effort'): string {
  const of = new Map<string, ModelTier[]>()
  for (const t of MODEL_TIERS) {
    const v = row.tiers[t][by]
    if (v) of.set(v, [...(of.get(v) ?? []), t])
  }
  return [...of].map(([v, tiers]) => `${tiers.join(' and ')} ${v}`).join(', ')
}

// Whose seat a call has when no rule of the seat map says.
export const DEFAULT_VENDOR: Vendor = 'claude'
