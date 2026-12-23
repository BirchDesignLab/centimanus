// Where a person is looking, with no view of its own. Pure: no clock, no storage, no randomness. Its
// rules are in atlas/README.md, under Navigation.

export { back, forward, go, here, look, overview, parent, resume, settle, start } from './history.ts'
export type { Left, Nav } from './history.ts'
export { latest, standing } from './listing.ts'
export type { Listing, Standing } from './listing.ts'
export { placeOf } from './place.ts'
export type { Given, Place, Viewport } from './place.ts'
export { linkOf, load, openLink, readLink, save } from './text.ts'
export type { Read } from './text.ts'
