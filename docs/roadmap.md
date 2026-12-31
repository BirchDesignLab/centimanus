[Centimanus](../README.md) / [Docs](README.md)

# What ships and what comes next

[Project 9](https://github.com/users/BirchDesignLab/projects/9) tracks work across **Board**, **Plan**, **Roadmap**, **Needs you** and **Later**. Use [open issues](https://github.com/BirchDesignLab/centimanus/issues) for live status. This page describes the public implementation as of **31 December 2026**. A proposal here carries no release date.

## Vendor coverage

The same command can have different consequences depending on the vendor. [Issue #98](https://github.com/BirchDesignLab/centimanus/issues/98) tracks those differences end to end.

| Capability | Claude Code today | Codex today | Tracked work |
| --- | --- | --- | --- |
| Sessions outside the engine | Hooks, optional desktop links, transcript usage | Recent rollouts of `codex exec` runs and desktop app threads, with tokens for threads. No terminal sessions, approval waits, links back or per-lane usage in this view | [#104](https://github.com/BirchDesignLab/centimanus/issues/104) |
| Context and tools | Lean defaults, explicit tool list | Lean defaults: no user config, plugins, apps, subagents, computer use or browser. About 23 percent fewer first-turn input tokens in [one measured pair of calls](../scripts/probes/README.md#codex-leanmjs-99) | |
| Run evidence | Streamed replies, usage, reported price and refusals when available | Replies over time, usage and window readings. No price, and refusals are said as not reported | |
| Room | Last reading, optional paid freshness ping, launch and per-call checks, bounded waits for a reset. The usage refusal is read from the documented event, not yet captured | Live account read, launch and per-call checks, bounded waits for a reset. An account may have the weekly window alone | [#122](https://github.com/BirchDesignLab/centimanus/issues/122) |
| Fallback | No automatic route to Codex | Can route to Claude when explicitly enabled | [#102](https://github.com/BirchDesignLab/centimanus/issues/102) |
| Read-only brief | Edit and Write removed. Bash remains available. | Read-only sandbox, approvals set to never | [#103](https://github.com/BirchDesignLab/centimanus/issues/103) |
| Kit commit | Claude can take the committer role | Under `codex-only`, Codex takes the committer role. In a linked worktree the engine commits with its message. | |

Both vendors support free-form briefs, opt-in web research for a brief, structured output and journal-based continuation. A continuation starts a new engine run, separate from the vendor's interactive session.

## Already on main

The [field guide](README.md#find-a-reference) has each part. The [merged pull requests](https://github.com/BirchDesignLab/centimanus/pulls?q=is%3Apr+is%3Amerged) say what changed and when.

The inbox also has a return digest, desktop alerts, day and night themes and two views of a run. It shows the wire (claims, messages, questions) and the builds in the records. From a paired browser it answers a question, and starts, answers and stops runs. The conductor prints eligible commands and launches none. The repository is MIT licensed.

## Open directions

- **Independent review.** [#13](https://github.com/BirchDesignLab/centimanus/issues/13) tracks blind pairing. Today's second brief can see the working tree.
- **Coordinate longer jobs.** [#14](https://github.com/BirchDesignLab/centimanus/issues/14) covers holds and messages. Waiting for a vendor's window to reset is one specific shipped case, and the [wire](../wire/README.md) covers claims and messages between sessions. Waking a finished session and passing work to the other vendor are still open.
- **Carry context across worktrees.** [#52](https://github.com/BirchDesignLab/centimanus/issues/52) and [#53](https://github.com/BirchDesignLab/centimanus/issues/53) cover ignored context and linked directories.
- **Research across a batch.** [#56](https://github.com/BirchDesignLab/centimanus/issues/56) goes beyond a single web-enabled brief with a repo.

Additional sketches include nested waves, local model seats and more telemetry sources. They remain exploratory. [Read the proposed experiments](research.md) for separate ideas and ways to test them.
