// Under the list of the builds: an approved plan becomes one. A paired browser names the plan's file, looks at
// the steps it would make, and keeps them. What the conductor said is set as text.

import type { PlanLook, PlanStep } from '../../../server/src/types.ts'
import { Own } from './Go.tsx'
import { keepPlan, lookAtPlan, mayKeep, openPlan, typePlan, usePlanBox } from './planStore.ts'
import type { PlanFields } from './planStore.ts'
import type { BuildName } from './words.ts'
import './build.css'

const VENDORS: Record<string, string> = { claude: 'Claude', codex: 'Codex' }
const IS: Record<PlanStep['is'], string> = { new: 'new', changed: 'changed', same: 'as it is', kept: 'kept, not in the plan' }

const then = (s: PlanStep): string => (s.then === null ? 'then nothing is pushed' : s.then === 'push' ? 'then its branch is pushed' : 'then its branch is pushed and a pull request is opened')

/** A step in one line: what it needs, its branch, who works on it, its cap, and what comes after it or what it asks of you. */
export const stepWords = (s: PlanStep): string =>
  [s.needs.length > 0 ? `needs ${s.needs.join(', ')}` : 'needs nothing', ...(s.branch ? [`branch ${s.branch}`] : []), ...(s.on ? [VENDORS[s.on] ?? s.on] : []), ...(s.cap !== null ? [`cap ${s.cap}`] : []), ...(s.kind !== 'you' ? [then(s)] : s.what ? [`for you: ${s.what}`] : [])].join(' · ')

const keptWords = ({ writes, name }: PlanLook): string =>
  writes.program ? `Program ${name}` : writes.plan ? `Program ${name} stays as it is kept. Only the plan's words are new.` : `Program ${name} and the plan's words are as they are kept. There is nothing to keep.`

const Lines = ({ of }: { of: string[] }) => (
  <>
    {of.map((line, i) => (
      <p key={i} className="build__text">
        {line}
      </p>
    ))}
  </>
)

function Field({ name, label, hint }: { name: keyof PlanFields; label: string; hint: string }) {
  const box = usePlanBox()
  return (
    <label className="go__field">
      {label}
      <input className="wire__input" autoComplete="off" spellCheck={false} placeholder={hint} value={box[name]} readOnly={box.busy !== null} onChange={(e) => typePlan({ [name]: e.target.value })} />
    </label>
  )
}

function Seen({ onKept }: { onKept: (b: BuildName) => void }) {
  const box = usePlanBox()
  if (!box.seen) return null
  const { look, problems, draft } = box.seen
  if (!look)
    return (
      <div className="go__error" role="alert">
        There is nothing to keep yet:
        <ul>
          {problems.map((p, i) => (
            <li key={i} className="planin__problem">
              {p}
            </li>
          ))}
        </ul>
        {draft && (
          <div className="planin__draft">
            <p className="build__text">A table to start from. Copy it into the plan, above its first task, fill in Cap, and look again. Its needs are read from the plan's text, so look at them.</p>
            <Lines of={draft.says} />
            <pre tabIndex={0} aria-label="A table to copy into the plan">
              {draft.text}
            </pre>
          </div>
        )}
      </div>
    )
  return (
    <div className="go__confirm" role="status">
      <h3>{keptWords(look)}</h3>
      <p className="build__text">
        In {look.project}. {look.repo}, from {look.base}, {look.atOnce} at once.
      </p>
      <ol className="planin__steps">
        {look.steps.map((s) => (
          <li key={s.id}>
            <span className="caps">
              {s.id} · {s.kind} · {IS[s.is]}
            </span>
            <p className="build__text">{stepWords(s)}</p>
          </li>
        ))}
      </ol>
      <Lines of={[...look.changes, ...look.notes.map((n) => `Note: ${n}`)]} />
      {mayKeep(box) && (
        <button type="button" className="btn btn--plate planin__keep" onClick={() => void keepPlan(onKept)}>
          Keep
        </button>
      )}
    </div>
  )
}

export function PlanIn({ onKept }: { onKept: (b: BuildName) => void }) {
  const box = usePlanBox()
  return (
    <section className="group planin">
      <h2 className="group__head" title="An approved plan becomes a build.">
        <button type="button" onClick={() => openPlan(!box.open)} aria-expanded={box.open}>
          Add a plan <span className="group__fold">{box.open ? 'hide' : 'show'}</span>
        </button>
      </h2>
      {box.open && (
        <div className="planin__in">
          <Own to="To add a plan here">
            <form
              aria-label="Add a plan"
              onSubmit={(e) => {
                e.preventDefault()
                void lookAtPlan()
              }}
            >
              <Field name="file" label="The plan's file" hint="its full path, ending in .md" />
              <Field name="program" label="The program's name" hint="a new one, or one that is there" />
              <details>
                <summary>Repository, base branch, how many at once</summary>
                <Field name="repo" label="Repository" hint="full path; left out: the program's own" />
                <Field name="base" label="Base branch" hint="left out: the program's own, or main" />
                <Field name="atOnce" label="Steps at once" hint="left out: the program's own, or 1" />
                <p className="build__note">A new program needs its repository.</p>
              </details>
              <button type="submit" className="btn" disabled={box.busy !== null}>
                {box.busy === 'look' ? 'Looking' : box.seen ? 'Look again' : 'Look first'}
              </button>
            </form>
            {box.busy === 'keep' && (
              <p className="build__note" role="status">
                Keeping it.
              </p>
            )}
            <Seen onKept={onKept} />
          </Own>
          {box.error && (
            <div className="go__error" role="alert">
              {box.error.lead}
              {box.error.words && <pre>{box.error.words}</pre>}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
