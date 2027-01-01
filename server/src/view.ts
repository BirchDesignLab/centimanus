import type { SessionCost } from './cost.ts'
import { threadTitle } from './reduce.ts'
import { firstLine, projectOf } from './text.ts'
import type { DesktopInfo, Detail, Group, Inbox, Need, Row, RunSummary, SessionState, TrailCounts, TrailItem } from './types.ts'

// A permission request this young may still be answered by the host itself (an allow rule, a
// click that was already on its way). Claude Code's own "permission_prompt" notice waits about
// six seconds for the same reason.
export const PERMISSION_GRACE_MS = 6500
// A headless run ends its session a moment after its last turn. Do not flash it as "your move".
export const HEADLESS_GRACE_MS = 4000
// A prompt queued in the desktop app is sent as the turn ends: 314, 360 and 1115 ms after Stop in
// three real captures. Hold "your move" longer than that, so the row does not flash and no alert fires.
export const QUEUED_GRACE_MS = 2500
export const QUIET_WINDOW_MS = 48 * 3600_000
// A session that was active this recently is not put away with the old ones, seen or not. Active
// means something was said, by the developer or the session: the desktop app closing ends every
// open session at once (seen 11-22-26) and says nothing about any of them.
export const RECENT_WINDOW_MS = 6 * 3600_000
// An engine run touches its checkout's lock every ten seconds. A run that says it is working
// whose last touch is this old is not running.
export const ENGINE_GONE_MS = 60_000
// A Codex lane's journaled facts include every tool call it makes. One that never said its task
// was complete and has had none for this long is not running: its process ended (killed, or the
// machine slept) without a word. The longest gap between facts in 59 real rollouts was 155
// seconds (scripts/probes/codex-rollouts.mjs, 12-16-26); this leaves room for a long think.
export const CODEX_GONE_MS = 20 * 60_000

// A need on a Codex thread this old no longer asks: a rollout cannot say that the reply was read in
// the Codex app, so the row would ask for as long as it is shown.
export const CODEX_NEED_MS = 24 * 3600_000
// A lane's need is read by whoever started it, and ages out too: after the three days that were once
// all the loop looked back over.
export const CODEX_LANE_NEED_MS = 72 * 3600_000
// Said under a thread's question while its turn goes on: Codex does not stop for one.
const GOES_ON = 'Codex goes on working while this waits.'

// What the helpers a thread started add to its row: how many are at work, and their tokens (null
// when none of them has counted any).
export interface Agents {
  open: number
  tokens: number | null
}

export interface ViewContext {
  now: number
  desktop: (sessionId: string) => DesktopInfo | null
  // False when no desktop record could be read at all: then every session is treated as the developer's own.
  desktopKnown: boolean
  // What a session's transcripts add up to, supplied by the server. Absent: nothing is known.
  cost?: (transcriptPath: string | null) => SessionCost | null
  // A session's workflow runs, newest first, supplied by the server. Absent: nothing is known.
  runs?: (sessionId: string) => RunSummary[]
  // When an engine run's owner last touched its checkout's lock, read from the lock's own text.
  // Null: no lock names that run. Absent: nothing is known, and a run is taken at its word.
  engineTouch?: (runId: string) => number | null
  // The session ids that engine runs' seats ran under. buildInbox works it out from the states.
  claimed?: ReadonlySet<string>
  // The Codex threads whose rollouts are not yet read whole since the server started, supplied by the
  // loop that reads them. They have no row and count for nothing.
  unread?: ReadonlySet<string>
  // The engine runs that a later run came after in the same checkout. buildInbox works it out
  // from the states.
  followed?: ReadonlySet<string>
  // The helpers of each Codex thread, by the parent's id. buildInbox works it out from the states.
  agents?: ReadonlyMap<string, Agents>
  // Which repository a folder is in, and which of its worktrees, supplied by the server (repo.ts).
  // Absent, or null for a folder: nothing is known, and the folder's own name is the project.
  repo?: (cwd: string) => { project: string; worktree: string | null } | null
}

const ORDER: Group[] = ['needs', 'move', 'working', 'runs', 'recent', 'quiet']

