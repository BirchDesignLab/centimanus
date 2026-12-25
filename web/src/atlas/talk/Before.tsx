// An empty conversation, before its first message: whether that can go, and the exact text that would be shared.
// Each comes on a press, under the buttons, inside the part that scrolls: the line to type in stays where it is,
// and so does the focus. What would put a thing right is text to read. Nothing here changes a setting.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from '../Icons.tsx'
import type { IconName } from '../Icons.tsx'
import { lookSays, nameOfItem, STANDS } from './look.ts'
import type { Item, Look } from './look.ts'
import type { Now, Session } from './session.ts'
import { asShown } from './sight.ts'
import { one } from './who.ts'
import { comesAs } from './words.ts'

const signs: Record<Item['is'], IconName> = { ready: 'check', missing: 'close', 'not known': 'more' }

function Looked({ said }: { said: Look }) {
  const [only] = said.items
  return <>
    <p className="tk-sum">{lookSays(said)}</p>
    {said.items.length === 1 ? only!.fix && <p className="at-caption">{only!.fix}</p>
      : <ol className="tk-items">{said.items.map((i) => <li key={i.what} className={i.is === 'ready' ? '' : 'is-open'}>
        <Icon name={signs[i.is]} size={15}/>
        <div><h3>{nameOfItem(i.what)} <span>{STANDS[i.is]}</span></h3><p>{i.words}</p>{i.fix && <p className="tk-fix">{i.fix}</p>}</div>
      </li>)}</ol>}
    {said.unseen.length > 0 && <><p className="at-caption">What only a message can show:</p><ul className="tk-unseen">{said.unseen.map((u) => <li key={u}>{u}</li>)}</ul></>}
  </>
}

/** What is said aloud as either of the two ends, once. */
function endOf(now: Now, was: Pick<Now, 'look' | 'preview'>): string {
  const { look, preview } = now
  if (look !== was.look && look && look.state !== 'asking') return look.state === 'said' ? lookSays(look.said) : look.state === 'failed' ? look.why : 'The check was left.'
  if (preview !== was.preview && preview && preview.state !== 'asking') return preview.state === 'said' ? 'What would be shared is shown.' : preview.why
  return ''
}

export function Before({ session, now, subject, label }: { session: Session; now: Now; subject: string; label: string }) {
  const { look, preview, list, who, draft } = now, asking = look?.state === 'asking', row = useRef<HTMLDivElement>(null), end = useRef<HTMLDivElement>(null)
  /** What was asked for last stands first, right under the buttons. */
  const [latest, asks] = useState<'look' | 'preview'>('look')
  const [aloud, tell] = useState({ n: 0, text: '' }), was = useRef<Pick<Now, 'look' | 'preview'>>({ look, preview })
  useEffect(() => {
    const text = endOf(now, was.current)
    was.current = { look, preview }
    if (text) tell((a) => ({ n: a.n + 1, text }))
  }, [look, preview])

  // What came under the buttons is brought into sight, as far as they stay in sight themselves. Not when the reader
  // has gone elsewhere meanwhile.
  const came = useRef({ look, preview })
  useLayoutEffect(() => {
    const before = came.current, list = row.current!.closest('.at-scroll')!
    came.current = { look, preview }
    if (!(look && look !== before.look) && !(preview && preview !== before.preview)) return
    const at = list.getBoundingClientRect(), top = row.current!.getBoundingClientRect().top - at.top, below = end.current!.getBoundingClientRect().bottom - at.bottom
    if (top >= 0 && top < at.height && below > 0) list.scrollTop += Math.min(below + 12, top - 12)
  }, [look, preview])

  const looked = look && <section key="look" className="tk-look" aria-label="Whether a first message can go">
    {look.state === 'said' ? <Looked said={look.said}/>
      : <p className="at-caption">{look.state === 'failed' ? look.why : asking ? 'Checking. It can take up to a minute. Nothing is sent, and you can type on.' : 'The check was left. Nothing was sent or changed.'}</p>}
  </section>
  const shared = preview && <section key="shared" className="tk-look" aria-label="What would be shared">
    {preview.state === 'said' ? <>
      <p className="at-caption">{one(list, preview.to)?.goes}</p>
      <pre className="tk-shared" tabIndex={0} aria-label="The exact text">{preview.shared}</pre>
      {!asShown(now, subject, label) && <p className="tk-old">This is from before your last change. <button type="button" className="at-inline" disabled={!draft.trim()} onClick={() => void session.preview(subject, label)}>Show it as it is now</button></p>}
    </> : <p className="at-caption">{preview.state === 'asking' ? 'Asking for the text.' : preview.why}</p>}
  </section>

  return <div className="tk-empty">
    <h2>What do you need to see?</h2>
    <p className="at-caption">Say it in your own words. {comesAs(one(list, who?.provider ?? null))}</p>
    <div className="tk-ways" ref={row}>
      {/* One button in one place, so that the hand and the focus stay on it. */}
      <button type="button" className="at-action" onClick={() => { asks('look'); void session.check() }}>{asking ? 'Leave the check' : look ? 'Check again' : 'Check'}</button>
      {who?.provider && <button type="button" className="at-action" aria-expanded={!!preview} disabled={!preview && !draft.trim()} onClick={() => { if (preview) session.hide(); else { asks('preview'); void session.preview(subject, label) } }}>
        {preview ? 'Hide what would be shared' : 'What would be shared'}</button>}
    </div>
    {latest === 'look' ? <>{looked}{shared}</> : <>{shared}{looked}</>}
    <div ref={end}/>
    <div className="tk-aloud" role="status">{aloud.text && <span key={aloud.n}>{aloud.text}</span>}</div>
  </div>
}
