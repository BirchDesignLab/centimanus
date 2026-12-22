[Centimanus](../README.md) / [Docs](README.md)

# What ships and what comes next

[Project 9](https://github.com/users/BirchDesignLab/projects/9) tracks work across **Board**, **Plan**, **Roadmap**, **Needs you** and **Later**. Use [open issues](https://github.com/BirchDesignLab/centimanus/issues) for live status. This page describes the public implementation as of **18 December 2026**. A proposal here carries no release date.

## Vendor coverage

The same command can have different consequences depending on the vendor. [Issue #98](https://github.com/BirchDesignLab/centimanus/issues/98) tracks those differences end to end.

| Capability | Claude Code today | Codex today | Tracked work |
| --- | --- | --- | --- |
| Sessions outside the engine | Hooks, optional desktop links, transcript usage | Recent rollouts of `codex exec` runs and desktop app threads, with tokens for threads. No terminal sessions, approval waits, links back or per-lane usage in this view | [#104](https://github.com/BirchDesignLab/centimanus/issues/104) |
| Context and tools | Lean defaults, explicit tool list | Lean defaults: no user config, plugins, apps, subagents, computer use or browser. Savings not yet measured | [#99](https://github.com/BirchDesignLab/centimanus/issues/99) |
| Run evidence | Streamed replies, usage, reported price and refusals when available | Usage and window readings, gaps in the timeline and refusal reporting | [#100](https://github.com/BirchDesignLab/centimanus/issues/100), [#106](https://github.com/BirchDesignLab/centimanus/issues/106) |
| Room | Last reading, optional paid freshness ping, launch and per-call checks, bounded waits for a reset. The usage refusal is read from the documented event, not yet captured | Live account read, launch and per-call checks, bounded waits for a reset | [#101](https://github.com/BirchDesignLab/centimanus/issues/101) |
| Fallback | No automatic route to Codex | Can route to Claude when explicitly enabled | [#102](https://github.com/BirchDesignLab/centimanus/issues/102) |
| Read-only brief | Edit and Write removed. Bash remains available. | Read-only sandbox, approvals set to never | [#103](https://github.com/BirchDesignLab/centimanus/issues/103) |
| Kit commit | Claude can take the committer role | Under `codex-only`, Codex takes the committer role. In a linked worktree the engine commits with its message. | [#105](https://github.com/BirchDesignLab/centimanus/issues/105) |

Both vendors support free-form briefs, opt-in web research for a brief, structured output and journal-based continuation. A continuation starts a new engine run, separate from the vendor's interactive session.

## Already on main

| Change | Where to see it |
| --- | --- |
| Program steps can name engine options | [#107](https://github.com/BirchDesignLab/centimanus/pull/107) · [Conductor options](../conductor/README.md#the-model) |
| `brief --web` for either vendor | [#97](https://github.com/BirchDesignLab/centimanus/pull/97) · [Launch guide](runs.md) |
| `--wait` for a Codex reset at launch | [#95](https://github.com/BirchDesignLab/centimanus/pull/95) · [Engine](../engine/README.md) |
| Source and age of Room readings | [#94](https://github.com/BirchDesignLab/centimanus/pull/94) · [Room panel](../web/README.md#the-room) |
| Effort per role and window points by call | [#92](https://github.com/BirchDesignLab/centimanus/pull/92) · [Seats](../engine/README.md#seats) |
| A brief can pause for an answer | [#80](https://github.com/BirchDesignLab/centimanus/pull/80) · [Continue](runs.md#answer-a-stop) |
| Run replay with attempt-level accounting | [#68](https://github.com/BirchDesignLab/centimanus/pull/68) · [Guided tour](tour.md) |

The inbox also has a return digest, desktop alerts, day and night themes and two views of a run. Since 22 December it also shows the wire (claims, messages, questions) and answers a question from a paired browser. The conductor prints eligible commands. It does not launch them. The public repository has a name. It is MIT licensed.

## Open directions

- **Finish a run from the page.** [#12](https://github.com/BirchDesignLab/centimanus/issues/12) tracks answering stops. Today's hook endpoint carries no decisions.
- **Independent review.** [#13](https://github.com/BirchDesignLab/centimanus/issues/13) tracks blind pairing. Today's second brief can see the working tree.
- **Coordinate longer jobs.** [#14](https://github.com/BirchDesignLab/centimanus/issues/14) covers holds and messages. A Codex window wait is one specific shipped case, and the [wire](../wire/README.md) covers claims and messages between sessions. Waking a finished session and passing work to the other vendor are still open.
- **Carry context across worktrees.** [#52](https://github.com/BirchDesignLab/centimanus/issues/52) and [#53](https://github.com/BirchDesignLab/centimanus/issues/53) cover ignored context and linked directories.
- **Research across a batch.** [#56](https://github.com/BirchDesignLab/centimanus/issues/56) goes beyond a single web-enabled brief with a repo.

Additional sketches include a program view, nested waves, local model seats and more telemetry sources. They remain exploratory. [Read the proposed experiments](research.md) for separate ideas and ways to test them.
