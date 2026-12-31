// When the builds are read. Only while the page is in front: the list each minute; each row's view once
// and then every 5 minutes, for the programs written last; the open one when it is opened and each
// minute. A view's read asks GitHub, which is why the rows are read so much less often.

import { useEffect, useState } from 'react'
import { getBuild, getBuilds } from '../api.ts'
import { createBuilds } from './buildsStore.ts'
import type { BuildsNow, BuildsStore } from './buildsStore.ts'
import { due, LIST_MS, ROW_MS, VIEW_MS, viewsToRead } from './words.ts'
import type { BuildName } from './words.ts'

export type Builds = BuildsNow & Pick<BuildsStore, 'read' | 'kept'>

export function useBuilds(open: BuildName | null): Builds {
  const [, draw] = useState(0)
  const [store] = useState(() => createBuilds({ list: getBuilds, view: getBuild }, () => draw((n) => n + 1)))
  const { list, listAway, held, reading } = store.now()

  const project = open?.project ?? null
  const name = open?.name ?? null
  // Opened: read now.
  useEffect(() => {
    if (project !== null && name !== null && !document.hidden) store.read({ project, name }, false)
  }, [project, name, store])

  const rows = list?.known ? list.programs : null
  useEffect(() => {
    const look = (): void => {
      if (document.hidden) return
      const now = Date.now()
      if (due(store.asked.list(), LIST_MS, now)) store.readList()
      if (project !== null && name !== null && due(store.asked.view({ project, name }), VIEW_MS, now)) store.read({ project, name }, false)
      for (const row of viewsToRead(rows ?? [])) if (due(store.asked.view(row), ROW_MS, now)) store.read(row, false)
    }
    look()
    const timer = setInterval(look, 5000)
    document.addEventListener('visibilitychange', look)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', look)
    }
  }, [project, name, rows, store])

  // With the inbox not answering for the list, nothing held is current, whichever was asked for last.
  const shown = listAway === null ? held : Object.fromEntries(Object.entries(held).map(([key, h]) => [key, { ...h, away: h.away ?? listAway }]))

  return { list, listAway, held: shown, reading, read: store.read, kept: store.kept }
}
