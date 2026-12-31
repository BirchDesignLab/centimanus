// Works the page's controls that start, answer, stop and record, in Chrome, against a demo of its own, and
// takes pictures. The demo has a stand-in in the engine's place (scripts/demo-go.mjs): nothing real is
// started and nothing is paid. It starts the demo (CENTIMANUS_DEMO_PORT, 7734) and a headless Chrome, and
// ends both itself. Build the page first (npm run build).
//
//   node scripts/probes/go-page.mjs <folder for the pictures>
//
// PLAYWRIGHT names playwright's index.mjs when the package is not installed here; CHROME names chrome.exe.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(import.meta.dirname, '..', '..')
const out = path.resolve(process.argv[2] ?? path.join(root, 'sandbox', 'go-page'))
const port = process.env.CENTIMANUS_DEMO_PORT ?? '7734'
const base = `http://127.0.0.1:${port}/`
const { chromium } = await import(process.env.PLAYWRIGHT ? pathToFileURL(process.env.PLAYWRIGHT).href : 'playwright')
fs.mkdirSync(out, { recursive: true })
const KEY = 'demo'.repeat(8)
const HARBOR = 'harbor-site/checkout'
const KIT = 'field-kit/long-plan'

const problems = []
const say = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'NOT '} ${what}`)
  if (!ok) problems.push(what)
}

async function demo() {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(root, 'scripts', 'demo.mjs')], { cwd: root, env: { ...process.env, CENTIMANUS_DEMO_PORT: port }, stdio: 'ignore' })
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 100))
    if (child.exitCode !== null) throw new Error(`the demo ended with ${child.exitCode}: is port ${port} taken?`)
    try {
      if ((await fetch(`${base}api/health`)).ok) return child
    } catch {
      // not listening yet
    }
  }
  child.kill()
  throw new Error('the demo did not start')
}
const end = (child) =>
  new Promise((resolve) => {
    if (child.exitCode !== null) return resolve()
    child.once('exit', resolve)
    child.kill()
  })

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', args: ['--disable-background-networking', '--disable-sync', '--no-first-run', '--disable-extensions'] })

// One pass, at one size: a demo of its own, since a start and a done change it.
async function pass(name, width, height) {
  const child = await demo()
  const context = await browser.newContext({ viewport: { width, height } })
  const page = await context.newPage()
  const posts = []
  page.on('pageerror', (e) => problems.push(`${name}: ${e.message}`))
  // A refusal is a 422, which Chrome writes to the console.
  page.on('console', (m) => m.type() === 'error' && !/422/.test(m.text()) && problems.push(`${name}: ${m.text()}`))
  page.on('request', (r) => r.method() !== 'GET' && posts.push(new URL(r.url()).pathname))
  const one = page.locator('.build__one')
  const button = (text) => page.getByRole('button', { name: text, exact: true })
  const picture = async (what) => {
    const wide = await page.evaluate(() => Math.max(document.documentElement.scrollWidth - innerWidth, ...[...document.querySelectorAll('.reading, .ledger')].map((n) => n.scrollWidth - n.clientWidth)))
    say(wide <= 0, `${name} ${what}: nothing makes the page scroll sideways${wide > 0 ? ` (${wide} px)` : ''}`)
    if (await page.locator('.go').count()) await page.locator('.go').first().scrollIntoViewIfNeeded()
    await page.waitForTimeout(200)
    await page.screenshot({ path: path.join(out, `${what}-${name}.png`) })
  }
  // By its place in the drawing, or on a phone in the list that stands for it.
  const choose = async (build, words) => {
    await page.goto(`${base}#/build/${build}`)
    await page.waitForSelector('.build__lead')
    await page.locator('.build__plan .step, .build__list .step, .build__waiting button').filter({ hasText: words, visible: true }).first().click()
    await page.waitForFunction((w) => document.querySelector('.build__one h2')?.textContent?.includes(w), words)
  }
  const pair = async (key) => {
    await page.getByLabel('Pairing key').fill(key)
    await page.getByLabel('Pairing key').press('Enter')
  }

  try {
    await page.goto(base)
    await page.evaluate(() => document.fonts.ready)
    await choose(HARBOR, 'the receipt email')
    const box = await one.locator('h2').boundingBox()
    const pane = await page.locator('.reading').boundingBox()
    say(box !== null && pane !== null && box.y >= pane.y && box.y < height, `${name}: a step chosen in the drawing has its part in view (${Math.round(box?.y ?? -1)} of ${height})`)
    say((await page.getByLabel('Pairing key').count()) === 1 && (await button('Look first').count()) === 0, `${name}: unpaired, the field stands in place of the controls`)
    await picture('1-unpaired')

    await pair('x'.repeat(32))
    await button('Look first').click()
    await page.getByLabel('Pairing key').waitFor()
    say(/not the key/.test(await one.innerText()), `${name}: a wrong key is refused, said, and asked for again`)
    await picture('2-wrong-key')

    await pair(KEY)
    await picture('3-clear')
    const before = posts.length
    await one.getByRole('checkbox').check()
    await button('Look first').click()
    await button('Start, at most 2 paid calls').waitFor()
    say(posts.length === before + 1, `${name}: a look is one post, and starts nothing`)
    await picture('4-look')
    await button('Start, at most 2 paid calls').click()
    await page.waitForTimeout(250)
    say(await button('Starting').isDisabled(), `${name}: the button is off while the start is out`)
    await picture('5-starting')
    await one.getByText('Started as').waitFor()
    await picture('6-started')
    const run = await one.locator('.go__done a').innerText()
    await one.locator('.go__done a').click()
    await page.waitForFunction((r) => location.hash === `#/${r}`, run)
    await button('Stop').waitFor()
    await picture('7-its-row')
    await button('Stop').click()
    await picture('8-stop-asks')
    await button('Stop the run').click()
    await page.getByText('has taken the request').waitFor()
    await page.waitForTimeout(800)
    await picture('9-stopped')

    await choose(KIT, 'sync, second part')
    await button('Look first').click()
    await one.getByText('It cannot start').waitFor()
    say((await one.getByRole('button', { name: /^Start/ }).count()) === 0, `${name}: a problem stands in the button's place`)
    await picture('10-problem')

    await choose(KIT, 'working offline, first part')
    await one.getByRole('combobox').selectOption('claude')
    await button('Look first').click()
    await one.getByText('Say how many paid calls').waitFor()
    await picture('11-no-cap')
    await one.getByLabel('Paid calls, at most').fill('3')
    await button('Look first').click()
    await button('Start, at most 3 paid calls').waitFor()
    await picture('12-cap-given')

    await choose(HARBOR, 'tax by country')
    await page.getByLabel(/^Your answer to run/).fill('Charge no tax there. Say so on the receipt.')
    await picture('13-answer')
    // The same words are in the run's own sheet, and there again after the way back.
    await page.goto(`${base}#/en_demotax01`)
    await page.getByLabel(/^Your answer to run/).waitFor()
    say((await page.getByLabel(/^Your answer to run/).inputValue()).startsWith('Charge no tax'), `${name}: what was typed is in the run's sheet too`)
    await picture('14-answer-in-its-sheet')
    await button('Look first').click()
    await button('Answer and go on, at most 8 paid calls').waitFor()
    await picture('15-answer-look')
    await button('Answer and go on, at most 8 paid calls').click()
    await page.getByText('went on as').or(page.getByText('Started as')).first().waitFor()
    await picture('16-answered')

    await choose(HARBOR, 'try the checkout on a phone')
    await picture('17-you')
    await button('Done').click()
    await page.waitForFunction(() => !document.querySelector('.build__one [aria-label="Say it is done"]'))
    await picture('18-done')

    await page.locator('.build__waiting button', { hasText: 'gift-card-refunds' }).click()
    await page.getByLabel(/^Your ruling on/).fill('Back to the card it was paid with.')
    await picture('19-ruling')
    await button('Rule').click()
    await page.waitForFunction(() => !document.querySelector('.build__waiting')?.textContent?.includes('gift-card-refunds'))
    await picture('20-ruled')
    say(!(await page.content()).includes(KEY), `${name}: the key is nowhere in the page`)
  } catch (e) {
    await page.screenshot({ path: path.join(out, `stopped-${name}.png`) })
    throw e
  } finally {
    await context.close()
    await end(child)
  }
}

try {
  await pass('1440', 1440, 1000)
  await pass('390', 390, 900)
} finally {
  await browser.close()
}
console.log(problems.length === 0 ? `all as it should be; pictures in ${out}` : `${problems.length} not right:\n- ${problems.join('\n- ')}`)
process.exitCode = problems.length === 0 ? 0 : 1
