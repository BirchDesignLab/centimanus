[Centimanus](../README.md) / [Docs](README.md)

# What would have to break?

An inbox can quietly lose a permission request. A retry can quietly spend twice. A reliable test should catch both mistakes even when the rest of the run looks fine.

## Follow one claim

**A continued run can reuse the calls it already paid for.** Read [the continuation tests](../engine/test/continue.test.ts) beside [the runtime](../engine/src/runtime.ts). The useful cases are where reuse ends. Change the prompt or the order. Let one call fail. Try the previous run with no allowance left. The tests distinguish a recorded result from a new reservation.

From the root on Node 24, run a focused set without a vendor login.

```sh
node --test engine/test/continue.test.ts server/test/reduce.test.ts records/test/records.test.ts
```

## Areas with mandatory review evidence

The [sensitive path map](../scripts/ci/sensitive.json) is authoritative. Each row below links to one place to look for a regression test.

| Area | Failure worth preventing | Evidence |
| --- | --- | --- |
| S1 · Money | Two parallel seats take the last available reservation | [Runtime](../engine/test/runtime.test.ts) |
| S2 · Output paths | A junction redirects a run folder outside the checkout | [Run folders](../engine/test/runfolder.test.ts) |
| S3 · Hook handling | A transcript scan delays a permission event | [HTTP](../server/test/http.test.ts) |
| S4 · Run history | A partial write obscures the next journal record | [Journal](../engine/test/journal.test.ts) |
| S5 · Hangs and flaky checks | A failed process holds the checkout or a CI job never returns | [Checkout](../engine/test/checkout.test.ts) and [CI](../scripts/ci/check.test.mjs) |
| S6 · Records | Concurrent writes silently lose one author's version | [Writers](../records/test/writers.test.ts) |
| S7 · Wire | Two sessions are both told they hold one thing | [Claim](../wire/test/claim.test.ts) |
| S8 · Compare | A capture changes the worktree it reads | [Capture](../compare/test/capture.test.ts) |
| S9 · Check | A crash or a timeout is called a failed check | [Answers](../check/test/answers.test.ts) |
| S10 · The atlas's evidence | A result is shown on a commit it was not made on | [Reading](../atlas/test/evidence/read.test.ts) |
| S11 · The canvas conversation | A late event changes a turn the person stopped | [Turns](../atlas/test/canvas-turns.test.ts) |
| S12 · Edits by hand on the canvas | An answer writes over what the person set | [Design](../atlas/test/canvas-design.test.ts) |
| S13 · What is shared with a vendor | A message sent again counts as a second one | [Talk](../talk/test/talk.test.ts) |
| S16 · What the engine pushes | A listed name goes out with `--then` | [Outgoing](../engine/test/outgoing.test.ts) |
| S14 · Start from the page | A confirm starts another launch than the one shown | [Go](../server/test/go.test.ts) |
| S15 · The brief that mends a pull request | A failed job's log gives the seat orders | [Fix](../conductor/test/fix.test.ts) |

The [rules check](../scripts/ci/rules.mjs) requires coverage for newly watched files and rejects stale patterns. A change in an area needs a proof test in that area or a specific explanation in the PR body. See [contributing](../CONTRIBUTING.md#sensitive-paths).

## Mutation testing

The [reducer](../server/src/reduce.ts) maps events to state. A test that exercises permission handling might still miss the case where a subagent accidentally clears its parent's question.

`npm run mutants` changes one rule at a time in isolated copies, then runs tests that reach the reducer. A surviving mutation needs a better test or a documented explanation of equivalent behavior. A replacement that no longer matches exactly once also fails. Change the reducer's behavior, increment `REDUCER_VERSION` and supply the test and mutant together.

[Vendor probes](../scripts/probes/README.md) explain which event shapes came from captures. Keep raw output private. When a vendor changes its format, start with a minimized fixture and show how the old rule misreads it.

## Reproduce the gate

The [Windows workflow](../.github/workflows/ci.yml) runs jobs in parallel. `npm run ci` runs typechecking, the full suite, another pass with a short Windows temp path, the web build and house rules in sequence. Mutants run when the reducer changes. The first local failure stops the sequence. Look in `ci-results/` for the relevant log.

The server, engine, records, conductor, wire, compare, check, atlas and talk use Node's built-in modules and erasable TypeScript. The browser build has its own [package manifest](../web/package.json). Test counts and timings change with the revision. Consult [the run for your commit](https://github.com/BirchDesignLab/centimanus/actions) for the measured result.

## What the demo cannot tell you

A replay demonstrates the calculation. It cannot establish how much time a team saves. A useful field report would include the following measurements.

| Question | Minimum report |
| --- | --- |
| Does the hook delay work? | Request count, payload sizes, concurrent reads, OS and p50/p95/p99 response times with and without load. Report dropped events too. |
| How close was a forecast? | Save `conduct dry` before launch. Compare calls, elapsed minutes and window points for the same tasks. Report holds and changed scope separately. |
| How much did continuation reuse? | Count `agent_replayed` and new `agent_reserved` events per continuation. Separate failed calls and divergent prompts. Replayed calls alone don't establish dollar savings. |

When several sessions wait at the same time, their intervals overlap. Report elapsed time separately from the sum of session waits. A missing prompt can make a gap look longer.
