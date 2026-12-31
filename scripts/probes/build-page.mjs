// Looks at the build page in Chrome, against a demo of its own, and takes its pictures. It starts the
// demo (CENTIMANUS_DEMO_PORT, 7733) and a headless Chrome, and ends both itself. Build the page first
// (npm run build). Nothing is paid, and the demo reads nothing of this machine.
//
//   node scripts/probes/build-page.mjs <folder for the pictures>
//
// PLAYWRIGHT names playwright's index.mjs when the package is not installed here; CHROME names chrome.exe.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(import.meta.dirname, '..', '..')
const out = path.resolve(process.argv[2] ?? path.join(root, 'sandbox', 'build-page'))
const port = process.env.CENTIMANUS_DEMO_PORT ?? '7733'
const base = `http://127.0.0.1:${port}/`
const { chromium } = await import(process.env.PLAYWRIGHT ? pathToFileURL(process.env.PLAYWRIGHT).href : 'playwright')
fs.mkdirSync(out, { recursive: true })

const problems = []
const say = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'NOT '} ${what}`)
  if (!ok) problems.push(what)
}

async function demo(env) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(root, 'scripts', 'demo.mjs')], { cwd: root, env: { ...process.env, CENTIMANUS_DEMO_PORT: port, ...env }, stdio: 'ignore' })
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

const PROGRAMS = { harbor: 'harbor-site/checkout', docs: 'field-notes/api-docs', long: 'field-kit/long-plan', broken: 'atlas/search-index' }
const SIZES = { wide: [1440, 1700], phone: [390, 2600] }

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', args: ['--disable-background-networking', '--disable-sync', '--no-first-run', '--disable-extensions'] })

// A page that notes its own errors and everything it sends that is not a GET.
async function open(size, hash, sent = []) {
  const [width, height] = SIZES[size]
  const page = await browser.newPage({ viewport: { width, height } })
  page.on('pageerror', (e) => problems.push(`${hash} at ${width}: ${e.message}`))
  page.on('console', (m) => m.type() === 'error' && problems.push(`${hash} at ${width}: ${m.text()}`))
  page.on('request', (r) => sent.push(`${r.method()} ${new URL(r.url()).pathname}`))
  await page.goto(hash ? `${base}#/build/${hash}` : base)
  await page.evaluate(() => document.fonts.ready)
  return page
}
const settled = async (page) => {
  await page.waitForSelector('.builds__row', { state: 'attached' })
  if (await page.locator('.build').count()) await page.waitForSelector('.build__lead, .build__unread:not(:has-text("Reading"))')
  await page.waitForTimeout(600)
}
async function picture(page, name) {
  const wide = await page.evaluate(() => Math.max(document.documentElement.scrollWidth - innerWidth, ...[...document.querySelectorAll('.reading, .ledger')].map((n) => n.scrollWidth - n.clientWidth)))
  say(wide <= 0, `${name}: nothing makes the page scroll sideways${wide > 0 ? ` (${wide} px)` : ''}`)
  await page.screenshot({ path: path.join(out, `${name}.png`) })
}

