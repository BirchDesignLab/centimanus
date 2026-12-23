[Centimanus](../README.md) / [Reference](../docs/README.md)

# Atlas

One piece of work, followed from the whole project down to a single result and back. The atlas reads what the other parts know. It starts nothing and writes nothing.

## Names

`src/ids.ts` is what every part calls a thing by: a project, an area, a change, a change at a revision, a run, a result. A revision is the full id of a commit, never a branch. An area is not part of a change's name, so a change keeps its name when it is shown under another area.

In a key an id is written by `encodeId`: as `encodeURIComponent` does, and the apostrophe as `%27`, as a browser writes it in a query.

## Navigation

`src/nav/` is where a person is looking, with no view: a page or a command holds the state, calls a move, and draws what it gets. It is pure and plain JSON, and it has no clock and no storage. Import it from `src/nav/index.ts`.

A **place** is a ref, the area come through to it, a selection, a viewport and a time. The state (`Nav`) is a history of places, the position in it, and the place left for the overview, if any.

```js
import { go, here, latest, load, look, openLink, linkOf, overview, resume, save, standing, start } from './src/nav/index.ts'

const project = 'lab'
const revision = '1'.repeat(40)
const result = { kind: 'result', project, change: 'writers', revision, run: 'slow', result: 'w2' }

let nav = start({ kind: 'project', project })
nav = go(nav, { kind: 'area', project, area: 'storage' })
nav = go(nav, { kind: 'change', project, change: 'writers', revision })
nav = go(nav, result)
nav = look(nav, { viewport: { x: 10, y: 20, zoom: 4 }, time: 1700 })
const left = here(nav)

// Something else is waiting: out to the project, into it, and back in one action.
nav = overview(nav)
nav = go(nav, { kind: 'change', project, change: 'readers' })
nav = load(save(nav)).value // a restart in between; check `ok` first
nav = resume(nav)
assert.deepEqual(here(nav), left)

// A listing says what is still there. It moves nobody.
const listing = latest(null, { at: 1, complete: true, keys: ['p/lab', 'p/lab/a/storage'], heads: { 'p/lab/c/writers': '2'.repeat(40) } })
const { focus } = standing(here(nav), listing)
assert.equal(focus.is, 'missing')
assert.deepEqual(focus.nearest, { kind: 'area', project, area: 'storage' })
assert.deepEqual(focus.head, { now: '2'.repeat(40), moved: true })

assert.deepEqual(here(openLink(start({ kind: 'project', project }), linkOf(left)).value), left)
```

Moves:

- `go` adds a place and drops what was ahead. `look` moves the view, selects or sets the time on the place one is on, and adds none. A move that changes nothing gives back the very state it got.
- Going to the ref one is on, through the same area, adds nothing, however the view was moved since. With another view, selection or time given, it is a new place.
- A new place has a new view and no selection. It keeps the time, the overview too: a time somebody set does not turn into now unseen. Give `time: null` to drop it.
- The area is the one stood in, and it is carried while one stays in that change. Going to a change from anywhere else has none. A list or a search opened over an area must say so with `area`, or the change counts as come to through the area under it.
- `parent` goes result, run, change at that revision, area come through (else project), project. It is a new place and never another revision.
- A ref, a zoom or a time that is not one is the caller's mistake: `go`, `look`, `start` and `placeOf` throw a `TypeError`, so no state ever holds it.

Overview and return:

- `overview` goes to the project and remembers the place left (`nav.left`), exactly as it was last seen: what is changed on it after stepping back onto it is kept. From the project it does nothing.
- A second `overview` in the detour keeps the first place left. The place it leaves is in the history like any other.
- `resume` is the return. It adds the place left as a new place, so `back` leads into the detour, and then forgets it. It works after the history dropped that place. On that very place it only ends the detour.
- Stepping `back` onto the place left and going on from there ends the detour: its person is back already. `settle` ends it by hand, for somebody who stays; until one of these, the first place left goes on waiting, so a screen should show it.

Links and restarts:

- A link holds the whole place: `<key>?area=<id>&sel=<key>&view=<x>,<y>,<zoom>&at=<ms>&v=1`, with `area`, `sel` and `at` only when there is one. One place has one link and no other text is read. `v=1` comes last, so a link cut short is refused and not read as a shorter name.
- `openLink` adds one place and nothing for what is above it. `save` and `load` do the whole state, with a version. Every reader gives `{ ok: true, value }` or `{ ok: false, why }`, and never throws. An edit that leaves a state that could be real cannot be told from one.

What is still there:

- `standing` reads a place against a `Listing`, for the ref in focus and for the selection: `there`, `missing` or `unknown`, and apart from that the change's `head` now and whether it `moved` from the revision looked at. Only a complete listing says `missing`, and only of something in a project it lists.
- `nearest` is the deepest thing above a missing one that is listed, by the same steps as `parent`, so never on another revision.
- `latest` picks which listing to hold: the later `at`. Of two with one `at`, a complete one wins over an incomplete one, and otherwise the one held stays: two different listings of one moment are not told apart.
- A text among `keys` that is not a key is passed over: a key is written one way, so it cannot be the thing looked for. A head that is not a full commit id is not known. What is not shaped as a listing at all is not heard.
