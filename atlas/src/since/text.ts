// The comparison as text: the five things it keeps apart, each under its own head, and then the way
// back. What somebody else wrote is quoted where each text is made, and links here. Pure.

import type { Back, Subject } from './back.ts'
import { quoted } from '../evidence/words.ts'
import type { Since } from './compare.ts'
import { idText, when } from './facts.ts'
import type { Entry } from './facts.ts'

// A job's name or somebody's word is whoever wrote it's, so nothing in it may move the terminal.
export const plain = (s: string): string => s.replace(/[\s\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').trim()

// A link as it stands, when it is one and nothing else.
const link = (url: string): string => (/^https?:\/\/[!#-;=?-~]+$/.test(url) ? url : quoted(url, 300))

// What backs a line: the records, else the links, else the names of what it is about.
function source(e: Entry): string {
  const records = e.records.length === 0 ? [] : [`record${e.records.length === 1 ? '' : 's'} ${e.records.join(', ')}`]
  const from = [...records, ...e.urls.map(link)]
  return (from.length > 0 ? from : e.refs).join('  ')
}

const item = (text: string, under: string[]): string[] => [`  - ${plain(text)}`, ...under.filter((u) => u !== '').map((u) => `      ${plain(u)}`)]
const part = (head: string, none: string, items: string[][]): string[] => ['', head, ...(items.length === 0 ? [`  ${none}`] : items.flat())]

function subjectText(s: Subject): string[] {
  const out = [`  ${s.of === 'place' ? 'left at' : 'selected'}  ${s.ref}`, `            ${plain(s.text)}`]
  for (const n of s.newer) {
    out.push(...item(`newer: ${n.text}`, [link(n.job?.url ?? n.url), ...n.cannotTell.map((c) => `cannot be told: ${c}`)]))
  }
  if (s.why !== null) out.push(`  ${plain(s.why)}`)
  return out
}

function backText(b: Back): string[] {
  const { viewport: v, area, selection, time, ref } = b.place
  const head = b.head === null ? 'the head of its change is not known' : b.head.moved ? `the head of its change is ${b.head.now}, read ${when(b.head.read)}; the place stays on its own revision` : `its revision is the head of its change, read ${when(b.head.read)}`
  return [
    '',
    'The place you left, as you left it',
    `  open      ${b.link}`,
    `  view      ${v.x}, ${v.y}, zoom ${v.zoom}; ${time === null ? 'no fixed time' : `time ${time}`}; ${selection === null ? 'nothing selected' : `selected ${selection}`}${area === null ? '' : `; through area ${idText(area)}`}`,
    ...(b.subjects.length === 0 ? [`  left at   ${ref}`] : b.subjects.flatMap(subjectText)),
    `  ${head}`,
  ]
}

export function sinceText(s: Since): string {
  const out = [`${s.program === null ? 'program not known' : idText(s.program)}  project ${s.project === null ? 'not known' : idText(s.project)}  from ${when(s.from)} to ${when(s.to)}`, plain(s.extent)]
  // Not as arguments of one push: a run can have more jobs than a call takes arguments.
  const add = (lines: string[]): void => lines.forEach((l) => out.push(l))
  const { read, room, clear } = s.independent
  const as = read === null ? '' : `, as the work was read ${when(read)}`
  const unread = room === null ? 'the work was not read, so none can be shown' : null
  add(part('Changed', s.same ? 'nothing to tell: it is one observation' : 'nothing was seen to change', s.changes.map((c) => item(c.text, [`between ${when(c.between.from)} and ${when(c.between.to)}`, source(c)]))))
  add(part(`Waits on a decision${as}`, unread ?? 'nothing read shows a decision outstanding', s.decisions.map((d) => item(d.text, [{ yes: 'it waited before too', no: 'new since the earlier observation', 'not known': 'whether it waited before is not known' }[d.before], source(d)]))))
  add(part(`Next move${as}`, unread ?? 'every step is done', s.next.map((n) => item(`${n.text}  [${n.move}]`, [source(n)]))))
  add(part(`May go on independently${as}. It is no permission, and nothing was started or claimed`, unread ?? 'nothing is clear', clear.map((c) => item(c.text, []))))
  if (clear.length > 0) out.push(`  Each is clear by itself; the program had room for ${room ?? 0}. Read the work again before a start.`)
  add(part('Not known', 'nothing that was looked for', s.unknowns.map((u) => item(`${u.kind}: ${u.text}`, [source(u)]))))
  if (s.back !== null) add(backText(s.back))
  return `${out.join('\n')}\n`
}
