// When the builds are read. Only while the page is in front: the list each minute; each row's view once
// and then every 5 minutes, for the programs written last; the open one when it is opened and each
// minute. A view's read asks GitHub, which is why the rows are read so much less often.

import { useCallback, useEffect, useRef, useState } from 'react'
import type { WorkProgramsAnswer } from '../../../server/src/types.ts'
import { getBuild, getBuilds } from '../api.ts'
import { buildKey, due, LIST_MS, readFailed, ROW_MS, VIEW_MS, viewsToRead } from './words.ts'
import type { BuildName, Held } from './words.ts'

export type Builds = {
  list: WorkProgramsAnswer | null
  // Since when the inbox has not answered for the list, or null.
  listAway: number | null
  held: Record<string, Held>
  // The programs whose views are being read.
  reading: ReadonlySet<string>
  read: (b: BuildName, fresh: boolean) => void
  readList: () => void
}

export function useBuilds(open: BuildName | null): Builds {
  const [list, setList] = useState<WorkProgramsAnswer | null>(null)
  const [listAway, setListAway] = useState<number | null>(null)
  const [held, setHeld] = useState<Record<string, Held>>({})
  const [reading, setReading] = useState<ReadonlySet<string>>(new Set<string>())
  const asked = useRef<{ list: number | null; views: Map<string, number> }>({ list: null, views: new Map() })

  const readList = useCallback((): void => {
    asked.current.list = Date.now()
    getBuilds().then(
      (next) => {
        setList((old) => (old?.known && !next.known ? { ...old, failed: { at: next.at, reason: next.reason } } : next))
        setListAway(null)
      },
      () => setListAway((since) => since ?? Date.now()),
    )
  }, [])

  const read = useCallback((b: BuildName, fresh: boolean): void => {
    const key = buildKey(b)
    asked.current.views.set(key, Date.now())
    setReading((r) => new Set(r).add(key))
    getBuild(b, fresh)
      .then(
        (next) => setHeld((h) => ({ ...h, [key]: { answer: readFailed(h[key]?.answer ?? null, next), away: null } })),
        () => setHeld((h) => ({ ...h, [key]: { answer: h[key]?.answer ?? null, away: h[key]?.away ?? Date.now() } })),
      )
      .finally(() =>
        setReading((r) => {
          const left = new Set(r)
          left.delete(key)
          return left
        }),
      )
  }, [])

  const project = open?.project ?? null
  const name = open?.name ?? null
  // Opened: read now.
  useEffect(() => {
    if (project !== null && name !== null && !document.hidden) read({ project, name }, false)
  }, [project, name, read])

  const rows = list?.known ? list.programs : null
  useEffect(() => {
    const look = (): void => {
      if (document.hidden) return
      const now = Date.now()
      if (due(asked.current.list, LIST_MS, now)) readList()
      if (project !== null && name !== null && due(asked.current.views.get(buildKey({ project, name })) ?? null, VIEW_MS, now)) read({ project, name }, false)
      for (const row of viewsToRead(rows ?? [])) if (due(asked.current.views.get(buildKey(row)) ?? null, ROW_MS, now)) read(row, false)
    }
    look()
    const timer = setInterval(look, 5000)
    document.addEventListener('visibilitychange', look)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', look)
    }
  }, [project, name, rows, read, readList])

  // With the inbox not answering for the list, nothing held is current, whichever was asked for last.
  const shown = listAway === null ? held : Object.fromEntries(Object.entries(held).map(([key, h]) => [key, { ...h, away: h.away ?? listAway }]))

  return { list, listAway, held: shown, reading, read, readList }
}
