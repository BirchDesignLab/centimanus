// How wide the picture's typefaces really set, for the test that holds the line's estimated text
// widths (web/src/run/line.ts, widthOf) against them.
//
// Headless Chrome with a throwaway profile under sandbox/, so the developer's own browser is not
// touched. The fonts are the ones the page bundles (@fontsource Marcellus and Spectral, latin, 400),
// read from node_modules and put into the page as data, so nothing is fetched. Each character is set
// alone at 100 px in a span and measured, under four numeral settings (as it comes, lining, tabular
// and lining, oldstyle), the widest kept. Then every pair of the characters the picture's words are
// made of is set, and the most a pair sets wider than its two characters alone (kerning) is kept
// for each face, with the pair.
//
//   node scripts/probes/type-widths.mjs
//
// Output: server/test/fixtures/type-widths.json, widths in em, rounded up. No local paths in it.

import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const CHROME = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const work = resolve('sandbox/type-widths')
const profile = resolve(work, 'chrome-profile')
mkdirSync(work, { recursive: true })

const font = (pkg, file) => readFileSync(resolve('node_modules/@fontsource', pkg, 'files', file)).toString('base64')
const faces = [
  // name, family, style, package, file, set in capitals
  ['display', 'Marcellus', 'normal', 'marcellus', 'marcellus-latin-400-normal.woff2', true],
  ['reading', 'Spectral', 'normal', 'spectral', 'spectral-latin-400-normal.woff2', false],
  ['readingItalic', 'Spectral', 'italic', 'spectral', 'spectral-latin-400-italic.woff2', false],
]

const ascii = Array.from({ length: 0x7f - 0x20 }, (_, i) => String.fromCharCode(0x20 + i)).join('') + '\u00b7'
// Pairs are tried among what the picture's words are made of: letters, figures, and the marks
// durations, counts and seat names use.
const PAIRS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 .,:-·'
// The display face is always set in capitals, so only what capitals leave is measured there.
const capsSet = [...new Set(ascii.toUpperCase())].join('')

const css = faces
  .map(([, family, style, pkg, file]) => `@font-face{font-family:'${family}';font-style:${style};font-weight:400;src:url(data:font/woff2;base64,${font(pkg, file)}) format('woff2')}`)
  .join('\n')
const spec = faces.map(([name, family, style, , , caps]) => ({ name, family, style, chars: caps ? capsSet : ascii }))

const page = `<!doctype html><meta charset=utf-8><style>${css}
body{margin:0} span{position:absolute;white-space:pre;font-size:100px;font-weight:400;letter-spacing:0;font-kerning:normal}</style>
<body><pre id=out>wait</pre><script>
const spec = ${JSON.stringify(spec)};
const pairs = ${JSON.stringify(PAIRS)};
const numerals = ['normal', 'lining-nums', 'tabular-nums lining-nums', 'oldstyle-nums'];
(async () => {
  for (const f of spec) await document.fonts.load(f.style + ' 100px "' + f.family + '"', 'Ab1');
  const span = document.createElement('span');
  document.body.appendChild(span);
  const width = (f, s, num) => {
    span.style.fontFamily = '"' + f.family + '"';
    span.style.fontStyle = f.style;
    span.style.fontVariantNumeric = num;
    span.textContent = s;
    return span.getBoundingClientRect().width / 100;
  };
  const out = { loaded: spec.map((f) => document.fonts.check(f.style + ' 100px "' + f.family + '"')), faces: {} };
  for (const f of spec) {
    const chars = {};
    for (const c of f.chars) chars[c] = Math.max(...numerals.map((n) => width(f, c, n)));
    let kern = 0;
    let pair = '';
    const list = [...f.chars].filter((c) => pairs.includes(c));
    for (const a of list) for (const b of list) for (const n of numerals) {
      const k = width(f, a + b, n) - width(f, a, n) - width(f, b, n);
      if (k > kern) { kern = k; pair = a + b; }
    }
    out.faces[f.name] = { family: f.family, style: f.style, chars, kernMax: kern, kernPair: pair };
  }
  document.getElementById('out').textContent = JSON.stringify(out);
})();
</script>`
const html = resolve(work, 'page.html')
writeFileSync(html, page)

const dom = execFileSync(
  CHROME,
  [
    '--headless=new',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--virtual-time-budget=60000',
    '--dump-dom',
    `file:///${html.replace(/\\/g, '/')}`,
  ],
  { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 300_000 },
)
const raw = /<pre id="out">([\s\S]*?)<\/pre>/.exec(dom)?.[1]
if (!raw || raw === 'wait') throw new Error('the page did not finish measuring')
const got = JSON.parse(raw.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'))
if (!got.loaded.every(Boolean)) throw new Error(`a face did not load: ${JSON.stringify(got.loaded)}`)

const up = (v) => Math.ceil(v * 10_000) / 10_000
const faceOut = {}
for (const [name, f] of Object.entries(got.faces)) {
  faceOut[name] = { family: f.family, style: f.style, kernMax: up(Math.max(0, f.kernMax)), kernPair: f.kernPair, chars: Object.fromEntries(Object.entries(f.chars).map(([c, w]) => [c, up(w)])) }
}
const fixture = {
  about: 'Advance widths in em of the faces the page bundles, measured in headless Chrome by scripts/probes/type-widths.mjs: one character at a time, the widest of four numeral settings, and the most a pair of letters, figures or . , : - and the middle dot sets wider than the two alone. The display face is measured in capitals with no letterspacing.',
  measured: new Date().toISOString().slice(0, 10),
  faces: faceOut,
}
writeFileSync(resolve('server/test/fixtures/type-widths.json'), JSON.stringify(fixture, null, 1) + '\n')
for (const [name, f] of Object.entries(faceOut)) {
  const ws = Object.values(f.chars)
  console.log(`${name}: ${ws.length} characters, ${Math.min(...ws)} to ${Math.max(...ws)} em, kerning at most +${f.kernMax} em, in ${JSON.stringify(f.kernPair)}`)
}
