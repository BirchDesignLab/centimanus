// The conversation beside the design. It draws what the session knows and keeps nothing but what is unfolded.
// Everything that was said is text and is shown as text.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { see } from '../../../../atlas/src/canvas/index.ts'
import { Icon } from '../Icons.tsx'
import type { IconName } from '../Icons.tsx'
import { Chooser } from '../providers/Chooser.tsx'
import { Crossing } from '../providers/Crossing.tsx'
import { doubts } from '../providers/words.ts'
import { ToolButton } from '../ToolButton.tsx'
import { Before } from './Before.tsx'
import { givenTo, next, running, took } from './lines.ts'
import type { Answer, AnswerState, Said } from './lines.ts'
import type { Now, Session } from './session.ts'
import { atItsEnd, idle, headOf, keyIn, pickedIn, reading, resends, strayed, withIn } from './sight.ts'
import { nameOf, one as oneOf, strangers } from './who.ts'
import { forTries, goesAlong, LONGEST, needsThread, stateWords } from './words.ts'
import type { Notice } from './words.ts'
import './talk.css'

const signs: Record<AnswerState, IconName> = { arriving: 'more', stopping: 'more', done: 'check', failed: 'close', cancelled: 'close', 'broken off': 'link' }
const State = ({ icon, kind = '', children }: { icon: IconName; kind?: string; children: ReactNode }) =>
  <div className={'tk-state' + (kind && ' is-' + kind)}><Icon name={icon} size={15}/><span>{children}</span></div>
const troubled = (a: Answer) => (['failed', 'cancelled', 'broken off'].includes(a.state) ? 'trouble' : '')

function One({ said, now, gone, children }: { said: Said; now: Now; gone: boolean; children?: ReactNode }) {
  const [open, unfold] = useState(false), last = said.answers.at(-1)!, before = said.answers.slice(0, -1)
  return <>
    <article className="tk-said">
      <div className="at-row"><span className="at-kicker">You</span><span className="tk-about">{said.label}</span></div>
      <p>{said.text}</p>
      <button type="button" className="at-inline tk-small" aria-expanded={open} onClick={() => unfold(!open)}>{open ? 'Hide what was shared' : 'What was shared'}</button>
      {open && givenTo(said).map((g, _, all) => <div key={g.from}>
        {all.length > 1 && <p className="at-caption">{forTries(g.from, g.to)}</p>}
        <pre className="tk-shared" tabIndex={0}>{g.shared}</pre>
      </div>)}
    </article>
    <article className="tk-answer" aria-busy={last.state === 'arriving' && !gone}>
      <div className="at-kicker">{nameOf(now.list, said.provider)}</div>
      {before.length > 0 && <details className="tk-before"><summary>{before.length === 1 ? 'An earlier try' : `${before.length} earlier tries`}</summary>
        {before.map((a) => <div key={a.attempt}>{a.text && <p>{a.text}</p>}<State icon={signs[a.state]} kind="trouble">{a.why}</State></div>)}
      </details>}
      {last.text && <p>{last.text}</p>}
      <State icon={signs[last.state]} kind={troubled(last)}>{stateWords(last, took(now.design, said.turn, last), gone)}</State>
      {last.notes.map((n, i) => <State key={i} icon="note">{n}</State>)}
      {children}
    </article>
  </>
}

