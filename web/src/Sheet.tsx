import type { SessionCost } from '../../server/src/cost.ts'
import type { Detail } from '../../server/src/types.ts'
import { useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { Action } from './api.ts'
import { GoOnRun, Own, StopRun, StopSaid, WentOn } from './build/Go.tsx'
import { useLefts } from './build/goStore.ts'
import { isLive, leftOf, offers, stopOf } from './build/goWords.ts'
import { Prose } from './Prose.tsx'
import { momentNow, RunList, RunView, useRun } from './Run.tsx'
import { raisedBy } from './run/say.ts'
import { ago, stamp } from './time.ts'
import { Trail } from './Trail.tsx'
import { costLines, place, runFacts, SECTION, stateOf } from './words.ts'

interface Props {
  detail: Detail
  now: number
  // Moves whenever the server says something changed: a run shown here is fetched again.
  revision: number | undefined
  onAct: (action: Action, body?: Record<string, unknown>) => void
  onBack: () => void
  // What the session has to do with the others on the wire, when it has anything.
  wireSection: ReactNode
}

// One session, opened: what it needs, then the evidence, newest first.
export function Sheet({ detail, now, revision, onAct, onBack, wireSection }: Props) {
  const { row, need } = detail
  const open = need && (row.group === 'needs' || row.group === 'move') ? need : null
  // A run still running is shown opened, right after the need. The rest are a line each.
  // Once shown there it stays there when it ends, so the view a person is watching does not move.
  const running = detail.runs.find((r) => r.state === 'running') ?? null
  const pinned = useRef<string | null>(null)
  if (running) pinned.current = running.id
  // An engine run is its own row: its picture is what the row is, so it is shown opened, ended or not.
  const own = detail.runs.find((r) => r.id === row.id) ?? null
  const live = running ?? own ?? detail.runs.find((r) => r.id === pinned.current) ?? null
  const others = detail.runs.filter((r) => r !== live)
  const fetched = useRun(row.id, live?.id ?? null, revision)
  const [folded, setFolded] = useState(() => recall(`inbox.run.fold.${row.id}`) === 'folded')
  const [opened, setOpened] = useState<string | null>(() => recall(`inbox.run.open.${row.id}`))
  // Who raised the need, when it was one of the run's agents.
  const agent = open?.agent ?? null
  const raised = useMemo(() => (agent && fetched ? (raisedBy(momentNow(fetched)).find((r) => r.agentId === agent)?.text ?? null) : null), [agent, fetched])
  // A run of the engine's is settled here, by a paired browser, also one that asks for nothing.
  const stop = stopOf(row.id, row.engine)
  const found = useLefts().get(row.id) ?? null
  const settle = stop && (
    <>
      <StopSaid run={row.id} stop={stop} terminal row={row.engine} />
      {offers(stop, found) && (
        <Own to="To do it here">
          <GoOnRun run={row.id} stop={stop} left={leftOf(row.engine)} row={row.engine} onChanged={() => {}} />
        </Own>
      )}
    </>
  )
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
          {open.agent && <p className="part__note">{raised ?? 'Raised by a subagent, not the main thread.'}</p>}
          {settle ?? (
            <p className="part__note">{row.link ? 'Answer it in the session. This page only watches.' : 'Answer it where the session runs. This page only watches.'}</p>
          )}
        </section>
      )}

      {wireSection}

      {!(open && open.kind !== 'turn_end') && stop && <section className="part">{settle}</section>}
      {row.engine && !stop && <WentOn run={row.id} />}
      {isLive(row.engine) && (
        <Own to="To stop it here">
          <StopRun run={row.id} onChanged={() => {}} />
        </Own>
      )}

      {live && (
        <section className="part part--run">
          <h2 className="part__label">
            <span>{live.name ?? 'A workflow run'}</span>
            <button
              type="button"
              className="part__fold"
              aria-expanded={!folded}
              aria-label={folded ? 'Show the run' : 'Hide the run'}
              onClick={() => {
                keep(`inbox.run.fold.${row.id}`, folded ? 'open' : 'folded')
                setFolded(!folded)
              }}
            >
              {folded ? 'show' : 'hide'}
            </button>
          </h2>
          <p className="caps part__facts">{runFacts(live, live.startedAt === null ? '' : stamp(live.startedAt, now))}</p>
          {!folded && (fetched ? <RunView key={live.id} fetched={fetched} now={now} /> : <p className="run__reading">Opening the run.</p>)}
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

      {others.length > 0 && (
        <section className="part">
          <h2 className="part__label">
            <span>Runs</span>
            <time>{others.length}</time>
          </h2>
          <RunList
            sessionId={row.id}
            runs={others}
            revision={revision}
            now={now}
            opened={opened}
            onOpen={(id) => {
              keep(`inbox.run.open.${row.id}`, id ?? '')
              setOpened(id)
            }}
          />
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

      <Trail detail={detail} />
    </article>
  )
}

function recall(key: string): string | null {
  try {
    return localStorage.getItem(key) || null
  } catch {
    return null
  }
}

function keep(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
  } catch {
    // a preference that does not stick is not worth an error
  }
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
