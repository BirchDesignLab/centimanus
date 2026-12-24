// The comparison as text: the five things it keeps apart, each under its own head, and then the way
// back. Pure.

import type { Back, Subject } from './back.ts'
import type { Since } from './compare.ts'
import { when } from './facts.ts'
import type { Entry } from './facts.ts'

// A job's name or somebody's word is whoever wrote it's, so nothing in it may move the terminal.
const plain = (s: string): string => s.replace(/[\s\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').trim()

// What backs a line: the records, else the links, else the names of what it is about.
function source(e: Entry): string {
  const records = e.records.length === 0 ? [] : [`record${e.records.length === 1 ? '' : 's'} ${e.records.join(', ')}`]
  const from = [...records, ...e.urls]
  return (from.length > 0 ? from : e.refs).join('  ')
}

const item = (text: string, under: string[]): string[] => [`  - ${plain(text)}`, ...under.filter((u) => u !== '').map((u) => `      ${plain(u)}`)]
const part = (head: string, none: string, items: string[][]): string[] => ['', head, ...(items.length === 0 ? [`  ${none}`] : items.flat())]

function subjectText(s: Subject): string[] {
  const out = [`  ${s.of === 'place' ? 'left at' : 'selected'}  ${s.ref}`, `            ${plain(s.text)}`]
  for (const n of s.newer) {
    out.push(...item(`newer: ${n.text}`, [n.job?.url ?? n.url, ...n.cannotTell.map((c) => `cannot be told: ${c}`)]))
  }
  if (s.why !== null) out.push(`  ${plain(s.why)}`)
  return out
}

function backText(b: Back): string[] {
  const { viewport: v, area, selection, time, ref } = b.place
  const head = b.head === null ? 'the head of its change now is not known' : b.head.moved ? `the head of its change is ${b.head.now} now; the place stays on its own revision` : 'its revision is the head of its change still'
  return [
    '',
    'The place you left, as you left it',
    `  open      ${b.link}`,
    `  view      ${v.x}, ${v.y}, zoom ${v.zoom}; ${time === null ? 'no fixed time' : `time ${time}`}; ${selection === null ? 'nothing selected' : `selected ${selection}`}${area === null ? '' : `; through area ${plain(area)}`}`,
    ...(b.subjects.length === 0 ? [`  left at   ${ref}`] : b.subjects.flatMap(subjectText)),
    `  ${head}`,
  ]
}

export function sinceText(s: Since): string {
  const out = [`${s.program ?? 'program not known'}  project ${s.project ?? 'not known'}  from ${when(s.from)} to ${when(s.to)}`, plain(s.extent)]
  const { room, clear } = s.independent
  const unread = room === null ? 'the work was not read, so none can be shown' : null
  out.push(...part('Changed', s.same ? 'nothing to tell: it is one observation' : 'nothing was seen to change', s.changes.map((c) => item(c.text, [source(c)]))))
  out.push(...part('Waits on a decision', unread ?? 'nothing read shows a decision outstanding', s.decisions.map((d) => item(d.text, [{ yes: 'it waited before too', no: 'new since the earlier observation', 'not known': 'whether it waited before is not known' }[d.before], source(d)]))))
  out.push(...part('Next move', unread ?? 'every step is done', s.next.map((n) => item(`${n.text}  [${n.move}]`, [source(n)]))))
  out.push(...part('May go on independently, as it was read. It is no permission, and nothing was started or claimed', unread ?? 'nothing is clear', clear.map((c) => item(c.text, []))))
  if (clear.length > 0) out.push(`  Each is clear by itself; the program has room for ${room ?? 0}. Read the work again before a start.`)
  out.push(...part('Not known', 'nothing that was looked for', s.unknowns.map((u) => item(`${u.kind}: ${u.text}`, [source(u)]))))
  if (s.back !== null) out.push(...backText(s.back))
  return `${out.join('\n')}\n`
}
