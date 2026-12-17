import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { roomCommand, seams } from '../src/main.ts'
import { dataFolder } from '../src/paths.ts'
import { BUDGETS, ROOM_DEFAULTS, codexRoom, inForce, isUsageWall, limitsIn, readCodexLimits, readLimits, setLimit, wallUntil } from '../src/seats/room.ts'
import { limits, signedIn, tmp } from './helpers.ts'

const NOW = Date.parse('2026-11-24T12:00:00Z')
const HOUR = 3_600_000

// A made-up line with the fields the probe recorded in Codex's rollout files, and nothing else.
const line = (at: string, five: number, week: number, fiveResets: number, weekResets: number) =>
  JSON.stringify({ timestamp: at, type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: five, window_minutes: 300, resets_at: fiveResets }, secondary: { used_percent: week, window_minutes: 10080, resets_at: weekResets }, plan_type: 'plus' } } })
const secs = (ms: number) => Math.round(ms / 1000)

test('room: both windows under their limits, on fresh figures', () => {
  const r = codexRoom(limits(NOW, 40, 78), NOW)
  assert.deepEqual(r, { ok: true, why: 'room', fiveHour: 40, weekly: 78, ageMinutes: 1 })
})

test("the defaults are the developer's ruling of 11-24-26: 90 percent of either window, with no ask below it; six hours is still asked", () => {
  assert.deepEqual(ROOM_DEFAULTS, { fiveHourMax: 90, weeklyMax: 90, maxAgeHours: 6 })
})

test('no room: either window over its limit', () => {
  const five = codexRoom(limits(NOW, 91, 10), NOW)
  assert.equal(five.ok, false)
  assert.match(five.why, /five-hour window is at 91 percent, over 90/)
  const week = codexRoom(limits(NOW, 10, 91), NOW)
  assert.equal(week.ok, false)
  assert.match(week.why, /weekly window is at 91 percent, over 90/)
  assert.equal(codexRoom(limits(NOW, 90, 90), NOW).ok, true, 'at the limit is still room')
  assert.equal(codexRoom(limits(NOW, 85, 10), NOW).ok, true, "over the session's old 80 is room now")
  assert.equal(codexRoom(limits(NOW, 85, 10), NOW, { fiveHourMax: 80, weeklyMax: 90, maxAgeHours: 6 }).ok, false, 'a seat map may set its own')
})

test('stale: figures older than the limit are too old, whatever they say', () => {
  const r = codexRoom(limits(NOW, 5, 5, 7 * HOUR, 9 * HOUR), NOW)
  assert.equal(r.ok, false)
  assert.match(r.why, /7 hours old, past the 6 allowed/)
  assert.equal(r.ageMinutes, 420)
  assert.equal(codexRoom(limits(NOW, 5, 5, 5 * HOUR, 9 * HOUR), NOW).ok, true)
})

test('missing: no figures is not room', () => {
  const r = codexRoom(null, NOW)
  assert.equal(r.ok, false)
  assert.equal(r.fiveHour, null)
  assert.match(r.why, /no figures/)
  const one = codexRoom({ at: NOW - 1000, windows: [{ usedPercent: 5, windowMinutes: 300, resetsAt: NOW + HOUR }] }, NOW)
  assert.equal(one.ok, false)
  assert.match(one.why, /only one of its two windows/)
})

test('a window whose reset has passed is read as reset', () => {
  // Written an hour ago at 95 percent, with the five-hour window due to reset half an hour later.
  const r = codexRoom(limits(NOW, 95, 50, HOUR, HOUR / 2), NOW)
  assert.equal(r.ok, true)
  assert.equal(r.fiveHour, 0)
  assert.equal(r.weekly, 50)
  // Old figures are still too old while a window they name has not reset...
  assert.equal(codexRoom(limits(NOW, 95, 50, 10 * HOUR, HOUR), NOW).ok, false)
  // ...and are read as reset once every window has.
  const all = codexRoom({ at: NOW - 200 * HOUR, windows: [{ usedPercent: 99, windowMinutes: 300, resetsAt: NOW - 195 * HOUR }, { usedPercent: 99, windowMinutes: 10080, resetsAt: NOW - HOUR }] }, NOW)
  assert.deepEqual([all.ok, all.fiveHour, all.weekly], [true, 0, 0])
})

