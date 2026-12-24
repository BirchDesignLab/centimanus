// What an imported report says of the thing in front. Saved, newer, not known and to be decided each
// have a mark and a word of their own, so none is told by colour alone.
import type { ReactNode } from 'react'
import { keyOf, parseKey } from '../../../atlas/src/ids.ts'
import type { Ref } from '../../../atlas/src/ids.ts'
import { about, came, nameOf, parts, roleOf, runOf, short, ways, when } from './evidence.ts'
import type { Item, Newer, Report, SectionId, Subject } from './evidence.ts'
import { Icon } from './Icons.tsx'
import './evidence.css'

type Go = (ref: Ref) => void
type Props = { report: Report; focus: Ref; go: Go; back: () => void; there: boolean; marker: { on: boolean; toggle: () => void } | null }

const Tag = ({ is, children }: { is: 'saved' | 'newer' | 'unknown' | 'read'; children: ReactNode }) => <span className={'at-tag is-' + is}>{children}</span>
const Out = ({ to, children }: { to: string; children: ReactNode }) => to ? <a className="at-inline" href={to} target="_blank" rel="noreferrer">{children}<Icon name="go" size={14}/></a> : null
const Commit = ({ id }: { id: string }) => <code title={id}>{short(id)}</code>
const Facts = ({ rows }: { rows: (readonly [string, ReactNode] | null)[] }) => <dl className="at-stat">{rows.map(r => r && <div key={r[0]}><dt>{r[0]}</dt><dd>{r[1]}</dd></div>)}</dl>
const commitOf = (ref: Ref) => 'revision' in ref && ref.revision ? ref.revision : null

function Unknown({ items }: { items: string[] }) {
  return items.length ? <div className="at-unknown"><Tag is="unknown">Not known</Tag><ul>{items.map(t => <li key={t}>{t}</li>)}</ul></div> : null
}

const waited: Record<string, string> = { yes: 'It waited before too', no: 'New since the earlier observation' }

function Entry({ item: i, report, focus, go }: { item: Item; report: Report; focus: Ref; go: Go }) {
  const to = ways(report, i.refs, focus).slice(0, 6)
  return <li>
    <span className="at-kicker">{i.move ?? i.kind}</span>
    <p>{i.text}</p>
    {i.between && <span className="at-caption">Read {when(i.between.from)}, then {when(i.between.to)}</span>}
    {i.before && <span className="at-caption">{waited[i.before] ?? 'Whether it waited before is not known'}</span>}
    {to.length + i.urls.length > 0 && <span className="at-row at-ways">
      {to.map(r => <button key={keyOf(r)} className="at-inline" onClick={() => go(r)}>{nameOf(report, r)}{commitOf(r) ? ' · ' + short(commitOf(r)!) : ''}</button>)}
      {i.urls.slice(0, 3).map(u => <Out key={u} to={u}>Source</Out>)}
    </span>}
  </li>
}

function Section({ id, title, items, ...rest }: { id: SectionId; title: string; items: Item[]; report: Report; focus: Ref; go: Go }) {
  if (!items.length) return null
  // What waits on a person and what is not known start open, however many they are.
  return <details className={'at-found is-' + id} open={id === 'decisions' || id === 'unknowns' || items.length < 4}>
    <summary><span>{title}</span><small>{items.length}</small></summary>
    {id === 'clear' && <p className="at-caption">Check again before starting. A snapshot gives no permission.</p>}
    <ul>{items.map((item, n) => <Entry key={n} item={item} {...rest}/>)}</ul>
  </details>
}

function Beside({ n, go, report }: { n: Newer; go: Go; report: Report }) {
  return <li className="at-newer">
    <Tag is="newer">Newer · {n.covers}</Tag>
    <button className="at-step" onClick={() => go(parseKey(n.job?.ref ?? n.run)!)}>
      <span><small>{nameOf(report, parseKey(n.run)!)} · {short(n.revision)}{n.job ? '' : ' · the whole run'}</small>{came(n.job ?? n.outcome)}</span><Icon name="next" size={21}/>
    </button>
    <Unknown items={n.cannotTell}/>
  </li>
}

