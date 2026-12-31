# Centimanus field guide

[Centimanus](../README.md) watches agent sessions, runs work across two vendors and keeps the evidence behind each decision. You can explore the whole demo without a vendor account.

**[Start with a waiting release](tour.md)** · [Connect your sessions](start.md) · [Look up a term](glossary.md)

## What are you trying to do?

| Goal | Guide | What changes |
| --- | --- | --- |
| Inspect a permission request or replay a run | [Guided demo](tour.md) | Throwaway demo journal |
| See which review a smaller cap would cut | [Offline experiment](research.md) | Temporary sample files only |
| Bring Claude Code or Codex into the inbox | [First session](start.md) | Local journal, optional Claude settings |
| Investigate a missing session or a stale token | [Troubleshooting](start.md#when-a-row-is-missing) | Read-only checks first |
| Understand a hold, set a limit or continue a stop | [Runbook](runs.md) | Shared settings or paid work, marked separately |
| Write a program and resolve competing edits | [Local lab](programs.md) | Disposable records database |
| Evaluate fit for client work | [Data flow](architecture.md#where-the-data-goes) and [vendor differences](roadmap.md#vendor-coverage) | No setup |

## Find a reference

| Component | Start with | Follow it into the code |
| --- | --- | --- |
| [Inbox server](../server/README.md) | [HTTP API](../server/README.md#the-api), events and retention | [Reducer](../server/src/reduce.ts) |
| [Web interface](../web/README.md) | Keyboard shortcuts, trails, charts, Room, the wire, [builds](../web/README.md#builds) and the [Atlas page](../web/README.md#atlas) | [Session sheet](../web/src/Sheet.tsx) |
| [Engine](../engine/README.md) | [Commands](../engine/README.md#commands), seats and [run files](../engine/README.md#files-a-run-leaves) | [Runtime](../engine/src/runtime.ts) |
| [Records](../records/README.md) | Versions, splits, search and import | [Writer](../records/src/records.ts) |
| [Conductor](../conductor/README.md) | Program format, dependencies and forecasts | [Step states](../conductor/src/state.ts) |
| [Check](../check/README.md) | Approving a check, exits, reading a receipt | [Receipt](../check/src/receipt.ts) |
| [Compare](../compare/README.md) | Which changes, together, made a check fail | [What each change requires](../compare/src/lineage.ts) |
| [Atlas](../atlas/README.md) | The programs there are, who has a step and whether it may be started, what GitHub Actions has about a commit, what changed while you were away, and the way back. Its [page](../web/README.md#atlas) has a map and a canvas | [Work view](../atlas/src/work/view.ts) |
| [Talk](../talk/README.md) | Who answers on the canvas, what is shared, what is kept | [What is let in](../talk/src/talk.ts) |
| [Wire](../wire/README.md) | Claims, messages and asks between sessions of both vendors | [Claim rule](../wire/src/wire.ts) |

## Change the project

Read [architecture](architecture.md) for the boundaries, [engineering](engineering.md) for the proofs and [contributing](../CONTRIBUTING.md) for the pull request workflow. [Probes](../scripts/probes/README.md) document what the vendors actually sent.

The [roadmap](roadmap.md) separates shipped behavior from tracked work. The [research notebook](research.md) proposes experiments that still have to earn a place on it.
