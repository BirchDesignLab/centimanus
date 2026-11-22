import { reduce } from './reduce.ts'
import type { Digest, DigestProject, DigestSession, HookEvent, Need, SessionState } from './types.ts'
import { PERMISSION_GRACE_MS, QUEUED_GRACE_MS } from './view.ts'

export interface DigestEvent {
  at: number
  session: string
  payload: HookEvent
}

export interface DigestOptions {
  since: number | null
  now: number
  // The session's project and title as the inbox shows them, or null when it has no place there.
  sessionOf: (id: string) => { project: string; title: string; firstEventAt: number } | null
}

// What changed while the inbox page was not in front, counted as the inbox would have shown it.
//
// Each session's events are replayed through the reducer, and the needs it raises are counted: the
// reducer is the one set of rules, so a question that arrives as two events counts once, and a Stop
// that leaves an agent running is not a turn ended. A permission counts only if it stood, and a turn ended only if it was held as long as the inbox holds one.
// `events` are the journal rows after `since`, oldest first. With no `since` the page has never been
// looked at and the digest is empty.
export function digest(events: readonly DigestEvent[], o: DigestOptions): Digest {
  const out: Digest = { since: o.since, until: o.now, totals: { failures: 0, stops: 0, turnsEnded: 0, started: 0, ended: 0, projects: 0, sessions: 0 }, projects: [] }
  if (o.since === null) return out

  const bySession = new Map<string, DigestEvent[]>()
  for (const e of events) {
    const list = bySession.get(e.session)
    if (list) list.push(e)
    else bySession.set(e.session, [e])
  }

  const byProject = new Map<string, DigestProject>()
  for (const [id, list] of bySession) {
    const known = o.sessionOf(id)
    if (!known) continue
    const r = replay(list, o.now)
    const session: DigestSession = {
      id,
      title: known.title,
      failures: r.failures,
      stops: r.stops,
      turnsEnded: r.turnsEnded,
      started: known.firstEventAt > o.since,
      ended: r.ended,
    }
    if (!session.failures && !session.stops && !session.turnsEnded && !session.started && !session.ended) continue
    let project = byProject.get(known.project)
    if (!project) {
      project = { project: known.project, failures: 0, stops: 0, turnsEnded: 0, started: 0, ended: 0, sessions: [] }
      byProject.set(known.project, project)
    }
    project.sessions.push(session)
    project.failures += session.failures
    project.stops += session.stops
    project.turnsEnded += session.turnsEnded
    project.started += session.started ? 1 : 0
    project.ended += session.ended ? 1 : 0
  }

  const projects = [...byProject.values()]
  for (const p of projects) p.sessions.sort((a, b) => b.failures - a.failures || b.stops - a.stops || b.turnsEnded - a.turnsEnded || a.title.localeCompare(b.title))
  projects.sort((a, b) => b.failures - a.failures || b.stops - a.stops || b.turnsEnded - a.turnsEnded || a.project.localeCompare(b.project))
  out.projects = projects
  for (const p of projects) {
    out.totals.failures += p.failures
    out.totals.stops += p.stops
    out.totals.turnsEnded += p.turnsEnded
    out.totals.started += p.started
    out.totals.ended += p.ended
    out.totals.sessions += p.sessions.length
  }
  out.totals.projects = projects.length
  return out
}

function replay(events: readonly DigestEvent[], now: number): { failures: number; stops: number; turnsEnded: number; ended: boolean } {
  let state: SessionState | undefined
  let failures = 0
  let stops = 0
  let turnsEnded = 0
  // A permission raised in the window, not yet known to have stood.
  let permission: { since: number; stood: boolean } | null = null

  // A turn ended in the window, not yet known to have been held long enough to show.
  let turn: { since: number } | null = null

  const settleTurn = (at: number, ended: boolean): void => {
    if (turn && (ended || at - turn.since >= QUEUED_GRACE_MS)) turnsEnded += 1
    turn = null
  }
  const settle = (at: number): void => {
    if (permission && (permission.stood || at - permission.since >= PERMISSION_GRACE_MS)) stops += 1
    permission = null
  }

  for (const e of events) {
    const before: Need | null = state?.need ?? null
    state = reduce(state, e.payload, e.at)
    const need = state.need

    if (permission) {
      if (need && need.kind === 'permission' && need.since === permission.since) {
        if (need.provisional === false) permission.stood = true
      } else settle(e.at)
    }

    if (turn && !(need && need.kind === 'turn_end' && need.since === turn.since)) settleTurn(e.at, state.ended)

    if (!need || need.since !== e.at || (before && before.since === e.at && before.kind === need.kind)) continue
    if (need.kind === 'turn_end') turn = { since: need.since }
    else if (need.kind === 'failure') failures += 1
    else if (need.kind === 'question' || need.kind === 'plan') stops += 1
    else if (need.kind === 'permission') permission = { since: need.since, stood: need.provisional === false }
  }
  // Still standing: it stood if it has been there that long.
  if (permission) settle(now)
  settleTurn(now, state?.ended ?? false)
  return { failures, stops, turnsEnded, ended: state?.ended ?? false }
}
