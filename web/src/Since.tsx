import { useState } from 'react'
import type { Digest, DigestProject } from '../../server/src/types.ts'
import { stamp } from './time.ts'
import { digestSession, digestText, digestTotals } from './words.ts'
import type { DigestPart } from './words.ts'

const SHOWN = 8

// What happened while the page was not in front. Closed it is one line; opened, a line per project;
// a project opens to its sessions. It is a record of the time away, so the page only refetches it
// when it comes back to the front.
export function Since({ digest, now, onSelect, onClear }: { digest: Digest; now: number; onSelect: (id: string) => void; onClear: () => void }) {
  const [open, setOpen] = useState(false)
  if (digest.since === null) return null
  const parts = digestTotals(digest.totals)
  if (!parts.length) return null
  return (
    <section className="since" aria-label="Since you looked">
      <p className="since__line">
        <span className="since__when">Since {stamp(digest.since, now)}</span>
        <Parts parts={parts} />
        <span className="since__tools">
          <button type="button" className="since__btn" onClick={() => setOpen(!open)} aria-expanded={open}>
            {open ? 'hide' : 'show'}
          </button>
          <button type="button" className="since__btn" onClick={onClear} title="Say you have seen all of this">
            Clear
          </button>
        </span>
      </p>
      {open && (
        <ul className="since__projects">
          {digest.projects.map((p) => (
            <Project key={p.project} p={p} onSelect={onSelect} />
          ))}
        </ul>
      )}
    </section>
  )
}

function Parts({ parts }: { parts: readonly DigestPart[] }) {
  return (
    <span className="since__what" title={digestText(parts)}>
      {parts.map((p) => (
        <span key={p.kind} className={p.kind === 'error' ? 'since__error' : undefined}>
          {p.text}
        </span>
      ))}
    </span>
  )
}

function Project({ p, onSelect }: { p: DigestProject; onSelect: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState(false)
  const list = all ? p.sessions : p.sessions.slice(0, SHOWN)
  const rest = p.sessions.length - list.length
  return (
    <li className="since__project">
      <button type="button" className="since__row" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="since__name">{p.project}</span>
        <Parts parts={digestTotals({ ...p, projects: 0 })} />
      </button>
      {open && (
        <ul className="since__sessions">
          {list.map((s) => (
            <li key={s.id}>
              <button type="button" className="since__row since__row--session" onClick={() => onSelect(s.id)}>
                <span className="since__name">{s.title}</span>
                <Parts parts={digestSession(s)} />
              </button>
            </li>
          ))}
          {rest > 0 && (
            <li>
              <button type="button" className="since__more" onClick={() => setAll(true)}>
                {rest} more
              </button>
            </li>
          )}
        </ul>
      )}
    </li>
  )
}
