export const meta = {
  name: 'branch-review',
  description: 'A stand-in for the kit script of that name, with its ruler, its one fix pass and its re-review, for one finding',
}

const F1 = { id: 'F1', severity: 'important', summary: 's' }
await agent(`Review ${args.base}..${args.head}`, { label: 'reviewer' })
const ruled = args.answers ? 'stands' : await agent('Rule on F1', { label: 'ruler' })
const fixed = ruled === 'stands' ? null : await agent('Fix F1', { label: 'fixer' })
const head = fixed ?? args.head
const verdict = await agent(`Look again at ${args.head}..${head}`, { label: 're-reviewer' })
return {
  artifactPath: null, answers: [], concerns: [], declined: [], supersededRulings: [], rulings: ruled ? [{ item: 'F1', decision: ruled }] : [],
  verdict, reviewedSha: head, artifactWritten: false, findings: [F1], residual: verdict === 'approve' ? [] : [F1], fixCommits: fixed ? [{ sha: fixed }] : [],
}
