// Two demos of one checkout side by side (scripts/demo.mjs). Each empties a folder as it starts, and none may
// empty another's. They run from a copy of the checkout, so nobody's own demo is near.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ROOT } from '../src/config.ts'
import type { Ahead, GoLook, WorkProgramAnswer, WorkProgramsAnswer, WorkView } from '../src/types.ts'

/** Every file under a folder whose path has this in it, with what it says. */
const files = (dir: string, of: RegExp): Record<string, string> => Object.fromEntries(
  fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).map((f) => f.replaceAll('\\', '/')).filter((f) => of.test(f) && fs.statSync(path.join(dir, f)).isFile())
    .sort().map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]))
async function freePort(): Promise<number> {
  const s = net.createServer().listen(0, '127.0.0.1')
  await once(s, 'listening')
  const { port } = s.address() as net.AddressInfo
  s.close()
  await once(s, 'close')
  return port
}

test('two demos of one checkout leave each other\'s data alone, and one whose port is taken touches nothing', async (t) => {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-')), all: ChildProcess[] = []
  t.after(async () => {
    for (const p of all) if (p.exitCode === null && p.signalCode === null) { p.kill(); await once(p, 'exit') }
    fs.rmSync(copy, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  })
  for (const part of ['package.json', 'scripts', 'server/src', 'server/test/fixtures', 'talk/src', 'atlas/src', 'conductor/src', 'records/src']) fs.cpSync(path.join(ROOT, part), path.join(copy, part), { recursive: true })
  const demo = async (port: number): Promise<{ ready: boolean; code: number | null; said: string }> => {
    const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/demo.mjs'], { cwd: copy, env: { ...process.env, CENTIMANUS_DEMO_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] })
    all.push(p)
    let said = '', ready = false
    p.stderr!.on('data', (d) => { said += d })
    await new Promise<void>((go) => {
      p.stdout!.on('data', (d) => { said += d; if (said.includes('demo inbox')) { ready = true; go() } })
      p.once('close', () => go())
    })
    return { ready, code: p.exitCode, said }
  }
  const ask = async (port: number, body: object) => (await fetch(`http://127.0.0.1:${port}/api/talk`, { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }, body: JSON.stringify(body) })).json() as Promise<Record<string, unknown>>
  const has = async (port: number) => ((await (await fetch(`http://127.0.0.1:${port}/api/talk?${new URLSearchParams(where)}`, { headers: { 'sec-fetch-site': 'same-origin' } })).json()) as { ok: boolean }).ok
  const runs = async (port: number) => (await (await fetch(`http://127.0.0.1:${port}/api/inbox`)).json() as { rows: { id: string }[] }).rows.filter((r) => r.id.startsWith('en_')).length

  const one = await freePort()
  const first = await demo(one)
  assert.ok(first.ready, first.said)
  await builds(one)
  const begun = await ask(one, { do: 'start', provider: 'offline', project: 'p', subject: 's', label: 'l' })
  assert.ok(begun.ok, JSON.stringify(begun))
  const where = { project: 'p', conversation: String(begun.conversation) }, data = path.join(copy, 'sandbox', 'demo-data'), kept = /engine-run|journal\.jsonl$/
  const was = files(data, kept), had = await runs(one)
  assert.ok(had > 0 && Object.keys(was).some((f) => /engine-runs\//.test(f)) && Object.keys(was).some((f) => f.endsWith('journal.jsonl')), Object.keys(was).join())
  const still = async (when: string) => {
    const now = files(data, kept)
    for (const [f, text] of Object.entries(was)) assert.equal(now[f], text, `${when}: ${f}`)
    assert.deepEqual([await runs(one), await has(one)], [had, true], when)
  }

  const again = await demo(one)
  assert.deepEqual([again.ready, again.code], [false, 1], again.said)
  assert.match(again.said, new RegExp(`Port ${one} is taken`))
  await still('a second start on its port')

  const two = await freePort(), second = await demo(two)
  assert.ok(second.ready, second.said)
  await still('another demo beside it')
  assert.equal(await runs(two), had)
  assert.equal(await has(two), false, 'it has conversations of its own')
  await controls(two)
})

// The page's controls in the demo, with its stand-in for the engine (scripts/demo-go.mjs). Nothing real starts.
async function controls(port: number): Promise<void> {
  const key = 'demo'.repeat(8)
  const post = async (url: string, body: object) => (await fetch(`http://127.0.0.1:${port}${url}`, { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }, body: JSON.stringify({ key, ...body }) })).json() as Promise<{ ok: boolean; error?: string; run?: string; ticket?: string | null; look?: GoLook; line?: string }>
  const view = async (project: string, name: string): Promise<WorkView> => {
    const got = (await (await fetch(`http://127.0.0.1:${port}/api/work/program?${new URLSearchParams({ project, name, fresh: '1' })}`)).json()) as WorkProgramAnswer
    return got.known ? got.view : assert.fail(got.reason)
  }
  const at = { project: 'harbor-site', program: 'checkout' }, kit = { project: 'field-kit', program: 'long-plan' }
  const is = async (step: string) => (await view('harbor-site', 'checkout')).steps.find((s) => s.step === step)?.eligibility.kind
  assert.match((await post('/api/go/look', { key: 'x', what: { step: { ...at, id: 'emails' } } })).error ?? '', /not the key/)
  const bad = await post('/api/go/look', { what: { step: { ...kit, id: 'sync-2' } } })
  assert.deepEqual([bad.ok, bad.ticket, bad.look?.problems.length], [true, null, 1], JSON.stringify(bad))
  assert.match((await post('/api/go/look', { what: { step: { ...kit, id: 'offline-1' } } })).error ?? '', /names no vendor/)
  assert.ok((await post('/api/go/look', { what: { step: { ...kit, id: 'offline-1' }, on: 'claude', cap: 2 } })).ticket)

  for (const [what, step] of [[{ step: { ...at, id: 'emails' }, push: true }, 'emails'], [{ run: 'en_demotax01', answer: 'Charge none.' }, 'tax']] as const) {
    const look = await post('/api/go/look', { what })
    assert.ok(look.ticket, JSON.stringify(look))
    const begun = await post('/api/go/start', { ticket: look.ticket })
    assert.ok(begun.run, JSON.stringify(begun))
    assert.equal(await is(step), 'running')
    const stopped = await post('/api/go/stop', { run: begun.run })
    assert.match(stopped.line ?? '', /has taken the request/, JSON.stringify(stopped))
  }
  // Every other way a run stops, each with its own act; and the one that died, seen first and then given back.
  const decisions = ['spec:S1', 'quality:Q2'].map((item) => ({ item, decision: 'stands', reason: 'as planned' }))
  for (const what of [{ run: 'en_democap1', cap: 4 }, { run: 'en_demoended1' }, { run: 'en_demoparked1' }, { run: 'en_demoruler1', decisions }, { run: 'en_demominors1' }]) assert.ok((await post('/api/go/look', { what })).ticket, what.run)
  assert.ok(!(await post('/api/go/look', { what: { run: 'en_demofixer1' } })).ok)
  const died = 'en_demodied00000001'
  assert.ok(!(await post('/api/go/clear', { run: died, release: true })).ok)
  assert.match((await post('/api/go/clear', { run: died, release: false })).line ?? '', /process 4242/)
  assert.ok((await post('/api/go/clear', { run: died, release: true })).ok)
  assert.match((await post('/api/go/look', { what: { step: { ...at, id: 'labels' }, after: died } })).look?.notes[0] ?? '', /died/)
  assert.ok((await post('/api/work/done', { ...at, step: 'try-it' })).ok)
  assert.ok((await post('/api/work/rule', { ...at, ruling: 'gift-card-refunds', text: 'back to the card' })).ok)
  const left = (await view('harbor-site', 'checkout')).waiting.items.map((i) => i.step ?? i.ruling)
  assert.ok(!left.includes('try-it') && !left.includes('gift-card-refunds'), left.join())

  // In the middle of a step: a red pull request mended, a branch reviewed, and a wave gone on from with what was to come.
  const tide = { project: 'tide-log', program: 'first-release' }
  const now = await view('tide-log', 'first-release')
  assert.deepEqual(now.steps.map((s) => [s.step, s.mend?.answer ?? null, s.review?.answer ?? null]), [['charts', 'clear', null], ['sync', null, 'clear'], ['export', null, null]])
  assert.match(now.steps[2]?.eligibility.reason ?? '', /en_demothen00000001 ended without finishing \(capped\)/)
  const row = ((await (await fetch(`http://127.0.0.1:${port}/api/inbox`)).json()) as { rows: { id: string; engine: { then: string | null } | null }[] }).rows.find((r) => r.id === 'en_demothen00000001')
  assert.equal(row?.engine?.then, 'pr')
  const who = (await post('/api/go/look', { what: { step: { ...tide, id: 'sync' }, review: true } })) as { ok: boolean; asks?: string }
  assert.deepEqual([who.ok, who.asks], [false, 'on'], 'who built it cannot be told here, so the page asks who reviews it')
  for (const [what, cap, then] of [[{ step: { ...tide, id: 'charts' }, mend: true }, 1, 'push'], [{ step: { ...tide, id: 'sync' }, review: true, on: 'codex' }, 8, 'pr'], [{ run: 'en_demothen00000001', cap: 4, push: true, of: { ...tide, id: 'export' } }, 12, 'pr']] as const) {
    const look = await post('/api/go/look', { what })
    assert.ok(look.ticket, JSON.stringify(look))
    assert.deepEqual(look.look?.dest?.pull, 'mend' in what ? { number: 21, head: 'a1b2c3d4e5'.repeat(4) } : null)
    // A wave's pull request has a review before it, a second run: who makes it and its own cap are in the one yes, as in the engine's look.
    const seats = look.look?.seats.join('\n') ?? ''
    if ('run' in what) assert.match(seats, /^cap: at most 12 paid attempts in all, 4 of the wave and 8 of the review after it\n.*claude.*\nthen the review of the whole branch, before its pull request into main: Codex reviews, since Claude builds here; cap: 8 paid attempts of its own\n.*codex gpt/s)
    else assert.doesNotMatch(seats, /then the review/)
    assert.deepEqual([look.look?.cap, look.look?.then, 'mend' in what === (look.look?.brief ?? '').includes('the evening tide')], [cap, then, true])
    assert.match((await post('/api/go/start', { key: 'x', ticket: look.ticket })).error ?? '', /not the key/)
  }

  // One yes to two steps: the first may start, the second waits for its merge.
  const yes = await post('/api/ahead/look', { what: { ...kit, steps: [{ id: 'offline-1', on: 'claude', cap: 2, push: true }, { id: 'offline-2', push: true }], cap: 12, hours: 1 } })
  assert.ok(yes.ticket, JSON.stringify(yes))
  assert.ok((await post('/api/ahead/start', { ticket: yes.ticket })).ok)
  const ahead = async () => ((await (await fetch(`http://127.0.0.1:${port}/api/ahead`)).json()) as { ahead: Ahead }).ahead
  let a = await ahead()
  for (const end = performance.now() + 20_000; a.live && !(a.started[0]?.run && a.waits.length > 0) && performance.now() < end; a = await ahead()) await new Promise((r) => setTimeout(r, 200))
  assert.deepEqual([a.live, a.started.map((s) => s.step), a.waits.length], [true, ['offline-1'], 2], JSON.stringify(a))
  assert.ok((await post('/api/ahead/stop', {})).ok)
  assert.ok((await post('/api/go/stop', { run: a.started[0]?.run })).ok)
}

// The demo's made-up builds (scripts/demo-work.mjs), as the page would ask for them.
async function builds(port: number): Promise<void> {
  const get = async <T>(url: string): Promise<T> => (await (await fetch(`http://127.0.0.1:${port}${url}`)).json()) as T
  const one = (project: string, name: string): Promise<WorkProgramAnswer> => get(`/api/work/program?${new URLSearchParams({ project, name })}`)
  const viewOf = async (project: string, name: string): Promise<WorkView> => {
    const got = await one(project, name)
    assert.ok(got.known, JSON.stringify(got))
    return got.view
  }
  const states = (view: WorkView) => view.steps.map((s) => `${s.step}: ${s.eligibility.kind}, ${s.dispatch.answer}`)
  const step = (view: WorkView, name: string) => view.steps.find((s) => s.step === name) ?? assert.fail(name)

  const list = await get<WorkProgramsAnswer>('/api/work')
  assert.ok(list.known)
  assert.deepEqual(list.programs.map((p) => [p.project, p.name, p.steps, p.trouble?.is ?? null]), [['atlas', 'search-index', null, 'unreadable'], ['field-kit', 'long-plan', 22, null], ['field-notes', 'api-docs', 4, null], ['harbor-site', 'checkout', 10, null], ['tide-log', 'first-release', 3, null]])

  const kit = await viewOf('field-kit', 'long-plan')
  assert.equal(kit.steps.length, 22)
  assert.deepEqual([...new Set(kit.steps.map((s) => s.eligibility.kind))].sort(), ['done', 'in review', 'ready', 'running', 'waits'])
  assert.deepEqual(kit.waiting.items.map((i) => [i.kind, i.step]), [['merge', 'photos-1']])

  const checkout = await viewOf('harbor-site', 'checkout')
  assert.deepEqual(states(checkout), ['totals: done, withheld', 'address: running, withheld', 'summary: ready, withheld', 'images: in review, withheld', 'tax: stopped, withheld', 'emails: ready, clear', 'labels: stopped, withheld', 'try-it: ready, withheld', 'launch: waits, withheld', 'gift-cards: waits, withheld'])
  const summary = step(checkout, 'summary').ownership
  assert.deepEqual(summary.known && summary.value.holders.map((h) => h.who), ['Checkout flow, wave 3'])
  assert.deepEqual(checkout.waiting.items.map((i) => [i.kind, i.step ?? i.ruling]), [['merge', 'images'], ['answer', 'tax'], ['answer', 'labels'], ['you', 'try-it'], ['ruling', 'gift-card-refunds']])
  assert.equal(checkout.waiting.items[1]?.asks.length, 1)
  assert.match(checkout.waiting.items[1]?.commands[0] ?? '', /^npm run engine -- continue en_demotax01 --answer/)
  assert.deepEqual(checkout.waiting.unsure, [])
  const fields = (s: string) => [step(checkout, s).what, step(checkout, s).needs.map((n) => `${n.kind}:${n.name}`), step(checkout, s).on, step(checkout, s).cap]
  assert.deepEqual(fields('gift-cards'), ['gift cards', ['merged:totals', 'ruled:gift-card-refunds'], 'claude', null])
  assert.deepEqual(fields('totals'), ['cart totals and tax lines', [], null, 12])
  const launch = step(checkout, 'launch').eligibility
  assert.equal(launch.kind === 'waits' && launch.blockers.length, 2)

  const docs = await viewOf('field-notes', 'api-docs')
  assert.deepEqual(states(docs), ['reference: done, withheld', 'errors: done, withheld', 'examples: in review, withheld', 'publish: waits, withheld'])
  assert.deepEqual(docs.waiting.items.map((i) => i.kind), ['merge'])
  const ran = step(docs, 'examples').evidence.runs
  assert.deepEqual(ran.known && ran.value.map((r) => r.run), ['en_demowave1'], 'the engine run of the inbox')

  for (const [project, name, why] of [['atlas', 'search-index', /does not pass its check: .*change-feed/], ['atlas', 'nothing', /no program nothing/]] as const) {
    const got = await one(project, name)
    assert.ok(!got.known, name)
    assert.match(got.reason, why)
  }
}

test('the demo writes the broke run with its own end time, error and unended last agent, and leaves an ordinary run alone', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const demoGo = '../../scripts/demo-go.mjs'
  const { writeStoppedRuns } = (await import(demoGo)) as { writeStoppedRuns: (data: string, now: number) => void }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-writer-'))
  try {
    const now = Date.parse('2027-01-01T12:00:00Z')
    writeStoppedRuns(dir, now)
    const lines = (id: string) => fs.readFileSync(path.join(dir, 'engine-run-folders', id, 'journal.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { type: string; t: string; how?: string; error?: string; ok?: boolean; unended?: boolean })
    const broke = lines('en_demobroke1')
    const end = broke.find((l) => l.type === 'run_end')!
    assert.equal(end.how, 'broke')
    assert.equal(end.error, 'the engine broke: the journal could not be written (no space left on the disk)')
    assert.equal(Date.parse(end.t), now - 73 * 60 * 1000)
    const ends = broke.filter((l) => l.type === 'agent_end')
    assert.deepEqual([ends.at(-1)!.ok, ends.at(-1)!.unended], [false, true])
    assert.deepEqual([ends[0]!.ok, ends[0]!.unended], [true, undefined])
    const plain = lines('en_demoended1')
    assert.ok(plain.filter((l) => l.type === 'agent_end').every((l) => l.ok === true && l.unended === undefined))
    assert.equal(Date.parse(plain.find((l) => l.type === 'run_end')!.t), now - 63 * 60 * 1000 + 9 * 60 * 1000)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
