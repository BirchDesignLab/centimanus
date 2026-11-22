import type { ReactNode } from 'react'

// An agent's message, set as plain reading matter: paragraphs, headings, lists, code, tables as
// typed. Enough markdown to read comfortably; nothing is ever run or linked.

type Block =
  | { kind: 'p'; text: string }
  | { kind: 'h'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'table'; head: string[]; rows: string[][] }
  | { kind: 'rule' }

function blocks(source: string): Block[] {
  const out: Block[] = []
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  let i = 0
  while (i < lines.length) {
    const line = lines[i] ?? ''
    if (!line.trim()) {
      i++
      continue
    }
    const fence = /^\s*(```|~~~)/.exec(line)
    if (fence) {
      const body: string[] = []
      i++
      while (i < lines.length && !(lines[i] ?? '').trimStart().startsWith(fence[1] ?? '```')) body.push(lines[i++] ?? '')
      i++
      out.push({ kind: 'code', text: body.join('\n') })
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push({ kind: 'rule' })
      i++
      continue
    }
    const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line)
    if (heading) {
      out.push({ kind: 'h', text: heading[1] ?? '' })
      i++
      continue
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const raw: string[] = []
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i] ?? '')) raw.push((lines[i++] ?? '').trim())
      const ruled = (l: string): boolean => /^[\s|:-]+$/.test(l)
      const cells = raw.filter((l) => !ruled(l)).map((l) => l.slice(1, -1).split('|').map((c) => c.trim()))
      const headed = raw.length > 1 && ruled(raw[1] ?? '')
      out.push({ kind: 'table', head: headed ? (cells[0] ?? []) : [], rows: headed ? cells.slice(1) : cells })
      continue
    }
    const bullet = /^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/
    const first = bullet.exec(line)
    if (first) {
      const items: string[] = []
      const ordered = first[1] !== undefined
      while (i < lines.length) {
        const m = bullet.exec(lines[i] ?? '')
        if (m) items.push(m[2] ?? '')
        else if (/^\s{2,}\S/.test(lines[i] ?? '') && items.length) items[items.length - 1] += ` ${(lines[i] ?? '').trim()}`
        else break
        i++
      }
      out.push({ kind: 'list', ordered, items })
      continue
    }
    const body: string[] = []
    while (i < lines.length && (lines[i] ?? '').trim() && !/^\s*(```|~~~|#{1,6}\s|\|)/.test(lines[i] ?? '') && !bullet.test(lines[i] ?? '')) body.push((lines[i++] ?? '').trim())
    out.push({ kind: 'p', text: body.join(' ') })
  }
  return out
}

// `code`, **strong**, *emphasis*, and [text](address) as its text.
function inline(text: string): ReactNode[] {
  const parts: ReactNode[] = []
  const pattern = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)|(\[[^\]]+\]\([^)]*\))/g
  let last = 0
  let key = 0
  for (const m of text.matchAll(pattern)) {
    const at = m.index ?? 0
    if (at > last) parts.push(text.slice(last, at))
    const hit = m[0]
    if (m[1]) parts.push(<code key={key++}>{hit.slice(1, -1)}</code>)
    else if (m[2]) parts.push(<strong key={key++}>{hit.slice(2, -2)}</strong>)
    else if (m[3]) parts.push(<em key={key++}>{hit.slice(1, -1)}</em>)
    else parts.push(hit.slice(1, hit.indexOf('](')))
    last = at + hit.length
  }
  if (last < text.length) parts.push(text.slice(last))
  return parts
}

export function Prose({ text }: { text: string }) {
  return (
    <div className="prose">
      {blocks(text).map((b, i) => {
        if (b.kind === 'p') return <p key={i}>{inline(b.text)}</p>
        if (b.kind === 'h') return <h4 key={i}>{inline(b.text)}</h4>
        if (b.kind === 'rule') return <hr key={i} />
        if (b.kind === 'code') return <pre key={i}>{b.text}</pre>
        if (b.kind === 'table') {
          return (
            <div key={i} className="prose__table">
              <table>
                {b.head.length > 0 && (
                  <thead>
                    <tr>
                      {b.head.map((h, n) => (
                        <th key={n}>{inline(h)}</th>
                      ))}
                    </tr>
                  </thead>
                )}
                <tbody>
                  {b.rows.map((row, r) => (
                    <tr key={r}>
                      {row.map((c, n) => (
                        <td key={n}>{inline(c)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
        const items = b.items.map((item, n) => <li key={n}>{inline(item)}</li>)
        return b.ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>
      })}
    </div>
  )
}
