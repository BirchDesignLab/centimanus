// What an imported report says of the thing in front. Saved, newer, not known and to be decided each
// have a mark and a word of their own, so none is told by colour alone.
import type { ReactNode } from 'react'
import { keyOf, parseKey } from '../../../atlas/src/ids.ts'
import type { Ref } from '../../../atlas/src/ids.ts'
import { about, beside, came, leftAt, nameOf, parts, readings, roleOf, runOf, short, ways, when } from './evidence.ts'
import type { Item, Left, Newer, Report, SectionId, Subject } from './evidence.ts'
import { Icon } from './Icons.tsx'
import './evidence.css'

type Go = (ref: Ref) => void
type Props = { report: Report; focus: Ref; go: Go; back: () => void; there: boolean; marker: { on: boolean; toggle: () => void } | null }

const Tag = ({ is, children }: { is: 'saved' | 'newer' | 'unknown' | 'read'; children: ReactNode }) => <span className={'at-tag is-' + is}>{children}</span>
const Out = ({ to, children }: { to: string; children: ReactNode }) => to ? <a className="at-inline" href={to} target="_blank" rel="noreferrer">{children}<Icon name="go" size={14}/></a> : null
const Commit = ({ id }: { id: string }) => <code title={id}>{short(id)}</code>
const Facts = ({ rows }: { rows: (readonly [string, ReactNode] | null)[] }) => <dl className="at-stat">{rows.map(r => r && <div key={r[0]}><dt>{r[0]}</dt><dd>{r[1]}</dd></div>)}</dl>
// Any address the report gives is somebody's word. The place it goes to is said, not what it is.
const siteOf = (url: string) => url ? new URL(url).hostname : ''
const Text = ({ children: t }: { children: string }) => t.length < 900 ? <p>{t}</p> : <details className="at-long"><summary>{t.slice(0, 600)}… <span>All of it</span></summary><p>{t.slice(600)}</p></details>
const commitOf = (ref: Ref) => 'revision' in ref && ref.revision ? ref.revision : null

function Unknown({ items }: { items: string[] }) {
  return items.length ? <div className="at-unknown"><Tag is="unknown">Not known</Tag><ul>{items.map(t => <li key={t}>{t}</li>)}</ul></div> : null
}

const waited: Record<string, string> = { yes: 'It waited before too', no: 'New since the earlier observation' }

function Entry({ item: i, report, focus, go }: { item: Item; report: Report; focus: Ref; go: Go }) {
  const all = ways(report, i.refs, focus), to = all.slice(0, 6), urls = i.urls.slice(0, 3)
  const more = all.length - to.length + i.urls.length - urls.length
  return <li>
    <span className="at-kicker">{i.move ?? i.kind}</span>
    <Text>{i.text}</Text>
    {i.between && <span className="at-caption">Read {when(i.between.from)}, then {when(i.between.to)}</span>}
    {i.before && <span className="at-caption">{waited[i.before] ?? 'Whether it waited before is not known'}</span>}
    {i.read !== undefined && <span className="at-caption">Read {when(i.read)}</span>}
    {i.records.length > 0 && <span className="at-caption">From {i.records.length > 1 ? 'records' : 'record'} {i.records.join(', ')}</span>}
    {to.length + i.urls.length > 0 && <span className="at-row at-ways">
      {to.map(r => <button key={keyOf(r)} className="at-inline" onClick={() => go(r)}>{nameOf(report, r)}{commitOf(r) ? ' · ' + short(commitOf(r)!) : ''}</button>)}
      {urls.map(u => <Out key={u} to={u}>{siteOf(u)}</Out>)}
      {more > 0 && <span className="at-caption">and {more} more</span>}
    </span>}
  </li>
}

function Section({ id, title, items, ...rest }: { id: SectionId; title: string; items: Item[]; report: Report; focus: Ref; go: Go }) {
  if (!items.length) return null
  // What waits on a person and what is not known start open, however many they are.
  return <details className={'at-found is-' + id} open={id === 'decisions' || id === 'unknowns' || items.length < 4}>
    <summary><span>{title}</span><small>{items.length}</small></summary>
    {id === 'clear' && <p className="at-caption">Check again before starting. A snapshot gives no permission.{rest.report.independent.room !== null && ' There was room for ' + rest.report.independent.room + ' at once' + (rest.report.independent.read !== null ? ' as read ' + when(rest.report.independent.read) : '') + '.'}</p>}
    <ul>{items.map((item, n) => <Entry key={n} item={item} {...rest}/>)}</ul>
  </details>
}

function Beside({ n, go, report, left }: { n: Newer; go: Go; report: Report; left: Ref }) {
  const b = beside(n, left)
  return <li className="at-newer">
    <Tag is="newer">{b.tag}</Tag>
    <button className="at-step" onClick={() => go(parseKey(left.kind === 'result' && n.job ? n.job.ref : n.run)!)}>
      <span><small>{nameOf(report, parseKey(n.run)!)} · {short(n.revision)}{b.run ? ' · the whole run: ' + b.run : ''}</small>{b.is}</span><Icon name="next" size={21}/>
    </button>
    <Text>{n.text}</Text>
    <Unknown items={n.cannotTell}/>
  </li>
}

function Picked({ left, go, report }: { left: Left; go: Go; report: Report }) {
  return <>
    <div className="at-kicker at-related">You had picked</div>
    <button className="at-step" onClick={() => go(left.ref)}><span><small>{summed(left)}</small>{nameOf(report, left.ref)}</span><Icon name="next" size={21}/></button>
  </>
}

