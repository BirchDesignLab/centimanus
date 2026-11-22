import { useEffect, useState } from 'react'
import type { Detail, TrailKind, TrailPage } from '../../server/src/types.ts'
import { getEvent, getTrail } from './api.ts'
import { clock } from './time.ts'

type Filter = 'key' | TrailKind | 'all'

// What to read first, then every kind by itself, then everything.
const FILTERS: ReadonlyArray<{ key: Filter; label: string; kinds: readonly TrailKind[] | null; help: string }> = [
  { key: 'key', label: 'Key', kinds: ['you', 'turn', 'need'], help: 'What you asked, turns ending, and anything that stopped to wait for you.' },
  { key: 'you', label: 'You', kinds: ['you'], help: 'Your prompts, and your marks on this row.' },
  { key: 'turn', label: 'Turns', kinds: ['turn'], help: 'Turns ending or failing, wake-ups, the session starting and ending.' },
  { key: 'need', label: 'Waits', kinds: ['need'], help: 'Permissions, questions, plans and notices.' },
  { key: 'agent', label: 'Agents', kinds: ['agent'], help: 'Everything subagents and workflow agents did.' },
  { key: 'tool', label: 'Tools', kinds: ['tool'], help: 'Each batch of tool calls coming back.' },
  { key: 'all', label: 'All', kinds: null, help: 'Every event, in the order it arrived.' },
]

const FIRST = 8
const STEP = 50

function recall(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function keep(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Private windows and blocked storage: the choice lasts for this visit only.
  }
}

// A session's events. Closed, it is one line of counts. Open, it starts on the few worth reading,
// filters by kind, pages back through all of them, and each row opens to the event as it was kept.
export function Trail({ detail }: { detail: Detail }) {
  const id = detail.row.id
  const counts = detail.trailCounts
  const total = counts.you + counts.turn + counts.need + counts.agent + counts.tool
  const countOf = (kinds: readonly TrailKind[] | null): number => (kinds ? kinds.reduce((n, k) => n + counts[k], 0) : total)

  const [open, setOpen] = useState(() => recall('inbox.trail.open') !== 'no')
  const [filter, setFilter] = useState<Filter>(() => {
    const saved = recall('inbox.trail.filter')
    return FILTERS.find((f) => f.key === saved)?.key ?? 'key'
  })
  const [want, setWant] = useState(FIRST)
  const [page, setPage] = useState<TrailPage | null>(null)
  const [opened, setOpened] = useState<number | null>(null)
  const [raw, setRaw] = useState<Record<number, string>>({})

  const chosen = FILTERS.find((f) => f.key === filter) ?? FILTERS[0]
  const kinds = chosen?.kinds ?? null
  const matching = countOf(kinds)
  // The session's own detail already carries the first few key events: no second request for those.
  const plain = filter === 'key' && want === FIRST
  const view: TrailPage | null = plain ? { items: detail.trail, more: matching > detail.trail.length } : page

  // Another session: start again from the top.
  useEffect(() => {
    setWant(FIRST)
    setPage(null)
    setOpened(null)
  }, [id])

  useEffect(() => {
    if (!open || plain) return
    const stop = new AbortController()
    getTrail(id, { kinds, limit: want }, stop.signal)
      .then(setPage)
      .catch(() => {
        // The next change asks again.
      })
    return () => stop.abort()
    // `total` is here so a new event refreshes what is shown.
  }, [id, open, plain, filter, want, total])

  const choose = (next: Filter): void => {
    setFilter(next)
    setWant(FIRST)
    setPage(null)
    keep('inbox.trail.filter', next)
  }

  const toggle = (): void => {
    keep('inbox.trail.open', open ? 'no' : 'yes')
    setOpen(!open)
  }

  const openEvent = (eventId: number): void => {
    if (opened === eventId) return setOpened(null)
    setOpened(eventId)
    if (raw[eventId] !== undefined) return
    getEvent(eventId)
      .then((e) => setRaw((r) => ({ ...r, [eventId]: JSON.stringify(e.payload, null, 2) })))
      .catch(() => setRaw((r) => ({ ...r, [eventId]: 'This event could not be read.' })))
  }

  const left = view ? matching - view.items.length : 0

  return (
    <section className="part">
      <h2 className="part__label">
        <span>Trail</span>
        <time>{total} events</time>
      </h2>

      <div className="trail__bar">
        <button type="button" className="chip chip--toggle" aria-expanded={open} onClick={toggle}>
          {open ? 'Hide' : 'Show'}
        </button>
        {FILTERS.map((f) => {
          const n = countOf(f.kinds)
          return (
            <button key={f.key} type="button" className={`chip${open && f.key === filter ? ' is-on' : ''}`} title={f.help} aria-pressed={open && f.key === filter} disabled={!open || (n === 0 && f.key !== filter)} onClick={() => choose(f.key)}>
              {f.label} <span className="chip__n">{n}</span>
            </button>
          )
        })}
      </div>

      {open && view && view.items.length > 0 && (
        <ol className="trail">
          {view.items.map((t) => (
            <li key={t.id} className={`${t.agent ? 'is-sub' : ''}${opened === t.id ? ' is-open' : ''}`}>
              <button type="button" className="trail__row" aria-expanded={opened === t.id} onClick={() => openEvent(t.id)}>
                <time>{clock(t.at, true)}</time>
                <span className="trail__event">{t.event.replace(/^Inbox\./, 'You: ')}</span>
                <span className="trail__what">{t.summary}</span>
              </button>
              {opened === t.id && <pre className="trail__raw">{raw[t.id] ?? 'Reading it.'}</pre>}
            </li>
          ))}
        </ol>
      )}
      {open && view && view.items.length === 0 && <p className="part__note">Nothing of this kind yet.</p>}

      {open && view && left > 0 && (
        <div className="trail__more">
          <button type="button" className="chip" onClick={() => setWant(want + STEP)}>
            {Math.min(STEP, left)} more
          </button>
          {left > STEP && (
            <button type="button" className="chip" onClick={() => setWant(matching)}>
              All {matching}
            </button>
          )}
        </div>
      )}

      {detail.transcriptPath && <p className="part__note mono">{detail.transcriptPath}</p>}
    </section>
  )
}
