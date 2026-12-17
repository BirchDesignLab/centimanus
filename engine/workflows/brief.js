export const meta = {
  name: 'brief',
  description: 'One free-form brief, run as one call: an implementer when writable, a reviewer when read-only',
}

// The engine's own workflow for `brief`; it lives here, not in the worked repo. Args: { brief, writable, name }.
// The label is what the engine's seat map and commit path go by: `implementer` is a build label, so a
// writable brief's work is committed by the engine; `reviewer` is not, so a read-only brief commits nothing.
if (typeof args?.brief !== 'string' || args.brief.trim() === '') throw new Error('the brief workflow needs args.brief, the text to run')
return await agent(args.brief, { label: args.writable === true ? 'implementer' : 'reviewer' })
