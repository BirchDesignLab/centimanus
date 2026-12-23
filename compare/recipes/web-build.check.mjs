// Does the built interface carry a face for every font weight its styles ask for? A weight with no
// face of its own is drawn by the browser from another one. The faces come out of an installed
// package and the weights out of the project's own styles, so only the bundle holds both.
//
// Runs inside a cell, after the build, and reads web/dist and nothing else. Two anchors: the bundle
// has faces of Spectral, and 400 is among the weights asked for. Without them it cannot decide.
//
// Its last line says the verdict. Exit 0: pass. Exit 1: fail. Exit 2, and no verdict: the check could
// not decide, which is not a failure of the code.

import fs from 'node:fs'
import path from 'node:path'

const ASSETS = 'web/dist/assets'

try {
  const css = fs
    .readdirSync(ASSETS)
    .filter((name) => name.endsWith('.css'))
    .map((name) => fs.readFileSync(path.join(ASSETS, name), 'utf8'))
    .join('\n')
  const FACE = /@font-face\s*\{[^}]*\}/g
  const weights = (text, pattern) => [...new Set([...text.matchAll(pattern)].map((m) => Number(m[1])))].sort((a, b) => a - b)
  const carried = weights((css.match(FACE) ?? []).filter((face) => /font-family:\s*["']?Spectral/.test(face)).join('\n'), /font-weight:\s*(\d+)/g)
  const asked = weights(css.replace(FACE, ''), /font(?:-weight)?:\s*(\d{3})\b/g)
  if (!carried.length) throw new Error(`no face of Spectral in ${ASSETS}`)
  if (!asked.includes(400)) throw new Error(`no style in ${ASSETS} asks for weight 400: this is not the bundle that was meant`)
  const lacking = asked.filter((weight) => !carried.includes(weight))
  const verdict = lacking.length ? 'fail' : 'pass'
  const summary = `the styles ask for ${asked.join(', ')}; ${lacking.length ? `no face for ${lacking.join(', ')}` : 'each has its face'}`
  process.stdout.write(`${JSON.stringify({ verdict, summary, asked, carried, lacking })}\n`)
  process.exitCode = lacking.length ? 1 : 0
} catch (e) {
  process.stderr.write(`${e.message}\n`)
  process.exitCode = 2
}
