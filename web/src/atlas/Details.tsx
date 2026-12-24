import type { Ref } from '../../../atlas/src/ids.ts'
import { areaRef, change, directory, label, result, revision, run, writers } from './workspace.ts'
import type { Area } from './relief.ts'
import { Icon } from './Icons.tsx'

export type Reading = { before: boolean; compare: (v: boolean) => void; writer: number; choose: (i: number) => void }
type Props = { focus: Ref; go: (ref: Ref) => void; reading: Reading }

function Writer({ before, compare }: Reading) {
  return <>
    <div className="at-kicker">Records · #147 · Windows</div>
    <h2>Writer <em>w2</em></h2>
    <div className="at-segment">
      <button aria-pressed={before} onClick={() => compare(true)}>Before fix</button>
      <button aria-pressed={!before} onClick={() => compare(false)}>After fix</button>
    </div>
    <article aria-live="polite">
      <div className="at-reading">{before ? 0 : 50} <span>/ 50</span></div>
      <div className="at-marks" aria-hidden="true">{Array.from({length: 50}, (_, i) => <i key={i} className={before ? '' : 'filled'}/>)}</div>
      <div className="at-caption">Database writes completed</div>
      <p>{before ? 'The writer waited 10,009 ms for the database lock and timed out.' : 'The writer got its turn and completed every write. Its longest write took 1,484 ms including commit time.'}</p>
    </article>
    <dl className="at-stat">
      <div><dt>Writers</dt><dd>6</dd></div>
      <div><dt>Delay</dt><dd>45 ms</dd></div>
      <div><dt>Searchable rows</dt><dd>{before ? 200 : 300}</dd></div>
      <div><dt>Source</dt><dd>{before ? 'Original control' : revision.slice(0, 7) + ' · w2'}</dd></div>
    </dl>
    <p className="at-caption">Historical example · The return point stays on the recorded result at {revision.slice(0, 7)}.</p>
  </>
}

export function Details({focus, go, reading}: Props) {
  const next = (ref: Ref, title: string, caption: string) => <button className="at-step" type="button" key={title} onClick={() => go(ref)}>
    <span><small>{caption}</small>{title}</span><Icon name="next" size={21}/>
  </button>
  if (focus.kind === 'area') {
    const section = directory[focus.area as Area]
    return <>
      <div className="at-kicker">Area · Centimanus</div><h2>{section.title}</h2>
      <h3>{section.question}</h3>
      <p>{section.about}</p>
      {focus.area === 'records' && next(change, 'Giving writers a turn', 'Change #147')}
      <div className="at-kicker at-related">Related areas</div>
      {section.adjacent.map(key => next(areaRef(key), directory[key].title, directory[key].question))}
    </>
  }
  if (focus.kind === 'change') return <>
    <div className="at-kicker">Records · #147</div>
    <h2>Giving writers <em>a turn</em></h2>
    <p>A writer that just wrote lets the others go first. To see the difference, follow six database writers as each tries to complete 50 writes.</p>
    <div className="at-kicker at-related">Tested revision</div>
    <code>{revision}</code>
    {next(run, 'Six writers · 45 ms delay', 'Windows run')}
  </>
  if (focus.kind === 'run') return <>
    <div className="at-kicker">Windows · {revision.slice(0, 7)}</div>
    <h2>Six <em>writers</em></h2>
    <p>Longest write per writer in the run with a 45 ms delay. Choose a writer to locate its mark on the dial. Writer w2 has a saved comparison.</p>
    <div className="at-writers">{writers.map((ms, i) => {
      const row = <><span>w{i}</span><span><b style={{ width: (ms / 2500 * 100) + '%' }}/></span><span>{ms.toLocaleString('en-US')} ms</span></>
      return <button key={i} aria-pressed={reading.writer === i} onClick={() => reading.choose(i)}>{row}</button>
    })}</div>
    {next(result, label(result), 'Inspect the saved result')}
  </>
  return focus.kind === 'result' ? <Writer {...reading}/> : null
}
