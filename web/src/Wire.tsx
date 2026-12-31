import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Row, WireAnswer, WireAsk, WireMessage, WireRefusal, WireReply } from '../../server/src/types.ts'
import { answerAsk, isPaired, onPairing, pairWith } from './api.ts'
import { ago, stamp } from './time.ts'
import {
  answerCommand,
  asOf,
  claimGroups,
  foldHands,
  joinHands,
  leftOut,
  messageWords,
  messagesOf,
  notAKey,
  orderMessages,
  quietWords,
  replyWords,
  restWords,
  rowOfHand,
  stripWords,
  turnedWords,
  wireIn,
} from './wireWords.ts'
import type { HandLine } from './wireWords.ts'

// The wire on the page: the strip in the list, the asks that wait on the developer, the wire's own
// sheet, and the part of a session's sheet that says what it has to do with the others. Every word a
// session wrote is set as plain text: nothing is run, linked or marked up.

// ---------- what is half typed ----------

// Kept outside the components, so words survive a refetch, a look at another session, and the move
// from the wire's sheet to a session's and back.
interface Box {
  draft: string
  error: string | null
  busy: boolean
  sent: boolean
}
const EMPTY: Box = { draft: '', error: null, busy: false, sent: false }
const boxes = new Map<number, Box>()
const watching = new Set<() => void>()

function setBox(ask: number, change: Partial<Box>): void {
  boxes.set(ask, { ...(boxes.get(ask) ?? EMPTY), ...change })
  for (const tell of watching) tell()
}

function watch(tell: () => void): () => void {
  watching.add(tell)
  return () => watching.delete(tell)
}

const useBox = (ask: number): Box => {
  const box = (): Box => boxes.get(ask) ?? EMPTY
  return useSyncExternalStore(watch, box, box)
}

async function send(ask: number, text: string, onSent: () => void): Promise<void> {
  setBox(ask, { busy: true, error: null })
  try {
    const done = await answerAsk(ask, text)
    if (done.ok) setBox(ask, { busy: false, draft: '', sent: true })
    else setBox(ask, { busy: false, error: done.error })
    onSent()
  } catch {
    setBox(ask, { busy: false, error: 'Not reaching the inbox.' })
  }
}

// ---------- shared ----------

// Who a hand is, in the page's terms: its session's title, linked to its sheet, then its handle.
function Who({ hand, handle, rows, note }: { hand: string; handle: string; rows: readonly Row[]; note?: string }) {
  const row = rowOfHand(hand, rows)
  return (
    <p className="caps wire__who">
      {row && (
        <>
          <a href={`#/${row.id}`}>{row.title}</a> ·{' '}
        </>
      )}
      {handle}
      {note ? ` · ${note}` : ''}
    </p>
  )
}

function Label({ name, figure }: { name: string; figure?: string | number }) {
  return (
    <h2 className="part__label">
      <span>{name}</span>
      {figure !== undefined && <time>{figure}</time>}
    </h2>
  )
}

// ---------- an ask ----------

// What a key was refused for is no longer so once another is pasted.
function clearRefusals(): void {
  for (const ask of boxes.keys()) setBox(ask, { error: null })
}

export function PairingForm() {
  const [key, setKey] = useState('')
  const [why, setWhy] = useState<string | null>(null)
  return (
    <>
      <form
        className="wire__answer"
        onSubmit={(e) => {
          e.preventDefault()
          setWhy(notAKey(key))
          if (!pairWith(key)) return
          clearRefusals()
          setKey('')
        }}
      >
        <input
          className="wire__input wire__input--key"
          type="password"
          autoComplete="off"
          spellCheck={false}
          aria-label="Pairing key"
          placeholder="pairing key"
          value={key}
          onChange={(e) => {
            setKey(e.target.value)
            setWhy(null)
          }}
        />
        <button type="submit" className="btn" disabled={!key.trim()}>
          Pair
        </button>
      </form>
      {why && <p className="wire__error">{why}</p>}
    </>
  )
}