test("the figures are the last line that has them, at the line's own time", () => {
  const text = [
    '{"timestamp":"2026-11-24T10:00:00Z","type":"session_meta","payload":{}}',
    line('2026-11-24T10:00:05Z', 3, 76, secs(NOW + HOUR), secs(NOW + 50 * HOUR)),
    'not json rate_limits',
    line('2026-11-24T10:20:00Z', 11, 78, secs(NOW + HOUR), secs(NOW + 50 * HOUR)),
    '{"timestamp":"2026-11-24T10:21:00Z","type":"event_msg","payload":{"type":"task_complete"}}',
    '',
  ].join('\n')
  const l = limitsIn(text)
  assert.equal(l?.at, Date.parse('2026-11-24T10:20:00Z'))
  assert.deepEqual(l?.windows.map((w) => [w.usedPercent, w.windowMinutes]), [[11, 300], [78, 10080]])
  assert.equal(l?.windows[0]?.resetsAt, secs(NOW + HOUR) * 1000, 'seconds are read as seconds')
  assert.equal(limitsIn('{"timestamp":"x","payload":{"rate_limits":{}}}\n'), null)
  assert.equal(limitsIn(''), null)
})

test("read from Codex's home: the newest figures across its session files, and nothing known when there are none", () => {
  const home = tmp('engine-codex-')
  assert.equal(readCodexLimits(home), null)
  const day = path.join(home, 'sessions', '2026', '11', '24')
  fs.mkdirSync(day, { recursive: true })
  fs.writeFileSync(path.join(day, 'rollout-a.jsonl'), `${line('2026-11-24T08:00:00Z', 1, 70, secs(NOW), secs(NOW))}\n`)
  fs.writeFileSync(path.join(day, 'rollout-b.jsonl'), `${line('2026-11-24T11:00:00Z', 11, 78, secs(NOW), secs(NOW))}\n`)
  fs.writeFileSync(path.join(day, 'rollout-c.jsonl'), 'no limits here\n')
  fs.writeFileSync(path.join(day, 'other.jsonl'), `${line('2026-11-24T11:30:00Z', 99, 99, secs(NOW), secs(NOW))}\n`)
  // The file's own time is not the figures' time: the older file is touched last.
  fs.utimesSync(path.join(day, 'rollout-a.jsonl'), new Date(NOW), new Date(NOW))
  const l = readCodexLimits(home)
  assert.equal(l?.at, Date.parse('2026-11-24T11:00:00Z'))
  assert.equal(l?.windows[0]?.usedPercent, 11)
})

// ---------- refused for usage ----------
// Codex's own words, from a real run's journal (12-14-26).
const REFUSED = 'codex failed: {"message":"You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 2:20 PM."}'

test('a usage refusal is known by Codex\'s own words, and nothing else is', () => {
  assert.equal(isUsageWall(REFUSED), true)
  assert.equal(isUsageWall('codex failed: the model refused'), false)
  assert.equal(isUsageWall(undefined), false)
})

test('when to try again: the last reset among the windows the figures show used up, a minute on', () => {
  const short = { usedPercent: 100, windowMinutes: 300, resetsAt: NOW + HOUR }
  const long = { usedPercent: 40, windowMinutes: 10080, resetsAt: NOW + 48 * HOUR }
  assert.equal(wallUntil(REFUSED, { at: NOW, windows: [short, long] }, NOW), NOW + HOUR + 60_000)
  assert.equal(wallUntil(REFUSED, { at: NOW, windows: [short, { ...long, usedPercent: 100 }] }, NOW), NOW + 48 * HOUR + 60_000, 'both used up: the later reset')
})

