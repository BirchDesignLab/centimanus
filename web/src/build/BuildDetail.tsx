// The chosen step, or the chosen ruling, in full. What somebody else wrote is set as text, never as
// markup, and only an https address becomes a link. Each command can be copied to be run in a terminal,
// and beside it are the controls of a paired browser that do the same (Go.tsx).

import { useState } from 'react'
import type { ReactNode } from 'react'
import type { RowEngine, RunLeft, WorkStep, WorkView, WorkWaiting } from '../../../server/src/types.ts'
import { DoneStep, GoOnRun, MendStep, Own, ReviewStep, RuleOn, StartStep, StopRun, StopSaid, useSentOff, WentOn } from './Go.tsx'
import { useLefts } from './goStore.ts'
import { diedStop, fillOf, leftOf, offers, restOf, stopOf } from './goWords.ts'
import type { Dest, Stop } from './goWords.ts'
import { commandLine, itemKey, itemTargets, itemTitle, linkOf, needsWords, offerOf, readWords, redWords, stepName, thenWords, waitingCommands, whoLines, withheld } from './words.ts'
import type { Stale } from './words.ts'

function Command({ text }: { text: string }) {
  const [said, setSaid] = useState<string | null>(null)
  const copy = (): void => {
    const done = (word: string): void => {
      setSaid(word)
      setTimeout(() => setSaid(null), 1500)
    }
    if (!navigator.clipboard) done('Select it')
    else
      navigator.clipboard.writeText(text).then(
        () => done('Copied'),
        () => done('Select it'),
      )
  }
  return (
    <div className="build__cmd">
      <code>{text}</code>
      <button type="button" className="btn btn--bare" onClick={copy}>
        {said ?? 'Copy'}
      </button>
    </div>
  )
}

/** The inbox's rows by id, with the engine's part of those that are a run of it. */
export type Rows = ReadonlyMap<string, RowEngine | null>

// Where a pull request of this step would go, and the one it has open.
const destOf = ({ base, into }: WorkView, s: WorkStep | undefined): Dest => ({ base, into, pull: s?.eligibility.kind === 'in review' ? s.eligibility.pr.number : null })

// The stop of the run that waits. That it died is the atlas's word, whatever the inbox has heard of it.
function stopOn(view: WorkView, w: WorkWaiting, stale: Stale | null, rows: Rows): { run: string; stop: Stop } | null {
  if (w.kind !== 'answer' || w.runId === null || stale || waitingCommands(view, w, stale).why !== null) return null
  const e = view.steps.find((s) => s.step === w.step)?.eligibility
  const row = rows.get(w.runId)
  const stop = e?.kind === 'stopped' && e.died ? diedStop(e) : row?.how === null ? null : stopOf(w.runId, row)
  return stop && { run: w.runId, stop }
}

// What a paired browser does about one thing that waits, or null when that is done elsewhere.
function actOn(view: WorkView, w: WorkWaiting, stale: Stale | null, rows: Rows, lefts: ReadonlyMap<string, RunLeft>, onChanged: () => void): ReactNode {
  if (stale || waitingCommands(view, w, stale).why !== null) return null
  const at = { project: view.project, program: view.program }
  if (w.kind === 'ruling' && w.ruling !== null) return <RuleOn key={itemKey(w)} at={at} ruling={w.ruling} onChanged={onChanged} />
  if (w.kind === 'you' && w.step !== null) return <DoneStep key={itemKey(w)} at={at} step={w.step} onChanged={onChanged} />
  const s = stopOn(view, w, stale, rows)
  return s && offers(s.stop, lefts.get(s.run) ?? null) ? <GoOnRun key={itemKey(w)} run={s.run} stop={s.stop} left={leftOf(rows.get(s.run))} row={rows.get(s.run)} dest={destOf(view, view.steps.find((x) => x.step === w.step))} onChanged={onChanged} /> : null
}

function SaidOn({ view, w, stale, rows }: { view: WorkView; w: WorkWaiting; stale: Stale | null; rows: Rows }) {
  const s = stopOn(view, w, stale, rows)
  return s && <StopSaid run={s.run} stop={s.stop} terminal={false} row={rows.get(s.run)} view={view} />
}