function Saved({ subject, report, focus, go }: { subject: Subject | null; report: Report; focus: Ref; go: Go }) {
  const latest = subject?.now ?? subject?.then, run = runOf(focus), commit = commitOf(focus)
  return <>
    <Tag is="saved">Saved {focus.kind}</Tag>
    <h2>{nameOf(report, focus)}</h2>
    {latest && <div className="at-came">{came(latest)}</div>}
    <Facts rows={[
      commit ? ['Commit', <Commit id={commit}/>] : null,
      run ? ['Run', nameOf(report, run).slice(4)] : null,
      subject ? ['First read', subject.then ? came(subject.then) + ' · ' + when(subject.then.read) : 'not read'] : null,
      subject ? ['Read again', subject.now ? came(subject.now) + ' · ' + when(subject.now.read) : 'not read'] : null,
    ]}/>
    {subject?.then && !subject.now && <p className="at-caption">The later observation does not have it, and does not say that it is gone.</p>}
    {subject && <>
      <div className="at-kicker at-related">Newer evidence</div>
      {subject.newer.length > 0 ? <>
        <p className="at-caption">Beside what you saved, never in its place.{focus.kind === 'result' ? ' Matched by name only.' : ''}</p>
        <ul>{subject.newer.map(n => <Beside key={n.run} n={n} go={go} report={report}/>)}</ul>
      </> : null}
      {subject.why && <Unknown items={[subject.why]}/>}
    </>}
  </>
}

function Later({ newer: n, report, focus, back }: { newer: Newer; report: Report; focus: Ref; back: () => void }) {
  const job = focus.kind === 'result' ? n.job : null
  return <>
    <Tag is="newer">Newer · {n.covers}</Tag>
    <h2>{nameOf(report, focus)}</h2>
    <div className="at-came">{came(job ?? n.outcome)}</div>
    <p>This is not what you saved. {n.covers === 'the same revision' ? 'It is of the same commit, from a later attempt or run.' : 'It is of another commit, so it may answer another question.'}</p>
    <Facts rows={[
      ['Commit', <Commit id={n.revision}/>],
      ['Head of the change', n.head],
      ['Run', nameOf(report, parseKey(n.run)!).slice(4)],
      job ? ['It ran', job.ran] : null,
      ['Read', when((job ?? n).read)],
    ]}/>
    <Unknown items={n.cannotTell}/>
    <div className="at-row">
      <button className="at-action at-hot" onClick={back}><Icon name="undo"/>Return to what you saved</button>
      <Out to={(job ?? n).url}>On GitHub</Out>
    </div>
  </>
}

function Away({ report, there, back }: Pick<Props, 'report' | 'there' | 'back'>) {
  const left = report.back?.subjects[0]
  return <>
    <Tag is="read">Imported snapshot</Tag>
    <h2>While you were <em>away</em></h2>
    <p className="at-caption">{when(report.from)} to {when(report.to)}</p>
    <p>{report.extent}</p>
    {report.back && <div className="at-place">
      <Tag is="saved">Where you left off</Tag>
      <h3>{nameOf(report, parseKey(report.back.place.ref)!)}</h3>
      <p className="at-caption">{[left?.then && came(left.then), left && left.newer.length + ' newer beside it'].filter(Boolean).join(' · ')}</p>
      {!there && <button className="at-action at-hot" onClick={back}><Icon name="undo"/>Return to it</button>}
    </div>}
  </>
}

export function Evidence({ report, focus, go, back, there, marker }: Props) {
  const role = roleOf(report, keyOf(focus)), inside = parts(report, focus), commit = commitOf(focus)
  const word = { saved: 'Saved', newer: 'Newer', read: 'Read' }
  return <>
    {focus.kind === 'project' ? <Away report={report} there={there} back={back}/>
      : role.is === 'saved' ? <Saved subject={role.subject} report={report} focus={focus} go={go}/>
        : role.is === 'newer' ? <Later newer={role.newer} report={report} focus={focus} back={back}/>
          : <>
            <Tag is="read">{focus.kind === 'change' ? 'Change' : 'Also read'}</Tag>
            <h2>{nameOf(report, focus)}</h2>
            {commit && <p className="at-caption">At commit <Commit id={commit}/></p>}
          </>}
    {inside.length > 0 && <div className="at-kicker at-related">{focus.kind === 'run' ? 'Results named' : 'Runs named'}</div>}
    {inside.map(r => <button key={keyOf(r)} className="at-step" onClick={() => go(r)}>
      <span><small>{word[roleOf(report, keyOf(r)).is]} · {short(commitOf(r)!)}</small>{nameOf(report, r)}</span><Icon name="next" size={21}/>
    </button>)}
    {about(report, focus).map(s => <Section key={s.id} id={s.id} title={s.title} items={s.items} report={report} focus={focus} go={go}/>)}
    {marker && <button className="at-inline at-related" onClick={marker.toggle}><Icon name={marker.on ? 'trash' : 'pin'} size={15}/>{marker.on ? 'Take its marker off the map' : 'Put a marker on the map'}</button>}
  </>
}