test('when to try again, with no window shown used up: the time of day the message names, the next such time', () => {
  const noon = new Date(2026, 11, 14, 12, 0, 0).getTime()
  assert.equal(wallUntil(REFUSED, limits(noon, 50, 50), noon), new Date(2026, 11, 14, 14, 20, 0).getTime() + 60_000)
  const evening = new Date(2026, 11, 14, 18, 0, 0).getTime()
  assert.equal(wallUntil(REFUSED, null, evening), new Date(2026, 11, 15, 14, 20, 0).getTime() + 60_000, 'already past today')
  assert.equal(wallUntil('try again at 12:05 AM', null, noon), new Date(2026, 11, 15, 0, 5, 0).getTime() + 60_000)
})

test('when to try again, with neither: the short window\'s reset, or not known', () => {
  assert.equal(wallUntil('usage limit', limits(NOW, 50, 50, 0, HOUR), NOW), NOW + HOUR + 60_000)
  assert.equal(wallUntil('usage limit', null, NOW), null)
})

// ---------- the limits the developer sets: limits.json in the inbox's data folder ----------
const where = (): string => path.join(tmp('engine-limits-'), 'limits.json')
const DEFAULT = { fiveHourMax: 'default', weeklyMax: 'default' }

test('limits.json: missing or damaged is the defaults, never an error; a damaged one is said', () => {
  const none = readLimits(where())
  assert.deepEqual([none.claude.budget, none.codex.budget], [BUDGETS.claude, BUDGETS.codex])
  assert.deepEqual([none.claude.from, none.codex.from, none.problems, none.exists], [DEFAULT, DEFAULT, [], false])
  for (const text of ['{not json', '', '[1,2]', 'null', '"90"']) {
    const f = where()
    fs.writeFileSync(f, text)
    const got = readLimits(f)
    assert.deepEqual([got.claude.budget, got.codex.budget, got.exists], [BUDGETS.claude, BUDGETS.codex, true], text)
    assert.equal(got.problems.length, 1, text)
    assert.match(got.problems[0] as string, /limits\.json cannot be read, so the defaults are in force/, text)
  }
})

test('limits.json: a partial file changes only the figures it names, and says where each came from', () => {
  const f = where()
  fs.writeFileSync(f, JSON.stringify({ claude: { weeklyMax: 95 }, codex: { fiveHourMax: 70 } }))
  const got = readLimits(f)
  assert.deepEqual(got.claude.budget, { ...BUDGETS.claude, weeklyMax: 95 })
  assert.deepEqual(got.claude.from, { fiveHourMax: 'default', weeklyMax: 'limits.json' })
  assert.deepEqual(got.codex.budget, { ...BUDGETS.codex, fiveHourMax: 70 })
  assert.deepEqual(got.codex.from, { fiveHourMax: 'limits.json', weeklyMax: 'default' })
  assert.deepEqual(got.problems, [])
  assert.equal(got.file, f)
})

test('limits.json: a figure that is not a whole number from 1 to 100 is left at its default and said; the others stand', () => {
  const f = where()
  fs.writeFileSync(f, JSON.stringify({ claude: { weeklyMax: 0, fiveHourMax: 101 }, codex: { weeklyMax: 90.5, fiveHourMax: '80' } }))
  const bad = readLimits(f)
  assert.deepEqual([bad.claude.budget, bad.codex.budget], [BUDGETS.claude, BUDGETS.codex])
  assert.equal(bad.problems.length, 4)
  assert.match(bad.problems.join('\n'), /claude\.weeklyMax is 0: a limit is a whole number from 1 to 100/)
  fs.writeFileSync(f, JSON.stringify({ claude: { weeklyMax: 150, fiveHourMax: 100 }, gemini: { weeklyMax: 5 }, codex: { weekly: 5 } }))
  const mixed = readLimits(f)
  assert.deepEqual([mixed.claude.budget.weeklyMax, mixed.claude.budget.fiveHourMax], [90, 100])
  assert.match(mixed.problems.join('\n'), /gemini is not a vendor/)
  assert.match(mixed.problems.join('\n'), /codex\.weekly is not a limit/)
  assert.equal(mixed.problems.length, 3)
})

