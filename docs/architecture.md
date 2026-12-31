[Centimanus](../README.md) / [Docs](README.md)

# How a waiting command becomes a row

A terminal can print “waiting for approval” while explaining a test. A vendor permission event means something different. Centimanus classifies sessions from structured events. It uses the words to explain what to look at.

## From event to inbox

```mermaid
flowchart TD
  A["Claude Code"] -->|HTTP hook| H["Loopback handler"]
  H -->|accepted events| J[("SQLite journal")]
  B["Codex exec and desktop threads"] -->|rollout files| C["Rollout reader"]
  C -->|selected facts| J
  D["Engine"] -->|journal and registration| E["Run reader"]
  D -.->|run ID hint| E
  E -->|new lines| J
  J --> F["Pure reducer"]
  F --> G["Session state"]
  G --> V["View with timing and optional metadata"]
  V -->|JSON| P["Browser"]
```

**1. Acknowledge.** The [handler](../server/src/http.ts) sends an empty HTTP 200 after reading a valid hook body, before parsing and journaling it. A wrong token, method or host on either posting address gets the same response before the body is read. An acknowledgement proves neither ingestion nor approval. Compare `staleToken` and `dropped` on [health](../server/README.md#the-api).

**2. Reduce.** The [store](../server/src/store.ts) records events and caches session state. The [reducer](../server/src/reduce.ts) takes the previous state, event and timestamp. A version change triggers replay of the retained journal. The [view](../server/src/view.ts) applies grace periods and optional desktop information when preparing rows.

**3. Refresh.** The server sends a change notice over `/api/stream`. The browser fetches current rows and the selected detail. [Background readers](../server/src/reads.ts) supply transcript and workflow data without making a hook wait for a transcript scan.

Try it with the [demo permission request](tour.md#find-the-decision). The command belongs to the hook payload. The fact that the session needs permission comes from the event.

## What happens when you launch work

```mermaid
sequenceDiagram
  participant E as Engine
  participant J as Run journal
  participant V as Vendor CLI
  participant I as Inbox
  E->>E: Check launch and claim checkout
  E->>J: Record launch
  alt Matching completed call during continuation
    E->>J: Record replay
  else New seat attempt with room
    E->>J: Reserve attempt
    E->>V: Start seat
    V-->>E: Result and available usage
    E->>J: Record outcome
  end
  E-->>I: Send run ID
  I->>J: Read from registered folder
```

The engine and server share **files and a notification protocol**. Neither imports the other. The server also starts the engine's own commands as processes: to read and set [Room](../server/src/room.ts), and to look at, start, answer and stop a run [from the page](../server/README.md#start-from-the-page). A post carries an ID. Only a registration in the inbox's own data folder identifies the run directory. Periodic reads can pick up a missed notification. A paid Claude freshness ping can occur during launch, separate from a seat reservation. [Run controls](runs.md) cover the distinction.

## Where the data goes

The default data folder is `data/` in the main Centimanus checkout. Linked worktrees normally share it. `CENTIMANUS_DATA` overrides it. A failed worktree lookup falls back to the current checkout. Confirm the path with `/api/health` or `engine room`.

| Surface | Local evidence | Outside the process |
| --- | --- | --- |
| Demo | Recreates `sandbox/demo-data/<port>/` at startup, once it has the port. Sample Room is read-only. | Loopback traffic. No vendor model call. |
| Inbox | `journal.db` can include prompts, paths, commands, replies and user marks. Old events and sessions are pruned at startup on a 30-day policy. `go/` keeps the output of runs started from the page for 14 days. | Browser on `127.0.0.1`. Optional hooks add token-bearing URLs to Claude settings. |
| Standalone Codex | Selected facts from recent exec and desktop thread rollouts, a thread's messages, questions and answers included. The reader omits reasoning, tool output and account IDs. | Reads local files. Room has a separate account check. |
| Live Room | `limits.json`, last known windows and active calls | Engine subprocess checks sign-ins and can request live Codex usage. Claude freshness can involve a paid call. |
| Engine | Registrations and locks under the data folder, and each run's [feedback signals](../engine/README.md#feedback-signals) under `feedback/`: no prompt, path or branch, only the worked repo's name in `project`. Journals, arguments, raw streams and diffs under the [worked checkout](../engine/README.md#files-a-run-leaves). | Vendor CLIs use their accounts. Tools, web access and explicitly requested publishing can reach external services. Signals leave the machine only as issues the developer approves in tare's digest. |
| Records | `records.db` or `CENTIMANUS_RECORDS`. Versions and retired records persist. | Local SQLite. The inbox's retention policy does not apply. |
| Conductor | Programs, human decisions and run evidence | `gh` reads pull requests. Status and forecast print information without starting the engine. While a page shows [builds](../server/README.md#a-build), the inbox runs `atlas work`, which asks `gh` too. |
| Wire | Claims, messages and questions in the records file, and each session's folder and what it says it is doing, in hand files under the data folder. Pairing adds `page-key.json`, the key's hash, and the key itself in the paired browser's storage | Nothing. It opens no network connection. |
| Talk | Each conversation under `talk/` in the data folder: what you typed, the exact text that was shared (the design as you saw it is in that text), and the answer. The browser keeps each design with your changes to it | Nothing, unless `CENTIMANUS_TALK` names `codex` and `CENTIMANUS_TALK_LIVE` is `yes` or names it too. Then each message goes to OpenAI through your Codex sign-in, and Codex keeps the thread in its own home. Where both name `claude`, a message to Claude goes to Anthropic, on a sign-in made for these conversations, and Claude Code keeps the session under `talk/claude` in the data folder. |
| Compare | Copies of the worktree's files, untracked ones included, and what each run printed, under `compare-2/` in the data folder. Nothing removes them but you. A run may work in the system's temporary folder. | It runs the project's own code with no sandbox. |
| Check | Captures of the folder, the approved recipes and what each check printed, under `check-1/` in the data folder. A check may run in the system's temporary folder. | It runs the project's own code with no sandbox. |
| Atlas | Maps, threads and places of the page, in the browser's storage. The commands write nothing. | `atlas work` and `atlas evidence` ask GitHub through `gh`. |

Treat the machine and other local processes as part of the trust boundary. Keep the live inbox on loopback. Review recordings and logs before sharing. Ignored files can still contain sensitive material. Never include `data/token` or a full hook URL in a report.

## How two sessions stay off each other

A session calls the [wire](../wire/README.md) through an MCP server its client starts. A claim looks at an append-only list in the records file and writes to it in one transaction: of two claims made at once, the one that goes first wins. A message waits in the same list until its hand next calls. The wire stops nothing.

```mermaid
flowchart LR
  A["Claude Code session"] -->|MCP| M["wire server"]
  B["Codex thread"] -->|MCP| N["wire server"]
  C["You"] -->|npm run wire| L
  M --> L[("records: the wire log")]
  N --> L
  M --> H["hand files"]
  N --> H
```

The inbox shows the wire and imports none of it. While a page is open, the [server](../server/src/wire.ts) starts the wire's command as a child process (`state --page`) when the records file or the hand files have changed, and keeps the answer. The browser joins the wire's hands to its rows by session id. A slow or broken read cannot hold the address the hooks post to.

An answer from the page takes one more step, a proof that the browser is yours.

```mermaid
sequenceDiagram
  participant Y as You, in a terminal
  participant B as Browser
  participant I as Inbox server
  participant W as wire answer
  Y->>Y: npm run wire -- pair
  Y->>B: Paste the key, once
  B->>I: key, ask and words
  I->>W: The same three, on standard input
  W->>W: Check the key, then open the records
  W-->>I: Answered, or why not
  I-->>B: The same
```

The wire keeps only the key's hash, in `page-key.json` in the data folder. The server holds no secret and decides nothing. This stops another web site, and a program or agent that only finds the address. It does not stop an agent that drives your own paired browser, or a program run as you that reads the browser's storage or writes the records file itself.

The same key guards what else the page can do: start a step, answer or stop a run, say a step done, and rule. A start is a look, which is free, then one confirm of that very launch. [How it is held to that](../server/README.md#start-from-the-page).

## Which change made a check fail?

[Compare](../compare/README.md) takes a worktree's working bytes into a private git store, builds the versions with neither change, one, the other and both, and runs one check on each. It only reads the worktree. It runs from the command line and the inbox does not read it yet.

## What makes a step ready?

The [conductor](../conductor/README.md) can import [records](../records/README.md). It reads the engine's files independently and uses `gh` for merge facts. If a fact is unavailable, a dependent step can remain unknown. A human ruling, a human completion and a merged pull request satisfy different dependencies. The [atlas](../atlas/README.md#work-state) puts beside it who says they have a step, and withholds a second start. The inbox shows that. [Try the release lab](programs.md) to see why.

[Engineering proofs](engineering.md) · [Vendor coverage](roadmap.md#vendor-coverage) · [Glossary](glossary.md)
