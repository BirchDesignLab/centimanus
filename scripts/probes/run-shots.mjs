// Stills of the run picture on the built page, at the widths and in the faces the plan asks for.
//
// The desktop app's pane is 1024 wide at most, where the sheet gets the narrow layout. These are
// taken by headless Chrome over its debugging port, so a width of 375 is a real 375 and a still
// can be taken after a press (a task opened, a replay part way). A throwaway profile under
// sandbox/, so the developer's own browser is not touched. Needs an inbox to look at: run-look (the
// "run-look" launch entry, on 7721) or the demo; RUN_LOOK_PORT says its port when it is not 7721.
//
//   node scripts/probes/run-shots.mjs <name> <session> [run to open | -] [state]
//
// state: nothing, or "task1" (the first task opened), "task2", "replay" (a replay paused part way),
// "live" (waits until the session's run is running, for a source replayed as live), "point" (a ridge pointed at), "look" ("To look at" and "How to read it" opened).
//
// Output: sandbox/run-look-shots/<name>-<face>-<width>.png (gitignored), the sheet only.

import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const CHROME = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = Number(process.env.RUN_LOOK_PORT ?? 7721)
const DEBUG = 9333
const [name, session, run, state] = process.argv.slice(2)
if (!name || !session) {
  console.error('usage: run-shots.mjs <name> <session> [run to open | -] [state[,state...]]')
  process.exit(1)
}
const out = resolve('sandbox/run-look-shots')
const profile = resolve(out, 'profile')
mkdirSync(out, { recursive: true })

const press = (label) => `[...document.querySelectorAll('.run__faces button')].find((b) => b.textContent.trim() === '${label}')?.click()`
const STATES = {
  line: press('As it ran'),
  cost: press('What it cost'),
  model: press('By model'),
  figures: "document.querySelectorAll('.run details').forEach((d) => { d.open = true })",
  live: "new Promise((done) => { const t0 = Date.now(); const look = () => (document.querySelector('.part--run .run__ridge') || Date.now() - t0 > 60000 ? done(true) : setTimeout(look, 500)); look() })",
  task1: "document.querySelectorAll('.run__head')[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))",
  task2: "document.querySelectorAll('.run__head')[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))",
  replay: "(() => { const r = document.querySelector('.run__replay input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(r, '420'); r.dispatchEvent(new Event('input', { bubbles: true })) })()",
  point: "(() => { const all = document.querySelectorAll('.run__ridge, .run__plotg'); all[Math.min(4, all.length - 1)]?.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })) })()",
  look: "document.querySelectorAll('.run details').forEach((d) => { d.open = true })",
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' })

async function target() {
  for (let i = 0; i < 50; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json()
      const page = list.find((t) => t.type === 'page')
      if (page) return page.webSocketDebuggerUrl
    } catch {
      // not up yet
    }
    await sleep(200)
  }
  throw new Error('Chrome did not open its debugging port')
}

try {
  const ws = new WebSocket(await target())
  await new Promise((r, no) => {
    ws.onopen = r
    ws.onerror = no
  })
  let id = 0
  const waiting = new Map()
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data)
    if (m.id && waiting.has(m.id)) {
      waiting.get(m.id)(m.result ?? {})
      waiting.delete(m.id)
    }
  }
  const send = (method, params = {}) =>
    new Promise((r) => {
      waiting.set(++id, r)
      ws.send(JSON.stringify({ id, method, params }))
    })
  const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value

  for (const face of ['night', 'day']) {
    for (const width of (process.env.WIDTHS ?? '1400,375').split(',').map(Number)) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: width < 600 ? 2 : 1, mobile: width < 600 })
      // The face, and which run is opened, are the page's own stored choices: set them, then load.
      const keep = { 'inbox.face': face }
      if (run && run !== '-') keep[`inbox.run.open.${session}`] = run
      await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` })
      await sleep(600)
      await evaluate(`for (const [k, v] of Object.entries(${JSON.stringify(keep)})) localStorage.setItem(k, v); location.hash = '/${session}'; location.reload()`)
      await sleep(2500)
      // States are applied in the order given, a comma between them.
      for (const one of state ? state.split(',') : []) {
        if (!STATES[one]) throw new Error(`no state called ${one}`)
        await evaluate(STATES[one])
        await sleep(700)
      }
      // The sheet whole, however long: the page scrolls inside .reading, so the still is of the sheet's own box.
      const box = await evaluate("(() => { const s = document.querySelector('.sheet'); if (!s) return null; const p = s.parentElement; p.style.overflow = 'visible'; p.style.height = 'auto'; document.querySelectorAll('html, body, #root, .app, .desk').forEach((e) => { e.style.height = 'auto'; e.style.overflow = 'visible' }); const r = s.getBoundingClientRect(); return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height } })()")
      if (!box) {
        console.log(`no sheet for ${session} at ${face} ${width}`)
        continue
      }
      const part = await evaluate("(() => { const s = document.querySelector('.sheet'); const run = document.querySelector('.run'); const r = s.getBoundingClientRect(); const end = run ? run.getBoundingClientRect().bottom + 28 : r.bottom; return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: Math.min(r.height, end - r.y) } })()")
      const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { ...part, scale: 1 } })
      const file = resolve(out, `${name}-${face}-${width}.png`)
      writeFileSync(file, Buffer.from(shot.data, 'base64'))
      console.log(`wrote   ${file}`)
    }
  }
  ws.close()
} finally {
  chrome.kill()
  await sleep(500)
  rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
}