// Until this browser is paired there is no box, which would only fail: the command to copy, and how
// to pair.
// `above`: the sheet already offers the pairing field over its asks, so an ask there only points at it.
function Unpaired({ ask, box, above }: { ask: WireAsk; box: Box; above: boolean }) {
  const command = answerCommand(ask.id)
  const [copied, setCopied] = useState(false)
  return (
    <>
      {box.error && <p className="wire__error">{box.error}</p>}
      {box.draft && (
        <>
          <p className="part__note">Your words, kept for when this browser is paired:</p>
          <p className="wire__said">{box.draft}</p>
        </>
      )}
      {ask.options.length > 0 && <p className="wire__sub">Options: {ask.options.join(' · ')}</p>}
      <div className="wire__command">
        <code>{command}</code>
        <button
          type="button"
          className="btn"
          onClick={() => {
            void navigator.clipboard?.writeText(command).then(
              () => setCopied(true),
              () => {},
            )
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      {above ? <p className="part__note">To answer here, pair this browser above.</p> : <Pairing />}
    </>
  )
}

function Pairing() {
  return (
    <>
      <p className="part__note">
        To answer here, run <code>npm run wire -- pair</code> in a terminal and paste the key.
      </p>
      <PairingForm />
    </>
  )
}

function AnswerBox({ ask, box, onSent }: { ask: WireAsk; box: Box; onSent: () => void }) {
  const field = useRef<HTMLTextAreaElement>(null)
  if (box.sent) return <p className="part__note">Sent. Waiting for the wire to show it.</p>
  const ready = box.draft.trim() !== '' && !box.busy
  const go = (): void => {
    if (ready) void send(ask.id, box.draft, onSent)
  }
  return (
    <>
      {ask.options.length > 0 && (
        <div className="wire__options">
          {ask.options.map((option, i) => (
            <button
              key={i}
              type="button"
              className="btn"
              disabled={box.busy}
              onClick={() => {
                setBox(ask.id, { draft: option, error: null })
                field.current?.focus()
              }}
            >
              {option}
            </button>
          ))}
        </div>
      )}
      <div className="wire__answer">
        <textarea
          ref={field}
          className="wire__input"
          rows={2}
          aria-label={`Your answer to ${ask.handle}`}
          placeholder="your answer"
          value={box.draft}
          readOnly={box.busy}
          onChange={(e) => setBox(ask.id, { draft: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) go()
          }}
        />
        <button type="button" className="btn btn--plate" disabled={!ready} onClick={go}>
          {box.busy ? 'Sending' : 'Answer'}
        </button>
      </div>
      {box.error && <p className="wire__error">{box.error}</p>}
    </>
  )
}

function AskBlock({ ask, rows, now, onSent, above = false }: { ask: WireAsk; rows: readonly Row[]; now: number; onSent: () => void; above?: boolean }) {
  const paired = useSyncExternalStore(onPairing, isPaired, isPaired)
  const box = useBox(ask.id)
  return (
    <div className="part--ask wire__ask" id={`ask-${ask.id}`}>
      <Who hand={ask.hand} handle={ask.handle} rows={rows} note={ago(now - ask.at)} />
      <p className="part__lead wire__text">{ask.text}</p>
      {!ask.here && <p className="part__note wire__gone">It is not here now. It hears if it comes back.</p>}
      {paired ? <AnswerBox ask={ask} box={box} onSent={onSent} /> : <Unpaired ask={ask} box={box} above={above} />}
    </div>
  )
}

// An answered ask. Words typed here that did not go (it was answered first, or refused) stay.
function Reply({ reply, rows, now }: { reply: WireReply; rows: readonly Row[]; now: number }) {
  const box = useBox(reply.ask)
  return (
    <div className="wire__item" id={`ask-${reply.ask}`}>
      <Who hand={reply.hand} handle={reply.handle} rows={rows} />
      <p className="wire__text">{reply.question}</p>
      <p className="wire__said">{reply.text}</p>
      <p className="wire__sub">{replyWords(reply, now)}</p>
      {box.draft && (
        <>
          <p className="wire__error">{box.error ?? 'These words were not sent.'}</p>
          <p className="wire__said">{box.draft}</p>
        </>
      )}
    </div>
  )
}

// ---------- hands, claims, messages ----------

function Hand({ line }: { line: HandLine }) {
  const { hand, row } = line
  const where = row ? null : [hand.project, hand.worktree].filter(Boolean).join(' / ')
  return (
    <li className="wire__item">
      <p className="wire__head">
        {row ? (
          <a className="wire__title" href={`#/${row.id}`}>
            {row.title}
          </a>
        ) : (
          <span className="wire__title">{hand.handle}</span>
        )}
        <span className="caps">
          {row ? `${hand.handle} · ` : where ? `${where} · ` : ''}
          {line.state}
        </span>
      </p>
      {hand.doing && <p className="wire__sub">{hand.doing}</p>}
      {hand.claims.map((c) => (
        <p key={c.id} className="wire__sub">
          holds <span className="mono">{c.show}</span>
          {c.why ? `, for: ${c.why}` : ''}
        </p>
      ))}
      {line.waits && <p className="wire__sub wire__warm">{line.waits}</p>}
      {line.asks && <p className="wire__sub wire__warm">Waits for your answer</p>}
    </li>
  )
}

function Hands({ lines }: { lines: HandLine[] }) {
  const [open, setOpen] = useState(false)
  const { shown, rest } = foldHands(lines)
  return (
    <>
      <ul className="plain wire__list">
        {[...shown, ...(open ? rest : [])].map((l) => (
          <Hand key={l.hand.hand} line={l} />
        ))}
      </ul>
      {rest.length > 0 && (
        <button type="button" className="btn btn--bare" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide those holding nothing' : restWords(rest.length, shown.length)}
        </button>
      )}
    </>
  )
}

function Turned({ refusal, now }: { refusal: WireRefusal; now: number }) {
  return <p className="wire__sub">turned away: {turnedWords(refusal, now)}</p>
}

function Message({ message, rows, now }: { message: WireMessage; rows: readonly Row[]; now: number }) {
  const words = messageWords(message, rows)
  return (
    <li className="wire__item">
      <p className="caps wire__who">
        {message.blocking ? 'blocking · ' : ''}
        {words.head} · {ago(now - message.at)}
        {message.files > 0 ? ` · ${message.files} ${message.files === 1 ? 'file' : 'files'}` : ''}
      </p>
      <p className="wire__said">{message.text}</p>
      <p className={words.warm ? 'wire__sub wire__warm' : 'wire__sub'}>{words.standing}</p>
      {words.whys.map((why) => (
        <p key={why} className={words.warm ? 'wire__sub wire__warm' : 'wire__sub'}>
          {why}
        </p>
      ))}
    </li>
  )
}

// ---------- in the list ----------

export function WireStrip({ answer, selected, onOpen }: { answer: WireAnswer | null; selected: boolean; onOpen: () => void }) {
  const words = stripWords(answer)
  if (words === null) return null
  return (
    <section className="group group--wire" aria-label="Wire">
      <h2 className="group__head" title="The sessions on the wire: what each holds, what they say to each other and what they ask you.">
        <button type="button" onClick={onOpen} aria-current={selected ? 'true' : undefined}>
          Wire <span className="group__fold">open</span>
        </button>
      </h2>
      <p className="room__summary">{words}</p>
    </section>
  )
}

export function AsksGroup({ asks, rows, now, selected, folded, onFold, onSelect }: { asks: WireAsk[]; rows: readonly Row[]; now: number; selected: number | null; folded: boolean; onFold: () => void; onSelect: (ask: number) => void }) {
  if (!asks.length) return null
  return (
    <section className="group group--needs">
      <h2 className="group__head" title="A session put a question to you on the wire.">
        <button type="button" onClick={onFold} aria-expanded={!folded}>
          Asks you <span className="group__count">{asks.length}</span> <span className="group__fold">{folded ? 'show' : 'hide'}</span>
        </button>
      </h2>
      {!folded && (
        <ul>
          {asks.map((a) => {
            const row = rowOfHand(a.hand, rows)
            return (
              <li key={a.id}>
                <button type="button" className={`line line--needs${selected === a.id ? ' is-selected' : ''}`} aria-current={selected === a.id ? 'true' : undefined} onClick={() => onSelect(a.id)}>
                  <span className="line__top">
                    <span className="line__title">{a.text}</span>
                    <time className="line__age" title="How long it has waited">
                      {ago(now - a.at)}
                    </time>
                  </span>
                  <span className="caps line__where">
                    <span className="line__place">
                      {row ? row.title : a.handle}
                      {a.here ? '' : ' · not here now'}
                    </span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

// ---------- the wire's sheet ----------

interface SheetProps {
  answer: WireAnswer | null
  rows: readonly Row[]
  now: number
  // The server's clock, which says how old an answer is.
  serverNow: number
  ask: number | null
  onBack: () => void
  onSent: () => void
}

export function WireSheet({ answer, rows, now, serverNow, ask, onBack, onSent }: SheetProps) {
  const wire = wireIn(answer)
  const paired = useSyncExternalStore(onPairing, isPaired, isPaired)
  // Opening at an ask brings it into view once, not again at every refetch.
  const shown = useRef<number | null>(null)
  useEffect(() => {
    if (ask === null) shown.current = null
    if (ask === null || shown.current === ask) return
    const at = document.getElementById(`ask-${ask}`)
    if (!at) return
    shown.current = ask
    at.scrollIntoView({ block: 'nearest' })
  }, [ask, answer])

  const quiet = quietWords(answer, rows)
  const old = asOf(answer, serverNow)
  const groups = wire ? claimGroups(wire) : null
  const out = wire ? leftOut(wire.more) : []
  return (
    <article className="sheet wire" aria-label="The wire">
      <button type="button" className="sheet__back" onClick={onBack}>
        Back to the list
      </button>
      <header className="sheet__head">
        <h1>The wire</h1>
        {wire && <p className="caps">{[stripWords(wire), old].filter(Boolean).join(' · ')}</p>}
        {quiet && <p className="part__note">{quiet}</p>}
      </header>

      {!paired && (
        <section className="part">
          <Label name="Pairing" />
          <Pairing />
        </section>
      )}

      {!answer && <p className="part__note">Reading.</p>}
      {answer && !answer.known && <p className="part__note">Not known: {answer.reason}</p>}
      {answer && answer.known && !answer.used && <p className="part__note">Nothing on this machine has joined the wire.</p>}

      {wire && groups && (
        <>
          {(wire.asks.length > 0 || wire.answered.length > 0) && (
            <section className="part wire__asks">
              <Label name="Asks you" figure={wire.asks.length} />
              {wire.asks.map((a) => (
                <AskBlock key={a.id} ask={a} rows={rows} now={now} onSent={onSent} above />
              ))}
              {wire.answered.map((r) => (
                <Reply key={r.ask} reply={r} rows={rows} now={now} />
              ))}
            </section>
          )}

          <section className="part">
            <Label name="Here" figure={wire.hands.length} />
            {wire.hands.length ? <Hands lines={joinHands(wire, rows, serverNow)} /> : <p className="part__note">Nobody is here now.</p>}
          </section>

          <section className="part">
            <Label name="Claims" figure={groups.claims.length} />
            {!groups.claims.length && <p className="part__note">Nothing is claimed.</p>}
            <ul className="plain wire__list">
              {groups.claims.map(({ claim, turned }) => (
                <li key={claim.id} className="wire__item">
                  <p className="wire__head">
                    <span className="mono">{claim.show}</span>
                    <span className="caps">
                      {claim.handle} · since {stamp(claim.since, now)}
                      {claim.until ? ` · until ${stamp(claim.until, now)}` : ''}
                    </span>
                  </p>
                  {claim.why && <p className="wire__sub">{claim.why}</p>}
                  {turned.map((r) => (
                    <Turned key={`${r.hand} ${r.thing}`} refusal={r} now={now} />
                  ))}
                </li>
              ))}
            </ul>
            {groups.earlier.length > 0 && (
              <>
                <p className="caps wire__earlier">turned away earlier</p>
                <ul className="plain wire__list">
                  {groups.earlier.map((r) => (
                    <li key={`${r.hand} ${r.thing} ${r.by.hand}`} className="wire__item">
                      <p className="wire__sub">
                        {turnedWords(r, now)}, from <span className="mono">{r.show}</span>, held by {r.by.handle}
                      </p>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>

          <section className="part">
            <Label name="Messages" figure={wire.messages.length} />
            {!wire.messages.length && <p className="part__note">No messages in the last day.</p>}
            <ul className="plain wire__list">
              {orderMessages(wire.messages).map((m) => (
                <Message key={m.id} message={m} rows={rows} now={now} />
              ))}
            </ul>
          </section>

          {out.length > 0 && <p className="part__note">Not shown, for room: {out.join(', ')}.</p>}
        </>
      )}
    </article>
  )
}

// ---------- on a session's sheet ----------

export function OnTheWire({ answer, row, rows, now, onSent }: { answer: WireAnswer | null; row: Row; rows: readonly Row[]; now: number; onSent: () => void }) {
  const wire = wireIn(answer)
  if (!wire) return null
  const mine = (hand: string): boolean => rowOfHand(hand, [row]) !== null
  const hand = wire.hands.find((h) => mine(h.hand))
  const asks = wire.asks.filter((a) => mine(a.hand))
  const answered = wire.answered.filter((a) => mine(a.hand))
  const claims = wire.claims.filter((c) => mine(c.hand))
  const messages = messagesOf(wire, row.id)
  if (!hand && !asks.length && !answered.length && !claims.length && !messages.length) return null
  return (
    <section className="part wire" aria-label="On the wire">
      <Label name="On the wire" figure={hand?.handle} />
      {asks.map((a) => (
        <AskBlock key={a.id} ask={a} rows={rows} now={now} onSent={onSent} />
      ))}
      {answered.map((r) => (
        <Reply key={r.ask} reply={r} rows={rows} now={now} />
      ))}
      <ul className="plain wire__list">
        {claims.map((c) => (
          <li key={c.id} className="wire__item">
            <p className="wire__sub">
              holds <span className="mono">{c.show}</span>
              {c.why ? `, for: ${c.why}` : ''}
            </p>
          </li>
        ))}
        {messages.map((m) => (
          <Message key={m.id} message={m} rows={rows} now={now} />
        ))}
      </ul>
      <a className="wire__more caps" href="#/wire">
        The whole wire
      </a>
    </section>
  )
}
