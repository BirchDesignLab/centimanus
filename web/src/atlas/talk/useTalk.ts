// The conversations of the atlas in sight, for React. A session is made once for each atlas and stays for as
// long as the page: it is above the thread and the canvas, so the design and the picked piece outlive both.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { canRedo, canUndo, redo, see, undo } from '../../../../atlas/src/canvas/index.ts'
import { createClient } from './client.ts'
import type { Source } from './client.ts'
import { running } from './lines.ts'
import { createSession } from './session.ts'
import type { Session } from './session.ts'
import { held, idle, sessions, stepsOf, talking as talks } from './sight.ts'

const start = (atlas: string, project: string): Session => createSession({
  atlas, project,
  client: location.protocol === 'file:' ? null : createClient({ fetch: (url, init) => fetch(url, init), open: (url) => new EventSource(url) as unknown as Source }),
  // Asked for at each use, since a browser that blocks it throws where it is named.
  storage: { getItem: (k) => localStorage.getItem(k), setItem: (k, v) => localStorage.setItem(k, v), removeItem: (k) => localStorage.removeItem(k), key: (i) => localStorage.key(i), get length() { return localStorage.length } },
  newId: () => crypto.randomUUID(), clock: () => Date.now(), hidden: () => document.hidden,
  after: (ms, then) => {
    const timer = window.setTimeout(then, ms)
    return () => clearTimeout(timer)
  },
})

/** Where the thread and the canvas cannot both be used at once. The same words are in `talk.css`. */
const narrow = '(max-width: 760px), (max-height: 540px), (max-width: 900px) and (max-height: 899px)'

/** `open`: the thread is open. `busy`: the person has a hand on the map. */
export function useTalk(atlas: string, project: string, open: boolean, busy: () => boolean) {
  const [of] = useState(() => sessions(start)), session = of(atlas, project)
  const now = useSyncExternalStore(session.subscribe, session.now)

  useEffect(() => {
    session.enter()
    window.addEventListener('pagehide', session.flush)
    document.addEventListener('visibilitychange', session.seen)
    return () => {
      window.removeEventListener('pagehide', session.flush)
      document.removeEventListener('visibilitychange', session.seen)
      session.leave()
    }
  }, [session])
  useEffect(() => { if (open) void session.ask() }, [session, open])
  const hand = useRef(busy)
  hand.current = busy
  useEffect(() => session.mind(() => hand.current()), [session])
  // A window that becomes too small for both keeps what is under the person's hand. The thread steps aside then, and
  // is back when there is room or when it is asked for.
  const [room, fit] = useState(() => ({ phone: window.matchMedia(narrow).matches, aside: false }))
  useEffect(() => {
    const media = window.matchMedia(narrow), heard = () => fit({ phone: media.matches, aside: media.matches && hand.current() })
    media.addEventListener('change', heard)
    return () => media.removeEventListener('change', heard)
  }, [])
  // Closed and opened again, it is asked for.
  useEffect(() => { if (!open) fit((r) => (r.aside ? { ...r, aside: false } : r)) }, [open])

  const { design, who, heard } = now, over = idle(now), arriving = !over && running(heard) !== null || now.post?.state === 'posting'
  // Once it is a conversation it stays one while it is open: the line a person types in does not go away as it is emptied.
  const stays = useRef(false)
  stays.current = open && (stays.current || who !== null && talks(now))
  const talking = stays.current || talks(now)
  /** On a phone an open conversation has the whole screen. */
  const small = room.phone && open && talking, aside = small && room.aside, covered = small && !aside
  // One that the person looks at stays, also when an answer brought nothing.
  const has = design !== null && (arriving || now.view === 'design' || see(design).length > 0 || canUndo(design) || canRedo(design))
  const showing = has && now.view === 'design', sight = showing && !covered, steps = stepsOf({ designing: showing, covered })
  useEffect(() => session.sight(sight), [session, sight])
  return {
    session, now, arriving, idle: over, held: held(now), talking, covered, aside, has, showing, steps,
    bring: () => fit((r) => ({ ...r, aside: false })),
    undo: () => session.change(undo), redo: () => session.change(redo),
    canUndo: design !== null && canUndo(design), canRedo: design !== null && canRedo(design),
  }
}
