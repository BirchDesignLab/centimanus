// The builds in the inbox's list: a row for each program, with what waits.

import { useState } from 'react'
import type { WorkProgramsAnswer } from '../../../server/src/types.ts'
import { clock } from '../time.ts'
import { useAhead } from './aheadStore.ts'
import { barOf, buildKey, rowWords, sinceWords } from './words.ts'
import type { BuildName, Held } from './words.ts'
import './build.css'

const FOLD = 'inbox.fold.builds'
const recallFolded = (): boolean => {
  try {
    return localStorage.getItem(FOLD) === 'folded'
  } catch {
    return false
  }
}

type Props = {
  list: WorkProgramsAnswer | null
  listAway: number | null
  held: Record<string, Held>
  now: number
  open: BuildName | null
  onOpen: (b: BuildName) => void
}

export function BuildRows({ list, listAway, held, now, open, onOpen }: Props) {
  const [folded, setFolded] = useState(recallFolded)
  const { ahead } = useAhead()
  if (!list) return null
  // With no records file, as with no programs, there is nothing to draw a group for.
  if (list.known ? list.programs.length === 0 : list.reason.includes('there is no records file')) return null
  const fold = (): void => {
    try {
      localStorage.setItem(FOLD, folded ? 'open' : 'folded')
    } catch {
      // a preference that does not stick is not worth an error
    }
    setFolded(!folded)
  }
  const selected = open ? buildKey(open) : null
  return (
    <section className="group builds">
      <h2 className="group__head" title="Each build the records keep, and what of it waits on you.">
        <button type="button" onClick={fold} aria-expanded={!folded}>
          Builds {list.known && <span className="group__count">{list.programs.length}</span>} <span className="group__fold">{folded ? 'show' : 'hide'}</span>
        </button>
      </h2>
      {!folded && (
        <>
          {!list.known && <p className="builds__note">Which builds there are is not known, as of {clock(list.at)}: {list.reason}</p>}
          {list.known && listAway !== null && <p className="builds__note">The inbox has not answered since {clock(listAway)}. This list was read {sinceWords(now - list.at)}.</p>}
          {list.known && listAway === null && list.failed && <p className="builds__note">The list could not be read again at {clock(list.failed.at)}: {list.failed.reason}. It was read {sinceWords(now - list.at)}.</p>}
          {list.known && (
            <ul>
              {list.programs.map((row) => {
                const key = buildKey(row)
                const mine = held[key]
                const words = rowWords(row, mine, ahead)
                const view = mine?.answer?.known ? mine.answer.view : null
                return (
                  <li key={key}>
                    <button type="button" className={`line builds__row${key === selected ? ' is-selected' : ''}`} aria-current={key === selected ? 'true' : undefined} onClick={() => onOpen(row)}>
                      <span className="line__top">
                        <span className="line__title">{row.name}</span>
                        <span className="caps">{row.project}</span>
                      </span>
                      <span className={`line__what builds__what--${words.tone}`}>{words.text}</span>
                      {view && (
                        <span className="builds__bar" aria-hidden="true">
                          {barOf(view).map((is, i) => (
                            <i key={i} className={`builds__seg builds__seg--${is}`} />
                          ))}
                        </span>
                      )}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}
    </section>
  )
}
