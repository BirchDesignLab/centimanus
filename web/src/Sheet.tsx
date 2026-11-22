import type { SessionCost } from '../../server/src/cost.ts'
import type { Detail } from '../../server/src/types.ts'
import type { Action } from './api.ts'
import { Prose } from './Prose.tsx'
import { ago, clock, stamp } from './time.ts'
import { costLines, place, SECTION, stateOf } from './words.ts'

interface Props {
  detail: Detail
  now: number
  onAct: (action: Action, body?: Record<string, unknown>) => void
  onBack: () => void
}

// One session, opened: what it needs, then the evidence, newest first.
export function Sheet({ detail, now, onAct, onBack }: Props) {
  const { row, need } = detail
  const open = need && (row.group === 'needs' || row.group === 'move') ? need : null
  const facts = [place(row), stateOf(row), detail.permissionMode ? `${detail.permissionMode} mode` : '', detail.turns ? `${detail.turns} ${detail.turns === 1 ? 'turn' : 'turns'}` : ''].filter(Boolean)

  return (
    <article className="sheet" aria-label={row.title}>
      <button type="button" className="sheet__back" onClick={onBack}>
        Back to the list
      </button>

      <header className="sheet__head">
        <h1>{row.title}</h1>
        <p className="caps">{facts.join(' · ')}</p>
        <div className="sheet__actions">
          {row.link && (
            <a className="btn btn--plate" href={row.link} onClick={() => onAct('seen')}>
              Open in Claude
            </a>
          )}
          {row.seen ? (
            <button type="button" className="btn" onClick={() => onAct('unseen')}>
              Mark unseen
            </button>
          ) : (
            <button type="button" className="btn" onClick={() => onAct('seen')} disabled={!row.kind}>
              Mark seen
            </button>
          )}
          {row.snoozeUntil ? (
            <button type="button" className="btn" onClick={() => onAct('snooze', { minutes: 0 })}>
              Wake now
            </button>
          ) : (
            <button type="button" className="btn" onClick={() => onAct('snooze', { minutes: 60 })} disabled={!row.kind}>
              Snooze an hour
            </button>
          )}
          <button type="button" className="btn btn--bare" onClick={() => onAct('forget')}>
            Forget
          </button>
        </div>
      </header>

      {open && open.kind !== 'turn_end' && (
        <section className={`part part--ask part--${open.kind}`}>
          <h2 className="part__label">
            <span>{SECTION[open.kind]}</span>
            <time>waiting {ago(now - open.since)}</time>
          </h2>
          <p className="part__lead">{open.headline}</p>
          {open.detail && open.detail !== open.headline && <pre>{open.detail}</pre>}
          {open.agent && <p className="part__note">Raised by a subagent, not the main thread.</p>}
          <p className="part__note">{row.link ? 'Answer it in the session. This page only watches.' : 'Answer it where the session runs. This page only watches.'}</p>
        </section>
      )}

      {detail.lastMessage && (
        <section className="part">
          <h2 className="part__label">
            <span>{open?.kind === 'turn_end' ? SECTION.turn_end : 'What it said last'}</span>
            <time>{stamp(detail.lastMessageAt, now)}</time>
          </h2>
          <Prose text={detail.lastMessage} />
        </section>
      )}

      {detail.background.length > 0 && (
        <section className="part">
          <h2 className="part__label">
            <span>Left running</span>
          </h2>
          <ul className="plain">
            {detail.background.map((b, i) => (
              <li key={i} className="mono">
                {b}
              </li>
            ))}
          </ul>
        </section>
      )}

      {detail.lastPrompt && (
        <section className="part">
          <h2 className="part__label">
            <span>What you asked</span>
            <time>{stamp(detail.lastPromptAt, now)}</time>
          </h2>
          <Prose text={detail.lastPrompt} />
        </section>
      )}

      {detail.cost && <Cost cost={detail.cost} />}

      <section className="part">
        <h2 className="part__label">
          <span>Trail</span>
          <time>{detail.events} events</time>
        </h2>
        <ol className="trail">
          {detail.trail.map((t) => (
            <li key={t.id} className={t.agent ? 'is-sub' : undefined}>
              <time>{clock(t.at, true)}</time>
              <span className="trail__event">{t.event.replace(/^Inbox\./, 'You: ')}</span>
              <span className="trail__what">{t.summary}</span>
            </li>
          ))}
        </ol>
        {detail.transcriptPath && <p className="part__note mono">{detail.transcriptPath}</p>}
      </section>
    </article>
  )
}

function Cost({ cost }: { cost: SessionCost }) {
  const c = costLines(cost)
  return (
    <section className="part">
      <h2 className="part__label">
        <span>Cost</span>
        <time>{c.total}</time>
      </h2>
      <p className="cost__split">{c.parts.map((p) => `${p.label} ${p.tokens}`).join(' · ')}</p>
      <ul className="plain cost">
        {c.models.map((m) => (
          <li key={m.name}>
            <span className="cost__model mono">{m.name}</span>
            <span className="cost__counts">
              {m.input} in · {m.output} out · {m.cacheRead} cache read · {m.cacheWrite} cache write
            </span>
          </li>
        ))}
      </ul>
      {c.dollars && <p className="part__note">{c.dollars}</p>}
    </section>
  )
}
