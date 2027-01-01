// "Run until it needs me", in a build's sheet: the steps to choose from, the look, and the one button under what
// it showed; then what the go-ahead has started, what it waits for and what is left; then why it stopped. What
// starts, and what stops it, is the server's (server/src/ahead.ts). What anybody else said is set as text.

import { useEffect, useRef } from 'react'
import type { Ahead as State, AheadCovers, AheadLook, WorkView } from '../../../server/src/types.ts'
import { clock, stamp } from '../time.ts'
import { aheadAsked, choicesOf, chosen, endAhead, goAhead, lookAhead, NOTHING, openAhead, takeRest, typeAhead, useAhead, useAheadBox, usedBy } from './aheadStore.ts'
import type { AheadBox, Choice, Given } from './aheadStore.ts'
import { Own } from './Go.tsx'
import { paidCalls } from './goWords.ts'
import { aheadOf, buildHash, buildKey, leftOver, list, stopWaits } from './words.ts'
import type { BuildName, Stale } from './words.ts'
import './build.css'

const VENDORS = { claude: 'Claude', codex: 'Codex' }
const NO_PULL = 'With no pull request there is nothing for you to merge, so it stops once this step is complete.'
const THEN = { pr: 'Then its branch is pushed and a pull request is opened.', push: `Then its branch is pushed. ${NO_PULL}` }
const smallCalls = (n: number): string => (n === 0 ? '' : `, and up to ${n} small Haiku ${n === 1 ? 'call' : 'calls'} before them`)
const forHours = (n: number): string => `for ${n} ${n === 1 ? 'hour' : 'hours'}`

const Lines = ({ of }: { of: string[] }) => (
  <>
    {of.map((line, i) => (
      <p key={i} className="build__text">
        {line}
      </p>
    ))}
  </>
)

const Facts = ({ rows }: { rows: [string, string[]][] }) => (
  <dl className="build__facts">
    {rows.map(([name, lines]) => (
      <div key={name}>
        <dt>{name}</dt>
        <dd>
          <Lines of={lines} />
        </dd>
      </div>
    ))}
  </dl>
)

const FOLD_ID = 'run-until'
// Where the button that was pressed has gone, a keyboard goes on from the fold.
const toFold = (): void => document.getElementById(FOLD_ID)?.focus()

// ---------- the form ----------

function Pick({ id, c, box }: { id: string; c: Choice; box: AheadBox }) {
  const on = chosen(c, box)
  const g = box.given[c.id] ?? NOTHING
  const busy = box.busy !== null
  const give = (more: Partial<Given>): void => typeAhead(id, { given: { ...box.given, [c.id]: { ...g, ...more } } })
  return (
    <li>
      <label className="go__check">
        <input type="checkbox" checked={on} disabled={busy || c.not !== null} onChange={(e) => typeAhead(id, { off: e.target.checked ? box.off.filter((x) => x !== c.id) : [...box.off, c.id] })} />
        <span>
          {c.name} {c.name !== c.id && <span className="caps">{c.id}</span>}
          {c.not !== null && <span className="build__sub">Not one of them: {c.not}</span>}
        </span>
      </label>
      {on && (c.fill.on || c.fill.cap) && (
        <div className="go__fields ahead__given">
          {c.fill.on && (
            <label className="go__field">
              Who works on it
              <select className="wire__input" aria-label={`Who works on ${c.name}`} value={g.on} disabled={busy} onChange={(e) => give({ on: e.target.value as Given['on'] })}>
                <option value="">say who</option>
                <option value="claude">Claude</option>
                <option value="codex">Codex</option>
              </select>
            </label>
          )}
          {c.fill.cap && (
            <label className="go__field">
              Its paid calls, at most
              <input className="wire__input go__cap" aria-label={`Paid calls for ${c.name}, at most`} inputMode="numeric" autoComplete="off" value={g.cap} readOnly={busy} onChange={(e) => give({ cap: e.target.value })} />
            </label>
          )}
        </div>
      )}
    </li>
  )
}

function Form({ build, choices, box }: { build: BuildName; choices: Choice[]; box: AheadBox }) {
  const id = buildKey(build)
  const busy = box.busy !== null
  const open = choices.filter((c) => chosen(c, box) && c.fill.push).length
  return (
    <form
      aria-label="Steps to run until it needs you"
      onSubmit={(e) => {
        e.preventDefault()
        void lookAhead(id, aheadAsked(build, choices, box))
      }}
    >
      <p className="build__text">One yes for several steps. Each is started when it becomes clear, and you merge as always. At anything else that is yours to decide it stops.</p>
      <ul className="ahead__steps">
        {choices.map((c) => (
          <Pick key={c.id} id={id} c={c} box={box} />
        ))}
      </ul>
      {open > 0 && (
        <>
          <label className="go__check">
            <input type="checkbox" checked={box.push} disabled={busy} onChange={(e) => typeAhead(id, { push: e.target.checked })} />
            When one is complete, push it and open a pull request
          </label>
          <p className="build__note">
            {open === 1 ? 'The program does not say it for one of them.' : `The program does not say it for ${open} of them.`} {!box.push && 'With no pull request there is nothing for you to merge, so it stops once such a step is complete.'}
          </p>
        </>
      )}
      <div className="go__fields">
        <label className="go__field">
          Paid calls for all of them, at most
          <input className="wire__input go__cap" inputMode="numeric" autoComplete="off" value={box.cap} readOnly={busy} onChange={(e) => typeAhead(id, { cap: e.target.value })} />
        </label>
        <label className="go__field">
          Hours, 1 to 24
          <input className="wire__input go__cap" inputMode="numeric" autoComplete="off" value={box.hours} readOnly={busy} onChange={(e) => typeAhead(id, { hours: e.target.value })} />
        </label>
      </div>
      <button type="submit" className="btn" disabled={busy}>
        {box.busy === 'look' ? 'Looking' : box.seen ? 'Look again' : 'Look first'}
      </button>
      {box.busy === 'look' && (
        <p className="build__note" role="status">
          Looking. Who would be paid is asked for each step, and nothing is made. This can take a minute.
        </p>
      )}
    </form>
  )
}

