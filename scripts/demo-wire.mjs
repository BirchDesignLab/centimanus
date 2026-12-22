// The demo's wire: made up and kept in memory, in the shape the server's own gives the page
// (server/src/types.ts, `Wire`). No records file, no child process, nothing read from this machine.
// Its hands are the demo's sessions, joined to their rows by id, and one that has no row. Anything of a key's
// shape pairs; an answer is "not heard yet" and, eight seconds later, "heard".

const MIN = 60_000
const HEARD_AFTER_MS = 8000

const CHECKOUT = { hand: 'claude:checkout', handle: 'claude:c0ff' }
const IMAGES = { hand: 'codex:00000000-0000-4000-8000-000000000002', handle: 'codex:9f2c' }
const LIMITER = { hand: 'claude:limiter', handle: 'claude:7a63' }
const DOCS = { hand: 'claude:docs', handle: 'claude:d0c5' }
const LIVE = { hand: 'claude:live', handle: 'claude:11fe' }
// A session the inbox has no row for.
const NIGHTLY = { hand: 'claude:demo-nightly', handle: 'claude:5d21' }

export function createDemoWire({ start = Date.now(), onChange = () => {} } = {}) {
  const ago = (minutes) => start - minutes * MIN
  const claim = (who, id, thing, why, minutes) => ({ ...who, id, thing, show: thing, why, since: ago(minutes), until: null })
  const hand = (who, project, doing, worktree = null) => ({ ...who, vendor: who.hand.startsWith('codex:') ? 'codex' : 'claude', project, worktree, doing })
  const to = (who, state, reply = null) => ({ ...who, state, reply })
  const message = (id, minutes, from, said, receivers, text, more = {}) => ({ id, at: ago(minutes), from, said, text, blocking: false, re: null, files: 0, to: receivers, ...more })

  const hands = [
    hand(CHECKOUT, 'harbor-site', 'the new summary step'),
    hand(IMAGES, 'harbor-site', 'checking image sizes'),
    hand(LIMITER, 'ledger-api', 'the sliding window'),
    hand(DOCS, 'field-notes', 'the API reference'),
    hand(LIVE, 'atlas', 'counting lines'),
    hand(NIGHTLY, 'field-notes', 'the nightly export', 'nightly-export'),
  ]
  const standing = [claim(CHECKOUT, 12, 'web/checkout', 'the new summary step', 34), claim(NIGHTLY, 18, 'gpu', 'embedding the export', 21)]
  let port = null
  const claims = () => (port ? [...standing, port] : standing)

  const refusals = [
    { ...IMAGES, thing: 'web/checkout', show: 'web/checkout', by: CHECKOUT, at: ago(3), times: 2, claim: 12 },
    { ...IMAGES, thing: 'port:4000', show: 'port:4000', by: LIVE, at: ago(40), times: 1, claim: null },
  ]
  let asks = [{ ...LIMITER, id: 41, at: ago(4), text: 'Drop the old totals table? Nothing reads it since the sliding window landed.', options: ['Yes, drop it', 'Keep it'], here: true }]
  let answered = []
  const messages = [
    message(40, 4, IMAGES, CHECKOUT.handle, [to(CHECKOUT, 'open')], 'I need web/checkout for the image sizes fix. Say when you let it go.', { blocking: true }),
    message(36, 8, NIGHTLY, DOCS.handle, [to(DOCS, 'open')], 'Which page documents the limit header? The export waits until I know.', { blocking: true }),
    message(33, 10, LIMITER, NIGHTLY.handle, [to(NIGHTLY, 'heard')], 'It does. Same name, same unit.', { re: 31 }),
    message(31, 12, NIGHTLY, LIMITER.handle, [to(LIMITER, 'done', 33)], 'Does the new limiter keep the old header? The export reads it.'),
    message(20, 30, CHECKOUT, 'all', [to(IMAGES, 'heard'), to(LIMITER, 'heard'), to(DOCS, 'open'), to(NIGHTLY, 'heard')], 'The summary step is mine for the next hour.'),
  ]

  let version = 0
  const moved = () => {
    version += 1
    onChange()
  }

  return {
    version: () => version,
    view() {
      const held = claims()
      return {
        known: true,
        used: true,
        at: Date.now(),
        hands: hands.map((h) => ({ ...h, claims: held.filter((c) => c.hand === h.hand) })),
        claims: held,
        refusals,
        asks,
        answered,
        messages,
        more: { messages: 0, refusals: 0, asks: 0, answered: 0 },
      }
    },
    tick() {},
    async answer({ ask, text }) {
      const open = asks.find((a) => a.id === ask)
      if (!open) return { ok: false, error: answered.some((a) => a.ask === ask) ? `ask ${ask} is already answered` : `there is no ask ${ask}`, key: false }
      const reply = { hand: open.hand, handle: open.handle, ask, question: open.text, text, at: Date.now(), heard: false }
      asks = asks.filter((a) => a !== open)
      answered = [reply, ...answered]
      moved()
      setTimeout(() => {
        answered = answered.map((a) => (a.ask === ask ? { ...a, heard: true } : a))
        moved()
      }, HEARD_AFTER_MS).unref()
      return { ok: true }
    },
    // The "Live example" session takes port:4000 while it works and gives it back.
    port(held) {
      if (held === (port !== null)) return
      port = held ? { ...LIVE, id: 50, thing: 'port:4000', show: 'port:4000', why: 'its dev server', since: Date.now(), until: null } : null
      moved()
    },
  }
}
