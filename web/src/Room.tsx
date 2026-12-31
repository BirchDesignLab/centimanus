import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { RoomAnswer, RoomReport, VendorRoom } from '../../server/src/types.ts'
import { getRoom, isPaired, onPairing, setRoom } from './api.ts'
import { Own } from './build/Go.tsx'
import { doAct, type, useBox } from './build/goStore.ts'
import { figureOf, figuresAge, needs, pingText, SETTINGS, signInText, SOURCES, summary, typed, VENDORS, windowText } from './roomWords.ts'
import type { Vendor } from './roomWords.ts'

const POLL_MS = 30_000

// Each vendor's sign-in, its two windows, its limits and reserves, and whether one more call may
// start, as the engine says them. The page shows the step a sign-in needs and starts no login; it
// never receives a token. A limit or reserve is changed by a paired browser alone, through the inbox,
// which checks the key and asks the engine. Everybody sees the values.
export function Room({ now, open, onFold }: { now: number; open: boolean; onFold: () => void }) {
  const [answer, setAnswer] = useState<RoomAnswer | null>(null)
  const [failed, setFailed] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    try {
      setAnswer(await getRoom())
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [])

  // At start, every half minute while the page is in front, and when it comes back to the front.
  useEffect(() => {
    void load()
    const poll = setInterval(() => {
      if (!document.hidden) void load()
    }, POLL_MS)
    const onShow = (): void => {
      if (!document.hidden) void load()
    }
    document.addEventListener('visibilitychange', onShow)
    return () => {
      clearInterval(poll)
      document.removeEventListener('visibilitychange', onShow)
    }
  }, [load])

  const room: RoomReport | null = answer && answer.known ? answer.room : null
  const waiting = room ? needs(room) : 0
  return (
    <section className="group group--room room" aria-label="Room">
      <h2 className="group__head" title="Each vendor's sign-in, usage windows and limits, as the engine reads them.">
        <button type="button" onClick={onFold} aria-expanded={open}>
          Room {waiting > 0 && <span className="group__count room__need">{waiting}</span>} <span className="group__fold">{open ? 'hide' : 'show'}</span>
        </button>
      </h2>
      {!open && (
        <p className="room__summary">{room ? summary(room) : failed ? 'Not reaching the inbox.' : answer ? 'Not known.' : 'Reading.'}</p>
      )}
      {open && (
        <div className="room__body">
          {!answer && !failed && <p className="room__note">Reading. The sign-in checks take a few seconds.</p>}
          {failed && <p className="room__note">Not reaching the inbox.</p>}
          {answer && !answer.known && (
            <p className="room__note">
              The room is not known: {answer.reason}.{' '}
              <button type="button" className="room__btn" onClick={() => void load()}>
                Try again
              </button>
            </p>
          )}
          {room && <RoomShown room={room} now={now} onChanged={load} />}
        </div>
      )}
    </section>
  )
}

/** The room once it is known. */
export function RoomShown({ room, now, onChanged }: { room: RoomReport; now: number; onChanged: () => Promise<void> }) {
  return (
    <>
      {room.problems.map((p) => (
        <p key={p} className="room__note room__note--warm">
          {p}
        </p>
      ))}
      {VENDORS.map((k) => (
        <VendorPanel key={k} vendor={k} v={room.vendors[k]} now={now} onChanged={onChanged} />
      ))}
      <Own to="To change a limit here">{null}</Own>
      <p className="room__where">
        Data folder <span className="mono">{room.dataFolder.dir}</span>. Limits file <span className="mono">{room.limitsFile.path}</span>
        {room.limitsFile.exists ? '' : ' (not made yet: the defaults are in force)'}.
      </p>
    </>
  )
}

function VendorPanel({ vendor, v, now, onChanged }: { vendor: Vendor; v: VendorRoom; now: number; onChanged: () => Promise<void> }) {
  const age = figuresAge(v)
  const ping = pingText(v)
  return (
    <div className="room__vendor">
      <h3 className="room__name caps">{v.name}</h3>
      <p className={v.signIn.step ? 'room__sign room__sign--needs' : 'room__sign'}>{signInText(v)}</p>
      {v.signIn.step && <p className="room__step">{v.signIn.step.charAt(0).toUpperCase() + v.signIn.step.slice(1)}.</p>}
      <dl className="room__windows">
        <div>
          <dt className="caps">Five-hour window</dt>
          {/* Codex figures that name the weekly window alone are of an account with no five-hour one. */}
          <dd>{windowText(v.windows.fiveHour.usedPercent, v.windows.fiveHour.resetsAt, now, vendor === 'codex' && v.windows.weekly.usedPercent !== null)}</dd>
        </div>
        <div>
          <dt className="caps">Weekly window</dt>
          <dd>{windowText(v.windows.weekly.usedPercent, v.windows.weekly.resetsAt, now)}</dd>
        </div>
        <div>
          <dt className="caps">Calls out</dt>
          <dd>{v.callsOut}</dd>
        </div>
      </dl>
      {age && <p className="room__age">{age.charAt(0).toUpperCase() + age.slice(1)}.</p>}
      {ping && (
        <p className="room__age" title={`To change it: npm run engine -- room --set ${vendor}.ping-after=<minutes|default>`}>
          {ping}
        </p>
      )}
      <p className={v.mayStart.ok ? 'room__may' : 'room__may room__may--no'}>{v.mayStart.ok ? 'One more call may start.' : `No call may start now: ${v.mayStart.refusal ?? 'not known'}`}</p>
      <ul className="room__settings">
        {SETTINGS.map((s) => (
          <Setting key={s.key} vendor={vendor} v={v} setting={s} onChanged={onChanged} />
        ))}
      </ul>
    </div>
  )
}

function Setting({ vendor, v, setting, onChanged }: { vendor: Vendor; v: VendorRoom; setting: (typeof SETTINGS)[number]; onChanged: () => Promise<void> }) {
  const f = figureOf(v, setting.key)
  const paired = useSyncExternalStore(onPairing, isPaired, isPaired)
  const id = `room-${vendor}-${setting.key}`
  const box = useBox(id)
  const busy = box.busy !== null
  const value = typed(box.text, setting.low)
  const send = (to: number | 'default'): void => void doAct(id, () => setRoom(vendor, setting.key, to), () => void onChanged())

  return (
    <li className="room__setting">
      <div className="room__label">
        <label htmlFor={paired ? id : undefined} title={setting.help}>
          {setting.label}
        </label>
        <span className="room__value">
          <b>{f.value}</b> <span className="room__source">{SOURCES[f.source]}</span>
        </span>
      </div>
      {paired && (
        <div className="room__edit">
          <input
            id={id}
            className="room__input"
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            maxLength={3}
            placeholder={`${setting.low} to 100`}
            value={box.text}
            readOnly={busy}
            onChange={(e) => type(id, { text: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && value !== null && !busy) send(value)
            }}
            aria-invalid={box.text !== '' && value === null}
          />
          <button type="button" className="room__btn" disabled={busy || value === null} onClick={() => value !== null && send(value)}>
            Set
          </button>
          <button type="button" className="room__btn" disabled={busy || f.source !== 'limits.json'} onClick={() => send('default')} title="Take the setting away and use the default">
            Default
          </button>
        </div>
      )}
      {box.error && (
        <p className="room__error" role="alert">
          {box.error.lead} {box.error.words}
        </p>
      )}
    </li>
  )
}
