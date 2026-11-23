#!/usr/bin/env node
// How long a hook post waits to be answered while the inbox reads a large session's transcripts.
//
//   node --disable-warning=ExperimentalWarning scripts/probes/hook-latency.mjs [megabytes]
//
// It lays the w3 fixture (server/test/fixtures/run-w3/) out as a real session under
// sandbox/hook-latency/session/, grown to 100 MB of transcripts (or the size given): each agent's
// lines repeated with new reply ids, padded to about the size of a real transcript line. Then it
// starts an inbox on a spare port (port 0, never 7717 or 7718) with a journal in memory, and from a
// second thread, so the timing is not held up by the inbox's own work:
//
// - three stream clients that fetch as the page does with a run open: one fetch of the inbox, of the
//   session and of its run for every burst of stream messages within 150 ms;
// - 200 hook posts over ten seconds, the fixture's own events in order, cycled;
// - one reply appended to the main transcript and to one agent's every 250 ms, so the session is
//   live while it is read;
//
// and prints how long each post took to be answered: median, 95th and worst, during the cold read
// (before the session's cost first has a figure) and after it. Raw output goes to
// sandbox/hook-latency/<time>.json. At the end the figure the queue reached is checked against a
// fresh read of every file whole, and the grown copy is removed.

import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const out = path.join(root, 'sandbox', 'hook-latency')
const TOKEN = 'hook-latency-hook-latency-hook-latency'
const POSTS = 200
const SPAN_MS = 10_000
const CLIENTS = 3
const GATHER_MS = 150
const RUN = JSON.parse(fs.readFileSync(path.join(root, 'server', 'test', 'fixtures', 'run-w3', 'hooks.json'), 'utf8')).run

const clock = () => performance.timeOrigin + performance.now()

if (isMainThread) await main()
else await clients(workerData)

async function main() {
  const { createApp } = await import('../../server/src/http.ts')
  const { createReads } = await import('../../server/src/reads.ts')
  const { sessionCost } = await import('../../server/src/cost.ts')
  const { readUsage, totalTokens } = await import('../../server/src/usage.ts')
  const { DesktopIndex } = await import('../../server/src/desktop.ts')
  const { Store } = await import('../../server/src/store.ts')

  const megabytes = Number(process.argv[2] ?? 100)
  const fixture = path.join(root, 'server', 'test', 'fixtures', 'run-w3')
  const hooks = JSON.parse(fs.readFileSync(path.join(fixture, 'hooks.json'), 'utf8'))
  const sessionDir = path.join(out, 'session')
  fs.rmSync(sessionDir, { recursive: true, force: true })
  const transcript = path.join(sessionDir, 'session-run-w3.jsonl')
  const runDir = path.join(sessionDir, 'session-run-w3', 'subagents', 'workflows', hooks.run)
  fs.mkdirSync(runDir, { recursive: true })

  // The main transcript: the scrubbed real one. The run's files: the fixture, grown.
  fs.copyFileSync(path.join(root, 'server', 'test', 'fixtures', 'transcript-main.jsonl'), transcript)
  const agents = fs.readdirSync(fixture).filter((n) => /^agent-.*\.jsonl$/.test(n))
  for (const name of fs.readdirSync(fixture)) if (name === 'journal.jsonl' || name.endsWith('.meta.json')) fs.copyFileSync(path.join(fixture, name), path.join(runDir, name))
  const target = megabytes * 1024 * 1024
  const pad = 'p'.repeat(1200)
  const written = grow(agents.map((n) => ({ from: path.join(fixture, n), to: path.join(runDir, n) })), target, pad)
  console.log(`grown    ${(written / 1024 / 1024).toFixed(1)} MB over ${agents.length} agent transcripts`)

  const reads = createReads()
  const app = createApp({ store: new Store(':memory:'), desktop: new DesktopIndex(null), token: TOKEN, webRoot: path.join(root, 'web', 'dist'), reads })
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve))
  const port = app.server.address().port
  console.log(`inbox    http://127.0.0.1:${port}/ (journal in memory)`)

  const session = path.join(sessionDir, 'session-run-w3')
  const events = hooks.events.map((e) => JSON.parse(JSON.stringify(e.event).replaceAll('{session}', session.replaceAll('\\', '\\\\'))))
  const first = { hook_event_name: 'UserPromptSubmit', session_id: hooks.session, cwd: sessionDir, prompt: 'Grow', transcript_path: transcript }

  // The cold read ends when the session's cost first has a figure.
  const startedAt = clock()
  let coldEnd = null
  const watch = setInterval(() => {
    if (coldEnd === null && sessionCost(transcript, undefined, reads) !== null) coldEnd = clock()
  }, 20)

  const live = [transcript, path.join(runDir, agents[0])]
  const worker = new Worker(new URL(import.meta.url), { workerData: { port, events, first, session: hooks.session, live } })
  const result = await new Promise((resolve, reject) => {
    worker.on('message', resolve)
    worker.on('error', reject)
  })
  clearInterval(watch)
  await worker.terminate()
  // Let the queue catch up with the last appends, as the re-check would, then compare.
  reads.recheck()
  await reads.drain()
  for (let i = 0; i < 5 && sessionCost(transcript, undefined, reads) === null; i += 1) await reads.drain()
  const cost = sessionCost(transcript, undefined, reads)
  await app.close()
  reads.close()
  const whole = [transcript, ...agents.map((n) => path.join(runDir, n))].reduce((sum, f) => sum + totalTokens(readUsage(fs.readFileSync(f, 'utf8'))), 0)
  const cold = result.posts.filter((p) => coldEnd === null || p.sentAt < coldEnd).map((p) => p.ms)
  const warm = result.posts.filter((p) => coldEnd !== null && p.sentAt >= coldEnd).map((p) => p.ms)
  const report = {
    at: new Date().toISOString(),
    node: process.version,
    megabytes: Number((written / 1024 / 1024).toFixed(1)),
    posts: result.posts.length,
    clients: CLIENTS,
    fetches: result.fetches,
    coldReadMs: coldEnd === null ? null : Math.round(coldEnd - startedAt),
    transcriptsOpened: reads.reads(),
    bytesRead: reads.bytes(),
    tokens: cost?.tokens ?? null,
    tokensWholeRead: whole,
    appended: result.appended,
    during: summary(cold),
    after: summary(warm),
    raw: result.posts.map((p) => ({ at: Math.round(p.sentAt - startedAt), ms: Number(p.ms.toFixed(2)), status: p.status })),
  }
  fs.mkdirSync(out, { recursive: true })
  const file = path.join(out, `${report.at.replaceAll(':', '-')}.json`)
  fs.writeFileSync(file, JSON.stringify(report, null, 1))
  fs.rmSync(sessionDir, { recursive: true, force: true })

  const line = (name, s) => (s.n === 0 ? `${name.padEnd(8)} none` : `${name.padEnd(8)} ${String(s.n).padStart(3)} posts   median ${s.median} ms   95th ${s.p95} ms   worst ${s.worst} ms`)
  console.log(`cold     ${report.coldReadMs === null ? 'did not finish in the run' : `${report.coldReadMs} ms to the first figure`}, ${report.transcriptsOpened} opens, ${(report.bytesRead / 1024 / 1024).toFixed(1)} MB read`)
  console.log(line('during', report.during))
  console.log(line('after', report.after))
  console.log(`tokens   ${report.tokens} from the queue, ${whole} from a whole read: ${report.tokens === whole ? 'the same' : 'NOT the same'}; ${result.appended} replies appended while it ran`)
  console.log(`status   ${result.posts.every((p) => p.status === 200) ? 'every post answered 200' : 'NOT every post answered 200'}; ${result.fetches} page fetches`)
  console.log(`raw      ${path.relative(root, file)}`)
}

