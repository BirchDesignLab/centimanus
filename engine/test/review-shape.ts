// What the kit's branch-review returns, as its script writes it: `done()` and the last return of
// branch-review.js, read 12-23-26 in tare 1.6.1 to 1.7.26 and kit 0.2.0 and 0.2.1. Every ending has
// every field here; `concerns` alone came later, with 1.7.7. `stopped`, `stopPoint`, `problem`,
// `escalated`, `questions`, `fixCommits` and `strayArtifact` are there only when they say something.
// The names and shas are made up.

export const ART = 'docs/reviews/lantern-signal.md'
export const R1 = '1'.repeat(40)

export const finding = (id: string, severity: string): Record<string, unknown> => ({ id, severity, file: 'src/signal.ts', line: '4', summary: 's', fix: 'f', planMandated: false, contests: '' })

// An ordinary `fixes` with one important finding left and no artifact configured, with `over` put over
// it. A field set to undefined is taken out, as it is in the result the engine keeps.
export function reviewOf(over: Record<string, unknown> = {}): Record<string, unknown> {
  const left = over.verdict === 'approve' ? [] : [finding('F1', 'important')]
  const whole = {
    artifactPath: null, answers: [], concerns: [], declined: [], rulings: [], supersededRulings: [],
    verdict: 'fixes', reviewedSha: R1, artifactWritten: false, findings: left, residual: left, ...over,
  }
  return Object.fromEntries(Object.entries(whole).filter(([, v]) => v !== undefined))
}
