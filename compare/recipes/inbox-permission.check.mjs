// Do the inbox's two readings of a permission request agree? One session: a prompt, then a
// provisional Bash permission request, nothing after. At each whole millisecond of its age, the row
// (`toRow`) shows it as needing the developer exactly when the digest counts it as a stop.
//
// Runs inside a cell, on that cell's own reduce, digest and toRow. No sleeps: the time is made up.
// The event shapes are those of server/test/view.test.ts and server/test/digest.test.ts.
//
// Exit 0: they agree at every age. Exit 1: they differ somewhere (the trace says where). Exit 2:
// the check could not decide, which is not a failure of the code.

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
  const differ = []
  for (let age = FROM; age <= TO; age++) {
    const now = since + age
    const visible = toRow(state, { now, desktop: () => null, desktopKnown: false })?.group === 'needs'
    const counted = digest(events, { since: T0 - 1, now, sessionOf: () => known }).totals.stops === 1
    if (visible !== counted) differ.push({ age, visible, counted })
  }

  const summary = differ.length
    ? `visible and counted differ at ${differ.length} of ${TO - FROM + 1} ages, first ${differ[0].age} ms, last ${differ.at(-1).age} ms`
    : `visible and counted agree at all ${TO - FROM + 1} ages from ${FROM} to ${TO} ms`
  process.stdout.write(JSON.stringify({ summary, differ }))
  process.exitCode = differ.length ? 1 : 0
} catch (e) {
  process.stderr.write(`the check could not decide: ${e?.message ?? e}\n`)
  process.exitCode = 2
}
