// Free status commands only. Use --empty for a second capture without the user's logins.
import fs from 'node:fs'
import path from 'node:path'
import { runProcess, seatEnv } from '../../engine/src/seats/proc.ts'

const dir = path.resolve(import.meta.dirname, '../../sandbox/probes/signin-status')
fs.mkdirSync(dir, { recursive: true })
const empty = process.argv.includes('--empty') ? fs.mkdtempSync(path.join(dir, 'empty-')) : null

// Keep the status, never account details, key fragments or arbitrary diagnostics.
function redact(text) {
  if (!text) return ''
  try {
    const status = JSON.parse(text)
    return typeof status?.loggedIn === 'boolean' ? JSON.stringify({ loggedIn: status.loggedIn }) : '[redacted]'
  } catch {
    return text.split(/\r?\n/).map(line => {
      if (/^(Not logged in|Logged in using ChatGPT)?$/.test(line)) return line
      if (line.startsWith('Logged in using an API key')) return 'Logged in using an API key [redacted]'
      return '[redacted]'
    }).join('\n')
  }
}

for (const [vendor, args] of [['claude', ['auth', 'status']], ['codex', ['login', 'status']]]) {
  const env = seatEnv(vendor === 'codex' ? ['CODEX_HOME'] : [])
  if (empty) env[vendor === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME'] = empty
  const result = await runProcess(vendor, args, { cwd: process.cwd(), env, input: '', timeoutMs: 10_000 })
  const file = path.join(dir, vendor + (empty ? '-empty' : '') + '.txt')
  fs.writeFileSync(file, `exit: ${result.code}\ntimed out: ${result.timedOut}\nstdout:\n${redact(result.stdout)}\nstderr:\n${redact(result.stderr)}\n`)
  console.log(file)
}