// A step that began: its pull request mended, its branch reviewed (`acts`), or why not and what is free (`under`).
// One that was sent off is shown to its end, also where it is no longer to be done by it.
function useRest(view: WorkView, s: WorkStep | undefined, stale: Stale | null, onChanged: () => void): { acts: ReactNode; under: ReactNode } {
  const at = { project: view.project, program: view.program }
  const step = s?.step ?? ''
  const { mend, review, why, commands } = s ? restOf(s, stale !== null) : { mend: null, review: null, why: [], commands: [] }
  const mends = useSentOff(at, step, 'mend') || mend !== null
  const reviews = useSentOff(at, step, 'review') || review !== null
  return {
    acts: (mends || reviews) && (
      <>
        {mends && <MendStep at={at} step={step} mend={mend} dest={destOf(view, s)} onChanged={onChanged} />}
        {reviews && <ReviewStep at={at} step={step} review={review} dest={destOf(view, s)} onChanged={onChanged} />}
      </>
    ),
    under: (
      <>
        {why.map((line, i) => (
          <p key={i} className="build__note">
            {line}
          </p>
        ))}
        <Commands of={[...(review ? [review.command] : []), ...commands]} />
      </>
    ),
  }
}

const Commands = ({ of }: { of: string[] }) =>
  of.map((line, i) => {
    const { command, note } = commandLine(line)
    return (
      <div key={i}>
        {note && <p className="build__note">{note}</p>}
        <Command text={command} />
      </div>
    )
  })

// The commands of one thing that waits, or why none is offered.
function Waits({ view, w, stale }: { view: WorkView; w: WorkWaiting; stale: Stale | null }) {
  const { commands, why } = waitingCommands(view, w, stale)
  return (
    <div>
      {why && <p className="build__note">{why}</p>}
      <Commands of={commands} />
    </div>
  )
}

const Link = ({ url, children }: { url: string; children: ReactNode }) => {
  const href = linkOf(url)
  return href ? (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ) : (
    <span>
      {children} {url}
    </span>
  )
}

const Facts = ({ rows }: { rows: [string, ReactNode][] }) => (
  <dl className="build__facts">
    {rows.map(([name, value]) => (
      <div key={name}>
        <dt>{name}</dt>
        <dd>{value}</dd>
      </div>
    ))}
  </dl>
)

type Props = { view: WorkView; pick: string; stale: Stale | null; now: number; rows: Rows; onChanged: () => void }

export function BuildDetail({ view, pick, stale, now, rows, onChanged }: Props) {
  const step = view.steps.find((s) => `step:${s.step}` === pick)
  if (step) return <OneStep view={view} s={step} stale={stale} now={now} rows={rows} onChanged={onChanged} />
  const w = view.waiting.items.find((x) => `item:${itemKey(x)}` === pick)
  return w ? <OneItem view={view} w={w} stale={stale} rows={rows} onChanged={onChanged} /> : null
}

function OneItem({ view, w, stale, rows, onChanged }: { view: WorkView; w: WorkWaiting; stale: Stale | null; rows: Rows; onChanged: () => void }) {
  const lefts = useLefts()
  const rest = useRest(view, w.kind === 'ruling' ? undefined : view.steps.find((s) => s.step === w.step), stale, onChanged)
  const act = actOn(view, w, stale, rows, lefts, onChanged)
  const needing = itemTargets(view, w).flatMap((id) => view.steps.find((s) => s.step === id) ?? [])
  return (
    <section className="build__one" aria-label="The chosen entry">
      <h2>{itemTitle(view, w)}</h2>
      <p className="build__why">{w.text}</p>
      <SaidOn view={view} w={w} stale={stale} rows={rows} />
      {(act || rest.acts) && (
        <Own to="To do it here">
          {act}
          {rest.acts}
        </Own>
      )}
      <Waits view={view} w={w} stale={stale} />
      {rest.under}
      <Facts rows={[['Needed by', needing.map(stepName).join(', ') || 'no step']]} />
    </section>
  )
}