let child
try {
  child = await demo({})
  for (const [name, hash] of Object.entries(PROGRAMS)) {
    for (const size of Object.keys(SIZES)) {
      const page = await open(size, hash)
      await settled(page)
      await picture(page, `${name}-${size}`)
      await page.close()
    }
  }

  const list = await open('phone', '')
  await settled(list)
  await picture(list, 'list-phone')
  await list.close()

  // When it reads.
  const front = []
  const first = await open('wide', '', front)
  await settled(first)
  await first.waitForTimeout(6000)
  const count = (what) => front.filter((s) => s === what).length
  say(count('GET /api/work') === 1 && count('GET /api/work/program') === 3, `on opening: the list once, and each row that can be read once (${count('GET /api/work')} and ${count('GET /api/work/program')} in 6 s)`)
  await first.close()

  const back = []
  const hidden = await browser.newPage()
  await hidden.addInitScript(() => Object.defineProperty(document, 'hidden', { get: () => true }))
  hidden.on('request', (r) => back.push(`${r.method()} ${new URL(r.url()).pathname}`))
  await hidden.goto(`${base}#/build/${PROGRAMS.harbor}`)
  await hidden.waitForTimeout(6000)
  say(!back.some((s) => s.startsWith('GET /api/work')), 'a page that is hidden reads no build')
  await hidden.close()

  // What it does, on the real page.
  const sent = []
  const page = await open('wide', PROGRAMS.harbor, sent)
  await settled(page)
  const title = () => page.locator('.build h1').innerText()
  const chosen = () => page.locator('.build__one h2').innerText()
  const step = (name) => page.locator('.build__plan .step').filter({ has: page.locator('.step__name').getByText(name, { exact: true }) })
  say((await title()) === 'checkout', 'the address opens a build from cold')

  await step('the receipt email').click()
  say((await page.locator('.build__one .build__cmd').count()) === 1, 'a step that is clear to start has its command')
  await step('switch the new checkout on').click()
  say((await page.locator('.build__one .build__cmd').count()) === 0 && (await page.locator('.build__withheld').count()) === 0, 'a step that waits has no command')
  await step('the new summary step').click()
  say((await page.locator('.build__one .build__cmd').count()) === 0 && (await page.locator('.build__withheld').count()) === 1, 'a held step has no command, and says why')

  const asked = sent.filter((s) => s === 'GET /api/work/program').length
  await page.waitForTimeout(5200)
  await page.getByRole('button', { name: 'Read again' }).click()
  await page.waitForTimeout(800)
  say(sent.filter((s) => s === 'GET /api/work/program').length === asked + 1, '"Read again" reads once more')
  say((await chosen()) === 'the new summary step', 'the chosen step stays chosen over a new reading')

  await page.locator('.builds__row', { hasText: 'api-docs' }).click()
  await page.waitForSelector('.build h1:text("api-docs")')
  await step('an example for each endpoint').click()
  say((await page.locator('.build__one a[href="#/en_demowave1"]').count()) === 1, 'a run that is a row of the inbox is a link to it')
  await page.goBack()
  await page.waitForTimeout(300)
  say((await title()) === 'checkout', 'Back returns to the build before')

  await page.locator('.build__plan .step').first().focus()
  await page.keyboard.press('Tab')
  const focused = await page.evaluate(() => document.activeElement?.querySelector('.step__name')?.textContent ?? '')
  await page.keyboard.press('Enter')
  say(focused !== '' && (await page.locator('.step.is-chosen .step__name').innerText()) === focused, `Tab reaches the next step and Enter chooses it (${focused})`)
  await page.locator('.build__waiting button', { hasText: 'tax by country' }).click()
  say((await chosen()) === 'tax by country' && (await page.locator('.build__ask').count()) === 1, 'an entry of what waits opens its step, with the question in full')

  const links = await page.locator('.build a').evaluateAll((as) => as.map((a) => a.getAttribute('href')))
  say(links.every((h) => h.startsWith('https://') || h.startsWith('#/')), `every link is https or the inbox's own (${links.length})`)
  const writes = sent.filter((s) => !s.startsWith('GET ') && s !== 'POST /api/looked')
  say(writes.length === 0, `the page sends no write${writes.length ? `: ${writes.join(', ')}` : ''}`)

  await end(child)
  await page.waitForTimeout(100)
  await page.getByRole('button', { name: 'Read again' }).click()
  await page.waitForSelector('.build__away')
  say(/^The inbox (stopped answering|has not answered)/.test(await page.locator('.build__away').first().innerText()), 'with the server away it says so beside what was read')
  say((await page.locator('.build__one .build__cmd').count()) === 0, 'and the paid command of the stopped step is not offered from it')
  await picture(page, 'server-away-wide')
  // The errors of a server that is gone are the point of that look.
  for (let i = problems.length - 1; i >= 0; i--) if (/ERR_CONNECTION|Failed to load resource/.test(problems[i])) problems.splice(i, 1)
  await page.close()

  child = await demo({ CENTIMANUS_DEMO_GITHUB: 'away' })
  for (const size of Object.keys(SIZES)) {
    const away = await open(size, PROGRAMS.harbor)
    await settled(away)
    await picture(away, `github-away-${size}`)
    const lead = await away.locator('.build__lead').innerText()
    say(!/Nothing waits/.test(lead), `GitHub away at ${size}: the sentence does not say that nothing waits (${lead})`)
    say((await away.locator('.step--done, .step--ready, .step--waits').count()) === 0, `GitHub away at ${size}: no step is drawn done, ready or waiting`)
    await away.close()
  }
} finally {
  await browser.close()
  if (child) await end(child)
}
console.log(problems.length ? `\n${problems.length} not right:\n${problems.join('\n')}` : '\nnothing found wrong')
process.exitCode = problems.length ? 1 : 0