// ---------- the confirm ----------

const coversWords = (c: AheadCovers): string[] => [`${c.on === null ? 'At' : `${VENDORS[c.on]}, at`} most ${paidCalls(c.cap)}${smallCalls(c.small)}. ${c.then === null ? `Then nothing is pushed. ${NO_PULL}` : THEN[c.then]}`, ...c.seats]

const sureWords = ({ steps, sure, all }: AheadLook): string =>
  sure === steps.length ? `They can take ${all}, so that is enough for each of them.` : `They can take ${all}, so it is enough for ${sure} of the ${steps.length} for certain. When the next one does not fit into what is left, it stops.`

function lookLines(look: AheadLook, now: number): [string, string[]][] {
  const rows = look.steps.map((c): [string, string[]] => [c.step, coversWords(c)])
  if (look.left.length > 0) rows.push(['Not one of them', look.left.map((l) => `${l.step}: ${l.why}`)])
  const small = look.steps.reduce((n, c) => n + c.small, 0)
  rows.push(
    ['All together', [`At most ${paidCalls(look.cap)}. ${sureWords(look)}`, ...(small > 0 ? [`Up to ${small} of these ${small === 1 ? 'is a small Haiku call' : 'are small Haiku calls'}, at most one before each run: it reads how full Claude's windows are, where what is known of them is old.`] : [])]],
    ['Its folder', ['Copied into each folder: what .worktreeinclude in the repository names, also a .env if it is named there.', 'Linked there: the folders that worktree.symlinkDirectories names, in .claude/settings.json and .claude/settings.local.json.']],
    ['Until', [`${stamp(look.until, now)}, if you say so now. After that nothing is started, and what runs is left to finish.`]],
    ['Before each', ["It is looked at once more. Its folder is made. If who would be paid, its cap, its file or the program is not as it is here, or who is paid has no room, it stops, also where the step says to wait."]],
  )
  return rows
}

function Confirm({ id, box, view, now }: { id: string; box: AheadBox; view: WorkView | null; now: number }) {
  if (!box.seen) return null
  const { look } = box.seen
  const away = view?.into && view.into !== view.base && look.steps.some((c) => c.then === 'pr')
  return (
    <div className="go__confirm">
      <h3>{look.steps.length === 1 ? 'One step' : `${look.steps.length} steps`}, each when it becomes clear</h3>
      <Facts rows={lookLines(look, now)} />
      {away && (
        <p className="build__ask">
          {`The pull request of each goes into ${view.into}, which is origin's default branch, and not into ${view.base}. A step waits for one that is merged into ${view.base}, so the go-ahead gets no further by it.`}
        </p>
      )}
      <button type="button" className="btn btn--plate" onClick={() => void goAhead(id).then(toFold)}>
        Go ahead: at most {paidCalls(look.cap)}, {forHours(look.hours)}
      </button>
    </div>
  )
}

// ---------- where it stands ----------

const HOW: Record<NonNullable<State['ended']>['how'], string> = {
  done: 'It is through',
  time: 'Its time was over',
  stop: 'It stopped',
  you: 'You ended it',
  restart: 'It ended with the inbox it was given in',
}

function Started({ a }: { a: State }) {
  if (a.started.length === 0) return <p className="build__text">Nothing yet.</p>
  return (
    <ul className="ahead__runs">
      {a.started.map((r) => (
        <li key={`${r.step}:${r.at}`}>
          {r.step}, {clock(r.at)}: {r.run === null ? 'its run is not known' : <a href={`#/${r.run}`}>{r.run}</a>}.{' '}
          {r.out ? `Out, so its ${paidCalls(r.most)} ${r.most === 1 ? 'counts' : 'count'} whole.` : r.spent === null ? `What it paid for is not known here, so ${paidCalls(r.most)} ${r.most === 1 ? 'counts' : 'count'}.` : `Paid for: ${paidCalls(r.spent)}.`}
        </li>
      ))}
    </ul>
  )
}

