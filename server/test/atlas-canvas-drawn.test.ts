// The canvas as the page draws it, made by the page's own bundler and read as text: what a person finds at Keep.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { build } from 'vite'
import { ROOT } from '../src/config.ts'

const at = (...p: string[]) => JSON.stringify(path.join(ROOT, ...p).replaceAll('\\', '/'))

test('Keep, while it is off, says why where a finger and a screen reader find it, and can be come to', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-drawn-')), page = createRequire(path.join(ROOT, 'web', 'package.json'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 }))
  fs.writeFileSync(path.join(dir, 'in.tsx'), `import { createElement } from ${JSON.stringify(page.resolve('react'))}
import { renderToStaticMarkup } from ${JSON.stringify(page.resolve('react-dom/server'))}
import { ask, begin, hear, keep, set } from ${at('atlas', 'src', 'canvas', 'index.ts')}
import { Canvas } from ${at('web', 'src', 'atlas', 'canvas', 'Canvas.tsx')}
import { answer, PROJECT, SUBJECT } from ${at('web', 'src', 'atlas', 'canvas', 'fixture.ts')}
const events = (turn, base) => answer(0, { project: PROJECT, conversation: 'c', turn, attempt: 0, subject: SUBJECT, base, design: { pieces: [], removed: [] } })
const all = (d, list) => list.reduce((d, e) => hear(d, e).design, d)
const none = ask(begin(PROJECT, 'c'), 't1'), part = all(none, events('t1', 0).slice(0, 4)), whole = all(none, events('t1', 0))
const own = keep(set(keep(whole), 'title', 'box', { x: 2, y: 1, w: 14, h: 3 })), [open,, propose] = events('x', own.mine.kept.n), end = events('x', own.mine.kept.n).at(-1)
const asks = all(own, [open, { ...propose, seq: 1, ops: [{ op: 'set', id: 'title', box: { x: 9, y: 9, w: 14, h: 3 } }] }, { ...end, seq: 2 }])
// All that drawing it asks of a page is where the focus is.
globalThis.document = { activeElement: null }
const drawn = (design, more = {}) => renderToStaticMarkup(createElement(Canvas, { design, change() {}, picked: null, pick() {}, onCancel() {}, onRetry() {}, ...more }))
console.log(JSON.stringify([drawn(part), drawn(part, { idle: true }), drawn(whole, { held: true }), drawn(asks), drawn(whole), drawn(none)]))\n`)
  await build({
    configFile: false, root: dir, logLevel: 'silent', ssr: { noExternal: true },
    build: { ssr: true, outDir: 'out', target: 'es2022', rollupOptions: { input: path.join(dir, 'in.tsx'), output: { entryFileNames: 'out.mjs' } } },
  })
  const pages: string[] = JSON.parse(execFileSync(process.execPath, [path.join(dir, 'out', 'out.mjs')], { encoding: 'utf8' }))
  const keeps = pages.map((drawn) => {
    const [, attributes, words] = /<button([^>]*is-hot[^>]*)>(.*?)<\/button>/.exec(drawn) ?? [], id = /aria-describedby="([^"]+)"/.exec(attributes ?? '')?.[1]
    return words === undefined ? null : { words, off: / aria-disabled="true"/.test(attributes!), gone: / disabled/.test(attributes!), why: id && new RegExp(`<div id="${id}" hidden="">([^<]*)</div>`).exec(drawn)?.[1] }
  })
  const off = (short: string, why: string) => ({ words: `Keep<small aria-hidden="true">${short}</small>`, off: true, gone: false, why })
  assert.deepEqual(keeps, [
    off('after the answer', 'The answer is still to come.'), off('no whole answer', 'The answer has not come to its end.'), off('once it is sent', 'A message is on its way.'),
    off('choose first', 'There is nothing to keep but a choice to make.'), { words: 'Keep', off: false, gone: false, why: undefined }, null,
  ])
})