test('--set: writes the file, keeps the other keys, and =default takes a key away', () => {
  const f = where()
  const a = setLimit(f, 'claude.weekly=95')
  assert.ok(a.ok)
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { claude: { weeklyMax: 95 } })
  assert.equal(a.ok && a.line, 'Claude limits: five-hour 90 (default), weekly 95 (limits.json)')
  assert.ok(setLimit(f, 'codex.five-hour=75').ok)
  assert.ok(setLimit(f, 'claude.five-hour=100').ok)
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { claude: { weeklyMax: 95, fiveHourMax: 100 }, codex: { fiveHourMax: 75 } })
  const back = setLimit(f, 'claude.weekly=default')
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { claude: { fiveHourMax: 100 }, codex: { fiveHourMax: 75 } })
  assert.equal(back.ok && back.line, 'Claude limits: five-hour 100 (limits.json), weekly 90 (default)')
  assert.ok(setLimit(f, 'claude.five-hour=default').ok)
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { codex: { fiveHourMax: 75 } }, 'a vendor with no key left is dropped')
  assert.ok(setLimit(f, 'codex.five-hour=default').ok)
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), {})
  assert.ok(setLimit(f, 'codex.weekly=default').ok, 'taking away a key that is not there is not an error')
  // Keys this version does not know are kept, not dropped.
  fs.writeFileSync(f, JSON.stringify({ claude: { weeklyMax: 80, future: true }, note: 'mine' }))
  assert.ok(setLimit(f, 'claude.five-hour=85').ok)
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { claude: { weeklyMax: 80, future: true, fiveHourMax: 85 }, note: 'mine' })
})

test('--set: a bad vendor, window or number is refused by name, and nothing is written', () => {
  const f = where()
  const refused = (spec: string): string => {
    const r = setLimit(f, spec)
    assert.equal(r.ok, false, spec)
    return r.ok ? '' : r.error
  }
  assert.match(refused('gemini.weekly=90'), /"gemini" is not a vendor: claude or codex/)
  assert.match(refused('claude.daily=90'), /"daily" is not a window: five-hour or weekly/)
  assert.match(refused('claude.weekly=0'), /"0" is not a limit: a whole number from 1 to 100, or default/)
  assert.match(refused('claude.weekly=101'), /"101" is not a limit/)
  assert.match(refused('claude.weekly=9.5'), /"9\.5" is not a limit/)
  assert.match(refused('claude.weekly=lots'), /"lots" is not a limit/)
  assert.match(refused('claude.weekly='), /is not a limit/)
  assert.match(refused('claude.weekly'), /--set <claude\|codex>\.<five-hour\|weekly>=<n>/)
  assert.match(refused('weekly=90'), /--set <claude\|codex>\.<five-hour\|weekly>=<n>/)
  assert.equal(fs.existsSync(f), false)
  // A file that cannot be read is not written over: what is in it may be the developer's.
  fs.writeFileSync(f, '{oops')
  assert.match(refused('claude.weekly=95'), /limits\.json cannot be read.*left as it is/)
  assert.equal(fs.readFileSync(f, 'utf8'), '{oops')
})

test("precedence: the default, then limits.json, then the run's seat map", () => {
  const f = where()
  fs.writeFileSync(f, JSON.stringify({ claude: { weeklyMax: 95, fiveHourMax: 80 } }))
  const file = readLimits(f).claude
  const forced = inForce(file, { weeklyMax: 60, reserve: 5, fallback: { seat: 'claude' }, maxAgeHours: 'x' })
  assert.deepEqual(forced.budget, { ...BUDGETS.claude, fiveHourMax: 80, weeklyMax: 60, reserve: 5 })
  assert.deepEqual(forced.from, { fiveHourMax: 'limits.json', weeklyMax: 'seat map' })
  assert.deepEqual(inForce(file, undefined), file)
  assert.deepEqual(inForce(readLimits(where()).codex, { fiveHourMax: 50 }).from, { fiveHourMax: 'seat map', weeklyMax: 'default' })
})

