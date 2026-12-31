[Centimanus](../README.md) / [Roadmap](roadmap.md)

# What would have changed the outcome?

The next useful question after “Where did the work go?” is “What could I have changed before it started?” Centimanus has an unusual combination of evidence to work with. It knows when a person was needed, which calls were reserved, which version of a decision each writer saw and what ultimately merged.

**These are experiments.** The first has a runnable example here, and a part of the second is a command. None changes launch behavior or grants permission.

## 1. Rehearse a cap before spending it

Take the [two-task demo](tour.md#follow-the-second-review). A developer wants to cut its cap from ten attempts to nine. Which quality check disappears first?

```sh
node docs/examples/rehearse.mjs 9
```

The [offline example](examples/rehearse.mjs) uses Node 24 and the public demo generator. It writes a temporary fixture, reads its journal and removes its own directory. No installation, vendor login or real run folder is needed.

| Cap | First blocked reservation | Time | Tokens reported before it |
| ---: | --- | ---: | ---: |
| 4 | Claude gate on task 4, while the review is still running | 7:12 | 34,210 |
| 8 | Claude fix on task 6 | 19:24 | 209,010 |
| **9** | **Codex review of the fix** | **22:24** | **221,248** |
| 10 | All recorded attempts fit | 24:00 end | 244,148 |

Nine buys the fix but leaves no reservation to check it. The failed first attempt used a reservation too. This is why a cap that looks generous on a clean run can strand the next one.

**First build.** Put a cap slider beside replay. Highlight the first excluded seat and any still in flight. Derive the last point supported by evidence, then fade the later timeline. Stop there. A different call sequence can change every later result.

**Test.** Use the [fake seat](../engine/src/seats/fake.ts) to compare predicted and observed first exclusions for a failed start, parallel calls, a continuation and a fallback. Require an exact match for deterministic schedules. Flag ties or missing evidence as uncertain. Never present the remaining recorded total as money saved.

## 2. Find the one answer that changes the most

**Scene.** A release lead has five minutes. One question is 40 minutes old. Another is only two minutes old, but its answer would unblock three checks before the current usage window closes.

**What exists.** [`conduct whatif`](../conductor/README.md) works out, from files alone, what one decision would open and what would still not open. The line in status and the ranking are not built.

**First build.** Add a read-only “If I answer this” line to conductor status. For each pending human dependency, simulate satisfying just that dependency against the same [program facts](../conductor/src/state.ts). Show which steps become eligible, how many fit under `atOnce` and what still depends on a merge. Give each result a link back to the rule that caused it.

**Counterexample.** In the [release program](examples/release.json), recording the audience alone initially unlocks zero steps. Marking scope done alone also unlocks zero. The pair unlocks one. Render the pair together. Never imply that answering a question approves a launch.

**Test.** Compare against oldest-first ordering on recorded returns to the inbox. Measure time to the first newly eligible step and the longest wait for any unresolved request. Keep urgent approvals visible even when their calculated benefit is zero. Start with a shadow ranking that changes no rows.

## 3. Turn reviewer disagreement into a failing test

**Scene.** One reviewer believes the checkout can push after approval expires. The other believes the guard holds. Asking a third model for an opinion could still leave the maintainer reading three essays.

**First build.** Extend [blind pairing](https://github.com/BirchDesignLab/centimanus/issues/13) with a structured disagreement record. Each reviewer independently supplies one input, the expected observable result and a reference to the requirement. Reveal both only after both finish. Use an existing isolated test harness with approved fixtures to evaluate the disputed input on the base and candidate commits. Keep proposed executable code inert until reviewed.

| Base | Candidate | Evidence to bring back |
| --- | --- | --- |
| Pass | Fail | A candidate regression with a reproducer |
| Fail | Fail | A pre-existing failure, still worth recording |
| Fail | Pass | Evidence that the change fixed this case |
| Pass | Pass | This test did not distinguish the two versions |

**Test.** Start with known reducer mutants and a holdout set of unchanged cases. Compare against a second prose-only review at the same seat cap. Score confirmed regressions per 100,000 recorded tokens, false alarms and human review minutes. Reject the approach if the tests encode the patch instead of the requirement.

## 4. Show which decisions went stale

**Scene.** A developer changes a ruling from “Redis” to “Postgres”. Three agents have finished. One consumed the old decision. One merely mentioned Redis. One worked on CSS.

**First build.** Pin the exact record IDs supplied as inputs when a brief is assembled. Store a small manifest beside its journal. When a ruling gains a new head, trace only explicit input links through dependent steps. Display **used old version**, **split source** or **no recorded link**. Keep the original run immutable. Offer a new review brief for the affected output.

**Test.** Reproduce the [two-writer split](programs.md#let-two-writers-disagree). A run tied to version 2 must remain attributable to 2 after the merge into 4. Unrelated work must remain untouched. Do not automatically invalidate, rerun or charge for anything.

## 5. Give a client a verifiable handoff

**Scene.** A client asks what changed, what passed and what still needs a human. Raw transcripts contain unrelated client work. A screenshot of a green check doesn't identify the code tested.

**First build.** Produce a local, self-contained report from an allowlist of commit IDs, approved change summaries, check names and outcomes, acknowledged exceptions and unresolved decisions. Bind each check to the revision it actually ran on. Include a verifier that marks mismatched revisions or missing evidence. Omit prompts, raw commands, paths, usernames and vendor payloads by default. Require a preview before export and leave sending to the owner.

**Test.** Put unique synthetic secrets in every excluded field and reject the export if any survives. Change the commit after a passing check and require a stale result. A file hash proves integrity only relative to a trusted reference. It cannot establish that a test ran or that a human signed off.

## Which one to build first?

Start with the cap rehearsal. It has a concrete failure to predict, an existing replay surface and a way to prove the prediction without buying a model call. For a client pilot, pair it with the handoff report. Ask a reviewer to identify the tested commit, remaining risk and next decision without seeing a private transcript.

### Related work

[GitHub agent management](https://docs.github.com/en/copilot/concepts/agent-capabilities/choosing-and-delegating-agent-work/agent-management) already brings sessions together. [OpenTelemetry's agent instrumentation work](https://opentelemetry.io/blog/2026/agent-harness-genai-instrumentation/) covers a shared vocabulary for traces. [SWT-Bench](https://arxiv.org/abs/2406.12952) evaluates tests for real bug fixes. The experiments above explore how those kinds of evidence could change a specific decision in this local workflow. They make no priority claim.
