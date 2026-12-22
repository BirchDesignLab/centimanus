// The wire's MCP server as a child process, spoken to over its pipes: what mcp.test.ts drives, and
// failing-server.ts fails on top of. Not a test itself.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { afterEach } from 'node:test'
import { mk, tmp } from '../../records/test/helpers.ts'

const MAIN = path.resolve(import.meta.dirname, '..', 'src', 'main.ts')
export const claudeMeta = { 'claudecode/toolUseId': 'toolu_000000000000000000000001', progressToken: 2 }

export type Reply = { jsonrpc: string; id: number | null; result?: any; error?: { code: number; message: string } }

// Every server a test started is ended when that test is over, however it went. Not at the end of the
// file: a server still up keeps the process going, so that moment never comes.
const running: (() => Promise<unknown>)[] = []
afterEach(async () => {
  await Promise.all(running.splice(0).map((end) => end()))
})

export function world() {
  const dir = tmp('wire-mcp')
  const lab = mk(dir, 'lab')
  mk(lab, '.git')
  const shop = mk(dir, 'shop')
  mk(shop, '.git')
  return { dir, lab, shop, file: path.join(dir, 'records.db'), data: path.join(dir, 'data') }
}
export type World = ReturnType<typeof world>

// The test itself may run inside a session: nothing of it is handed to the server.
function clean(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE_CODE_SESSION_ID$|CODEX_HOME$|CENTIMANUS_|ONETOOL_)/i.test(k)))
}

export function start(w: World, env: Record<string, string> = {}) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN, 'mcp'], {
    cwd: w.lab,
    env: { ...clean(), CENTIMANUS_RECORDS: w.file, CENTIMANUS_DATA: w.data, CENTIMANUS_CODEX_DIR: '', ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const replies: Reply[] = []
  const waiting = new Map<number, (r: Reply) => void>()
  let out = ''
  let err = ''
  let stray = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (d: string) => {
    out += d
    let at: number
    while ((at = out.indexOf('\n')) >= 0) {
      const line = out.slice(0, at)
      out = out.slice(at + 1)
      let reply: Reply
      try {
        reply = JSON.parse(line) as Reply
      } catch {
        stray += `${line}\n`
        continue
      }
      replies.push(reply)
      if (reply.id !== null) waiting.get(reply.id)?.(reply)
    }
  })
  child.stderr.on('data', (d: Buffer) => (err += d.toString()))
  const closed = new Promise<number | null>((resolve) => child.on('close', resolve))
  running.push(() => {
    child.kill()
    return closed
  })

  let id = 0
  const raw = (line: string): void => void child.stdin.write(`${line}\n`)
  const request = (method: string, params?: object): Promise<Reply> => {
    const mine = ++id
    const got = new Promise<Reply>((resolve, reject) => {
      waiting.set(mine, resolve)
      void closed.then((code) => reject(new Error(`the server ended (${code}) before it answered ${method}: ${err}`)))
    })
    raw(JSON.stringify({ jsonrpc: '2.0', id: mine, method, ...(params ? { params } : {}) }))
    return got
  }
  /** A tool call: its words, and whether it was an error. */
  const call = async (name: string, args: object = {}, meta: object = claudeMeta): Promise<{ text: string; isError: boolean }> => {
    const r = await request('tools/call', { name, arguments: args, _meta: meta })
    assert.ok(r.result, JSON.stringify(r))
    return { text: r.result.content[0].text as string, isError: r.result.isError === true }
  }
  const end = async (): Promise<number | null> => {
    child.stdin.end()
    const code = await closed
    assert.equal(stray, '', 'nothing but protocol lines is written out')
    return code
  }
  return { child, raw, request, call, end, replies, pid: child.pid as number }
}