test("Codex's own room check takes the same figures as its budget, and a refusal names the fix", () => {
  const read = readLimits(where())
  assert.equal(read.codex.budget.fiveHourMax, ROOM_DEFAULTS.fiveHourMax)
  assert.equal(read.codex.budget.weeklyMax, ROOM_DEFAULTS.weeklyMax)
  const refused = codexRoom(limits(NOW, 91, 10), NOW, { fiveHourMax: 90, weeklyMax: 90, maxAgeHours: 6 }, { vendor: 'codex', from: read.codex.from })
  assert.equal(refused.ok, false)
  assert.equal(refused.plain, "Codex's five-hour window is at 91 percent, over 90")
  assert.equal(refused.fix, '(limit 90, from the default; to change it: npm run engine -- room --set codex.five-hour=92)')
  assert.equal(refused.why, `${refused.plain} ${refused.fix}`)
  assert.equal(codexRoom(limits(NOW, 91, 10), NOW).fix, undefined, 'no fix without the origin of the figures')
})

// ---------- the room command ----------
// Runs `room` with the data folder and Codex's home pointed at throwaway folders.
async function inRoom<T>(data: string, fn: (lines: string[]) => Promise<T>): Promise<T> {
  const lines: string[] = []
  const was = [process.env.ONETOOL_DATA, process.env.CODEX_HOME]
  process.env.ONETOOL_DATA = data
  process.env.CODEX_HOME = tmp('engine-codexhome-')
  Object.assign(seams, { cli: (seat: string) => `/bin/${seat}`, signIn: signedIn, say: (l: string) => lines.push(l) })
  try {
    return await fn(lines)
  } finally {
    for (const [i, k] of ['ONETOOL_DATA', 'CODEX_HOME'].entries()) {
      if (was[i] === undefined) delete process.env[k]
      else process.env[k] = was[i] as string
    }
    delete seams.say
    delete seams.cli
    delete seams.signIn
  }
}

// signin-status.mjs: claude.txt and codex-empty.txt.
test('room sign-in: a Windows user token explains a signed-out Claude without reading the value', async () => {
  await inRoom(tmp('engine-data-'), async lines => {
    let reads = 0
    const queries: unknown[] = []
    seams.signIn = {
      platform: 'win32', env: { SystemRoot: 'C:\\Windows' },
      query: (bin, args, options) => {
        queries.push([bin, args, options.shell, options.stdio])
        return { status: 0, get stdout() { reads++; return 'private-token-value' } }
      },
      proc: async () => ({ started: true, timedOut: false, ms: 1, code: 1, stdout: '{"loggedIn":false}', stderr: 'Not logged in\n' }),
    }
    assert.equal(await roomCommand([]), 0)
    assert.ok(lines[0]!.includes('a token is set for your user but not in this process; open a new terminal (or restart the app that started this one)'))
    assert.match(lines[0]!, /^Claude: .*signed out.*Run claude auth login/)
    assert.match(lines[2]!, /^Codex: .*signed out.*codex login/)
    assert.doesNotMatch(lines[2]!, /token|terminal/)
    assert.doesNotMatch(lines.join('\n'), /private-token-value|may start/)
    assert.equal(reads, 0)
    assert.deepEqual(queries, [['C:\\Windows\\System32\\reg.exe', ['query', 'HKCU\\Environment', '/v', 'CLAUDE_CODE_OAUTH_TOKEN'], false, 'ignore']])
  })
})

