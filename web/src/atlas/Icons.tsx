const paths = {
  add: 'M5 12h14M12 5v14', minus: 'M5 12h14', close: 'm6 6 12 12M6 18 18 6', stop: 'M7 7h10v10H7z',
  next: 'M4 12h16m-7-7 7 7-7 7', back: 'M20 12H4m7-7-7 7 7 7',
  go: 'M5 19 19 5M6 5h13v13', down: 'm6 9 6 6 6-6',
  ink: 'm4 15 12-12 5 5L9 20l-6 1 1-6Zm9-9 5 5M4 15l5 5',
  link: 'M7 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM23 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM7 6h5a3 3 0 0 1 0 6h-1a3 3 0 0 0 0 6h6',
  note: 'M4 5h16v10l-5 5H4V5Zm11 15v-5h5M8 9h8M8 13h4',
  fit: 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6M12 9l3 3-3 3-3-3Z',
  pin: 'm9 3 12 12m-2-2-5 5v3L3 10h3l5-5M3 21l6-6',
  chat: 'M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-7l-5 4v-4a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3ZM8 9h8m-8 4h5',
  sun: 'M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0Zm-4-10v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2',
  moon: 'M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z',
  undo: 'm8 4-6 6 6 6M3 10h10q7 0 7 7v2', redo: 'm16 4 6 6-6 6m5-6h-10q-7 0-7 7v2',
  map: 'm2 6 7-3 6 3 7-3v15l-7 3-6-3-7 3V6ZM9 3v15m6-12v15',
  relief: 'M2 19 10 5l5 9 3-5 5 10H2Zm5-8 3 2 3-2',
  open: 'M2 8h20l-3 11H4L2 8Zm1 0V4h7l2 2h8v2',
  file: 'M12 15V2m-5 5 5-5 5 5M4 13v7h16v-7',
  check: 'm4 12 5 5L20 6',
  trash: 'M4 6h16M6 6l1 15h10l1-15M9 6V3h6v3m-5 4v7m4-7v7',
  copy: 'M8 8h12v13H8zM5 16H3V3h12v2',
  inbox: 'm3 13 3-9h12l3 9v6H3v-6Zm0 0h5l2 3h4l2-3h5',
  move: 'M3 12h18M12 3v18m-3-3 3 3 3-3M9 6l3-3 3 3M6 9l-3 3 3 3m12-6 3 3-3 3',
  more: 'M5 12h.1m6.9 0h.1m6.9 0h.1',
}
export type IconName = keyof typeof paths
export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={name === 'more' ? 4 : 1.6} strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>
}

export function Seal() {
  return <svg className="at-seal" aria-hidden="true" viewBox="0 0 40 40" width="32" height="32" fill="currentColor">
    {Array.from({ length: 26 }, (_, i) => <path key={i} transform={'rotate(' + i * 360 / 26 + ' 20 20)'} d={i % 2 ? 'M20 1Q15 6 20 14Q18 8 21 2Z' : 'M20 1Q14 8 21 17Q16 9 21 3Z'} />)}
  </svg>
}

export function Compass({ tall }: { tall: boolean }) {
  return <svg className="at-compass" aria-hidden="true" viewBox="-53 -53 106 106" stroke="currentColor" fill="none">
    <circle r="35" strokeOpacity=".48"/><circle r="25" strokeDasharray="1 3" strokeOpacity=".6"/>
    <g transform={tall ? 'rotate(90)' : ''}>
      {Array.from({ length: 72 }, (_, i) => <path key={i} transform={'rotate(' + (i * 5) + ')'} d={'M0 -35v' + (i % 9 ? 3 : 8)} strokeWidth={i % 9 ? '.6' : '1.3'}/>)}
      <path d="M0-24 5 0 0 24-5 0Z" /><path d="M0-24 5 0-5 0Z" stroke="none" fill="var(--gold)"/><path d="M-20 0H20" opacity=".6"/>
      <circle r="3" fill="var(--deep)" />
    </g>
    <text stroke="none" fill="var(--gold)" x={tall ? 45 : 0} y={tall ? 4 : -41} fontSize="12" textAnchor="middle">N</text>
  </svg>
}