// Where a session sits in the inbox right now, or null when it has no place in it.
//
// needs:   an agent is stopped until the developer acts (permission, question, plan, failure).
// move:    a turn ended and the developer has not looked since.
// working: one of the developer's sessions, mid-turn.
// runs:    a session nobody opened by hand (a headless run), mid-turn.
// recent:  nothing to do, and its last event was within six hours.
// quiet:   snoozed, or still for longer than that.
export function toRow(s: SessionState, c: ViewContext): Row | null {
  if (s.forgottenAt || c.unread?.has(s.id)) return null
  const d = c.desktop(s.id)
  if (d?.archived) return null
  const run = s.engine
  // A seat of an engine run that reported through its own hooks is shown under the run, whichever
  // was heard of first.
  if (!run && c.claimed?.has(s.id)) return null
  const lane = s.codex ?? null
  // A thread that another thread started as its helper is counted on its parent's row.
  if (lane?.parent) return null
  const thread = lane?.thread === true
  // A run the engine started is the developer's own, whatever the desktop app knows. So is a Codex
  // lane: someone started it by hand, and it reports nowhere else.
  const firstClass = run !== null || lane !== null || d !== null || !c.desktopKnown

  let need: Need | null = s.need
  let pending = false
  // Alive is a fact that can be checked: a run that never said it ended, whose owner has stopped
  // touching the lock, is not running. It is not taken over, so it needs the developer.
  const gone = engineGone(s, c)
  const laneGone = codexGone(s, c)
  const notRunning = gone !== null || laneGone
  if (gone) need = gone
  // A run that another came after in the same checkout is not waiting for the developer: whoever
  // started the next one read what this one came to. It keeps its row, with what it ended on.
  if (need && run && c.followed?.has(s.id)) need = null
  if (need && lane && c.now - need.since >= (thread ? CODEX_NEED_MS : CODEX_LANE_NEED_MS)) need = null
  if (need && need.kind === 'permission' && need.provisional && c.now - need.since < PERMISSION_GRACE_MS) {
    need = null
    pending = true
  }
  // A headless run that finished: whoever launched it reads the result, not the developer.
  if (need && !firstClass && s.ended) need = null
  // A turn that only just ended may not be the developer's yet: see the two graces above.
  if (need && need.kind === 'turn_end' && !s.ended && c.now - need.since < (firstClass ? QUEUED_GRACE_MS : HEADLESS_GRACE_MS)) {
    need = null
    pending = true
  }

  const snoozed = s.snoozeUntil > c.now
  // Seen: marked here, or the session was on screen in the desktop app after the need arose.
  const seen = need ? need.since <= Math.max(s.seenAt, d?.focusedAt ?? 0) : false
  const working = !s.ended && !notRunning && (s.status === 'working' || pending)

  // When something was last said in it, by either side. Zero: nothing was, as far as the journal knows.
  const said = Math.max(s.lastPromptAt, s.lastMessageAt)
  let group: Group
  if (need && !snoozed && need.kind !== 'turn_end') group = 'needs'
  else if (need && !snoozed && !seen) group = 'move'
  else if (working) group = firstClass ? 'working' : 'runs'
  else if (firstClass && c.now - s.lastEventAt < QUIET_WINDOW_MS) group = !snoozed && said > 0 && c.now - said < RECENT_WINDOW_MS ? 'recent' : 'quiet'
  else return null

  const at = d?.cwd ?? s.cwd
  const known = at ? (c.repo?.(at) ?? null) : null
  // A lane's worktree is often gone once its work merged: the repository its roots named stands in.
  const fallback = lane?.repo ? { project: lane.repo, branch: lane.branch ?? projectOf(at).project } : projectOf(at)
  const { project, branch } = known ? { project: known.project, branch: known.worktree } : fallback
  const title = d?.title || s.title || (s.lastPrompt ? firstLine(s.lastPrompt, 64) : '') || `Session in ${project}`
  const shown = group === 'needs' || group === 'move' ? need : null

  let headline: string
  let since: number
  if (shown) {
    headline = shown.headline
    since = shown.since
  } else if (run && group === 'working') {
    // Which task and seat is at work, from the run's own journal.
    const seats = run.calls.map((k) => k.label).join(', ')
    headline = seats ? `${run.task !== null ? `Task ${run.task}: ` : ''}${seats} at work` : run.attempts ? `${run.task !== null ? `Task ${run.task}: ` : ''}between seats` : 'Starting'
    since = s.turnStartedAt || s.firstEventAt
  } else if (lane && group === 'working') {
    // A thread's facts name a tool once it has finished; a lane's, when it was called.
    if (thread) headline = lane.tool ? `Last ran: ${lane.tool}` : (threadTitle(s.lastPrompt ?? '', 160) ?? '')
    else headline = lane.tool ? `Running: ${lane.tool}` : 'Starting'
    since = s.turnStartedAt || s.firstEventAt
  } else if (lane && laneGone) {
    headline = thread ? 'Nothing heard for a while in the middle of a turn. Codex may be closed, or waiting for your approval.' : 'Not running: Codex went still without finishing its task'
    since = s.lastEventAt
  } else if (group === 'working' || group === 'runs') {
    headline = s.lastPrompt ? firstLine(s.lastPrompt, 160) : ''
    since = s.turnStartedAt || s.firstEventAt
  } else {
    headline = s.lastMessage ? firstLine(s.lastMessage, 160) : !s.lastPrompt ? '' : thread ? (threadTitle(s.lastPrompt, 160) ?? '') : firstLine(s.lastPrompt, 160)
    since = s.lastMessageAt || s.lastEventAt
  }

  const agents = thread ? c.agents?.get(s.id) : undefined
  // A thread's tokens are its own and its helpers'.
  const counted = thread ? [lane?.tokens ?? null, agents?.tokens ?? null].filter((n) => n !== null) : []
  const tokens = thread ? (counted.length ? counted.reduce((a, b) => a + b, 0) : null) : (c.cost?.(s.transcriptPath)?.tokens ?? null)

  return {
    id: s.id,
    title,
    project,
    branch,
    cwd: d?.cwd ?? s.cwd,
    group,
    kind: need ? need.kind : null,
    headline,
    ask: shown?.ask ?? null,
    tool: shown?.tool ?? null,
    since,
    seen,
    snoozeUntil: snoozed ? s.snoozeUntil : 0,
    status: s.status,
    lastEventAt: s.lastEventAt,
    lastEvent: s.lastEvent,
    turnStartedAt: s.turnStartedAt,
    subagents: thread ? (agents?.open ?? 0) : s.subagents,
    background: s.background.length,
    ended: s.ended,
    firstClass,
    link: d?.link ?? null,
    tokens,
    codex: lane ? { model: s.model, effort: lane.effort, notRunning: laneGone } : null,
    engine: run ? { script: run.script, how: run.how, next: run.next, what: run.what, stopPoint: run.stopPoint, followed: c.followed?.has(s.id) ?? false, notRunning, task: run.task, seats: run.calls.map((k) => k.label), attempts: run.attempts, cap: run.cap, then: run.then } : null,
  }
}

