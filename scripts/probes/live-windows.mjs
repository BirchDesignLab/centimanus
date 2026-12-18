#!/usr/bin/env node
// #73: can each CLI say where its windows stand without a paid call?
//
//   node scripts/probes/live-windows.mjs [--codex] [--claude-status] [--claude-usage]
//
// Codex: starts `codex app-server` (stdio JSON-RPC), says initialize, then asks the two account reads
// its own schema names (`codex app-server generate-json-schema`, Codex CLI 0.177.4):
// account/rateLimits/read and account/usage/read. No thread is started, so no model is called. It never
// sends account/rateLimitResetCredit/consume or anything else that changes the account.
// Claude: `claude auth status` (free, no model call), to see whether it names any window. The token is
// never read here: the CLI reads its own sign-in.
//
// Claude usage (--claude-usage): GET https://api.anthropic.com/api/oauth/usage, the account read
// Claude Code's own /usage makes, with CLAUDE_CODE_OAUTH_TOKEN from this process's environment as the
// bearer. Not a model call. The token is sent only there and never written or printed.
//
// Raw replies go under sandbox/probes/live-windows/<stamp>/ with account ids, emails and names
// scrubbed; the printed summary has only the windows' figures and the fields' names.

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const argv = process.argv.slice(2)
const all = !argv.includes('--codex') && !argv.includes('--claude-status') && !argv.includes('--claude-usage')
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const out = path.resolve('sandbox', 'probes', 'live-windows', stamp)
fs.mkdirSync(out, { recursive: true })

// Anything that names the person or the account is replaced before it is kept.
const SECRET = /(email|name|account_?id|user_?id|org|workspace|token|plan_?id|id_token|access)/i
const scrub = (v, key = '') => {
  if (Array.isArray(v)) return v.map((x) => scrub(x, key))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x, k)]))
  if (typeof v === 'string' && (SECRET.test(key) || /@/.test(v))) return '(scrubbed)'
  return v
}

async function codex() {
  const t0 = Date.now()
  const child = spawn('codex', ['app-server'], { shell: process.platform === 'win32', stdio: ['pipe', 'pipe', 'pipe'] })
  const waiting = new Map()
  const notes = []
  let buf = ''
  child.stdout.on('data', (d) => {
    buf += d.toString('utf8')
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim()
      buf = buf.slice(i + 1)
      if (!line) continue
      let m
      try {
        m = JSON.parse(line)
      } catch {
        notes.push({ unparsed: line.slice(0, 200) })
        continue
      }
      if (m.id !== undefined && waiting.has(m.id)) {
        waiting.get(m.id)({ ...m, ms: Date.now() - t0 })
        waiting.delete(m.id)
      } else notes.push({ method: m.method, at: Date.now() - t0 })
    }
  })
  let err = ''
  child.stderr.on('data', (d) => (err += d.toString('utf8')))
  let n = 0
  const ask = (method, params) => new Promise((done) => {
    const id = ++n
    waiting.set(id, done)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    setTimeout(() => waiting.has(id) && (waiting.delete(id), done({ timedOut: true, ms: Date.now() - t0 })), 30_000)
  })
  const init = await ask('initialize', { clientInfo: { name: 'centimanus-probe', title: 'probe', version: '0.0.0' } })
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'initialized' })}\n`)
  const limits = await ask('account/rateLimits/read', null)
  const usage = await ask('account/usage/read', null)
  const account = await ask('account/read', { refreshToken: false })
  child.stdin.end()
  child.kill()
  const kept = scrub({ init, limits, usage, account, notes, stderr: err.slice(-2000) })
  fs.writeFileSync(path.join(out, 'codex.json'), JSON.stringify(kept, null, 2))
  return { initOk: !init.error && !init.timedOut, limits: kept.limits, usage: kept.usage, accountKeys: Object.keys(kept.account?.result ?? {}), notes: notes.map((x) => x.method).filter(Boolean) }
}

function claudeStatus() {
  const t0 = Date.now()
  const r = spawnSync('claude', ['auth', 'status', '--json'], { shell: process.platform === 'win32', encoding: 'utf8', timeout: 60_000 })
  let parsed = null
  try {
    parsed = JSON.parse(r.stdout)
  } catch {
    // Not JSON: kept as text, scrubbed below.
  }
  const kept = { code: r.status, ms: Date.now() - t0, json: parsed ? scrub(parsed) : null, text: parsed ? null : String(r.stdout).replace(/\S+@\S+/g, '(scrubbed)').slice(0, 2000), stderr: String(r.stderr).slice(-500) }
  fs.writeFileSync(path.join(out, 'claude-auth-status.json'), JSON.stringify(kept, null, 2))
  return { code: kept.code, ms: kept.ms, keys: parsed ? Object.keys(parsed).sort() : null, mentionsWindows: /limit|usage|window|reset/i.test(r.stdout) }
}

async function claudeUsage() {
  const token = process.env.CLAUDE_CODE_OAUTH_TOKEN
  if (!token) return { skipped: 'CLAUDE_CODE_OAUTH_TOKEN is not set in this process' }
  const t0 = Date.now()
  let status = null
  let body = null
  let error = null
  const kept0 = {}
  try {
    const r = await fetch('https://api.anthropic.com/api/oauth/usage', { headers: { authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20', 'content-type': 'application/json' }, signal: AbortSignal.timeout(20_000) })
    status = r.status
    kept0.headers = Object.fromEntries([...r.headers].filter(([k]) => /retry|ratelimit|limit/i.test(k)))
    const text = await r.text()
    try {
      body = JSON.parse(text)
    } catch {
      body = { text: text.slice(0, 500) }
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e)
  }
  const kept = { status, ms: Date.now() - t0, error, headers: kept0.headers ?? null, body: scrub(body) }
  fs.writeFileSync(path.join(out, 'claude-usage.json'), JSON.stringify(kept, null, 2))
  return kept
}

const summary = {}
if (all || argv.includes('--codex')) summary.codex = await codex()
if (all || argv.includes('--claude-status')) summary.claude = claudeStatus()
if (all || argv.includes('--claude-usage')) summary.claudeUsage = await claudeUsage()
fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2))
console.log(JSON.stringify(summary, null, 2))
console.log(`raw: ${out}`)
