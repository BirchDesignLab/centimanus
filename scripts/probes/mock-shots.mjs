// Stills of the first-minute mock (docs/proposals/run-opening/), for the developer's read of step 0.
//
// The desktop app's pane is 1024 wide, where the sheet gives the picture 486 pixels and the narrow
// layout. These are taken at 1440, where the picture has the 752 or 902 pixels the plan talks about.
//
// Headless Chrome with a throwaway profile under sandbox/, so the developer's own browser is not
// touched. Needs the proposals server on 7720 (the "proposals" launch entry). Reads nothing else.
//
//   node scripts/probes/mock-shots.mjs
//
// Output: sandbox/run-opening/shots/*.png (gitignored).

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

const CHROME = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PAGE = 'http://localhost:7720/run-opening/'
const out = resolve('sandbox/run-opening/shots')
const profile = resolve('sandbox/run-opening/chrome-profile')
mkdirSync(out, { recursive: true })

const base = { m: '0', form: 'pic', first: 'ten', lead: 'figure', wide: '0', need: '0', frame: 'desk', face: 'night' }
// name, what differs from the base state, window height
const SHOTS = [
  ['1-minute-one-both-windows', { first: 'both' }, 1400],
  ['2-minute-2-25-both-windows', { m: '1', first: 'both' }, 1400],
  ['3-minute-one-folded', { first: 'fold' }, 1000],
  ['4-landed-figure-first', { m: '3', lead: 'figure' }, 1150],
  ['5-landed-sentence-first', { m: '3', lead: 'sentence' }, 1150],
  ['6-big-wave-752-inside-sheet', { m: '2', wide: '0' }, 1050],
  ['7-big-wave-902-across', { m: '2', wide: '1' }, 1050],
  // each moment in its other face: the cost section while the run is going, the line once it landed
  ['8-big-wave-what-it-cost-so-far', { m: '2', rface: 'section' }, 1200],
  ['9-landed-as-it-ran', { m: '3', rface: 'line' }, 1100],
]

// With arguments, only the shots whose names begin with one of them: `mock-shots.mjs 8 9`.
const only = process.argv.slice(2)

for (const [name, over, height] of SHOTS) {
  if (only.length && !only.some((p) => name.startsWith(p))) continue
  const hash = Object.entries({ ...base, ...over }).map(([k, v]) => `${k}=${v}`).join('&')
  const file = resolve(out, `${name}.png`)
  try {
    execFileSync(
      CHROME,
      [
        '--headless=new',
        `--user-data-dir=${profile}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-sync',
        '--hide-scrollbars',
        `--window-size=1440,${height}`,
        '--virtual-time-budget=6000',
        `--screenshot=${file}`,
        `${PAGE}#${hash}`,
      ],
      { stdio: 'ignore', timeout: 60000 },
    )
  } catch (e) {
    console.log(`failed  ${name}: ${e.message}`)
    continue
  }
  console.log(existsSync(file) ? `wrote   ${name}.png  ${statSync(file).size} bytes` : `missing ${name}.png`)
}