// Writes each agent's lines again and again, with new reply ids, until the files hold `target` bytes.
function grow(files, target, pad) {
  const sources = files.map((f) => fs.readFileSync(f.from, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)))
  const fds = files.map((f) => fs.openSync(f.to, 'w'))
  let written = 0
  for (let round = 0; written < target; round += 1) {
    for (let i = 0; i < files.length && written < target; i += 1) {
      const chunk = sources[i]
        .map((line) => {
          const copy = { ...line, pad }
          if (copy.message?.id) copy.message = { ...copy.message, id: `${copy.message.id}-r${round}` }
          return JSON.stringify(copy)
        })
        .join('\n') + '\n'
      fs.writeSync(fds[i], chunk)
      written += Buffer.byteLength(chunk)
    }
  }
  for (const fd of fds) fs.closeSync(fd)
  return written
}

function summary(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (q) => (sorted.length ? Number(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))].toFixed(1)) : null)
  return { n: sorted.length, median: at(0.5), p95: at(0.95), worst: sorted.length ? Number(sorted[sorted.length - 1].toFixed(1)) : null }
}

// The second thread: the page's three tabs and the hook poster.
async function clients({ port, events, first, session, live }) {
  const request = (method, pathname, body) =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers: body ? { 'content-type': 'application/json' } : {} }, (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode))
      })
      req.on('error', reject)
      req.end(body)
    })

  await request('POST', `/hook/${TOKEN}`, JSON.stringify(first))
  let fetches = 0
  const streams = []
  for (let c = 0; c < CLIENTS; c += 1) {
    let timer = null
    const fetchAll = async () => {
      fetches += 1
      // And the run, as the page does with a run open in the sheet.
      await Promise.all([request('GET', '/api/inbox'), request('GET', `/api/sessions/${session}`), request('GET', `/api/sessions/${session}/runs/${RUN}`)])
    }
    const req = http.get({ host: '127.0.0.1', port, path: '/api/stream' }, (res) => {
      res.setEncoding('utf8')
      res.on('data', (d) => {
        if (!d.includes('data:') || timer) return
        timer = setTimeout(() => {
          timer = null
          void fetchAll()
        }, GATHER_MS)
      })
    })
    req.on('error', () => {})
    streams.push(req)
    void fetchAll()
  }

  // The session is live: a reply lands in two of its files every 250 ms while the posts go out.
  let appended = 0
  const writer = setInterval(() => {
    for (const file of live) {
      appended += 1
      fs.appendFileSync(file, JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { id: `live-${appended}`, model: 'claude-live', usage: { input_tokens: 1, output_tokens: 100 } } }) + '\n')
    }
  }, 250)

  const posts = []
  const gap = SPAN_MS / POSTS
  const begin = clock()
  const sends = []
  for (let i = 0; i < POSTS; i += 1) {
    const due = begin + i * gap
    const wait = due - clock()
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    const sentAt = clock()
    sends.push(
      request('POST', `/hook/${TOKEN}`, JSON.stringify(events[i % events.length])).then((status) => posts.push({ sentAt, ms: clock() - sentAt, status })),
    )
  }
  await Promise.all(sends)
  clearInterval(writer)
  for (const s of streams) s.destroy()
  parentPort.postMessage({ posts: posts.sort((a, b) => a.sentAt - b.sentAt), fetches, appended })
}