function OneStep({ view, s, stale, now, rows, onChanged }: { view: WorkView; s: WorkStep; stale: Stale | null; now: number; rows: Rows; onChanged: () => void }) {
  const e = s.eligibility
  const red = redWords(e) !== null
  const waits = view.waiting.items.filter((w) => itemTargets(view, w).includes(s.step))
  const offer = offerOf(view, s, stale)
  const why = withheld(s)
  const pulls = s.evidence.pulls.known ? s.evidence.pulls.value : null
  const runs = s.evidence.runs.known ? s.evidence.runs.value : null
  const run = (id: string): ReactNode => (rows.has(id) ? <a href={`#/${id}`}>{id}</a> : id)

  const lefts = useLefts()
  const acts = waits.map((w) => actOn(view, w, stale, rows, lefts, onChanged)).filter((a) => a !== null)
  // A run that ended, of which the conductor could not read what it came to, is in no list of what waits: its
  // stop is said here as on its own sheet, where nothing is to be done about it.
  const newest = !stale && e.kind === 'not known' && pulls !== null ? runs?.[0]?.run : undefined
  const unread = newest === undefined ? null : stopOf(newest, rows.get(newest))
  const live = stale ? [] : (runs ?? []).filter((r) => r.is === 'live')
  const again = !stale && s.dispatch.answer === 'withheld' ? (s.dispatch.again ?? null) : null
  const start = offer || again ? fillOf(s) : null
  const at = { project: view.project, program: view.program }
  // One that was sent off is shown to its end, also when the step has stopped being clear by it.
  const starts = useSentOff(at, s.step) || start !== null

  const rest = useRest(view, s, stale, onChanged)

  const facts: [string, ReactNode][] = [
    [
      'Who has it',
      <>
        {whoLines(view, s, now).map((line, i) => (
          <p key={i} className="build__text">
            {line}
          </p>
        ))}
        {s.ownership.known && s.ownership.value.holders.length > 0 && <p className="build__note">It is what they said, not proof that anything runs.</p>}
      </>,
    ],
  ]
  if (s.on !== null) facts.push(['Works on', s.on])
  if (s.cap !== null) facts.push(['At most', `${s.cap} ${s.cap === 1 ? 'call' : 'calls'}`])
  if (s.kind !== 'you') {
    facts.push([
      'Pull request',
      pulls === null ? (
        `Not known: ${s.evidence.pulls.known ? '' : s.evidence.pulls.why}`
      ) : pulls.length === 0 ? (
        'none'
      ) : (
        <>
          {pulls.map((p) => (
            <p key={p.number} className="build__text">
              <Link url={p.url}>#{p.number}</Link> {p.state.toLowerCase()} into {p.base}
            </p>
          ))}
        </>
      ),
    ])
    facts.push([
      'Runs',
      runs === null ? (
        `Not known: ${s.evidence.runs.known ? '' : s.evidence.runs.why}`
      ) : runs.length === 0 ? (
        'none'
      ) : (
        <>
          {runs.map((r) => (
            <p key={r.run} className="build__text">
              {run(r.run)} {r.is}
              {r.how ? `, ${r.how}` : ''}
              {r.cameTo ? `, reported ${r.cameTo}` : ''}
              {r.why ? `: ${r.why}` : ''}
            </p>
          ))}
        </>
      ),
    ])
    facts.push(['Seen', s.process.text])
  }
  facts.push(['Needs', needsWords(view, s)], ['Then', thenWords(view, s)], ['Read', readWords(view, now)])

  return (
    <section className="build__one" aria-label="The chosen step">
      <h2>{s.what ?? s.step}</h2>
      {s.what !== null && <p className="caps">{s.step}</p>}
      {e.kind === 'stopped' &&
        e.asks.map((ask, i) => (
          <p key={i} className="build__ask">
            {ask}
          </p>
        ))}
      <p className="build__why">{e.reason}</p>
      {e.kind === 'in review' && linkOf(e.pr.url) && (
        <p>
          <Link url={e.pr.url}>Open pull request #{e.pr.number}</Link>. {red ? 'It cannot be merged as it stands.' : e.standing?.checks.is === 'running' ? 'Its checks still run.' : 'You merge it on GitHub.'}
        </p>
      )}
      {e.kind === 'in review' && e.standing?.checks.is === 'failed' && (
        <div className="build__withheld">
          <p className="caps">Checks that failed</p>
          <ul>
            {e.standing.checks.failed.map((c, i) => (
              <li key={i}>
                <Link url={c.url}>{c.name}</Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      {waits.map((w) => (
        <SaidOn key={itemKey(w)} view={view} w={w} stale={stale} rows={rows} />
      ))}
      {newest !== undefined && unread && !offers(unread, lefts.get(newest) ?? null) && <StopSaid run={newest} stop={unread} terminal row={rows.get(newest)} view={view} />}
      {(acts.length > 0 || live.length > 0 || starts || rest.acts) && (
        <Own to="To do it here">
          {acts}
          {live.map((r) => (
            <StopRun key={r.run} run={r.run} onChanged={onChanged} />
          ))}
          {starts && <StartStep at={at} step={s.step} fill={start} after={again?.run ?? null} dest={destOf(view, s)} onChanged={onChanged} />}
          {rest.acts}
        </Own>
      )}
      {acts.length === 0 && (runs ?? []).map((r) => <WentOn key={r.run} run={r.run} />)}
      {waits.map((w) => (
        <Waits key={itemKey(w)} view={view} w={w} stale={stale} />
      ))}
      {rest.under}
      {offer && (
        <>
          <Command text={offer.command} />
          {offer.folder && (
            <p className="build__note">
              It runs in the worktree {offer.folder} on branch {offer.branch}. In a terminal, make that first if it is not there.
            </p>
          )}
        </>
      )}
      {stale && s.dispatch.answer === 'clear' && <p className="build__note">No start is offered from an older reading.</p>}
      {why.length > 0 && (
        <div className="build__withheld">
          <p className="caps">Not offered to start</p>
          <ul>
            {why.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </div>
      )}
      <Facts rows={facts} />
    </section>
  )
}
