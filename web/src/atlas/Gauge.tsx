import { writers } from './workspace.ts'
import type { Point } from './relief.ts'

const polar = (r: number, angle: number) => {
  const rad = angle * Math.PI / 180
  return { x: Math.sin(rad) * r, y: -Math.cos(rad) * r }
}
const arc = (r: number, degrees: number) => {
  const { x, y } = polar(r, degrees)
  return 'M0 ' + -r + ' A' + r + ' ' + r + ' 0 ' + (degrees > 180 ? 1 : 0) + ' 1 ' + x + ' ' + y
}

type Props = {
  at: Point; size: number; result: boolean; writer: number; before: boolean
  inspect: () => void; choose: (i: number) => void; compare: (v: boolean) => void
}

// Each track uses the same scale and its own radius. These are six maxima,
// never a reconstruction of the order or timing of the individual writes.
export function Gauge({ at, size, result, writer, before, inspect, choose, compare }: Props) {
  const ms = writers[writer]!
  return <div className="at-gauge" style={{ left: at.x, top: at.y, width: size }}>
    <svg viewBox="-264 -264 528 528" fill="none" textAnchor="middle" aria-hidden="true">
      <circle r="244" fill="var(--deep)" fillOpacity=".93" stroke="var(--rule)"/>
      <circle r="237" stroke="var(--land)" strokeWidth=".65"/>
      <circle r="113" stroke="var(--rule)" strokeWidth=".9"/>
      <g stroke="var(--land)">
        {Array.from({ length: 120 }, (_, i) =>
          <path key={i} transform={'rotate(' + i * 3 + ')'} d={i % 5 === 0 ? 'M0 -237v11' : 'M0 -237v4'} opacity={i % 5 === 0 ? 1 : .54} />)}
      </g>
      {result ? <>
        <circle r="147" stroke="var(--rule)" strokeDasharray="1 5"/>
        {Array.from({ length: 50 }, (_, i) => <g key={i} transform={'rotate(' + (i * 7.2) + ')'}>
          <path d="M-6 -197H6L5 -162H-5Z" fill={before ? 'var(--rule)' : i % 5 === 0 ? 'var(--gold)' : 'var(--land)'}/>
          {i % 5 === 0 && <text y="-205" transform={'rotate(' + (-i * 7.2) + ' 0 -211)'}>{i || 50}</text>}
        </g>)}
      </> : <>
        {[0, 500, 1000, 1500, 2000, 2500].map(n => {
          const a = n / 2500 * 270
          return <g key={n}>
            <path stroke="var(--rule)" d="M0 -120V-197" transform={'rotate(' + a + ')'}/>
            <text {...polar(211, a)} dy="5">{n}</text>
          </g>
        })}
        {writers.map((value, i) => {
          const r = 192 - 13 * i, a = value / 2500 * 270
          return <g className="at-track at-map-ui" key={i} onClick={() => choose(i)}
            style={{ color: i === writer ? 'var(--gold)' : 'var(--land)' }}>
            <path d={arc(r, 270)} stroke="var(--hairline)" strokeWidth="6"/>
            <path d={arc(r, a)} stroke="currentColor" strokeWidth={i === writer ? 8 : 4} />
            <circle {...polar(r,a)} r={i === writer ? 5 : 3} fill="currentColor"/>
            <text x={i % 2 ? -46 : -21} y={-r+5} style={{ fill: 'currentColor' }}>w{i}</text>
            <path d={'M-61 ' + -r + ' H0' + arc(r, 270).replace('M0 ' + -r, '')} stroke="transparent" strokeWidth="13"/>
          </g>
        })}
        <text x="-128" y="-89" className="at-unit">ms</text>
      </>}
      <g className="at-reading-face">
        <text y="-56">{result ? 'WRITER W2' : 'WRITER W' + writer}</text>
        <text y="15" className="at-figure">{result ? before ? '0' : '50' : ms.toLocaleString('en-US')}</text>
        <text y="45">{result ? 'OF 50 WRITES' : 'MS · LONGEST'}</text>
      </g>
    </svg>
    <button type="button" className="at-map-ui" onClick={() => result ? compare(!before) : inspect()}>
      {result ? before ? 'See after' : 'See before' : 'Inspect w2 ↗'}
    </button>
  </div>
}
