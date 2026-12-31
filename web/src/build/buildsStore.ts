// What is held of the builds, and which answer counts. Outside the hook, so that a test can hold it with
// answers that come late.
//
// Of the reads of one thing only the one asked for last counts: what an earlier one says, how it fails and
// that it is over are not taken. After a Keep what was held of that build goes at once. Its steps can be
// other ones now, and a `done` is said of a step by its id: no old words stand beside a control for it.

import type { WorkProgramAnswer, WorkProgramsAnswer } from '../../../server/src/types.ts'
import { buildKey, readFailed } from './words.ts'
import type { BuildName, Held } from './words.ts'

type Reads = { list: () => Promise<WorkProgramsAnswer>; view: (b: BuildName, fresh: boolean) => Promise<WorkProgramAnswer> }

export type BuildsNow = {
  list: WorkProgramsAnswer | null
  // Since when the inbox has not answered for the list, or null.
  listAway: number | null
  held: Record<string, Held>
  // The programs whose views are being read.
  reading: ReadonlySet<string>
}

export type BuildsStore = {
  now: () => BuildsNow
  // When each was asked for last. Null: never.
  asked: { list: () => number | null; view: (b: BuildName) => number | null }
  readList: () => void
  read: (b: BuildName, fresh: boolean) => void
  /** A plan was kept as this build. */
  kept: (b: BuildName) => void
}

export function createBuilds(get: Reads, changed: () => void, clock: () => number = Date.now): BuildsStore {
  let now: BuildsNow = { list: null, listAway: null, held: {}, reading: new Set() }
  // The last read of each, as a thing of its own: an answer is taken only when its read is still that one.
  let list: { at: number } | null = null
  const views = new Map<string, { at: number }>()
  const set = (change: Partial<BuildsNow>): void => {
    now = { ...now, ...change }
    changed()
  }

  function readList(): void {
    const mine = (list = { at: clock() })
    get.list().then(
      (next) => {
        if (list !== mine) return
        const old = now.list
        set({ list: old?.known && !next.known ? { ...old, failed: { at: next.at, reason: next.reason } } : next, listAway: null })
      },
      () => list === mine && set({ listAway: now.listAway ?? clock() }),
    )
  }

  function read(b: BuildName, fresh: boolean): void {
    const key = buildKey(b)
    const mine = { at: clock() }
    views.set(key, mine)
    set({ reading: new Set(now.reading).add(key) })
    const over = (held: Held): void => {
      if (views.get(key) !== mine) return
      const reading = new Set(now.reading)
      reading.delete(key)
      set({ held: { ...now.held, [key]: held }, reading })
    }
    get.view(b, fresh).then(
      (next) => over({ answer: readFailed(now.held[key]?.answer ?? null, next), away: null }),
      () => over({ answer: now.held[key]?.answer ?? null, away: now.held[key]?.away ?? clock() }),
    )
  }

  return {
    now: () => now,
    asked: { list: () => list?.at ?? null, view: (b) => views.get(buildKey(b))?.at ?? null },
    readList,
    read,
    kept(b) {
      const held = { ...now.held }
      delete held[buildKey(b)]
      set({ held })
      readList()
      read(b, true)
    },
  }
}
