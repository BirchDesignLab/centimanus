// Shared by the tests of a look and of the start that follows it: a throwaway checkout, and the real
// seats over a stand-in for their processes, so that everything they start is counted.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { seams } from '../src/main.ts'
import type { Look } from '../src/show.ts'
import type { ProcOptions, ProcResult } from '../src/seats/proc.ts'
import { limits, repo, tmp } from './helpers.ts'
import type { Repo } from './helpers.ts'

export const TEXT = '# Fix the parser\n\nIt drops the last token.\n'

// `children`: every process a seat, a sign-in check or a ping started. `out` and `err`: the two outputs.
export type World = { r: Repo; children: string[][]; out: string[]; err: string[]; brief: string }
// `onCheck` and `onPing`: something that happens while the sign-in check, or the ping, is out.
export type Over = { signedOut?: boolean; codex?: () => ReturnType<typeof limits> | null; onCheck?: () => void; onPing?: () => void; answer?: string }

export function world(o: Over = {}, r = repo()): World {
  const w: World = { r, children: [], out: [], err: [], brief: path.join(tmp('engine-brief-'), 'b.md') }
  fs.writeFileSync(w.brief, TEXT)
  const proc = async (bin: string, args: string[], p: ProcOptions): Promise<ProcResult> => {
    w.children.push([bin, ...args])
    const said = (code: number, stdout: string, stderr = ''): ProcResult => ({ started: true, timedOut: false, ms: 1, code, stdout, stderr })
    if (args[0] === 'auth' || args[0] === 'login') {
      o.onCheck?.()
      if (o.signedOut) return args[0] === 'auth' ? said(1, '{"loggedIn":false}') : said(1, '', 'Not logged in\n')
      return args[0] === 'auth' ? said(0, '{"loggedIn":true}') : said(0, '', 'Logged in using ChatGPT\n')
    }
    if (/^Reply with the single word/.test(p.input)) o.onPing?.()
    if (bin === '/bin/codex') {
      fs.writeFileSync(args[args.indexOf('-o') + 1] as string, o.answer ?? 'ok')
      return said(0, '')
    }
    return said(0, `${JSON.stringify({ type: 'result', is_error: false, result: o.answer ?? 'ok' })}\n`)
  }
  process.env.CENTIMANUS_DATA = r.data
  process.env.CODEX_HOME = tmp('engine-codexhome-')
  Object.assign(seams, {
    proc, signIn: { env: {}, proc, platform: 'linux' }, cli: (seat: string) => `/bin/${seat}`, codexLimits: o.codex ?? (() => limits(Date.now(), 10, 10)), codexLive: async () => null,
    say: (l: string) => w.out.push(l), err: (l: string) => w.err.push(l),
  })
  return w
}

export const flags = (w: World, ...more: string[]): string[] => [w.brief, '--repo', w.r.dir, '--cap', '3', '--on', 'claude', '--read-only', ...more]

// What a command says with --show: the one object on standard output, and nothing beside it.
export async function lookAt(w: World, command: (argv: string[]) => Promise<number>, argv: string[]): Promise<Look> {
  w.out.length = 0
  assert.equal(await command([...argv, '--show']), 0, w.err.join('\n'))
  assert.equal(w.out.length, 1, w.out.join('\n'))
  return JSON.parse(w.out.pop() as string) as Look
}

// The seat calls and the pings: everything started that is not a sign-in check.
export const paid = (w: World): string[][] => w.children.filter((c) => c[1] !== 'auth' && c[1] !== 'login')