function Standing({ id, a, box, now, lost }: { id: string; a: State; box: AheadBox; now: number; lost: number | null }) {
  const { paid, held, left } = usedBy(a)
  const out = a.started.some((r) => r.out)
  const { ended } = a
  return (
    <div>
      {lost !== null && <p className="build__away">The inbox has not answered since {clock(lost)}. This is how it was then.</p>}
      <p className="ahead__is" role="status">
        {ended ? `${HOW[ended.how]}, ${stamp(ended.at, now)}.` : `Live until ${stamp(a.look.until, now)}.`} {(ended?.how === 'stop' || ended?.how === 'restart') && a.left.length > 0 && 'It does not go on by itself.'}
        {a.other && `It is in another inbox on this machine${a.other.port === null ? '' : `, on port ${a.other.port}`}. End it there.`}
      </p>
      {ended?.how === 'stop' && <p className="build__ask">{ended.why}</p>}
      {ended && out && <p className="build__text">What still runs is left to finish.</p>}
      <dl className="build__facts">
        <div>
          <dt>Started</dt>
          <dd>
            <Started a={a} />
          </dd>
        </div>
        {!ended && (
          <div>
            <dt>Waits for</dt>
            <dd>
              {a.unknown ? <Lines of={[`Not known since ${clock(a.unknown.since)}, so nothing is started. It asks again each minute.`, a.unknown.why]} /> : <Lines of={a.waits.length > 0 ? a.waits : ['It is looking.']} />}
            </dd>
          </div>
        )}
        <div>
          <dt>Paid calls</dt>
          <dd>
            <Lines of={[`${paid} paid for${held > 0 ? `, ${held} held` : ''}, ${left} left of ${a.look.cap}.`]} />
          </dd>
        </div>
        {ended && a.left.length > 0 && (
          <div>
            <dt>Not done</dt>
            <dd>
              <Lines of={[list(a.left)]} />
            </dd>
          </div>
        )}
        {!ended && (
          <div>
            <dt>Until</dt>
            <dd>
              <Lines of={[`${stamp(a.look.until, now)}. After that nothing is started, and what runs is left to finish.`]} />
            </dd>
          </div>
        )}
      </dl>
      {a.live && !a.other && (
        <Own to="To end it here">
          <button type="button" className="btn ahead__act" disabled={box.busy !== null} onClick={() => void endAhead(id).then(toFold)}>
            {box.busy === 'stop' ? 'Ending it' : 'Start nothing more'}
          </button>
        </Own>
      )}
    </div>
  )
}

/** Opens the fold and goes to it. */
export const goToAhead = (build: BuildName): void => {
  openAhead(buildKey(build), true)
  toFold()
}

type Props = { view: WorkView | null; build: BuildName; stale: Stale | null; now: number; onChanged: () => void }

export function Ahead({ view, build, stale, now, onChanged }: Props) {
  const id = buildKey(build)
  const box = useAheadBox(id)
  const { ahead, lost } = useAhead()
  const mine = aheadOf(ahead, build)
  // When a run of it starts or ends, the build is read anew, as after a start by hand.
  const runs = mine ? mine.started.map((r) => `${r.step} ${r.run} ${r.out}`).join() : null
  const before = useRef(runs)
  useEffect(() => {
    if (before.current !== null && runs !== null && before.current !== runs) onChanged()
    before.current = runs
  }, [runs, onChanged])
  // From facts that are old nothing is offered, as nowhere on this sheet.
  const choices = view && !stale ? choicesOf(view) : []
  if (!mine && !choices.some((c) => c.not === null)) return null
  const open = box.open ?? (mine !== null && (mine.live || leftOver(mine, view)))
  return (
    <section className="ahead" aria-label="Run until it needs me">
      <h2 className="group__head">
        <button type="button" id={FOLD_ID} aria-expanded={open} onClick={() => openAhead(id, !open)}>
          Run until it needs me{mine && `: ${mine.live ? 'live' : stopWaits(mine, view) ? 'stopped' : 'over'}`} <span className="group__fold">{open ? 'hide' : 'show'}</span>
        </button>
      </h2>
      {open && (
        <>
          {mine && <Standing id={id} a={mine} box={box} now={now} lost={lost} />}
          {ahead?.live && !mine && (
            <p className="build__text">
              A go-ahead is live in <a href={`#/${buildHash(ahead.project, ahead.program)}`}>{ahead.program}</a>, and there is one at a time.
            </p>
          )}
          {!ahead?.live && choices.some((c) => c.not === null) && (
            <Own to="To give a go-ahead here">
              {mine && choices.some((c) => mine.left.includes(c.id)) && (
                <button type="button" className="btn ahead__act" disabled={box.busy !== null} onClick={() => takeRest(mine, choices)}>
                  Go on with the rest
                </button>
              )}
              <Form build={build} choices={choices} box={box} />
              <Confirm id={id} box={box} view={view} now={now} />
            </Own>
          )}
          {box.busy === 'start' && (
            <p className="build__note" role="status">
              Going ahead.
            </p>
          )}
          {box.error && (
            <div className="go__error" role="alert">
              {box.error.lead}
              {box.error.words && <pre>{box.error.words}</pre>}
            </div>
          )}
        </>
      )}
    </section>
  )
}