function compare(a: Row, b: Row): number {
  if (a.group !== b.group) return ORDER.indexOf(a.group) - ORDER.indexOf(b.group)
  // Unseen first, then whoever has waited longest. A new arrival joins the end of its group, so
  // the rows already there stay where the eye (and the pointer) left them.
  if (a.group === 'needs') return Number(a.seen) - Number(b.seen) || a.since - b.since
  if (a.group === 'move') return a.since - b.since
  // Steady while a turn runs: rows do not hop about on every heartbeat.
  if (a.group === 'working' || a.group === 'runs') return b.since - a.since || a.id.localeCompare(b.id)
  return b.lastEventAt - a.lastEventAt
}

// The need an engine run raises when it never said it ended and its owner has stopped touching
// the checkout's lock, or null. With no lock that names the run, its own last line stands in for
// the touch. With nothing known of locks at all, a run is taken at its word.
export function engineGone(s: SessionState, c: ViewContext): Need | null {
  const run = s.engine
  if (!run || s.ended || !c.engineTouch) return null
  const last = c.engineTouch(s.id) ?? s.lastEventAt
  if (c.now - last < ENGINE_GONE_MS) return null
  const started = run.calls.filter((k) => k.started).map((k) => k.label)
  const reserved = run.calls.filter((k) => !k.started).map((k) => k.label)
  const detail = [
    'The engine stopped without ending this run. It is not taken over or resumed.',
    started.length ? `Started and never ended, so it or a command it started may still be running: ${started.join(', ')}.` : '',
    reserved.length ? `Reserved and never started, so it may have run: ${reserved.join(', ')}.` : '',
    `To see what it left and give the checkout back: npm run engine -- clear ${s.id}`,
  ].filter(Boolean).join('\n')
  return { kind: 'failure', since: last + ENGINE_GONE_MS, headline: 'Not running: the engine stopped without ending this run', detail, agent: null }
}

// A Codex lane or thread in a turn that has said nothing for CODEX_GONE_MS. A thread between turns
// is waiting for the developer, however long.
export function codexGone(s: SessionState, c: Pick<ViewContext, 'now'>): boolean {
  return !!s.codex?.open && c.now - s.lastEventAt >= CODEX_GONE_MS
}