export function Thread({ session, now, subject, label, local, day }: {
  session: Session; now: Now; subject: string; label: string
  /** What was written here about the subject without anybody to answer, or nothing. */
  local: ReactNode; day: (at: number) => string
}) {
  const root = useRef<HTMLDivElement>(null), scroll = useRef<HTMLDivElement>(null), field = useRef<HTMLTextAreaElement>(null)
  const [listed, unlist] = useState(false), [removing, askAbout] = useState<string | null>(null), [below, setBelow] = useState(false)
  const { list, who, heard, design, sending, post, draft } = now, turns = heard.turns, last = turns.at(-1)?.answers.at(-1)
  const over = idle(now), going = over ? null : running(heard), stopping = last?.state === 'stopping' || now.asking === 'stop'
  const others = now.talks.filter((t) => t.conversation !== now.current)
  const shut = now.shut ?? strangers(withIn(now), list), { crossing } = now.choice
  /** Turns that who gets the next message has not seen: Send shows what goes along, and sends nothing. */
  const missed = now.missed && now.missed.by === who?.provider ? now.missed.turns.length : 0
  /** One who is alone needs no choosing, and stands in the head. */
  const several = !!list && (list.all.length > 1 || !!who?.provider && (!oneOf(list, who.provider) || !!heard.provider && heard.provider !== who.provider))
  /** Who had the last message, or gets the first. */
  const is = oneOf(list, heard.provider ?? who?.provider ?? null)
  /** Nothing was said here yet, so this is where one looks before the first message. */
  const waits = reading(now), first = !turns.length && !sending && !shut && !waits
  const blocked = !who?.ready || !!shut || !!going || !!sending, again = !blocked && !now.asking && next(heard)

  // What comes is followed only while the thread is at its end. It is the reader's to go back there.
  const atEnd = useRef(true), width = useRef(0)
  function toEnd() {
    width.current = scroll.current!.clientWidth
    scroll.current!.scrollTop = scroll.current!.scrollHeight
    atEnd.current = true
    setBelow(false)
  }
  // What would cross is read from its beginning, and nothing takes it from under the reader.
  const reads = useRef(false)
  reads.current = !!crossing
  useLayoutEffect(() => { if (reads.current) return; if (atEnd.current) toEnd(); else setBelow(true) }, [heard, sending])
  useLayoutEffect(() => { if (!reads.current) toEnd() }, [now.current])
  // Words under it, or a taller line to type in, take room from the thread. Its end is still its end.
  useEffect(() => {
    const observer = new ResizeObserver(() => { if (atEnd.current && !reads.current) toEnd() })
    observer.observe(scroll.current!)
    return () => observer.disconnect()
  }, [])

  // A button that did its work is gone with it, or off. The keyboard's place is then the thread itself, and not
  // the line to type in: a key pressed twice would send what stands there.
  const inside = useRef(false)
  useLayoutEffect(() => { if (inside.current && document.activeElement === document.body) scroll.current!.focus({ preventScroll: true }) })
  useEffect(() => { inside.current = root.current!.contains(document.activeElement) })

  // What is unfolded at the end leaves the reader above it, though nothing was scrolled.
  const measure = () => { atEnd.current = atItsEnd(scroll.current!) }
  // Try again comes a moment after the last line, and is in sight whole.
  useLayoutEffect(() => { if (atEnd.current && !reads.current) toEnd() }, [!!again])
  useEffect(() => session.regards(subject, label), [subject, label])
  // Before the first message the reader is above what came under the buttons, and typing does not take them to its end.
  useLayoutEffect(() => { if (first) measure() }, [now.look, now.preview])
  function stop() {
    void session.stop()
    toHands()
  }
  /** Where the hands are for what comes next. On a phone that would bring up its keyboard, and nobody asked for it. */
  const toHands = () => (window.matchMedia('(pointer: coarse)').matches ? scroll : field).current?.focus({ preventScroll: true })
  // The rows below a removed one move up, under a second press that was not meant for them.
  const removedAt = useRef(-Infinity)
  function remove(conversation: string) {
    removedAt.current = performance.now()
    askAbout(null)
    session.forget(conversation)
  }
  function send() {
    if (blocked || crossing || !draft.trim()) return
    atEnd.current = true
    void session.send(subject, label)
  }
  function another() {
    unlist(false)
    session.fresh()
    // Not where Enter sends, while there is something to send.
    ;(draft.trim() || sending ? scroll : field).current?.focus({ preventScroll: true })
  }
  const sentence = (n: Notice) => <p>{n.says} {n.way === 'another' && <button type="button" className="at-inline" onClick={another}>Start another conversation</button>}</p>

  return <div className="tk" ref={root}>
    <div className="tk-head">
      <span className="tk-who">{headOf(now)}</span>
      {others.length > 0 && <button type="button" className="at-inline" aria-expanded={listed} onClick={() => unlist(!listed)}>Earlier <span className="tk-count">{others.length}</span></button>}
      <ToolButton icon="add" name="New conversation" off={now.current === null || post?.state === 'posting'} onClick={another}/>
    </div>
    {listed && others.length > 0 && <ul className="tk-list" aria-label="Earlier conversations" onClickCapture={(e) => { if (performance.now() - removedAt.current < 600) e.stopPropagation() }}>
      {others.map((t) => <li key={t.conversation}>
        <button type="button" className="tk-row" disabled={post?.state === 'posting'} onClick={() => { unlist(false); session.resume(t.conversation) }}><span>{t.about}</span><small>{day(t.at)}</small></button>
        <button type="button" className="at-inline" aria-label={`Remove: ${t.about}`} aria-expanded={removing === t.conversation} onClick={() => askAbout(removing === t.conversation ? null : t.conversation)}>Remove</button>
        {removing === t.conversation && <div className="tk-remove">
          <p>Its design goes from this browser, with what you did to it by hand. The inbox still has what was said.</p>
          <button type="button" className="at-action" onClick={() => remove(t.conversation)}>Remove from this browser</button>
        </div>}
      </li>)}</ul>}
    <div className="at-scroll at-thread" ref={scroll} tabIndex={-1} onClick={() => requestAnimationFrame(measure)} onScroll={() => {
      // At another width the words break anew, and the browser scrolls by itself. That is not the reader leaving the end.
      if (atEnd.current && !reads.current && scroll.current!.clientWidth !== width.current) toEnd()
      else measure()
      if (atEnd.current) setBelow(false)
    }}>
      {local}
      {first && <Before session={session} now={now} subject={subject} label={label}/>}
      {turns.map((t, i) => <One key={t.turn} said={t} now={now} gone={over}>
        {again && i === turns.length - 1 && now.doubt === t.turn && <p className="at-caption" role="status">{doubts(nameOf(list, t.provider))}</p>}
        {again && i === turns.length - 1 && <div className="tk-ways">
          {strayed(now) ? <button type="button" className="at-action" onClick={() => { session.anewFrom(); toHands() }}><Icon name="redo" size={15}/>Write it as a new message</button>
            : <button type="button" className="at-action" onClick={() => void session.retry(now.doubt === t.turn)}><Icon name="redo" size={15}/>{now.doubt === t.turn ? 'Go on and try again' : 'Try again'}</button>}
          {(needsThread(last?.problem ?? null) || now.doubt === t.turn) && is?.can.resume && <button type="button" className="at-inline" onClick={() => void session.rethread()}>Begin a new thread of {is.name}</button>}
        </div>}
      </One>)}
      {sending && <article className="tk-said">
        <div className="at-row"><span className="at-kicker">You</span><span className="tk-about">{sending.label}</span></div>
        <p>{sending.text}</p>
        {post?.state === 'unknown' ? <>
          <State icon="link" kind="trouble">{post.why}</State>
          <div className="tk-ways"><button type="button" className="at-action" disabled={!resends(now)} onClick={() => void session.resend()}>Send again</button>
            <button type="button" className="at-inline" onClick={session.withdraw}>Take it back to edit</button></div>
          <p className="at-caption">Sent again it is the same message{sending.provider && `, for ${nameOf(list, sending.provider)}`}, and counts once.</p>
        </> : <State icon="more">{post?.state === 'sent' ? 'Sent' : 'Sending'}</State>}
      </article>}
      {crossing && list && <Crossing key={now.choice.to} all={list.all} choice={now.choice} turns={turns} off={blocked} onTick={session.along} onAgain={session.anew} onFresh={() => void session.afresh()}
        onSend={() => { atEnd.current = true; toHands(); void session.agree() }} onLeave={() => { toHands(); session.stay() }}/>}
    </div>
    <div className="at-compose">
      {below && <button type="button" className="at-action tk-below" onClick={toEnd}><Icon name="down" size={14}/>Newest</button>}
      <div className="tk-news" role="status">
        {shut ? sentence(shut) : now.notice && sentence(now.notice)}
        {post?.state === 'unknown' && <p>A message may not have arrived. It stands above, to be sent again or taken back.</p>}
        {now.warning && <p>{now.warning}</p>}
      </div>
      {now.link === 'lost' && <p className="tk-line">The connection was lost. The page asks for it again by itself.</p>}
      {several && <Chooser all={list.all} to={who?.provider ?? now.choice.to} choose={session.choose} answering={going ? turns.at(-1)!.provider : null} unseen={missed}/>}
      <p className="tk-line">{going ? stopping ? 'The answer is being stopped.' : 'The answer is being written.' : first && is?.kind === 'model' && !is.ready ? 'This cannot be sent yet. Check says why.'
        : waits ? 'The conversation is being read. Nothing can be sent until then.'
        : who && !who.ready ? <>{several && who.provider ? 'Nothing can be sent there yet.' : who.why} <button type="button" className="at-inline tk-small" onClick={() => void session.ask()}>Ask again</button></>
        : <><span>Shares: </span><b>{label}</b><span> · {goesAlong(design && see(design).length, pickedIn(now) !== null)}</span></>}</p>
      <div className="at-entry">
        <textarea ref={field} rows={3} maxLength={LONGEST} value={draft} aria-label="What you need" placeholder={turns.length ? 'Go on…' : 'Say what you need…'}
          onChange={(e) => session.type(e.target.value)}
          onKeyDown={(e) => {
            const does = keyIn(e)
            if (does === 'types') return
            e.preventDefault()
            if (does === 'sends') send()
          }}/>
        {/* Both are always there, each in its place, so that neither can come under a finger that meant the other. */}
        <span className="tk-stop"><ToolButton icon="stop" name="Stop" off={!going || stopping || is?.can.stop === false} onClick={stop}/></span>
        <ToolButton icon="next" name={missed ? 'See what goes along' : 'Send'} off={blocked || !!crossing || !draft.trim()} onClick={send}/>
      </div>
    </div>
  </div>
}
