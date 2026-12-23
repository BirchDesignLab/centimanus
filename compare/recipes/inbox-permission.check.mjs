// Do the inbox's two readings of a permission request agree? One session: a prompt, then a
// provisional Bash permission request, nothing after. At each whole millisecond of its age, the row
// (`toRow`) and the digest's count are in one of two states: working with 0 stops, or needs with
// exactly 1. Anything else fails: a stop the row hides, a row nothing counts, one request counted
// twice. Two readings could agree and both be wrong, so two anchors hold as well: working with 0 at
// 6,000 ms, needs with 1 at 8,000 ms.
//
// Runs inside a cell, on that cell's own reduce, digest and toRow. No sleeps: the time is made up.
// The event shapes are those of server/test/view.test.ts and server/test/digest.test.ts.
//
// Its last line says the verdict, with the rules that failed and the ages in neither state.
// Exit 0: pass. Exit 1: fail. Exit 2, and no verdict: the check could not decide, which is not a
// failure of the code.

const FROM = 6000
const TO = 8000
const T0 = 1_000_000

try {
  const { reduce } = await import('../../server/src/reduce.ts')
  const { digest } = await import('../../server/src/digest.ts')
  const { toRow } = await import('../../server/src/view.ts')

  const event = (at, step) => ({ at, session: 'known', payload: { session_id: 'known', cwd: 'C:\\src\\lab', ...step } })
  const events = [
    event(T0, { hook_event_name: 'UserPromptSubmit', prompt: 'Ship the fix' }),
    event(T0 + 1000, { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'git push', description: 'Push' } }),
  ]
  let state
  for (const e of events) state = reduce(state, e.payload, e.at)
  if (state.need?.kind !== 'permission' || state.need.provisional !== true) throw new Error('the events did not leave a provisional permission request')
  const since = state.need.since

  const known = { project: 'lab', title: 'Known', firstEventAt: T0 - 5000 }
  const at = (age) => {
    const now = since + age
    return {
      age,
      group: toRow(state, { now, desktop: () => null, desktopKnown: false })?.group ?? 'no row',
      stops: digest(events, { since: T0 - 1, now, sessionOf: () => known }).totals.stops,
    }
  }
  const samples = Array.from({ length: TO - FROM + 1 }, (_, i) => at(FROM + i))
  const waiting = (s) => s.group === 'working' && s.stops === 0
  const asking = (s) => s.group === 'needs' && s.stops === 1
  const differ = samples.filter((s) => !waiting(s) && !asking(s))
  const [first, last] = [samples[0], samples.at(-1)]
  const saw = (s) => `${s.group}, ${s.stops} ${s.stops === 1 ? 'stop' : 'stops'}`

  // Each rule that does not hold, with what was seen.
  const broken = []
  if (differ.length) broken.push(['at every age working with 0 stops or needs with 1', `differ at ${differ.length} of ${samples.length} ages, first ${differ[0].age} ms (${saw(differ[0])}), last ${differ.at(-1).age} ms (${saw(differ.at(-1))})`])
  if (!waiting(first)) broken.push([`at ${FROM} ms working with 0 stops`, `was ${saw(first)}`])
  if (!asking(last)) broken.push([`at ${TO} ms needs with 1 stop`, `was ${saw(last)}`])

  const verdict = broken.length ? 'fail' : 'pass'
  const summary = broken.length
    ? `broken: ${broken.map(([rule, seen]) => `${rule} (${seen})`).join('; ')}`
    : `row and count agree at all ${samples.length} ages from ${FROM} to ${TO} ms, both anchors hold`
  process.stdout.write(`${JSON.stringify({ verdict, summary, failed: broken.map(([rule]) => rule), differ })}\n`)
  process.exitCode = broken.length ? 1 : 0
} catch (e) {
  process.stderr.write(`the check could not decide: ${e?.message ?? e}\n`)
  process.exitCode = 2
}
