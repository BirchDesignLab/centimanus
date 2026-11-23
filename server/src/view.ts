import type { SessionCost } from './cost.ts'
import { firstLine, projectOf } from './text.ts'
import type { DesktopInfo, Detail, Group, Inbox, Row, RunSummary, SessionState, TrailCounts, TrailItem } from './types.ts'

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

export interface ViewContext {
  now: number
  desktop: (sessionId: string) => DesktopInfo | null
  // False when no desktop record could be read at all: then every session is treated as the developer's own.
  desktopKnown: boolean
  // What a session's transcripts add up to, supplied by the server. Absent: nothing is known.
  cost?: (transcriptPath: string | null) => SessionCost | null
  // A session's workflow runs, newest first, supplied by the server. Absent: nothing is known.
  runs?: (sessionId: string) => RunSummary[]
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
  if (s.forgottenAt) return null
  const d = c.desktop(s.id)
  if (d?.archived) return null
  const firstClass = d !== null || !c.desktopKnown

  let need = s.need
  let pending = false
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
  const working = !s.ended && (s.status === 'working' || pending)

  // When something was last said in it, by either side. Zero: nothing was, as far as the journal knows.
  const said = Math.max(s.lastPromptAt, s.lastMessageAt)
  let group: Group
  if (need && !snoozed && need.kind !== 'turn_end') group = 'needs'
  else if (need && !snoozed && !seen) group = 'move'
  else if (working) group = firstClass ? 'working' : 'runs'
  else if (firstClass && c.now - s.lastEventAt < QUIET_WINDOW_MS) group = !snoozed && said > 0 && c.now - said < RECENT_WINDOW_MS ? 'recent' : 'quiet'
  else return null

  const { project, branch } = projectOf(d?.cwd ?? s.cwd)
  const title = d?.title || s.title || (s.lastPrompt ? firstLine(s.lastPrompt, 64) : '') || `Session in ${project}`
  const shown = group === 'needs' || group === 'move' ? need : null

  let headline: string
  let since: number
  if (shown) {
    headline = shown.headline
    since = shown.since
  } else if (group === 'working' || group === 'runs') {
    headline = s.lastPrompt ? firstLine(s.lastPrompt, 160) : ''
    since = s.turnStartedAt || s.firstEventAt
  } else {
    headline = s.lastMessage ? firstLine(s.lastMessage, 160) : s.lastPrompt ? firstLine(s.lastPrompt, 160) : ''
    since = s.lastMessageAt || s.lastEventAt
  }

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
    subagents: s.subagents,
    background: s.background.length,
    ended: s.ended,
    firstClass,
    link: d?.link ?? null,
    tokens: c.cost?.(s.transcriptPath)?.tokens ?? null,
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

export function buildInbox(states: Iterable<SessionState>, c: ViewContext, revision: number): Inbox {
  const rows: Row[] = []
  for (const s of states) {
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
  // A forgotten or aged-out session can still be opened by its address.
  const row = toRow(s, c) ?? toRow({ ...s, forgottenAt: 0, lastEventAt: c.now }, { ...c, desktopKnown: false })
  if (!row) return null
  return {
    row,
    need: row.group === 'needs' || row.group === 'move' || row.kind ? s.need : null,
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
