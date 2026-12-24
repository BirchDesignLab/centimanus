// A recording: what GitHub answered once, kept in a file, so a reading can be made with no network. It
// stands in for `gh` as a runner, so everything after the runner is the same as live. It answers only
// the very path it holds. What it does not hold is a failure to read, and never an empty answer.
//
//   { "v": 1, "source": "github actions", "begun": "2026-12-10T12:00:00Z",
//     "answers": { "<request path>": { "ok": true, "body": <what GitHub answered> },
//                  "<request path>": { "ok": false, "why": "<what gh said>" } } }
//
// `begun` is from before the first answer, so nothing in it is older than it says.

import type { Runner } from '../../../conductor/src/facts.ts'

type Answer = { ok: true; body: unknown } | { ok: false; why: string }
export type Recording = { begun: number; answers: Record<string, Answer> }

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const isAnswer = (v: unknown): v is Answer => isObject(v) && (v.ok === true ? Object.hasOwn(v, 'body') : v.ok === false && typeof v.why === 'string')

/** The recording a text holds, or why it is none. One that says it was begun after `now` is refused: it would never look old. */
export function recordingOf(text: string, now: number): Recording | string {
  let v: unknown
  try {
    // A byte order mark is what Windows PowerShell puts first.
    v = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return 'it is not JSON'
  }
  if (!isObject(v) || v.v !== 1 || v.source !== 'github actions') return 'it is not a recording of version 1 of github actions'
  const begun = typeof v.begun === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(v.begun) ? Date.parse(v.begun) : Number.NaN
  if (Number.isNaN(begun)) return 'it does not say when it was begun (begun: a time in UTC, as 2026-12-10T12:00:00Z)'
  if (begun > now) return 'it says it was begun after now, by this clock'
  const { answers } = v
  if (!isObject(answers)) return 'it holds no answers'
  const odd = Object.keys(answers).find((k) => !isAnswer(answers[k]))
  return odd === undefined ? { begun, answers: answers as Record<string, Answer> } : `its answer to ${JSON.stringify(odd)} is neither a body nor a reason`
}

/** The runner that answers from it. It takes the one form of command the reader gives, and starts nothing. */
export const recorded = (r: Recording): Runner => (args) => {
  const [api, flag, verb, path, ...more] = args
  if (api !== 'api' || flag !== '--method' || verb !== 'GET' || path === undefined || more.length > 0) return { ok: false, why: 'a recording answers a GET of one path only' }
  const got = Object.hasOwn(r.answers, path) ? r.answers[path] : undefined
  if (got === undefined) return { ok: false, why: `the recording holds no answer to ${path}` }
  return got.ok ? { ok: true, out: JSON.stringify(got.body) } : got
}