function Saved({ subject, report, focus, go }: { subject: Subject | null; report: Report; focus: Ref; go: Go }) {
  const read = subject && readings(subject), run = runOf(focus), commit = commitOf(focus), left = leftAt(report)
  const head = left && keyOf(left.ref) === keyOf(focus) ? report.back!.head : null
  return <>
    <Tag is="saved">Saved {focus.kind}</Tag>
    <h2>{nameOf(report, focus)}</h2>
    {read?.latest && <div className="at-came">{came(read.latest)}</div>}
    <Facts rows={[
      commit ? ['Commit', <Commit id={commit}/>] : null,
      run ? ['Run', nameOf(report, run).slice(4)] : null,
      read ? ['Earlier observation', read.earlier] : null,
      read ? ['Later observation', read.later] : null,
      head ? ['Head of its change', <>{commit ? head.moved ? 'moved on to ' : 'still ' : ''}<Commit id={head.now}/> · {when(head.read)}</>] : null,
    ]}/>
    {left?.picked && keyOf(left.ref) === keyOf(focus) && <Picked left={left.picked} go={go} report={report}/>}
    {subject?.then && !subject.now && <p className="at-caption">The later observation does not have it, and does not say that it is gone.</p>}
    {subject && <>
      <div className="at-kicker at-related">Newer evidence</div>
      {subject.newer.length > 0 ? <>
        <p className="at-caption">Beside what you saved, never in its place.{focus.kind === 'result' ? ' Matched by name only.' : ''}</p>
        <ul>{subject.newer.map(n => <Beside key={n.run} n={n} left={focus} go={go} report={report}/>)}</ul>
      </> : null}
      {subject.why && <Unknown items={[subject.why]}/>}
    </>}
  </>
}

function Later({ newer: n, report, focus, back }: { newer: Newer; report: Report; focus: Ref; back: () => void }) {
  const job = focus.kind === 'result' ? n.job : null, b = beside(n, focus)
  return <>
    <Tag is="newer">{b.tag}</Tag>
    <h2>{nameOf(report, focus)}</h2>
    <div className="at-came">{b.is}</div>
    <p>This is not what you saved.{n.covers === 'another revision' ? ' It is of another commit, so it may answer another question.' : ''}</p>
    <Text>{n.text}</Text>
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
      <Out to={(job ?? n).url}>{siteOf((job ?? n).url)}</Out>
    </div>
  </>
}

const summed = ({ subject }: Left) => {
  const latest = subject && readings(subject).latest
  return [latest && came(latest), subject && subject.newer.length + (subject.newer.length === 1 ? ' newer run' : ' newer runs') + ' beside it'].filter(Boolean).join(' · ')
}

function Away({ report, there, back, go }: Pick<Props, 'report' | 'there' | 'back' | 'go'>) {
  const left = leftAt(report)
  return <>
    <Tag is="read">Imported snapshot</Tag>
    <h2>While you were <em>away</em></h2>
    <p className="at-caption">{when(report.from)} to {when(report.to)}</p>
    <p>{report.extent}</p>
    {left && <div className="at-place">
      <Tag is="saved">Where you left off</Tag>
      <h3>{left.ref.kind === 'project' ? 'The whole map' : nameOf(report, left.ref)}</h3>
      <p className="at-caption">{summed(left)}</p>
      {left.picked && <Picked left={left.picked} go={go} report={report}/>}
      {!there && <button className="at-action at-hot" onClick={back}><Icon name="undo"/>Return to it</button>}
    </div>}
  </>
}

export function Evidence({ report, focus, go, back, there, marker }: Props) {
  const role = roleOf(report, keyOf(focus)), inside = parts(report, focus), commit = commitOf(focus)
  const word = (r: Ref) => {
    const role = roleOf(report, keyOf(r))
    return role.is === 'newer' ? beside(role.newer, r).tag.split(' · ')[0] : role.is === 'saved' ? 'Saved' : 'Read'
  }
  return <>
    {focus.kind === 'project' ? <Away report={report} there={there} back={back} go={go}/>
      : role.is === 'saved' ? <Saved subject={role.subject} report={report} focus={focus} go={go}/>
        : role.is === 'newer' ? <Later newer={role.newer} report={report} focus={focus} back={back}/>
          : <>
            <Tag is="read">{focus.kind === 'change' ? 'Change' : 'Also read'}</Tag>
            <h2>{nameOf(report, focus)}</h2>
            {commit && <p className="at-caption">At commit <Commit id={commit}/></p>}
          </>}
    {inside.length > 0 && <div className="at-kicker at-related">{focus.kind === 'run' ? 'Results named' : 'Runs named'}</div>}
    {inside.map(r => <button key={keyOf(r)} className="at-step" onClick={() => go(r)}>
      <span><small>{word(r)} · {short(commitOf(r)!)}</small>{nameOf(report, r)}</span><Icon name="next" size={21}/>
    </button>)}
    {about(report, focus).map(s => <Section key={s.id} id={s.id} title={s.title} items={s.items} report={report} focus={focus} go={go}/>)}
    {marker && <button className="at-inline at-related" onClick={marker.toggle}><Icon name={marker.on ? 'trash' : 'pin'} size={15}/>{marker.on ? 'Take its marker off the map' : 'Put a marker on the map'}</button>}
  </>
}
