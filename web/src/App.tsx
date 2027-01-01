import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Detail, Digest, Group, Inbox, Row, WireAnswer } from '../../server/src/types.ts'
import { act, getDetail, getInbox, getSince, getWire, postLooked } from './api.ts'
import type { Action } from './api.ts'
import { readAhead } from './build/aheadStore.ts'
import { BuildRows } from './build/BuildRows.tsx'
import { BuildSheet } from './build/BuildSheet.tsx'
import { PlanIn } from './build/PlanIn.tsx'
import { useBuilds } from './build/useBuilds.ts'
import { buildHash, buildKey, buildRoute } from './build/words.ts'
import { gather } from './gather.ts'
import { Room } from './Room.tsx'
import { Sheet } from './Sheet.tsx'
import { Since } from './Since.tsx'
import { ago } from './time.ts'
import { AsksGroup, OnTheWire, WireSheet, WireStrip } from './Wire.tsx'
import { calmWords, countingAsks, freshAsks, routeOf, rowNote, rowOfHand, waiting, wireRoute } from './wireWords.ts'
import { GROUPS, place, stateOf, tally, tokenCount } from './words.ts'

type Face = 'night' | 'day'
type Alerts = 'off' | 'stops' | 'all'

const FACES = ['night', 'day'] as const
const ALERTS = ['off', 'stops', 'all'] as const
const FOLDS = ['open', 'folded'] as const
const ALERT_WORDS: Record<Alerts, string> = { off: 'Alerts off', stops: 'Alerts: stops', all: 'Alerts: all' }
const ALERT_HELP: Record<Alerts, string> = {
  off: 'No desktop notifications. Click to be told when an agent needs you.',
  stops: 'A desktop notification when an agent needs you. Click to add finished turns too.',
  all: 'A desktop notification for agents that need you and for finished turns. Click to turn alerts off.',
}

function recall<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key)
    return allowed.includes(v as T) ? (v as T) : fallback
  } catch {
    return fallback
  }
}

function keep(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    // a preference that does not stick is not worth an error
  }
}

const cx = (...names: Array<string | false | null | undefined>): string => names.filter(Boolean).join(' ')

// What the address opens. It never carries a pairing key: that is pasted into the page.
const fromHash = (): string | null => routeOf(location.hash) ?? (buildRoute(location.hash.slice(2)) ? location.hash.slice(2) : null)

// The tab icon: three ruled lines, and a dot when something is unseen (warm for a stopped agent).
function icon(dot: 'stop' | 'move' | null): string {
  const mark = dot ? `<circle cx='24' cy='8' r='5.5' fill='${dot === 'stop' ? '%23c9a675' : '%23a3bd8f'}' stroke='%231c1a17' stroke-width='1.5'/>` : ''
  return `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='5' fill='%231c1a17'/%3E%3Cpath d='M9 10h14M9 16h14M9 22h8' stroke='%23a89f8f' stroke-width='2.4' stroke-linecap='round'/%3E${mark.replaceAll('<', '%3C').replaceAll('>', '%3E')}%3C/svg%3E`
}

