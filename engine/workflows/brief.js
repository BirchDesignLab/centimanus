export const meta = {
  name: 'brief',
  description: 'One free-form brief, run as one call: an implementer when writable, a reviewer when read-only',
}

// The engine's own workflow for `brief`; it lives here, not in the worked repo. Args: { brief, writable, name, answers? }.
// The label is what the engine's seat map and commit path go by: `implementer` is a build label, so a
// writable brief's work is committed by the engine; `reviewer` is not, so a read-only brief commits nothing.
//
// A seat that needs the developer ends its answer with a line `STOP: <question>`; the engine's reader
// (engine/src/reader.ts, `brief`) reads the returned text and ends the run stopped. `continue <run> --answer`
// adds the answer to `answers`: the first call is then answered from the run before, unpaid, and one call
// per answer goes on from the answer before it. Only the calls the run before did not make are paid for.
if (typeof args?.brief !== 'string' || args.brief.trim() === '') throw new Error('the brief workflow needs args.brief, the text to run')
const label = args.writable === true ? 'implementer' : 'reviewer'
const STOP_NOTE = [
  '---',
  'If you reach a point where you need the developer to decide something before you can go on, stop there:',
  'leave the work as it stands and make the last line of your answer `STOP: ` followed by the question.',
  'The engine reads only that last line; a question anywhere else in your answer does not stop the run.',
].join('\n')
const followUp = (said, answer) => [
  'You stopped on this brief to ask the developer a question. They have answered; go on from where you stopped.',
  '',
  '## The brief',
  '',
  args.brief,
  '',
  '## Your answer when you stopped',
  '',
  String(said),
  '',
  "## The developer's answer",
  '',
  answer,
  '',
  'What you did before is in the checkout as it stands (the engine committed it, if anything was changed: see git log).',
  '',
  STOP_NOTE,
].join('\n')
const answers = Array.isArray(args.answers) ? args.answers : []
let said = await agent(`${args.brief}\n\n${STOP_NOTE}`, { label })
for (const a of answers) {
  // A failed call returns null: the run ends there, and continue makes that call again.
  if (said === null || said === undefined) break
  said = await agent(followUp(said, typeof a === 'string' ? a : String(a?.text ?? '')), { label })
}
return said
