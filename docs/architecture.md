# Architecture

Four parts, one machine, no cloud. Each part has one job and a hard line around what it may touch.

```mermaid
flowchart LR
  subgraph vendors[The vendors' CLIs]
    CC[Claude Code sessions]
    CX[Codex exec]
  end

  subgraph tool[This tool]
    direction LR
    EN[engine/<br/>runs work, pays for it]
    SV[server/<br/>watches, journals, reduces]
    WB[web/<br/>the page]
    RC[records/<br/>append-only SQLite]
    CD[conductor/<br/>reads a build, says what is next]
  end

  CC -- hook posts, empty 200 back --> SV
  CX -- rollout files on disk --> SV
  EN -- starts --> CC
  EN -- starts --> CX
  EN -- run id only, empty 200 back --> SV
  SV -- reads run folders --> EN
  SV -- JSON --> WB
  CD -- reads --> RC
  CD -- reads run folders --> EN
  CD -- gh --> GH[(GitHub)]
```

## The parts

| Part | Job | It may | It may not |
|---|---|---|---|
| [server](../server/README.md) | Watch every session and run; keep the journal; fold it into state; serve the page | Read hook posts, Codex rollout files, engine run folders | Return a decision to a hook, block, or delay one |
| [web](../web/README.md) | Show what needs the developer first, everything else one click away | Call the server's API | Hold state of its own beyond the view |
| [engine](../engine/README.md) | Run a workflow script or a brief over either vendor's CLI, within a cap and a window | Start vendor CLIs, write its run folder, commit for a seat | Write outside the worked checkout; start a paid call without room |
| [records](../records/README.md) | Keep what people and agents write, versioned, for the whole machine | Append | Update or delete |
| [conductor](../conductor/README.md) | Read a build's program against GitHub, runs and rulings; print what may start | Import `records/`; start `gh` | Import `engine/` or `server/`; start or pay for anything (until slice 1b) |

## The boundaries, and why

**The server and the engine never import each other.** They meet through files and one address. A run writes its own folder; the engine posts a run id to the server; the server reads the folder. Nothing from a post is journaled or joined to a path, so a bad post cannot point the server anywhere.

**The hook address answers an empty 200, always.** (So does a post with the wrong token, a wrong method or a wrong Host, at once and before its body is read; those are counted in `/api/health`, not refused.) Hooks are installed at user scope, so a slow inbox would slow every session on the machine. The address answers as soon as the body is read, before anything is parsed or journaled, and Claude Code carries on whether or not the inbox is running.

**State comes from the vendor's own events.** Who is waiting, who is working and whose turn ended is read from hook events and Codex's rollout records, never guessed from text. Text is used only to pick which line to show.

**The reducer is pure.** Same journal, same state. A rule change bumps `REDUCER_VERSION`, gets a test, and gets a mutant that must fail it.

**No runtime dependencies** in `server/`, `engine/`, `records/` or `conductor/`. Node 24 runs the TypeScript directly (erasable syntax only), so there is no build step on the back end and nothing to audit but this repository.

## Where things live on disk

| Path | What | Committed |
|---|---|---|
| `data/` | The journal, the hook token, `limits.json`, `records.db` | No |
| A run folder (see [engine](../engine/README.md#files-a-run-leaves)) | A run's journal, its args, what each call cost | No |
| `web/dist/` | The built page, served by the server | No |
| `sandbox/` | Raw output of probes and mutants | No |
| `scripts/probes/` | The probes that captured every shape the reducer relies on | Yes |

## How a moment flows

A Claude Code session stops on a question:

```mermaid
sequenceDiagram
  participant S as Claude Code session
  participant H as Hook address
  participant J as Journal
  participant R as Reducer
  participant P as Page
  S->>H: POST Notification (permission_prompt)
  H-->>S: 200, empty, at once
  H->>J: append the event
  J->>R: fold
  R->>P: row moves to "Needs you"
```

An engine run hits a full window:

```mermaid
sequenceDiagram
  participant E as Engine
  participant W as Room check
  participant F as Run folder
  participant S as Server
  E->>W: may one more paid call start?
  W-->>E: no: claude.weekly at 91 of 90
  E->>F: journal the stop, and the command that raises the limit
  E->>S: POST run id
  S->>F: read the run
  Note over S: the row says why it waits, and the knob
```

<!-- TODO: a third flow once messages between sessions exist. -->