// signin-status.mjs: claude.txt, codex.txt and codex-empty.txt, plus a failed check.
test('room sign-in: each vendor reports its own status without exposing diagnostics', async () => {
  await inRoom(tmp('engine-data-'), async lines => {
    seams.signIn = { env: {}, proc: async (bin, ...rest) => bin === '/bin/claude'
      ? { started: true, timedOut: false, ms: 1, code: 1, stdout: '{"loggedIn":false}', stderr: '' }
      : signedIn.proc(bin, ...rest) }
    assert.equal(await roomCommand([]), 0)
    assert.match(lines[0]!, /^Claude: .*signed out.*claude auth login/)
    assert.doesNotMatch(lines[0]!, /may start/)
    assert.match(lines[2]!, /^Codex: .*signed in/)
    lines.length = 0
    seams.signIn = { env: {}, proc: async bin => ({
      started: true, timedOut: false, ms: 1, code: 1, stdout: '', stderr: bin === '/bin/codex' ? 'Not logged in\n' : 'private diagnostic',
    }) }
    assert.equal(await roomCommand([]), 0)
    assert.match(lines[0]!, /^Claude: .*sign-in not known/)
    assert.doesNotMatch(lines.join('\n'), /private diagnostic|may start/)
    assert.match(lines[2]!, /^Codex: .*signed out.*codex login/)
  })
})

test("room: each vendor's limits with where they come from, the file, and how to change one", async () => {
  const text = await inRoom(tmp('engine-data-'), async (lines) => {
    assert.equal(await roomCommand([]), 0)
    return lines.join('\n')
  })
  assert.match(text, /^Claude: nothing known of its windows yet/m)
  assert.match(text, /^  limits: five-hour 90 \(default\), weekly 90 \(default\)$/m)
  assert.match(text, /^Codex: /m)
  assert.match(text, /limits file: .*limits\.json \(not made yet: the defaults are in force\)/)
  assert.match(text, /to change one: npm run engine -- room --set <claude\|codex>\.<five-hour\|weekly>=<n>/)
})

test('room --set: writes limits.json in the data folder, prints the new line, and the next room shows the source', async () => {
  const data = tmp('engine-data-')
  await inRoom(data, async (lines) => {
    assert.equal(await roomCommand(['--set', 'claude.weekly=95']), 0)
    assert.deepEqual(lines, ['Claude limits: five-hour 90 (default), weekly 95 (limits.json)', `written to ${path.join(data, 'limits.json')}`])
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(data, 'limits.json'), 'utf8')), { claude: { weeklyMax: 95 } })
    lines.length = 0
    await assert.rejects(roomCommand(['--set', 'claude.weekly=lots']), /"lots" is not a limit/)
    await assert.rejects(roomCommand(['--set']), /--set needs/)
    await assert.rejects(roomCommand(['--nope']), /unknown option --nope/)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(data, 'limits.json'), 'utf8')), { claude: { weeklyMax: 95 } }, 'a refused set writes nothing')
    lines.length = 0
    assert.equal(await roomCommand([]), 0)
    assert.match(lines.join('\n'), /^  limits: five-hour 90 \(default\), weekly 95 \(limits\.json\)$/m)
    assert.match(lines.join('\n'), /limits file: .*limits\.json$/m)
    // A damaged file is said once, and the defaults stand.
    fs.writeFileSync(path.join(data, 'limits.json'), '{')
    lines.length = 0
    assert.equal(await roomCommand([]), 0)
    assert.equal(lines.filter((l) => /limits\.json cannot be read/.test(l)).length, 1)
    assert.match(lines.join('\n'), /^  limits: five-hour 90 \(default\), weekly 90 \(default\)$/m)
  })
})

test('room: says which data folder it is using and why, on one line', async () => {
  const data = tmp('engine-data-')
  await inRoom(data, async (lines) => {
    assert.equal(await roomCommand([]), 0)
    assert.deepEqual(lines.filter((l) => l.startsWith('data folder:')), [`data folder: ${data} (set by ONETOOL_DATA)`])
    // Without ONETOOL_DATA it is the folder dataFolder() finds, named for its reason.
    delete process.env.ONETOOL_DATA
    lines.length = 0
    assert.equal(await roomCommand([]), 0)
    const found = dataFolder()
    const why = found.why === 'main checkout' ? "the main checkout's, shared by its worktrees" : "this checkout's own"
    assert.deepEqual(lines.filter((l) => l.startsWith('data folder:')), [`data folder: ${found.dir} (${why})`])
  })
})