export function App() {
  const [inbox, setInbox] = useState<Inbox | null>(null)
  const [lost, setLost] = useState(false)
  const [selected, setSelected] = useState<string | null>(fromHash)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [gone, setGone] = useState(false)
  const [digest, setDigest] = useState<Digest | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [face, setFace] = useState<Face>(() => recall('inbox.face', FACES, 'night'))
  const [alerts, setAlerts] = useState<Alerts>(() => recall('inbox.alerts', ALERTS, 'off'))
  // Every group folds to its heading and count, and the page remembers which. Background runs start folded.
  // The room folds too, and starts folded: its heading says in a line where each vendor stands.
  const [roomOpen, setRoomOpen] = useState(() => recall('inbox.fold.room', FOLDS, 'folded') === 'open')
  const [folded, setFolded] = useState<Record<string, boolean>>(() => {
    const out: Record<string, boolean> = {}
    for (const g of GROUPS) {
      const before = g.key === 'quiet' ? recall('inbox.quiet', FOLDS, 'open') : g.key === 'runs' ? 'folded' : 'open'
      out[g.key] = recall(`inbox.fold.${g.key}`, FOLDS, before) === 'folded'
    }
    return out
  })

  // The wire is fetched when the inbox says its number moved, on the slow poll (so its time stays
  // fresh) and after an answer, not on every notice. Only the newest fetch is kept.
  const [wire, setWire] = useState<WireAnswer | null>(null)
  const wireAsked = useRef(0)
  const loadWire = useCallback(async (): Promise<void> => {
    const mine = ++wireAsked.current
    try {
      const next = await getWire()
      if (mine === wireAsked.current) setWire(next)
    } catch {
      // what was last read stays: the inbox's own fetch says when the server is not reached
    }
  }, [])
  // The server's time of the first fetch: an ask older than it raises no alert.
  const openedAt = useRef<number | null>(null)
  const [asksFolded, setAsksFolded] = useState(() => recall('inbox.fold.asks', FOLDS, 'open') === 'folded')
  const foldAsks = (): void => {
    keep('inbox.fold.asks', asksFolded ? 'open' : 'folded')
    setAsksFolded(!asksFolded)
  }

  const load = useCallback(async (): Promise<void> => {
    void readAhead()
    try {
      const next = await getInbox()
      openedAt.current ??= next.now
      setInbox(next)
      setLost(false)
      setNow(Date.now())
    } catch {
      setLost(true)
    }
  }, [])

  // The server says when something changed; a slow poll covers what only time changes. Messages
  // within 150 ms of each other bring one fetch, not one each.
  useEffect(() => {
    void load()
    const changed = gather(() => void load(), 150)
    const source = new EventSource('/api/stream')
    source.onmessage = changed
    source.onerror = () => setLost(true)
    const poll = setInterval(() => {
      void load()
      void loadWire()
    }, 10_000)
    const tick = setInterval(() => setNow(Date.now()), 5000)
    const onShow = (): void => {
      if (document.hidden) return
      void load()
      void loadWire()
    }
    document.addEventListener('visibilitychange', onShow)
    return () => {
      source.close()
      changed.cancel()
      clearInterval(poll)
      clearInterval(tick)
      document.removeEventListener('visibilitychange', onShow)
    }
  }, [load, loadWire])

  const wireMoved = inbox?.wire
  useEffect(() => {
    void loadWire()
  }, [wireMoved, loadWire])

  // "Since you looked" is a record of the time away. It is fetched when the page loads and each time
  // it comes back to the front, never on stream messages or the poll. In front is the test the alerts
  // use. Leaving after five seconds or more in front says it was looked at; a shorter glance does not.
  const posting = useRef<Promise<unknown>>(Promise.resolve())
  // Counts the clears, so a digest asked for before one does not bring the strip back after it.
  const clears = useRef(0)
  useEffect(() => {
    const front = (): boolean => !document.hidden && document.hasFocus()
    let since: number | null = null
    const fetchDigest = (): void => {
      const asked = clears.current
      void posting.current
        .then(() => getSince())
        .then(
          (d) => {
            if (asked === clears.current) setDigest(d)
          },
          () => {},
        )
    }
    const arrive = (): void => {
      if (since !== null || !front()) return
      since = Date.now()
      fetchDigest()
    }
    const leave = (): void => {
      if (since === null || front()) return
      const long = Date.now() - since >= 5000
      since = null
      if (long) posting.current = postLooked().catch(() => {})
    }
    const change = (): void => {
      arrive()
      leave()
    }
    if (front()) arrive()
    else fetchDigest()
    document.addEventListener('visibilitychange', change)
    window.addEventListener('focus', change)
    window.addEventListener('blur', change)
    window.addEventListener('pagehide', leave)
    return () => {
      document.removeEventListener('visibilitychange', change)
      window.removeEventListener('focus', change)
      window.removeEventListener('blur', change)
      window.removeEventListener('pagehide', leave)
    }
  }, [])

  const clearSince = useCallback((): void => {
    clears.current += 1
    setDigest(null)
    posting.current = postLooked().catch(() => {})
  }, [])

  useEffect(() => {
    const onHash = (): void => setSelected(fromHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const select = useCallback((id: string | null): void => {
    if (id) location.hash = `/${id}`
    else if (location.hash) history.pushState(null, '', location.pathname + location.search)
    setSelected(id)
  }, [])

  const rows = useMemo(() => inbox?.rows ?? [], [inbox])
  // The wire's sheet, a build's, or else a session's.
  const onWire = wireRoute(selected)
  const onBuild = buildRoute(selected)
  const session = onWire || onBuild ? null : selected
  const builds = useBuilds(onBuild)
  const rowsNow = useRef<Row[]>(rows)
  rowsNow.current = rows
  const current = useMemo(() => rows.find((r) => r.id === selected) ?? null, [rows, selected])

  // The opened session, refreshed whenever anything changes.
  const revision = inbox?.revision
  useEffect(() => {
    if (!session) {
      setDetail(null)
      setGone(false)
      return
    }
    setDetail((d) => (d && d.row.id === session ? d : null))
    const abort = new AbortController()
    getDetail(session, abort.signal)
      .then((d) => {
        setDetail(d)
        setGone(d === null)
      })
      .catch(() => {})
    return () => abort.abort()
  }, [session, revision])

  // A finished turn counts as seen once it has been opened and left. Marking it while it is
  // still open would move the row out from under the reader.
  const opened = useRef<{ id: string; at: number } | null>(null)
  useEffect(() => {
    const before = opened.current
    if (before && before.id !== selected && Date.now() - before.at > 1500) {
      const row = rowsNow.current.find((r) => r.id === before.id)
      if (row && row.group === 'move') void act(before.id, 'seen').then(load).catch(() => {})
    }
    opened.current = selected ? (before && before.id === selected ? before : { id: selected, at: Date.now() }) : null
  }, [selected, load])

  const doAct = useCallback(
    (id: string, action: Action, body?: Record<string, unknown>): void => {
      void act(id, action, body)
        .then(load)
        .catch(() => setLost(true))
      if (action === 'forget') select(null)
    },
    [load, select],
  )

  useEffect(() => {
    document.documentElement.dataset.face = face
    keep('inbox.face', face)
  }, [face])

  // The tab says how many are unseen, so the count shows while the page is behind other windows.
  // Asks count with the rows that stopped: only the developer can answer one.
  const serverNow = inbox?.now ?? now
  const { stops, unseen } = waiting(rows, inbox?.counts.unseen ?? 0, wire, serverNow)
  useEffect(() => {
    document.title = unseen ? `(${unseen}) Inbox` : 'Inbox'
    const link = document.getElementById('icon')
    if (link instanceof HTMLLinkElement) link.href = icon(stops ? 'stop' : unseen ? 'move' : null)
  }, [unseen, stops])

  // Desktop notifications, for what arrives while this page is not in front. Never for what was
  // already here when the page opened.
  const told = useRef<Set<string> | null>(null)
  useEffect(() => {
    if (!inbox) return
    const fresh = inbox.rows.filter((r) => !r.seen && (r.group === 'needs' || (alerts === 'all' && r.group === 'move')))
    const first = told.current === null
    const known = told.current ?? new Set<string>()
    told.current = known
    for (const r of fresh) {
      const key = `${r.id}:${r.since}`
      if (known.has(key)) continue
      known.add(key)
      if (first || alerts === 'off' || typeof Notification === 'undefined' || Notification.permission !== 'granted') continue
      if (!document.hidden && document.hasFocus()) continue
      const note = new Notification(r.title, { body: `${place(r)}: ${r.headline}`, tag: r.id })
      note.onclick = () => {
        window.focus()
        select(r.id)
        note.close()
      }
    }
  }, [inbox, alerts, select])

  // An ask alerts once, and not when it was made before this page opened.
  const toldAsks = useRef<Set<number>>(new Set())
  useEffect(() => {
    if (openedAt.current === null) return
    for (const a of freshAsks(countingAsks(wire, serverNow), openedAt.current, toldAsks.current)) {
      toldAsks.current.add(a.id)
      if (alerts === 'off' || typeof Notification === 'undefined' || Notification.permission !== 'granted') continue
      if (!document.hidden && document.hasFocus()) continue
      const row = rowOfHand(a.hand, rowsNow.current)
      const note = new Notification(row?.title ?? a.handle, { body: `Asks you: ${a.text}`, tag: `ask-${a.id}` })
      note.onclick = () => {
        window.focus()
        select(`wire/${a.id}`)
        note.close()
      }
    }
  }, [wire, serverNow, alerts, select])

  const cycleAlerts = useCallback(async (): Promise<void> => {
    const next = ALERTS[(ALERTS.indexOf(alerts) + 1) % ALERTS.length] ?? 'off'
    if (next !== 'off' && typeof Notification !== 'undefined' && Notification.permission !== 'granted') {
      const answer = await Notification.requestPermission()
      if (answer !== 'granted') return
    }
    setAlerts(next)
    keep('inbox.alerts', next)
  }, [alerts])

  const shown = useMemo(() => rows.filter((r) => !folded[r.group]), [rows, folded])
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target
      if (target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return
      const at = shown.findIndex((r) => r.id === selected)
      if (e.key === 'j' || e.key === 'ArrowDown') {
        e.preventDefault()
        select(shown[Math.min(shown.length - 1, at + 1)]?.id ?? null)
      } else if (e.key === 'k' || e.key === 'ArrowUp') {
        e.preventDefault()
        select(shown[Math.max(0, at - 1)]?.id ?? null)
      } else if (e.key === 'Escape') select(null)
      else if (!current) return
      else if (e.key === 'e') doAct(current.id, current.seen ? 'unseen' : 'seen')
      else if (e.key === 's') doAct(current.id, 'snooze', { minutes: current.snoozeUntil ? 0 : 60 })
      else if (e.key === 'o' && current.link) {
        doAct(current.id, 'seen')
        location.assign(current.link)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [shown, selected, current, select, doAct])

  const foldRoom = (): void => {
    keep('inbox.fold.room', roomOpen ? 'folded' : 'open')
    setRoomOpen(!roomOpen)
  }

  const fold = (key: Group): void => {
    setFolded((f) => {
      const next = { ...f, [key]: !f[key] }
      keep(`inbox.fold.${key}`, next[key] ? 'folded' : 'open')
      return next
    })
  }

  return (
    <div className={cx('app', selected && 'has-selection')}>
      <header className="masthead">
        <div className="masthead__name">Inbox</div>
        <Tally inbox={inbox} stops={stops} wire={wire} />
        <div className="masthead__tools">
          <a className="btn btn--bare" href="?atlas">Atlas ↗</a>
          {lost && <span className="lost">Not reaching the inbox</span>}
          <button type="button" className="btn btn--bare" onClick={() => void cycleAlerts()} title={ALERT_HELP[alerts]}>
            {ALERT_WORDS[alerts]}
          </button>
          <button type="button" className="btn btn--bare" onClick={() => setFace(face === 'night' ? 'day' : 'night')} title="Switch between the night and day faces">
            {face === 'night' ? 'Day face' : 'Night face'}
          </button>
        </div>
      </header>

      <main className="desk">
        <nav className="ledger" aria-label="Sessions">
          {digest && <Since digest={digest} now={now} onSelect={select} onClear={clearSince} />}
          <Room now={now} open={roomOpen} onFold={foldRoom} />
          <WireStrip answer={wire} selected={onWire !== null} onOpen={() => select('wire')} />
          <AsksGroup
            asks={wire?.known ? wire.asks : []}
            rows={rows}
            now={now}
            selected={onWire?.ask ?? null}
            folded={asksFolded}
            onFold={foldAsks}
            onSelect={(ask) => select(`wire/${ask}`)}
          />
          <BuildRows list={builds.list} listAway={builds.listAway} held={builds.held} now={now} open={onBuild} onOpen={(b) => select(buildHash(b.project, b.name))} />
          <PlanIn
            onKept={(b) => {
              builds.kept(b)
              select(buildHash(b.project, b.name))
            }}
          />
          {inbox && rows.length === 0 && <p className="ledger__blank">No session has reported yet.</p>}
          {GROUPS.map((g) => {
            const list = rows.filter((r) => r.group === g.key)
            if (!list.length) return null
            const isFolded = folded[g.key] === true
            return (
              <section key={g.key} className={cx('group', `group--${g.key}`)}>
                <h2 className="group__head" title={g.blurb}>
                  <button type="button" onClick={() => fold(g.key)} aria-expanded={!isFolded}>
                    {g.label} <span className="group__count">{list.length}</span> <span className="group__fold">{isFolded ? 'show' : 'hide'}</span>
                  </button>
                </h2>
                {!isFolded && (
                  <ul>
                    {list.map((r) => (
                      <Line key={r.id} row={r} wire={rowNote(wire, r.id, serverNow)} now={now} selected={r.id === selected} onSelect={select} />
                    ))}
                  </ul>
                )}
              </section>
            )
          })}
        </nav>

        <div className="reading">
          {onBuild ? (
            <BuildSheet
              key={buildKey(onBuild)}
              build={onBuild}
              row={builds.list?.known ? (builds.list.programs.find((p) => buildKey(p) === buildKey(onBuild)) ?? null) : null}
              held={builds.held[buildKey(onBuild)]}
              reading={builds.reading.has(buildKey(onBuild))}
              now={now}
              rows={new Map(rows.map((r) => [r.id, r.engine]))}
              onRead={() => builds.read(onBuild, true)}
              onBack={() => select(null)}
            />
          ) : onWire ? (
            <WireSheet answer={wire} rows={rows} now={now} serverNow={serverNow} ask={onWire.ask} onBack={() => select(null)} onSent={() => void loadWire()} />
          ) : detail ? (
            <Sheet
              key={detail.row.id}
              detail={detail}
              now={now}
              revision={revision}
              onAct={(action, body) => doAct(detail.row.id, action, body)}
              onBack={() => select(null)}
              wireSection={<OnTheWire answer={wire} row={detail.row} rows={rows} now={now} onSent={() => void loadWire()} />}
            />
          ) : selected ? (
            <p className="reading__note">{gone ? 'That session is no longer in the journal.' : 'Opening.'}</p>
          ) : (
            <Rest inbox={inbox} />
          )}
        </div>
      </main>
    </div>
  )
}

export function Tally({ inbox, stops, wire }: { inbox: Inbox | null; stops: number; wire: WireAnswer | null }) {
  if (!inbox) return <p className="tally" />
  const c = inbox.counts
  if (!stops && !c.move) {
    return (
      <p className="tally tally--clear" aria-live="polite">
        {calmWords(wire)}
        {c.working ? ` ${tally(c.working, 'session is', 'sessions are')} working.` : ''}
      </p>
    )
  }
  return (
    <p className="tally" aria-live="polite">
      {stops > 0 && (
        <span className="tally__stop">
          <b>{stops}</b> {stops === 1 ? 'needs' : 'need'} you
        </span>
      )}
      {c.move > 0 && (
        <span className="tally__move">
          <b>{c.move}</b> your move
        </span>
      )}
      {c.working > 0 && <span>{c.working} working</span>}
    </p>
  )
}

function Line({ row, wire, now, selected, onSelect }: { row: Row; wire: ReturnType<typeof rowNote>; now: number; selected: boolean; onSelect: (id: string) => void }) {
  const waiting = row.group === 'needs' || row.group === 'move'
  return (
    <li>
      <button
        type="button"
        className={cx('line', `line--${row.group}`, row.kind && `line--${row.kind}`, selected && 'is-selected', ((row.seen && row.group !== 'recent') || row.group === 'quiet') && 'is-seen')}
        aria-current={selected ? 'true' : undefined}
        onClick={() => onSelect(row.id)}
      >
        <span className="line__top">
          <span className="line__title">{row.title}</span>
          <time className="line__age" title={waiting ? 'How long it has waited' : row.group === 'quiet' || row.group === 'recent' ? 'How long ago' : 'How long this turn has run'}>
            {ago(now - row.since)}
          </time>
        </span>
        <span className="caps line__where">
          <span className="line__place">
            {place(row)} · {stateOf(row)}
          </span>
          {row.tokens !== null && <span className="line__tokens">{tokenCount(row.tokens)}</span>}
        </span>
        {row.headline && <span className={cx('line__what', row.kind === 'permission' && waiting && 'mono')}>{row.headline}</span>}
        {row.ask && <span className="line__ask">{row.ask}</span>}
        {wire && (
          <span className="line__wire">
            {wire.waits && <span className="wire__warm">{wire.waits}</span>}
            {wire.waits && wire.rest ? ' · ' : ''}
            {wire.rest}
          </span>
        )}
      </button>
    </li>
  )
}

// What the right-hand side shows when nothing is open: how to read the list, or how to start.
function Rest({ inbox }: { inbox: Inbox | null }) {
  if (!inbox) return <p className="reading__note">Opening.</p>
  if (inbox.rows.length === 0) {
    return (
      <div className="rest">
        <h1>Nothing is reporting yet</h1>
        <p>This page lists what needs you across every Claude Code session on this machine. Sessions report through Claude Code hooks, which are added once:</p>
        <pre>npm run hooks -- install</pre>
        <p>Then carry on as usual. A session appears here the next time it does anything. Codex threads you open in its desktop app appear too, with nothing to install.</p>
      </div>
    )
  }
  return (
    <div className="rest">
      <h1>How to read this</h1>
      <dl>
        {GROUPS.map((g) => (
          <div key={g.key}>
            <dt className="caps">{g.label}</dt>
            <dd>{g.blurb}</dd>
          </div>
        ))}
      </dl>
      <p className="rest__keys caps">
        <kbd>j</kbd> <kbd>k</kbd> move · <kbd>o</kbd> open in Claude · <kbd>e</kbd> seen · <kbd>s</kbd> snooze · <kbd>esc</kbd> close
      </p>
      {!inbox.desktopKnown && <p className="rest__note">The desktop app's session records were not found, so titles, links back and the automatic "seen" are off.</p>}
    </div>
  )
}