// Each thread's helpers: the ones at work now, and what all of them have counted. Direct helpers
// only (a helper of a helper was never captured). The reducer sees one session at a time, so this is
// worked out here, over all of them.
export function agentsOf(states: Iterable<SessionState>, now: number, unread?: ReadonlySet<string>): Map<string, Agents> {
  const out = new Map<string, Agents>()
  for (const s of states) {
    const parent = s.codex?.parent
    if (!parent || unread?.has(s.id)) continue
    const a = out.get(parent) ?? { open: 0, tokens: null }
    if (s.codex?.open && !codexGone(s, { now })) a.open += 1
    const tokens = s.codex?.tokens ?? null
    if (tokens !== null) a.tokens = (a.tokens ?? 0) + tokens
    out.set(parent, a)
  }
  return out
}

// Every session id that an engine run's seats ran under. The reducer sees one session at a time,
// so which hook sessions belong to a run is worked out here, over all of them.
export function claimedBy(states: Iterable<SessionState>): Set<string> {
  const out = new Set<string>()
  for (const s of states) for (const id of s.engine?.sessions ?? []) out.add(id)
  return out
}

// Every engine run that a later run came after in the same checkout. A checkout has one owner at
// a time, so a later start there means this run was over and someone went on from it: a run that
// continues it, a new wave, or the same launch mended. Worked out here, over all of them, as the
// reducer sees one run at a time. A launch that was refused (`precondition`) never ran: it goes on
// from nobody.
export function followedBy(states: Iterable<SessionState>): Set<string> {
  const where = (s: SessionState): string => (s.cwd ?? '').replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase()
  const runs = [...states].filter((s) => s.engine && s.cwd)
  const newest = new Map<string, number>()
  for (const s of runs) if (s.engine?.how !== 'precondition') newest.set(where(s), Math.max(newest.get(where(s)) ?? 0, s.firstEventAt))
  return new Set(runs.filter((s) => s.firstEventAt < (newest.get(where(s)) ?? 0)).map((s) => s.id))
}

export function buildInbox(states: Iterable<SessionState>, given: ViewContext, revision: number): Inbox {
  const all = [...states]
  const c: ViewContext = { ...given, claimed: given.claimed ?? claimedBy(all), followed: given.followed ?? followedBy(all), agents: given.agents ?? agentsOf(all, given.now, given.unread) }
  const rows: Row[] = []
  for (const s of all) {
    const row = toRow(s, c)
    if (row) rows.push(row)
  }
  rows.sort(compare)
  const counts = { needs: 0, move: 0, working: 0, runs: 0, recent: 0, quiet: 0, unseen: 0 }
  for (const r of rows) {
    counts[r.group] += 1
    if ((r.group === 'needs' && !r.seen) || r.group === 'move') counts.unseen += 1
  }
  return { now: c.now, revision, desktopKnown: c.desktopKnown, counts, rows }
}

export function buildDetail(s: SessionState, c: ViewContext, trail: TrailItem[], trailCounts: TrailCounts = { you: 0, turn: 0, need: 0, agent: 0, tool: 0 }): Detail | null {
  // A forgotten or aged-out session, a run's own seat, a thread's helper or a thread not yet read
  // whole can still be opened by its address. A helper is first tried as it is, so that within two
  // days of its last word one at work or gone still reads so. Where that gives no row (older, or
  // forgotten), the second try takes the last word as heard now: a thread or helper that died in a
  // turn then reads as working.
  const own = s.codex?.parent ? { ...s, codex: { ...s.codex, parent: null } } : s
  const asked: ViewContext = { ...c, unread: undefined }
  const row = toRow(own, asked) ?? toRow({ ...own, forgottenAt: 0, lastEventAt: c.now }, { ...asked, desktopKnown: false, claimed: undefined })
  if (!row) return null
  let need = engineGone(s, c) ?? (row.group === 'needs' || row.group === 'move' || row.kind ? s.need : null)
  if (need?.kind === 'question' && s.codex?.thread && s.codex.open && !codexGone(s, c)) need = { ...need, detail: [need.detail, GOES_ON].filter(Boolean).join('\n\n') }
  return {
    row,
    need,
    lastPrompt: s.lastPrompt,
    lastPromptAt: s.lastPromptAt,
    lastMessage: s.lastMessage,
    lastMessageAt: s.lastMessageAt,
    permissionMode: s.permissionMode,
    model: s.model,
    transcriptPath: s.transcriptPath,
    turns: s.turns,
    events: s.events,
    firstEventAt: s.firstEventAt,
    background: s.background,
    trail,
    trailCounts,
    cost: c.cost?.(s.transcriptPath) ?? null,
    runs: c.runs?.(s.id) ?? [],
  }
}
