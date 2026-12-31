[Centimanus](../../README.md) / [Engineering](../../docs/engineering.md)

# Vendor probes

Use these observations to check the assumptions behind a reducer rule. Each capture describes one client version and environment. Recheck the relevant shape before expanding support.

**Before running anything**, inspect the script for paid CLI calls and access to local files or account data. Keep raw output under ignored `sandbox/`. Publish only reviewed, minimized fixtures. To replay existing evidence without a new vendor call, start with the [fixture tests](../../server/test/reduce.test.ts).

## Claude Code capture

Run 11-21-26 on Windows 11 with Claude Code 2.1.311 (terminal) and 2.1.328 (inside the desktop app, 6.28899.2).

## hook-probe.mjs

`claude -p` on Haiku in a throwaway project whose own settings point every hook, as `type: "http"`, at a listener in the script. Four runs, about $0.006 at list prices in total.

| Run | What it does | Hook posts, in order |
|---|---|---|
| permission | Reads a file, then asks to `mkdir` with nobody to approve | UserPromptSubmit, PreToolUse, PostToolUse, PostToolBatch, PreToolUse, PermissionRequest, PostToolBatch, Stop, SessionEnd |
| background | Starts a 15 second command in the background and ends its turn | UserPromptSubmit, PreToolUse, PostToolUse, PostToolBatch, Stop, then 15 s later UserPromptSubmit, Stop, SessionEnd |
| subagent | Starts one subagent | UserPromptSubmit, PreToolUse, SubagentStart, PostToolUse, PostToolBatch, Stop, (the subagent's own PreToolUse, PostToolUse, PostToolBatch), SubagentStop, UserPromptSubmit, Stop, SessionEnd |
| down | Same hooks, listener shut | none arrive |

What that settled:

- **HTTP hook timing in this sample.** Each post is the event's JSON, 300 to 1,700 bytes here, answered in about a millisecond.
- **Every event carries** `session_id`, `transcript_path`, `cwd`, `prompt_id` and, on most, `permission_mode` and `effort`.
- **A permission request with no answer** is followed at once by `PostToolBatch`, whose `tool_calls[].tool_response` holds the refusal. No `PermissionDenied` and no `PostToolUseFailure` arrived. `PermissionRequest` has `tool_name`, `tool_input` and `permission_suggestions`, and no `tool_use_id`.
- **`Stop` says what is still running.** `background_tasks` is a list of `{ id, type, status: "running", description }`, with `type: "shell"` (plus `command`) for a background command and `type: "subagent"` (plus `agent_type`) for an agent. It also has `last_assistant_message`, `stop_hook_active` and `session_crons`.
- **A background task reports back as a prompt.** When it finishes, `UserPromptSubmit` fires with a prompt that starts `<task-notification>` and holds a `<summary>`. The developer typed nothing. Then the turn runs and `Stop` fires again with an empty `background_tasks`.
- **The Agent tool starts its subagent in the background** in this version (`tool_response.status: "async_launched"`), so the main thread's `Stop` arrives while the subagent is still working.
- **A subagent's events carry `agent_id` and `agent_type`.** The main thread's do not. `SubagentStop` adds `agent_transcript_path` and its own `last_assistant_message`.
- **`PostToolBatch` carries every call's output** as text, so it can be large. The inbox reads only the tool names and keeps none of the output.
- **A dead endpoint is quiet.** With the listener shut the run finished normally in 2 seconds. The only trace was one line on stderr at exit: `SessionEnd hook [...] failed: connect ECONNREFUSED`. Nothing about hooks appeared in the `stream-json` output.
- **`claude -p` fires no `Notification`.** Those belong to sessions with someone at them.

## end-to-end.mjs

A real inbox on its own port and journal, the hooks installed by `scripts/hooks.mjs` into a throwaway project's settings file, one real Haiku turn, then the desktop app's records.

- The inbox was up in 600 ms and indexed the desktop app's session records (about 410 files) in 286 ms.
- Claude Code accepted the installed block, matchers and all. With the real, narrower set of hooks the same permission run posted 6 events: UserPromptSubmit, PostToolBatch, PermissionRequest, PostToolBatch, Stop, SessionEnd.
- The run ended as a session nobody opened by hand, so it was journaled and left out of the list.
- Two made-up events posted under the id of the desktop session most recently on screen came back with that session's own title, a `claude://claude.ai/epitaxy/local_<id>` link, and "unseen" (it had last been on screen before the made-up stop). So a hook's `session_id` is the `cliSessionId` in the app's record.
- Uninstall left the settings file as `{}`.

## journal-peek.mjs

Read only. Prints what the journal holds: counts per event, then the latest events one per line. `--keys` lists each event's payload fields; `--dump <event>` prints the latest payload of one event in full.

First run, 11-21-26, against a real desktop session with hooks at project scope:

- The open session picked the hooks up without a restart.
- `PostToolBatch` arrived, with `session_id`, `transcript_path`, `cwd`, `scratchpad_dir`, `prompt_id`, `permission_mode`, `effort`, `hook_event_name`, `tool_calls`. The same fields the `claude -p` captures carry.
- `Stop` and `UserPromptSubmit` followed, with the fields the `claude -p` runs showed. `UserPromptSubmit` carries `session_title`.
- **A `SubagentStop` arrives three to four seconds after every `Stop`, with `agent_type` empty and no `SubagentStart` before it.** Its `last_assistant_message` is a guess at the developer's next prompt, and its `agent_transcript_path` names a file that does not exist. This is the desktop app's own helper, not a subagent of the session. The reducer ignores it (version 2); before that it took one off the count of running agents and brought a forgotten row back. The fixture is `server/test/fixtures/desktop-turn-end.json`.

- **A prompt queued in the desktop app fires nothing when it is queued.** `UserPromptSubmit` came 360 ms after the turn's `Stop`, then 314 ms and 1,115 ms, with nothing to mark it as queued, and the app skipped its next-prompt guess each time. `--gaps` prints these. The view holds "Your move" for 2.5 s (`QUEUED_GRACE_MS`) so the row does not flash.

- **Real subagents in a desktop session, 11-22-26.** Four agents started with the Agent tool gave `SubagentStart` each, then `PostToolBatch` per batch carrying their `agent_id` and `agent_type`. The turn ended with all four running: `Stop` listed them in `background_tasks` as `type: "subagent"` with `id`, `status`, `description`, `agent_type`, the shape the `claude -p` run showed. The row stayed under "Working" with "4 agents".

- **A real workflow in a desktop session, 11-22-26** (the kit's `sdd-wave`, 14 agents). The turn ended with it running: `Stop` listed it in `background_tasks` as `type: "workflow"` with `id`, `status`, `description`, `name`. Each agent gave `SubagentStart`, `PostToolBatch` and `SubagentStop` with `agent_type: "workflow-subagent"`. When it finished, the session was woken by a `UserPromptSubmit` starting `<task-notification>`.
- **Subagents handing back arrive as `UserPromptSubmit` starting `<agent-message from="...">`.** The wake test only matched a bare tag, so five of these were counted as the developer's prompts. Fixed in reducer version 3.
- Workflow agents' transcripts are under `<session>/subagents/workflows/<run>/`, not beside the other subagents (found by the wave's own ruling, across 246 session folders).

`--json <from> <to>` writes events as a test fixture, with the home folder as `~` and long strings clipped.

## codex-token-count.mjs

Read only; no vendor call. `node scripts/probes/codex-token-count.mjs [<rollout.jsonl>] [--out <file>]` keeps only the `event_msg` lines of type `token_count` from one rollout (the newest under `$CODEX_HOME` or `~/.codex` when none is named) and blanks `rate_limits.credits`. Instructions, prompts, replies and tool calls are left out. It made `engine/test/fixtures/codex/rollout-token-count.jsonl` (#100), to which one made-up `response_item` line was added by hand to prove the filter.

**Read 12-18-26, cli 0.177.4:**

- One `token_count` line after each reply, with `timestamp`. `payload.info` has `last_token_usage` and `total_token_usage` (each `input_tokens`, `cached_input_tokens`, `cache_write_input_tokens`, `output_tokens`, `reasoning_output_tokens`, `total_tokens`), `last_usage_includes_reasoning` and `model_context_window` (258,400 on every line seen).
- `input_tokens` holds the cached part: 9,441 of which 8,320 cached. The `total_token_usage` of the last line is the sum of the replies' `last_token_usage`.
- `payload.rate_limits` has `primary` and `secondary`, each `used_percent`, `window_minutes` (300 and 10080) and `resets_at` in seconds, with `limit_id`, `plan_type`, `credits` and `rate_limit_reached_type`. `resets_at` moves by a second between lines of one call.
- The first `token_count` of a session may come before any reply with `info: null` and `rate_limits` filled.
- The day folder is the local day the session started: a rollout in `2026/12/16` has lines stamped `2026-12-17T02:51Z`.

## codex-rollouts.mjs

Read only. Summarizes the rollouts under `~/.codex/sessions` touched in the last 45 days: line kinds, the payload keys of the lifecycle lines, and per file the originator, source, cli, model, effort and which `event_msg` kinds came. Key names and short values only; no instructions, prompt, reply or account id. Output in `sandbox/codex-rollouts/summary.json`. The inbox's reading of Codex lanes (`server/src/codex.ts`) is built on this run.

**Run 12-16-26, cli 0.177.4, 59 rollouts, every one `originator: codex_exec`:**

- Every line has `timestamp`, `ordinal` (from 0, one per line), `type`, `payload`. No line failed to parse.
- `session_meta` first, with `id`, `cwd`, `runtime_workspace_roots` (a worktree beside its checkout lists the checkout's `.git`), `originator`, `cli_version`, `source`, `git` (`commit_hash`, `branch`, `repository_url`), `parent_thread_id`, and the instructions and account ids. `source` is `exec`, or an object (`{"subagent":"review"}`) for a lane's subagent.
- `turn_context` once, with `model`, `effort`, `cwd`, `approval_policy`, `sandbox_policy`.
- `event_msg/task_started` once; `event_msg/task_complete` once, last, with `last_agent_message`, `duration_ms`, `error` (absent in all 58 that completed). One rollout from 12-14-26 has no `task_complete`: a lane that died.
- `response_item/message` (the brief is the first `user` message after Codex's own AGENTS.md one), `custom_tool_call` (`name: exec`, `input` a script calling `tools.exec_command({cmd})`), `function_call`, their outputs, `reasoning`, `event_msg/token_count`, `event_msg/item_completed`, `token_usage_record`, `world_state`.
- The longest gap between two tool calls or lifecycle lines in one rollout was 155 seconds.

**Not seen:** an interactive session's rollout, a turn aborted or refused, a `task_complete` with an `error`.

## codex-probe.mjs

Read only, except that `--run` starts one small `codex exec`. Prints shapes: event types, field names, the values of a few status-like columns. No prompt, reply or credential; `auth.json` is never opened. Run 11-22-26 against Codex CLI 0.170.0 with the Codex desktop app installed. Nothing in the inbox is built on this yet.

**What Codex keeps under `~/.codex`, none of it documented as a format:**

- `state_5.sqlite`, table `threads`: one row per session with `id`, `title`, `cwd`, `source` (`exec`, `vscode` for the desktop app, or a subagent), `model`, `reasoning_effort`, `tokens_used`, `archived`, `git_branch`, `updated_at_ms`, `rollout_path`. 37 rows here. This is the counterpart of the Claude desktop app's session records.
- `state_5.sqlite`, table `thread_read_receipts`: `first_unread_turn` and `last_published_turn` per thread. Codex's own record of what has been looked at: 4 threads had an unread turn, 28 had none.
- `thread_history_1.sqlite`: `thread_turns` with `status` (`completed` or `failed` seen), `started_at`, `completed_at`, `duration_ms`, `error_json`; `thread_items` with `item_type` (`userMessage`, `agentMessage`, `commandExecution`, `webSearch`, `reasoning`, `fileChange`).
- `sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`, one per session, appended as it runs. Lines that matter: `session_meta` (`cwd`, `source`, `originator`, `cli_version`, `git`); `turn_context` (`model`, `effort`, `approval_policy`, `sandbox_policy`); `event_msg/task_started`; `event_msg/task_complete` with `last_agent_message` and `duration_ms`; `token_usage_record` with usage for the turn and the thread.
- **`event_msg/token_count` carries the account's limits on every turn:** `rate_limits.primary` and `.secondary`, each `used_percent`, `window_minutes`, `resets_at`, plus `plan_type`. So Codex's remaining quota can be read from disk, with no app-server.
- `session_index.jsonl`: `id`, `thread_name`, `updated_at`.

**One real `codex exec --json` run** (16.7 s, exit 0): `thread.started` with `thread_id`; `turn.started`; `item.started` and `item.completed` for a `command_execution` (`command`, `aggregated_output`, `exit_code`, `status`); `item.completed` for each `agent_message`; `turn.completed` with `usage` (`input_tokens`, `cached_input_tokens`, `cache_write_input_tokens`, `output_tokens`, `reasoning_output_tokens`). Raw events are in `sandbox/codex-probe/exec.jsonl`.

**Also seen:** `notify` in `config.toml` is already taken by the Codex desktop app (its own program, argument `turn-ended`), so the inbox should not claim it. `codex exec` has a `--dangerously-bypass-hook-trust` flag, so Codex has hooks of its own; where they are set and what they send was not looked at.

**Not seen:** a turn in progress (what `thread_turns.status` reads while one runs); a turn stopped on an approval; whether the databases can be read while Codex writes them under load (they opened read only here with Codex idle); the app-server.

## workflow-live.mjs

`node --disable-warning=ExperimentalWarning scripts/probes/workflow-live.mjs`. Reads the inbox's journal and the run folders it points at. Asked on 11-22-26 before planning a live picture of a workflow run (`docs/plans/2026-11-22-run-picture.md`): which facts about a run are the vendor's own events. Three real runs in this repo's sessions, 34 agents. Output in `sandbox/run-plan/workflow-live.txt`.

- **How far this goes:** the probe finds a run through its agents' stops, and all three runs had ended when read. A run whose agents never stopped would not be in the sample, so "every" below means every agent of these three.
- **Every workflow agent's start and stop are hook events.** `SubagentStart` and `SubagentStop` with `agent_type` `workflow-subagent`. Their `agent_id` is the `agentId` in the run's own `journal.jsonl`: 34 of 34 matched, and the journal's order followed the hook order for all of them. The hook start came within 0.1 s of the agent's first transcript line; the hook stop within 0.8 s of its last.
- **`SubagentStop` names the run's folder**: its `agent_transcript_path` ends `subagents/workflows/<run>/agent-<id>.jsonl`. `SubagentStart` does not carry it.
- **A workflow left running at a turn's end** is in `Stop`'s `background_tasks` with the keys `id`, `type` (`workflow`), `status`, `description`, `name`.
- **A wake names the task that ended, for any kind of task** (11-23-26, the journal's 52 wakes): `<task-id>` is the `id` the task had in `Stop`'s `background_tasks`, matched in 34 (26 shells, 7 workflows, 1 subagent); the other 18 never were on a `Stop`. Reducer version 4 takes that task out of what was left running.
- **A workflow's end is an event.** The wake is a `UserPromptSubmit` whose prompt begins `<task-notification>`, with the tags `<task-id>`, `<tool-use-id>`, `<output-file>`, `<status>`, `<summary>`, `<result>`, `<diagnostics>`, `<usage>`. Its `<task-id>` equals the `id` on `Stop`; the run's folder name is inside `<diagnostics>`. It came 0.1 to 0.4 s after the last agent's stop. Statuses over all 11 wakes in the journal: `completed` 9, `failed` 1, `killed` 1. The three that were workflows were all `completed`.

**Not seen:** a wake for a workflow that failed or was killed; two workflows running in one session at once; any of this while a run was still going (all three had ended when read).

## workflow-shapes.mjs

`node scripts/probes/workflow-shapes.mjs`. Reads every run's `journal.jsonl` under `~/.claude/projects` (less the folders listed in `docs/private/probe-skip.txt`, which is not committed; without that file it reads only runs named on the command line) and prints field names, value types, counts and short enum values. 11-22-26: 409 runs, 4,402 agents, 214 seat names. Output in `sandbox/run-plan/workflow-shapes.txt`.

- **Four line types, none with a time:** `started` 4,402 (`key`, `agentId`, `label`, `phase`); `result` 4,228 (`key`, `agentId`, `result`, `toolsUsed`, `sessionId`, `remoteControlDeviceReport`); `launched` 377; **`failed` 127** (`key`, `agentId`). The first probe, `workflow-runs.mjs`, did not read `failed`.
- **Joined by agent id inside each run** (run again 11-22-26 over the same 409 runs; raw output in `sandbox/run-plan/workflow-shapes-join.txt`): no agent id is started twice; 4,228 agents have a result line, 127 a failed line, none both, and **47 have neither, in 25 runs**, none of them a run written in the last hour. No result or failed line names an agent that never started, and no agent has two result lines. All 127 failed agents have a transcript and a meta file, and all 47 with neither have a transcript. 32 of the 409 runs have no `launched` line.
- **Files, not events, say which run an agent is in** before it stops, and give its label, phase and model. The events give only when.
- Reviewer seats return `answers[]` (41 agents), so a question an agent returned may have been answered inside the run. The enums do not say which.
- Of the phases that begin `▸`, none interleave, by the earlier review's census (`sandbox/review-run-picture/census.mjs`), which compares journal order and looks at no other phases.
- **No nesting:** no agent's meta file gives a `spawnDepth` over 1.
- **How a seat says no** (agents): `verdict` `fail` 194, `fixes` 20, `BLOCK` 8, `block` 7, `issues-found` 3; `ok: false` 70; a `cases[].result` of `fail` 44; a `checks[].verdict` of `FAIL` 8; a `verdicts[].verdict` of `NOT ADDRESSED` 20; a `results[].result` of `failed` 25.
- **How it says yes:** `verdict` `pass` 214, `approve` 144, `clean` 3; `ok: true` 540.
- **Words that are neither:** `verdict` `confirmed`, `CONFIRMED`, `PARTIAL`, `NUANCED`, `unverifiable`, `REFUTED`; `cases[].result` `inconclusive`, `not-run`; `checks[].verdict` `CANT_VERIFY`; `verdicts[].verdict` `keep`, `STANDS`; `results[].result` `needsJudgment`, `verified`; `rulings[].decision` `stands`, `fix`, `verified`.
- **How it asks for the developer:** `status` `BLOCKED` 14, `NEEDS_CONTEXT` 6 (beside `DONE` 245 and `DONE_WITH_CONCERNS` 266); a list of questions that is not empty, under four names: `questions` 44, `openQuestions` 21, `founder_questions` 20, `open_for_founder` 8; a `declined[].kind` of `needsDeveloper` 4; a `rulings[].decision` of `escalate` 3.
- `workflow-runs.mjs` reads `verdict`, `ok` and `DONE_WITH_CONCERNS` only, and counts any `verdict` that is not `pass` as a failure. Do not build on its `outcome`.

## scrub-run.mjs, capture-live.mjs

For the run picture's tests (`docs/plans/2026-11-22-run-picture.md`). Both read under `~/.claude/projects`, read only, this repo's own runs only, with the developer's yes of 11-22-26.

- `scrub-run.mjs` turns one finished run into a fixture by an allowlist: the run's journal (line types, agent ids renumbered, labels and phases cut at the first colon, and of each result only enums, booleans and list lengths), each agent's transcript (each line's type and timestamp; on assistant lines the message id, model and four token counts), each meta file's model, and the session's hook events about the run. One line out for each line in. It ends by searching its own output for the home path, the user's name and every real id, and exits loudly if it finds one. Run 11-22-26 on wave w3: `server/test/fixtures/run-w3/`, 33 files, 93 KB.
- **Seen while writing it:** an agent's first transcript line comes 3 to 126 ms before its hook start; the meta file's `model` is an alias (`sonnet`) where reply lines carry the full id; 49 replies are written on more than one line and in none does a count differ between lines; the wake's `<diagnostics>` names the run's folder with backslashes and then a forward slash (`...\workflows\<run>/journal.jsonl`) and names the run again as `resumeFromRunId: '<run>'`; the run's agents also send `PostToolBatch` with their agent id (82 here).
- `capture-live.mjs` follows one run while it runs and writes the same kind of fixture plus `ticks.json`: how many whole lines each file held, and how many hook events had arrived, at each moment something changed. It keeps no copies, because the files only grow. Each moment is stamped after its reads, so it can be a poll stale and never early. **Not yet run on a real run.**
- `capture-live-rehearsal.mjs` replays the w3 fixture at sixty times its pace with the capture watching. 11-22-26, four runs. The first failed one check: 2 of 49 tick counts ran ahead of what was on disk, because a moment was stamped before its reads. With that fixed, three runs passed every check: what was captured was the fixture again, the ticks only grew, 15 half-written lines were caught, and no tick ran ahead.

**Not seen:** the capture on a real run; a run whose files do anything but grow; how long after an agent's stop its result line is written (the capture prints it).

## mock-shots.mjs

`node scripts/probes/mock-shots.mjs [name prefix ...]`. Stills of the first-minute mock (`docs/proposals/run-opening/`, not committed) from headless Chrome at 1440 wide, with a throwaway profile under `sandbox/`. Needs the `proposals` server on 7720. Output in `sandbox/run-opening/shots/`. The developer chose from these on 11-22-26.

## hook-latency.mjs

Run 11-22-26. How long a hook post waits while the inbox reads a large session. The w3 fixture laid out as a session and grown to 100.1 MB over its 15 agent transcripts (each agent's lines repeated with new reply ids and about 1.2 KB of padding), an inbox on port 0 with the journal in memory, and from a second thread three stream clients that fetch the inbox and the session once per burst of messages, 200 hook posts over ten seconds, and a reply appended to two of the session's files every 250 ms.

- The first figure came 421 ms after the first fetch, after 111 opens and 100.1 MB read in steps of at most 1 MB.
- During that read: 7 posts, median 3 ms, 95th and worst 12.2 ms. After it: 193 posts, median 0.9 ms, 95th 1.5 ms, worst 7.7 ms. Every post was answered 200.
- The figure the queue reached, 736,925,356 tokens, equalled a whole read of every file after 76 replies had been appended during the run.
- The padding is made up. Real transcripts can carry single lines of several megabytes, which this does not imitate.

## type-widths.mjs

Run 11-22-26 in headless Chrome (a throwaway profile under `sandbox/type-widths/`), with the Marcellus and Spectral latin 400 files the page bundles, from `node_modules/@fontsource`, put into the page as data. Writes `server/test/fixtures/type-widths.json`, which the line's test holds every text box against.

- Marcellus in capitals sets from 0.18 em (the apostrophe) to 1.02 em (M); Spectral from 0.25 to 0.98 em (W), its italic to 0.95 em. Spectral's figures are 0.5 em in every numeral setting tried.
- Among letters, figures and `. , : -` and the middle dot, no pair kerns apart by more than 0.01 em in Marcellus capitals, 0.02 em in Spectral and 0.03 em in its italic. Over all of printable ASCII a pair can reach 0.1 em (`f\`), which no picture's words contain.
- The old estimate, a flat 0.55 em a character in the reading face, set "1m" 24% too narrow and "3.4M" just too narrow, which put one heading's figure over its time.

## What the desktop app's records hold

Read by hand on 11-21-26, never written. One JSON file per session under `%APPDATA%\Claude\claude-code-sessions\<id>\<id>\local_<uuid>.json`, about 160 KB each. The fields the inbox uses:

| Field | Use |
|---|---|
| `sessionId` (`local_<uuid>`) | The link back: `claude://claude.ai/epitaxy/<sessionId>`, the form the app itself hands out |
| `cliSessionId`, `priorCliSessionIds` | Joins the record to a hook's `session_id` |
| `title`, `cwd`, `isArchived` | What the developer sees in the sidebar |
| `lastFocusedAt` | When the session was last on screen. Three sessions shown side by side carried the same value to the second, and a session opened two minutes after it finished showed a value two minutes after its `lastTurnEdgeAt` |

Nothing documents this format. The inbox treats any surprise in it as "nothing known".

## Not probed

- A real session in the desktop app. The docs say the same hook events fire there, and that `permission_prompt` arrives about six seconds into an unanswered prompt. Neither was seen here, because no hook has been installed at user scope yet.
- `Notification`, `StopFailure`, `AskUserQuestion` and `ExitPlanMode` payloads. The reducer follows the documented fields; no real capture backs them.
- A workflow that failed or was killed, and two workflows at once in one session. A workflow left running at `Stop` has since been seen, as `type: "workflow"`: see `workflow-live.mjs` above.
- What the desktop app shows in a session while the inbox is down.
- Opening the `claude://` link from a browser.

## run-look

`node --disable-warning=ExperimentalWarning scripts/probes/run-look.mjs [--port=7721] <folder | project:run>[@speed] ...`, or the `run-look` launch entry. Serves the built page over runs that already happened: a captured run's folder (as `server/test/fixtures/run-w3`), copied under `sandbox/run-look/`, or a run under `~/.claude/projects`, read where it is with its session's events from the live journal. `@speed` replays a run as live, cut at a moving time. Read only. The `project:run` form reads under `~/.claude/projects`, so each use is asked for; as of 11-23-26 it has not been run. The launch entry reads only folders in this repo.

## run-shots

`node scripts/probes/run-shots.mjs <name> <session> [run to open | -] [state[,state...]]`. Stills of the run's sheet from headless Chrome over its debugging port, at 1400 and 375 wide, night and day, with a throwaway profile under `sandbox/`. A state is a press made before the still: a task opened, a face chosen, the figures opened. Needs `run-look` or the demo running; `RUN_LOOK_PORT` says which port. Output in `sandbox/run-look-shots/`. The developer was sent these on 11-23-26.

## reply-repeats.mjs

`node scripts/probes/reply-repeats.mjs`. Asked on 11-23-26 whether the inbox's sums ever bill a reply twice. Reads every transcript under `~/.claude/projects` less the skip list, with the developer's yes of 11-23-26, and keeps of each assistant line its message id, request id and four counts. 6,244 files in 595 sessions, 330,972 assistant lines, 159,849 replies. Output in `sandbox/reply-repeats/out.txt`.

- **Inside one file, the last line of a reply is always its largest.** 29,168 line pairs of one reply disagree on a count, and in no reply is a line before the last larger. So counting a reply by its last line is right. (The w3 fixture showed no disagreeing pair; real transcripts have many.)
- **Inside one session, a reply is in one file.** One reply of 159,849 sat in both a transcript and one of its agents' files: 539,831 tokens, 0.39% of that session. Inside a workflow run, none.
- **Across sessions, 3,278 replies are in more than one session's transcript**, always transcript to transcript, up to four sessions, with the same counts in each: a session resumed or forked carries the earlier replies. 911,838,229 tokens, 2.74% of everything read. The inbox adds each session alone, so such a session's figure includes what the earlier one already counted. Not fixed.
- **Nothing on a copied line says it is a copy.** Every copy carries the session id of the file it is in: of the 3,278 replies, each file names itself. Compared by hand over 7,245 line pairs: the session id always differs, the line's `uuid` and `timestamp` differ in about half, and no field names a session it came from. So one transcript alone cannot tell a carried reply from its own; leaving them out needs the other session's replies.

## wake-usage.mjs

`node --disable-warning=ExperimentalWarning scripts/probes/wake-usage.mjs`. Run 11-23-26. A workflow's wake carries `<usage>` with `<agent_count>`, `<agents_done>`, `<agents_error>`, `<agents_skipped>`, `<agents_empty_result>`, `<subagent_tokens>`, `<tool_uses>`, `<duration_ms>`. This holds `<subagent_tokens>` against the run's own agent transcripts, for the seven workflow wakes in the journal. Output in `sandbox/wake-usage/out.txt`.

- **The vendor's figure is not what was billed.** It matches, to within 1% in six of seven runs, the sum over agents of each agent's last reply alone (input, output, cache read and cache write): what each agent held at its end. The seventh has 23 agent files against an `<agent_count>` of 22 and is 10% under.
- **The run picture's total is 4.4 to 16.5 times the vendor's figure**, because it adds every reply and each reply reads the cache again. Input, output and cache write alone come to 0.7 to 1.25 times the vendor's figure.

## The engine plan's reads, 11-24-26

Slice 0 of `docs/plans/engine/README.md`: the reads that start no vendor's CLI. Four docs pages were fetched as markdown from `https://code.claude.com/docs/en/` (`headless`, `hooks`, `workflows`, `settings`) into `sandbox/engine-plan/docs/`. Claude Code 2.1.311, Codex CLI 0.170.0.

- **`--bare` is not the default for `-p` yet.** The headless page still says it "will become the default for `-p` in a future release", with no date. The installed CLI's help lists `--bare` as a flag to add. The same page says that without it `claude -p` "discovers and loads" hooks, plugins, MCP servers, memory and `CLAUDE.md` "as an interactive session would", and that bare mode "doesn't use your subscription login". Nothing on the page names a flag that keeps the login once bare is the default. So the stop rule is not met today, and the risk stands.
- **A `-p` session runs a project's hooks with no trust prompt.** "A `-p` session shows no workspace trust dialog." A seat started in a repo runs whatever that repo's `.claude/settings.json` says.
- **`--setting-sources`** is in the CLI's help ("Comma-separated list of setting sources to load (user, project, local)") and not on the four pages fetched. That `project` alone leaves out a user-scope hook is a reading of the help, not checked by a run.
- **The vendor's replay rule, in its words** (workflows page, "Which agents run again"): the run is replayed "in the order agents start". A completed agent returns its saved result, until "the first agent whose prompt differs from the previous run"; that one "runs again, and so does every agent after it, even ones that completed". A failed agent runs again, and so does every agent started after it. An agent still running when the run was stopped "starts over". A relaunch is refused while agents of the stopped run have not exited. Before 2.1.305 completed agents inside `pipeline()` or `parallel()` could run again on an unedited script. `Date.now()`, `Math.random()` and a bare `new Date()` throw inside a script.
- **A used-up window does not pause a `-p` run.** The pause that waits for the reset holds only in an interactive terminal session or a local session started in the desktop app's Code tab: "A run doesn't pause in non-interactive mode with `claude -p`". There the agent fails. The headless page's stream gives an `api_retry` system event with `attempt`, `max_retries`, `retry_delay_ms`, `error_status` and an `error` category, `rate_limit` among them; `StopFailure` carries the same categories. What the final result line holds when a subscription window is used up was not seen.
- **The vendor's own wait goes stale on sleep.** The hooks page lists `quota_auto_resume_stale`: a limit that reset while the computer slept more than about 30 minutes waits for a key press.
- **A stop as a deferred tool call is documented** (hooks page, "Defer a tool call for later"). A `PreToolUse` hook returns `permissionDecision: "defer"`; under `-p` the turn ends with `stop_reason: "tool_deferred"` and a `deferred_tool_use` of `id`, `name` and `input`; a later `--resume` runs the hook again, which answers `allow` (with `updatedInput`), `deny`, or `defer` once more. Honoured only under `-p` and only when the turn makes a single tool call; with several at once it is ignored with a warning. A resume does not restore the permission mode. A prompt sent with the resume makes Claude answer without the tool's result.
- **Neither CLI is a shim here.** `claude.exe` under `~/.local/bin`, `codex.exe` under Codex's own package folder. Both start with no shell.
- **Codex's limits, the exact fields** (`scripts/probes/codex-room.mjs`, read only): in a session's rollout file, lines whose `payload` has `rate_limits`: `primary` and `secondary`, each `used_percent`, `window_minutes` (300 and 10080) and `resets_at` in seconds; `plan_type`; `credits`; `rate_limit_reached_type`. They are written during a turn, so they are as old as the last Codex turn on the machine: the newest file was 22 minutes old when read, the one before it 19 hours. `codex exec --json` does not print them; only the rollout file has them.
- **What one review cost Codex's plan.** One read-only `codex exec` at high effort over this plan (784,062 input tokens of which 710,784 cached, 6,678 output) moved the five-hour figure from 0 to 11 percent and the weekly one from 76 to 78.
- **The kit against the lessons, by search and not by a full read.** The task script gives each reviewing and checking seat a scratch folder by label and tells it to write nowhere else; the implementer's prompt names no scratch folder. Nothing checks which files a commit added. The clean tree is checked by the implementer itself, which costs an agent; the args builder only warns. A wave refuses a relative task-script path before anything runs. The checker's results are `verified` (the check ran), `failed` or `needsJudgment`, each with the command as evidence. The history of the earlier build was not read.

Not done here: the three probes that start a vendor's CLI (the launch as it will be made, ending the engine under a running seat, resuming a finished seat).

## The engine plan's three paid probes, 11-24-26

Slice 0, probes 1, 5 and 6. Seats: Claude on Haiku with no effort level, Codex on `gpt-6-luna` at low. Seven short Claude calls and five short Codex calls in all. Raw output under `sandbox/engine-plan/`.

**`engine-launch.mjs`: the launch as it will be made.** The spike's two-agent example, inbox up, then the inbox's journal read for what the seats sent.

- Both seats ran on the machine's own logins with no shell and the cleaned environment: 12 s, both right. Claude lean: 9,273 tokens of cache write, $0.0023 at list price. Codex: 34,266 input of which 16,896 cached, so 17,370 not cached, reported once on `turn.completed` with no time on it; no price reported. (Corrected 11-24-26: this line first gave 17,370 as the whole input. The probe prints the spike's figure, which is already the remainder.)
- **A lean Claude seat sends the inbox nothing.** 0 events from either seat. `--setting-sources project` does leave out the user-scope hooks.
- **Control, `--default-context`:** the Claude seat sent `UserPromptSubmit`, `PostToolBatch` twice, `Stop` and `SessionEnd`, under the session id the engine itself chose for it. So the id is known before the seat starts. It also carried 122,513 tokens of cache write against 9,273, and cost $0.0248: about eleven times the lean seat.
- **A Codex seat sends the inbox nothing either way.** No hook path exists for it.

**`engine-orphans.mjs`: does a seat outlive its engine?** One Haiku seat told to run `sleep 150`, then the engine process ended alone.

- With the seat at work the tree under the engine was `claude.exe`, under it `bash.exe`, `bash.exe` and a `conhost.exe`.
- **The seat died with its engine; its command did not.** Four seconds after the engine was ended, `claude.exe` was gone and both `bash.exe` and their `conhost.exe` were still running: 3 of 6.
- **A tree kill on the seat's id cannot reach them,** because the seat is no longer there to walk from. They were ended one id at a time, from the list taken while the seat was alive. Windows keeps a dead parent's id on its children, so they can also be found as processes whose parent id is the seat's.
- The probe watched for a process named `sleep` and never saw one: the command ran inside `bash.exe`. It waited its full 90 s and then went on; the tree it printed is the tree with the command running.

**`engine-resume.mjs`: a finished seat, resumed.** The two finished seats from the launch probe, through the spike's own seats.

- **Both resume and remember.** Each gave back the number from its earlier turn, under the same session id. Claude 2 s, Codex 4 s.
- **Two resumes at once: Codex refuses the second, Claude takes both.** Codex: "thread-store conflict: thread ... already has an active writer", exit 1, in under a second, and the other went through. Claude ran both to the end under the one id, with no refusal and no warning. What the session's transcript holds afterwards was not looked at.

After all of it Codex's weekly figure still read 78 percent.

## engine-inbox.mjs, 11-24-26

An engine run seen through a real inbox with nothing paid. The engine's runtime runs in a process of its own (`engine-inbox-child.mjs`) over a seat that starts nothing; the inbox is on a spare port with its own data folder under `sandbox/engine-inbox/`. No vendor's CLI, never 7717 or 7718, never `data/`.

- **Inbox up.** The row was "builder at work" 383 ms after the run began, "checker at work" at 881 ms, ended at 1,628 ms: each within one post of the line that said so. A script with no reader ended as "The script returned", under recent.
- **Inbox off.** The run was made with nothing listening; its posts were lost and the run was not held up. The inbox, started 1.5 s after the run's last line, had the row at once, with the first and last times of the journal itself.
- **The engine killed** (its process ended by the probe with a seat at work). The row said "Not running: the engine stopped without ending this run" 59 s after the kill, with the seat named as one that may still be running. A second run on that checkout stopped at precondition: held by a run that is not running, not taken over. `clear` listed the open call and ended nothing; `clear --release` released; the next run went through.
- **Hook answer time with a run being read.** 200 hook posts, each beside a post to read a run whose journal had just grown by 100 lines of 1.5 KB (20,001 lines, 32 MB): median 6.6 ms, 95th 24 ms, worst 26.5 ms, and the inbox held every line. The first build parsed the whole journal on every look and gave a median of 76 ms; the read now costs what is new, in one write to the journal, at most 500 lines a turn.
- Not shown: a real seat, a real vendor's process left behind, the page, the real data folder. The "seat" is a promise that never resolves, so nothing was actually left running.

## stream-usage.mjs, 11-24-26

`node scripts/probes/stream-usage.mjs [events.jsonl ...]`. Asked before slice 1's task 4: does a Claude seat's `stream-json` output carry per-reply counts as a transcript does. Reads the five Claude seat captures from slice 0 under `sandbox/engine-plan/`; starts nothing. Output in `sandbox/stream-usage/out.txt`.

- **Same shape as a transcript.** Each `assistant` line has `timestamp`, `message.id` and `message.usage` with the four counts, one line per content block, several lines per reply.
- **Input, cache read and cache write are exact.** Summed over each reply's last line, they equal the seat's `result` line in all five.
- **Output is not.** Each line holds the output count as it stood when that block began, and no later line for the reply follows. The two seats that thought: 30 of 708 and 11 of 519. The three that did not: equal, at 3 tokens each. So the stream cannot draw output over time; only the `result` line has it, once, at the end.
- Not looked at: the seat's own transcript, which the reply-repeats probe found always ends a reply on its largest line; `--include-partial-messages`, which the engine does not pass.
- Ruled by the developer, 11-24: a Claude seat's output is drawn at its end ("Output at agent's end").

## engine-launch-fixture.mjs, 11-24-26

`node scripts/probes/engine-launch-fixture.mjs`. Makes `server/test/fixtures/engine-launch/` from the launch probe's raw output: the Claude seat's assistant lines (time, reply id, model, usage) and result line (usage, per-model usage, price, refusals), and the Codex seat's `turn.completed` line. No text, no tool input, no path. Both sides' tests read it.

## journal-waits.mjs, 12-14-26

`node scripts/probes/journal-waits.mjs`. Asked when the developer pointed at the journal as data: where does the time go. Reads the inbox's journal, counts only. Run over 11-21-26 to 12-14-26: 116 sessions, 1,885 turns.

- **Agents wait longer than they work.** 87.9 hours of turns; 166.9 hours finished with nothing running, until the next typed prompt (waits under four hours only: a longer one is a night away). An upper figure: the inbox is started by hand, and a prompt it missed makes a wait look longer.
- **The time is in the tail.** The median wait is 2.2 minutes. The 188 waits of ten minutes or more are 22 percent of the waits and 86 percent of the waiting time.
- **A fifth of the waits end in a go-ahead.** 175 of 840 were ended by 80 characters or less that only let work go on: a yes (72), "push" or "open a PR" (51), "commit" (26), "merged" (26). 22.1 hours waited for them.
- **The queue is deep when it is deep.** Other sessions waiting when one was answered: median 0, 14 at the ninetieth percentile, 18 at most.
- **Claude's usage limit is a hook event.** `StopFailure` with `error: "rate_limit"`: 14 main turns (47 with subagents). Prompted again after a median of 22 minutes, 22.9 hours at most, one never.
- **An engine run that stopped waited to be started again.** 12 ended, none complete; 9 were started again in the same checkout after a median of 9.8 minutes, 3.8 hours at most.
- **Half the prompts are not typed.** Typed 1,146; a subagent's hand-back 284, a background task's wake 244, another session's message 204, the app's note that a started session ended a turn 171.
- Not looked at: what was asked in the long waits; tokens; anything from before the store's 30 day prune.

## window-costs.mjs, 12-14-26

`node scripts/probes/window-costs.mjs`. Asked by the developer: can the engine get right up to each usage window and never hit one. Reads every registered run's kept output, counts only. 83 calls in 13 runs, 53 on Claude and 30 on Codex.

- **Claude's windows are in its own stream.** Every one of the 53 Claude calls carried `rate_limit_event` lines: `rate_limit_info.unifiedWindows.five_hour` and `seven_day`, each `utilization` from 0 to 1 and `resetsAt` in seconds. One line a call at the median, ten at most. The engine plan had this as "no known signal".
- **What one Claude call moved the five-hour window** (whole points): Haiku 0; Opus low and medium 1, 2 at most; Sonnet low 1; Sonnet medium 2, with one implementer of 14. The weekly window stood at 71 to 76 percent all day.
- **What one Codex session moved its five-hour window,** from Codex's own rollout files that day (38 sessions, 698 figures): 4 points at the median, 21 at the ninetieth percentile, 46 at most. The weekly went from 0 to 36 in the day. Four Codex seats ran at once across three runs; one call was refused for usage.
- **Context is not near its edge.** The largest single reply's input, Claude: 14,210 tokens at the median, 170,261 at most, against a window the result line gives as 1,000,000.
- Not looked at: Codex's context (its stream gives totals, not a reply's input); what an interactive session costs a window; any plan but the two on this machine.

## records-writers.mjs, 12-14-26

`node scripts/probes/records-writers.mjs [--writers 8] [--rows 500] [--size 2000]`. Asked before the records file was built: do several writer processes at once lose anything in one SQLite file in WAL mode, on this machine. Prints the SQLite version `node:sqlite` carries and whether FTS5 is in it, then runs 8 processes that each append 500 rows of 2,000 characters through the package's own `open` and `add` (one transaction a row, the full-text index kept up by a trigger), and prints rows landed, failed writes and milliseconds. The file lands under `sandbox/records-writers/`.

- **SQLite 3.53.4, FTS5 present.** The same as the hand run earlier that day.
- **Nothing is lost, but a hard burst is slow and not clean.** With the file's own 10 second wait for a lock: 3,988 and 3,989 of 4,000 rows landed in two runs, 12 and 11 writes failed with "database is locked", 58.8 and 59.0 seconds. A failed write is an error the writer sees; no row is half written. The hand run of that day was 4,000 of 4,000 in about 8.2 seconds; how it wrote is not recorded, so the gap is not explained beyond this: one writer alone does 1,000 of these rows in 1.7 seconds, 4 at once take 7.5 seconds for 2,000, 8 at once 45 to 59 seconds for 4,000. The wait is what grows, not the work.
- **The cause is how SQLite waits.** Its wait for a lock sleeps longer and longer between tries, so a crowd of writers sleeps while the lock sits free. Taking the write lock with tries of 1 to 4 milliseconds apart (what `records/src/records.ts` does now) gave 4,000, 4,000 and 3,998 of 4,000 rows over three runs, 1, 0 and 2 failed writes, 30.6 to 31.5 seconds. Three runs with the same tries and `synchronous = normal` were 22 to 23 seconds; that setting was not kept, because a power cut could then lose the last writes of a file that is the only copy.
- **What still fails is a writer starved for the whole 10 seconds.** A process that has just committed asks again at once and wins before a sleeping one wakes. The probe writes in a tight loop, which six sessions writing a plan now and then never do; the writers test (6 processes, 50 entries each, no pause) lands all 300.
- **A second measure the same day did not find the 59 seconds.** A reviewer ran the file's own wait again: 3,994 and 3,996 of 4,000 rows, 6 and 4 failed, 31.9 and 29.3 seconds, the same total time as the short tries (about 7.3 ms a write either way). So the short tries buy fairness, not speed: fewer writers starved, the slowest write 7.5 to 10 seconds against 11.
- Not looked at: a network drive, or a file on a different disk from the temp folder; a writer killed in the middle of a write.

## merge-waits.mjs, 12-14-26

How long a pull request waited between opened and merged, in three repositories the developer merges by hand. Read with `gh pr list`; nothing paid.

| Repository | Merged | Median | p90 | Most in a day | Not on the main branch |
|---|---|---|---|---|---|
| mardiGras (11-24 to 12-15) | 98 | 20.0 min | 113 min | 19 | 7 |
| queryModule (09-25 to 12-09) | 352 | 15.3 min | 99 min | 62 | 2 |
| birchdesignlab (08-03 to 12-07) | 150 | 6.6 min | 100 min | 18 | 2 |

What that settled:

- **The merge is quick while the developer is there.** Half are merged within 7 to 20 minutes, so starting the next wave before the merge gains little then. The long tail (one in ten waits over an hour and a half) is the time away.
- **Stacking is rare.** 11 of 600 pull requests were opened on another branch.
- **The developer is the gate many times a day:** up to 62 merges in one.

## run-ends.mjs, 12-16-26

`node scripts/probes/run-ends.mjs [<data folder>] [--also <folder>]...`. Asked before `conductor/src/runs.ts`: what does a run leave that says how it ended? Reads, and writes nothing: the registrations under `<data>/engine-runs`, each registered run folder's `result.json` and `journal.jsonl`, and the same of every run folder found under each `--also` folder (a folder holding a `journal.jsonl` whose `run_start` names a `runId`). Prints the distinct shapes (key names and value kinds) with counts, and how many run folders are gone. Run against the main checkout's `data` with `--also` on its `sandbox/engine-inbox`, `sandbox/engine-plan`, `sandbox/demo-data` and the server's `engine-run` fixture; the raw output is `sandbox/conductor-1a/run-ends.out`.

- **Every registered run folder is gone.** 14 registrations (the plan said 13), all from 12-14-26, all one shape, `{ runId, runDir, repo, lock }`, `lock` always named, and none of the 14 lock files is still there (`engine-locks` is empty). Their `runDir`s were inside the mardiGras worktrees (`pages-a`, `-b`, `-c`, `sweep-tour`), removed after the waves. So on this machine a registration says a run existed and for which folder, and nothing about how it ended. The conductor must treat the folder's absence as "not known", which is the normal case here and not a fault.
- **Run ids** are `en_` + `Date.now()` in base 36 (8 characters) + 8 hex, in all 14: the id says when the run was made, so newest first needs no file.
- **`repo` is the worked folder's own top, not the main checkout's**: 7 runs under `mardiGras-pages-a`, 2 under `-b`, 2 under `-c`, 3 under `mardiGras-sweep-tour`. A wave run in a worktree is registered under the worktree.
- **The shapes of what a run folder holds come from the 17 engine run folders found elsewhere** (older probe runs and fixtures, none a mardiGras wave). `run_start`: `{ argsFile, cap, cwd, pid, runId, script, scriptHash, seatMap, seq, t, type }` (13) or without `argsFile`, `pid`, `scriptHash`, `seatMap` (4, from before those were kept). `run_end`: `{ how, seq, t, type }` (11, `how: "returned"`) or with the kit's reading, `{ how, next, outcome, seq, t, type }` (1, `outcome: { what: "complete", questions, escalated, parked, head }`, `next: "nothing"`); one run ended `how: "precondition"`. 5 of 17 have no `run_end` at all (killed, or journals cut for a test). No journal ended on a torn line. All 17 have `seq` on every line.
- **Not found on this machine: a `result.json` of a wave that stopped or parked.** The 9 that exist are a smoke script's list of strings. `runs.ts` reads a stopped run's questions from `stop.questions` (a wave) or `questions` (a task) as `engine/src/continue.ts` does, and its tests say that shape is from the engine's source, not from a captured folder. To close this, the first real wave run after this probe should be run through it again.
- **No way to tell a run that died from one still going except its owner.** A journal with no `run_end` is both; the pid in `run_start` (and the lock, while it exists) is what is left to ask.

## wave-costs.mjs, 12-16-26

`node scripts/probes/wave-costs.mjs [<data folder>] [--also <folder>]...`. Asked before `conductor/src/forecast.ts`: what does a task of a wave cost in calls, minutes and window points? Reads, and writes nothing: the registrations under `<data>/engine-runs`, and each run folder's `journal.jsonl` (calls from `agent_reserved` and `agent_end`, minutes from `ms` and from `run_start` to the last line), its args file for the task count, and each call's kept `events.jsonl` for Claude's five-hour figure. Run on the main checkout's `data` with the same `--also` folders as run-ends.mjs; raw output `sandbox/conductor-1a/wave-costs.out`.

- **No real wave can be measured.** All 14 registered run folders are gone (as run-ends.mjs found). The 17 run folders found elsewhere are 16 probe, smoke and fixture runs, 1 of them the inbox's made-up demo wave (10 calls, none that took time), and none holds a readable task count or a kept event stream. So there is no per task figure and no window figure from a run folder: the count of runs behind them is 0.
- **What the costs table uses instead** (`conductor/src/costs.ts`, every figure with its source string). Window points per call: window-costs.mjs, 12-14-26, 83 calls in 13 runs (Claude 2 at the median and 14 at most for Sonnet medium; Codex 4 at the median and 21 at the ninetieth percentile, from one day of 38 sessions). Merge wait: merge-waits.mjs, 12-14-26, median 15.3 minutes (queryModule, 352 pull requests; mardiGras 20.0 from 98; birchdesignlab 6.6 from 150; 600 in all, three repositories).
- **Calls and minutes per task are a rough division, and the weakest figures.** queryModule's recorded waves ran 15 to 69 agents and 44 to 120 minutes, but how many tasks each held was not recorded. The Portal waves (ROADMAP.md, 71 agents, seven tasks, about 6 to 7.4 hours) give about 10 calls and 55 to 63 minutes a task at the top. The table says 5 to 10 calls and 15 to 55 minutes a task: the high end is the Portal figure, the low end a guess. Two waves back the high end, none back the low.
- **To close this,** run the probe again after the first real wave run whose folder is kept (the engine's `--run-dir` outside a worktree that is removed), and replace the guessed low end.

## signin-status.mjs, 12-17-26

`node scripts/probes/signin-status.mjs` runs two free checks with a ten-second timeout each. Only status fields and known status lines survive redaction in `sandbox/probes/signin-status/<vendor>.txt`. Add `--empty` for separate `<vendor>-empty.txt` captures using a fresh config folder without signing anyone out. Here the bundled Codex CLI needed its directory on PATH and `CODEX_HOME` set to the user's `.codex` for the normal capture.

- `claude auth status` exited 1 both times. Stdout was JSON with `"loggedIn": false`, stderr empty. No signed-in Claude session was available. The [Claude Code CLI reference](https://code.claude.com/docs/en/cli-reference) documents JSON and exit 0 when signed in, 1 when signed out.
- `codex login status` exited 0 with `Logged in using ChatGPT` on stderr after two redacted lines. With the empty home it exited 1 with `Not logged in` on stderr. Stdout was empty both times. The [Codex CLI reference](https://developers.openai.com/codex/cli/reference/#codex-login) documents exit 0 for an active login. Without a resolvable home we also saw exit 1 with diagnostics, so that code alone cannot identify a signed-out account.

## two-results.mjs (#74)

One `claude -p` call on Haiku, made as the engine's Claude seat makes it, asked to start a command in the background and answer at once. Run 12-18-26 with Claude Code 2.1.331, about $0.002.

- **Two `result` events came for one call.** The first answers the prompt (`result_index` 0, no `origin`). When the background command ended, Claude Code woke the seat for one more turn and it wrote a second (`result_index` 1, `origin: { kind: "task-notification" }`). Same session.
- **Each result's `modelUsage` and `total_cost_usd` are the call's so far; its `usage` is that turn's.** So the last result's `modelUsage` is the whole call's.
- The engine now keeps every result's text, in order, as the call's answer; a schema call takes the last result that is not a follow-up; the call's journal line says how many answers came. The stream, scrubbed, is `engine/test/fixtures/claude/two-results.jsonl`.

## live-windows.mjs (#73)

Can each CLI say where its windows stand without a paid call? Run 12-18-26, Codex CLI 0.177.4, Claude Code 2.1.331. Nothing was paid for.

- **Codex: yes.** `codex app-server` speaks JSON-RPC on stdio. After `initialize`, `account/rateLimits/read` answered in 0.6 s with `rateLimits.primary` and `.secondary` (`usedPercent`, `windowDurationMins`, `resetsAt` in seconds), the same figures `room` showed. `account/usage/read` gives daily token totals and a lifetime total. The server exits when its input closes, before it answers, so the read needs the conversation held open. Not seen yet: whether it reflects a limit reset at once.
- **Claude: `claude auth status` names no window.** The account read Claude Code's `/usage` makes (`GET api.anthropic.com/api/oauth/usage`, the user's token as bearer) answered 429 twice, with `retry-after: 3518`. Its shape is not known yet.

## codex-lean.mjs (#99)

What a lean Codex seat saves: two `codex exec --json` calls on one short prompt, made with the engine's own arguments (`codexArgs`), one with the lean flags (`--ignore-user-config`, `--disable` for `plugins`, `apps`, `multi_agent`, `computer_use`, `browser_use`) and one without, each read-only on this repo or on `--repo`. The prompt asks the seat to quote its AGENTS.md's first line without reading a file, so the reply says whether a lean seat still has the project's instructions. It records each call's first `turn.completed` `input_tokens` and its reply. Without `--yes` it prints the two command lines and starts nothing; with it, it is paid. Raw output and `summary.json` go to `sandbox/codex-lean/`.

**Run 12-18-26** (Codex 0.177.4, `gpt-6.3-astra` low, `--repo C:/git/mardiGras`, about 5 s each, no command run by either):

- Lean: 9,979 input tokens (8,320 cached), and the AGENTS.md first line quoted.
- Default: 12,890 input tokens (0 cached), the same line quoted.
- So lean saves about 23 percent on the first turn, and `--ignore-user-config` keeps the project's AGENTS.md.

The figures are in the comment above `LEAN` in `engine/src/seats/codex.ts`.

## codex-refusal.mjs (#106, #99)

What Codex says when its sandbox refuses a command: one lean `codex exec --json` call, read-only, in a fresh git repo under `sandbox/codex-refusal/`, asked to write a file with one shell command. `--read` asks for `git status` instead; `--default` runs without the lean flags. Records the stream's tool items and, from the session's rollout under `$CODEX_HOME/sessions`, the line kinds and any line naming a denial. Paid: one call. `gpt-6-luna` unless `--model`.

**Run 12-18-26** (Codex 0.177.4, `gpt-6.3-astra` low; the default model was changed to luna afterwards):

- **Lean, before the fix:** both the write and `git status` were rejected before they started ("blocked by policy"), and the `--json` stream had no tool item at all. `--ignore-user-config` had dropped the config's `[windows] sandbox = "elevated"`, and without it Codex on Windows runs no command. Output kept in `sandbox/codex-refusal/lean-nosandbox/` and `lean-read-nosandbox/`.
- **Default, and lean after carrying `windows.sandbox` over:** `git status` ran (`command_execution`, completed, exit 0). The write ran and Windows denied it: `command_execution`, `failed`, exit 1, "Access to the path ... is denied".
- **For #106:** neither the stream nor the rollout marks a sandbox refusal apart from any command that exits non-zero. The rollout gives only the error text. So Codex's refused count stays null, and the books say "not reported".

## codex-threads.mjs (inbox: threads opened by hand)

What a Codex thread opened in the desktop app writes to its rollout, for the inbox's reading of it (`server/src/codex.ts`). Read only, over every rollout under `$CODEX_HOME/sessions`. Those files hold private work, so it prints and writes (`sandbox/codex-threads/summary.json`) keys, value types, counts and a few fixed enum values, never a text, title, path, name or id. Nothing is paid for.

**Run 12-22-26** (218 rollouts: 11 threads of Codex Desktop 0.173.0-alpha to 0.179.0, 6 spawned threads, 58 guardians, 143 `codex exec` lanes, none from the terminal):

- **Sources:** `vscode` (a thread) 11, `exec` 143, `subagent.other:guardian` 58, `subagent.thread_spawn` 6. No thread has a `parent_thread_id`; every spawned one does.
- **Copied history:** 3 of 6 spawned threads start with a copy of their parent's lines (200 or more, with the parent's `session_meta` second and a `turn_aborted` in each). `subagent_history_start_ordinal` is a number on exactly those 3.
- **Turns:** all 73 thread turns open with `task_started` and then a `UserMessage` item. No spawned turn has a `UserMessage`. 70 completed, 3 stopped (`turn_aborted`, reason `interrupted`, always in an open turn).
- **Errors:** `task_complete.error` was an object `{codex_error_info, message}` with a string message in 3 guardian turns, and never seen elsewhere.
- **Questions:** 24 items with a `questions` array in threads (25 calls of `request_user_input_async`), 6 in lanes, none in spawned threads; `delivery` is `async`; a question is `{title, options}`, options an array of strings or null. 16 got a reply in the same turn; 3 an ordinary message in the same turn; 5 were open when the turn ended and the next word was a later turn's. No two stood at once.
- **A reply** is a `UserMessage` whose text is `<send_user_message_question_reply>`, a JSON array of `{questionItemId, question, answer}`, and the closing tag. **`questionItemId` is not the item's id:** it is itself a JSON array, `["request_user_input_async", <item id>, <question index>]`, and all 16 named the latest item's id this way.
- **Items:** `CommandExecution` always has `parsed_cmd[0].cmd` (3,889 of 3,889). `FileChange.changes` is an object. `SubAgentActivity.kind` is `started`, `interacted` or `completed`. `UserMessage.content` parts are `text` and `local_image`; 10 start with `# Files mentioned by the user`, each with `## My request`.
- **Tokens:** `total_tokens` equals `input_tokens + output_tokens` in all 6,888 `token_count` lines with an `info`.
- **Silence:** the longest between two of these facts in an open turn was 203 s in a thread and 251 s in a spawned one (396 s in a lane).
- **File times:** the modified time was more than 5 minutes behind the last line in 7 of 11 threads, 21 of 143 lanes, 5 of 6 spawned and 28 of 58 guardians (at most 836 minutes); the change time was never a minute behind.
- **Zero today:** questions in spawned threads, thread turns whose `approvals_reviewer` is `user`, threads from the terminal.

## wire-probe.mjs

Run 12-22-26 on Windows 11 with Claude Code 2.1.331 and Codex 0.177.4. It asks what each vendor tells a local MCP server about the session that calls it, and how a message from outside reaches a session. The [wire](../../wire/README.md) leans on the answers.

| Run | Paid | What it does |
|---|---|---|
| `claude` | one Haiku turn | An MCP tool call in a throwaway project, with http hooks that answer two events with context |
| `codex` | one gpt-6-luna turn at low effort, maybe a second | An MCP tool call under `codex exec`, a project `.codex/hooks.json`, then `codex queue` to that thread |

Claude Code:

- **C1.** A stdio MCP server's own environment has `CLAUDE_CODE_SESSION_ID`, the value hooks carry as `session_id`. The server's working folder is the session's.
- **C2.** Every `tools/call` carries `params._meta["claudecode/toolUseId"]`. The `PreToolUse` hook for that call carries the same `tool_use_id`, plus `session_id` and `mcp_server`.
- **C3.** The server's `instructions` (from `initialize`) reach the model.
- **C4.** An http hook's reply `{"hookSpecificOutput":{"hookEventName":...,"additionalContext":"..."}}` reaches the model on `UserPromptSubmit` and on `PostToolUse`.

Codex:

- **X1.** The server's environment has nothing that names the thread. Every `tools/call` carries `params._meta["x-codex-turn-metadata"]` with `thread_id`, `session_id`, `turn_id`, `model`, `thread_source`, `turn_trigger` and `workspaces` (an object keyed by folder). `params._meta.threadId` is the same id.
- **X2.** The server's `instructions` reach the model.
- **X3.** Under `approval_policy="never"` a call is refused ("MCP tool call requires approval, but approval policy is never") unless the server has `default_tools_approval_mode="approve"` in its `mcp_servers.<name>` table.
- **X4.** `codex queue --thread <id> --message <text>` stores a message for a thread and prints its id. `--resume` needs a local daemon. With none, nothing runs and the message waits.
- **X5.** A project `.codex/hooks.json` in Claude Code's shape did not fire under `codex exec`, even with `--dangerously-bypass-hook-trust`. Codex hooks stay with [#104](https://github.com/BirchDesignLab/centimanus/issues/104).

The tests in `wire/test/mcp.test.ts` use the `_meta` shapes of C2 and X1 with made-up ids. Raw output goes under `sandbox/wire-probe/`.

## wire-install-probe.mjs

`node scripts/probes/wire-install-probe.mjs`. Free: no model is asked anything. It asks what the [wire's installer](../../wire/README.md#install) leans on. Both programs are started with `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and the home folder set to throwaway folders under `sandbox/wire-install-probe/`, so the machine's own are not read or written; the folders are removed at the end.

The run of 12-22-26 on Windows 11 with Claude Code 2.1.331 and Codex 0.177.4:

| Asked | Exit | First line, or what matters |
|---|---|---|
| `claude mcp get`, nothing configured | 1 | `No MCP server named "centimanus". Run \`claude mcp add\` to add one.` |
| `claude mcp get`, others configured | 1 | `No MCP server named "centimanus". Configured servers: ...` |
| `claude mcp add --scope user` | 0 | `Added stdio MCP server centimanus with command: ... to user config` |
| the same again | 1 | `MCP server centimanus already exists in user config` |
| `claude mcp get`, present | 0 | `Scope: User config (...)`, `Status: ✔ Connected` or `✘ Failed to connect` with an `Issue:` line, `Command:`, `Args:` joined by spaces with no quoting. It starts the server to test it |
| `claude mcp get`, local and user scope both | 0 | only the local one is shown |
| `claude mcp remove --scope user` | 0 | `Removed MCP server centimanus from user config` |
| the same with none there | 1 | `No MCP server named "centimanus" in user scope` |
| `claude mcp get`, damaged `.claude.json` | 1 | `Claude configuration file at <dir> is corrupted: ...` |
| `codex mcp list`, a `config.toml` with our table | 0 | the server is listed, `enabled` |

With `CLAUDE_CONFIG_DIR` set, the user-scope server is written to `$CLAUDE_CONFIG_DIR/.claude.json`. The stand-in in `wire/test/install.test.ts` speaks these words.

## wire-live.mjs

`node scripts/probes/wire-live.mjs`. **Paid:** one Haiku turn of about a dozen small steps and one gpt-6-luna turn at low effort.

It runs the [wire](../../wire/README.md) with both vendors' real clients at once. Each starts the wire's own MCP server with a records file and a data folder under `sandbox/wire-live/`, so the machine's own are not written. The Claude Code session claims a folder, the Codex session asks for the same one, and each sends the other a message. It prints what both answered and the wire's log. Raw output goes under `sandbox/wire-live/`.

The run of 12-22-26: a Claude Code session on Haiku claimed a folder, a Codex session on gpt-6-luna was told who held it, each said one thing to the other and heard the other, and both exited 0 in 30 seconds with six rows in the log. It was made before the review's fixes to the wire and has not been run since.

## codex-threads-start.mjs (inbox: a cold start on real rollouts)

Starts the inbox on its own port with a throwaway journal and lets it read every real Codex rollout for the first time. Meanwhile it posts to the hook address every 20 ms and reads the inbox twice a second. It prints counts and times only, never a title, a text, a path, a name or an id, and removes the journal at the end. It writes nothing to Codex's folder.

```
node scripts/probes/codex-threads-start.mjs [seconds] [port]
```

The run of 12-22-26 (Windows 11, about 220 rollouts, the largest 44 MB):

- **Hook address:** 1,271 posts in 40 s, none failed. Median 1.1 ms, 99th 18 ms, worst 75.5 ms.
- **Rows:** none at 0.1 s, 9 at 0.6 s, 14 at 2.2 s and no change after. 6 in "your move", 1 working, 3 recent, 4 quiet, none in "needs you".
- A row appeared only once its rollout had been read to the end, so no stale question showed during the read.

## compare-watch.mjs

Measure save bursts, quiet periods and how many saves a fixed sampling interval could fold together. With `--capture`, count [compare](../../compare/README.md) units between captures and against the first capture, then check which changed files had matching notifications.

```
node --disable-warning=ExperimentalWarning scripts/probes/compare-watch.mjs --root <dir> --out <dir> [--for <minutes, default 240>] [--exclude <name>]...
node --disable-warning=ExperimentalWarning scripts/probes/compare-watch.mjs --root <dir> --out <dir> --capture [--every <seconds, default 120>] [--quiet <seconds, default 5>] [--min-gap <seconds, default 15>]
```

Choose a new output folder outside the watched folder and its Git folders. Make the file `<out>/stop` or press Ctrl-C to end early. The probe starts no vendor, reads no session records, installs or calls no hook, writes no project file content, runs no check and opens no network connection.

- **Metadata only** is the default. The listener lists directories and observes names, sizes and modification times. Git supplies tracked paths and ignored folders. The probe opens no project file for content, creates no store and discards the ID salt at exit.
- **Content capture** keeps full copies in `data/compare-2/<key>/store.git`, including untracked files that pass the filters. The salt stays in `data/salt`. Private `data/capture.json` holds the exact `exclude` array passed to each scan, including escaped names. Preserve those patterns when reopening the store. Protect the entire output folder and delete it when finished. The three logs and console output use salted IDs. The private Git store necessarily contains names and bytes.
- **Opening the store** with compare: beside it, `data/compare-2/<key>/state.json` is what `pin` and `now` would have written, with the watched folder's path in it. The start is the first capture, the finish the newest that landed, and it left out what the watch left out. While the watch runs, each capture that lands moves the finish. With `CENTIMANUS_DATA` set to `<out>/data`, `npm run compare -- chain --root <watched folder>` lists the captures. `now` adds one of its own to the store. `run` needs a recipe whose `capture.exclude` holds exactly the patterns in `data/capture.json`. `pin` is refused there: `data/compare-2/<key>/watch.json` marks the store as the watch's, since a capture that left out other things would show files nobody touched as deleted and added. To pin by hand, set `CENTIMANUS_DATA` to another folder. In the same way the watch takes no capture in a store that `pin` already started.

### Listening and scheduling

Windows and macOS use a single recursive listener at the root so a handle below a directory cannot block a rename. Other platforms use per-directory listeners. The probe refuses to start if Git cannot supply the initial policy or the root listener cannot open.

Skip Git metadata, directories ignored by Git and literal names supplied by `--exclude` at any depth. The built-in names are `node_modules`, `dist`, `build`, `.next`, `coverage`, `.turbo` and `out`. Git checks the directory itself. A folder containing only ignored files can still receive a tracked or unignored file. Tracked files take priority for both listening and capture. Individual ignored files outside an ignored directory can still generate events.

With per-directory listeners, the probe inventories files already present when a new listener opens. Stale handles close even when Git cannot refresh the policy. An outage schedules one reconciliation. A failing listener retries after 1, 2, 4, 8 and 16 seconds and then stays unavailable for that gap. A successful recovery prompts a fresh look.

With capture enabled, a qualifying save starts the quiet countdown. Nameless callbacks, listening gaps, watcher errors, failed captures and worker loss also schedule a look. Each increments a counter. A landed capture clears only the signals already present when requested. New signals stay pending. A burst waits for quiet or twice the quiet period from its first signal, capped at 15 seconds, whichever comes first. The minimum gap, an active capture and dispatch latency can delay the actual start. Each start resets the periodic timer. Busy ticks are logged and skipped. A capture taking over 10 seconds or over a quarter of the current minimum gap doubles that gap up to 15 minutes.

At stop the listener drains an active attempt, closes and takes one final look if saves or uncertainty remain. This bypasses the minimum gap. Check the ending row for `lastCapture` and remaining uncertainty even on exit 0. Changes after listeners close have no notification coverage.

### Limits

- Native recursive delivery includes ignored traffic before callback filtering. Build output can still flood the queue. A missing name schedules reconciliation but reveals neither the originating file nor any intermediate bytes. A directory move can arrive without individual file events. A reported directory rename or the disappearance of a known folder prompts a look without adding a file save.
- With per-directory listeners a large tree can stall callbacks during discovery or refresh. On one Windows trial of this fallback, about 5,000 directories took two seconds to start and roughly half a second to rescan. That trial used the earlier per-directory implementation.
- With `core.splitIndex`, Git's listing can update a shared index file's modification time. Its contents stay unchanged. Compare's own listing has the same limit.
- A persistently failing capture can be retried every minimum gap. Slow captures increase that gap. A missed save or a whole series of overwritten states may be unrecoverable.

### Output format 2

- `events.jsonl` groups repeated callbacks per path within 50 ms, flushing at attempt boundaries. Each row carries `at` (epoch ms), kind, ID or `unnamed`, raw count, first and last callback sequences and monotonic times. Sequence numbers include filtered callbacks. An `inventory` row has `raw: 0` and null sequence bounds. Its timestamp is when the file was discovered. A qualifying save has an ID and no `same` flag. File metadata alone can miss a same-length rewrite with a restored timestamp.
- `watch.jsonl` starts with `type: "run"`, `version: 2`, versions and settings. Join a request to its terminal result by `attempt`. Only results carry the zero-based `look`. Check `capture` (landed, failed, unknown), `analysis` (ok, failed, not-run) and `status` separately. A partial result can have a durable commit with no unit counts. A request with no result is unresolved. A landed result has full commit, parent and tree IDs. The first parent is null. Equal trees can have different commits.
- Times pair UTC with monotonic milliseconds for request, timer due, each scan, ref update and completion. Scan retries start at zero. Ref times bracket the Git command. Gaps record discovery and recovery, so their duration is a lower bound. Check worker restarts, skipped ticks and uncertainty before interpreting a quiet period.
- Each `coverage` row represents a changed ID, with eligibility, named callback and save counts, sequence bounds and `onlyInScan`. The window spans the previous landed request through this result, including both endpoints' scans. Windows overlap. A match cannot identify a particular write. `unseen` counts eligible changed paths with zero qualifying saves. Excluded and uncertain paths stay separate. `coverageMissing` means the path list could not be recovered.
- `summary.json` separates observed counts, inferences and limits. Check write failures, omissions, gaps and failed attempts. A `report-error` after a result preserves the result and increments `observed.captures.reportingFailures`. Two equal scans cannot establish that an edit is complete. The probe cannot establish authorship.

**Reading earlier runs.** Headerless v1 logs have a tree prefix, a per-look boolean warning and no attempt or scan records. Keep their original analyzer. For v2 join to `refs/captures/head` by full commit ID. The header lists excluded name IDs. Early v2 stores lack `data/capture.json`. Stores made before compare kept its state there have no `state.json`, and compare's commands refuse them. No recipe is generated. Event extensions are omitted because they can contain private names.

Each capture is compare's own `capture`, told to the probe through its observer, so the two cannot drift.

Run the probe tests separately with `node --disable-warning=ExperimentalWarning --test scripts/probes/compare-watch.test.mjs`. They use throwaway repositories.

## compare-older-store.mjs

Writes `compare/test/older-store.json`, the small store that the tests of older stores put on the disk. It takes compare's code from a commit (`5b8fe3a`, or `--commit`), the last whose locks were folders, and has that code make a start, two captures and a run in a throwaway folder. The folders of this machine are written as `<store>`, `<data>`, `<root>` and `<node>`. The tests hold only what that commit made: run it again only to change what the store holds.

## compare-web-build.mjs

Installed packages and a build in [compare](../../compare/README.md), on this repository's own interface: the real `npm ci --ignore-scripts --offline` once, the real build in each of the four cells, and a check that reads the built bundle alone. Each of the two planted edits passes by itself; together the styles ask for a font weight the bundle has no face for. It prints the table it expects first, then the run's table, the lines of `executions.jsonl` and how long the install, each copy and each build took.

```
node scripts/probes/compare-web-build.mjs
```

It works in a throwaway copy of what is committed and downloads nothing. With a cold npm cache the install fails, and that is what it reports. Not part of `npm test`.

## records-turns.mjs, 12-23-26

`node scripts/probes/records-turns.mjs <records/src folder> <writers> <rows> <hold ms> [trials]`. Asked after a CI run in which two of six writers gave up on the records file with "database is locked": do writers that write in a loop take turns when each write is slow? Starts real processes together, each writing through records' own code with every write held open for the time named, and prints the turns the rows came in, the longest wait of each writer and who gave up. Name an older copy of `records/src` to see what it did.

- **Before, they did not.** Six writers of 50 rows, each write held 45 ms: 4 turns for the rows that landed, and two of the six gave up after ten seconds with nothing written, in all six trials. The one that had just written asked again at once and won, while the others slept between tries.
- **Now they do.** A connection that has held the file 40 ms in writes close together stays away about two ticks of the clock before its next one. The same six: 295 to 299 turns for 300 rows and a longest wait of 1.2 to 2.2 seconds in three trials on a quiet machine. Eight writers: 2.7 to 3.8 seconds.
- **The longest wait has no bound.** SQLite keeps no queue, so who gets in is chance. On a busy machine one trial reached 9.2 of the ten seconds. Nobody gave up in any trial.
- **What it costs.** One writer alone with 500 rows in a loop takes 2.0 to 2.6 seconds, against 1.3 to 1.5 before. A command that writes once pays nothing.

## conduct-quoting.mjs

`node scripts/probes/conduct-quoting.mjs <before | after> <powershell | bash>`. Asked on 12-30-26 before a page starts a step: what a program gets when a command the conductor prints is pasted into a shell. Each word of `conductor/test/nasty.ts` goes through the real `npm run` with a script that prints its arguments, so nothing is started. Output in `sandbox/quoting/`.

- **Run on Windows PowerShell 5.1.26100, Git Bash and npm 11.19.1.** PowerShell 7 was not on the machine.
- **npm's PowerShell script reads the typed line again**, so quote marks decide what arrives. `1,2` arrives whole and `1.0,2.0` arrives as `1,2`; `-x.y` arrives as two words; a `"` inside quotes is lost.
- **Git Bash rewrites a word that starts with a slash** (`/foo` arrives as `C:/Program Files/Git/foo`), quoted or not.

## claude-env-scrub.mjs (#108), 12-30-26

`node --disable-warning=ExperimentalWarning scripts/probes/claude-env-scrub.mjs --go`. Asked: does `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` keep `CLAUDE_CODE_OAUTH_TOKEN` from the shell of a Claude call? It starts the installed Claude Code twice, without the variable and with it, with the engine's own arguments for a seat, a made-up token and a made-up model on 127.0.0.1. It pays for nothing, and does nothing without `--go`. Claude Code 2.1.331 on Windows:

| | the shell said | permission mode in `init` |
| --- | --- | --- |
| without it | `PROBE_CONTROL yes`, `CLAUDE_CODE_OAUTH_TOKEN no` | `auto` |
| with it | `PROBE_CONTROL yes`, `CLAUDE_CODE_OAUTH_TOKEN no` | `default` |

- **It makes no difference for this name.** The shell has no token either way. Every request to the model did carry it.
- **It takes the permission mode away.** `--permission-mode auto` was asked for in both. A seat at `default` has nobody to ask, so the engine does not set it.
- **Not looked at:** hooks, tool servers, other credentials, other versions, macOS and Linux.

## go-real-engine.mjs, 12-30-26

`node --disable-warning=ExperimentalWarning scripts/probes/go-real-engine.mjs --go`. Asked: do the server's look and go (`server/src/go.ts`) work with the real engine? The tests use a stand-in for it. In a throwaway repository with a bare one as its origin, and a data folder of its own, the real `engine folder` makes a step's folder, the real `brief --show` on Codex gives a look and a ticket, and the go starts the real engine, which is made to refuse: the brief is changed and the tree is left unclean first. It pays for nothing, asks Codex for its sign-in and its windows, and does nothing without `--go`.

- **The look did not work when this was first run.** A started engine printed the look's object on standard error, so the server could not read it. No test saw it, since each took what the engine said through a seam. Fixed: a test now starts the engine as a process.
- **With that fixed in a throwaway copy, the rest held:** the folder was made from `origin/main`, the look gave a ticket, the changed brief was refused by `--expect` in the detached process, the ticket was good once, and a stop of a run that is not there was refused. Nothing was paid.
- **Run again with the fix committed:** the look gave its ticket in 2 s, the changed brief and the unclean tree were refused in the detached process, and the same ticket posted again was answered "this was started once already".
- **A wave, with `--kit <the kit's folder> --profile <name>`:** the real sdd-kit (1.7.26) was put in the step's folder and a wave of one task looked at in 3 s, every seat named. The folder's tree stayed clean, and a second look said the same launch. No wave was started.
- **A start that goes through, with `--paid codex` and `--paid claude`, 12-31-26, Windows 11:** both work under an engine that is its own process with no console. Each brief was read-only with a cap of 1. The go named the run after 2 s (Codex, gpt-6-luna at low effort) and 3.5 s (Claude, Haiku, with the small Haiku call before it that the look had told of), the same ticket posted again was answered with that run, and both runs ended complete with the answer asked for and a clean tree.
- **Not looked at:** a real wave from the page, a writable brief, a start while the server is restarted, macOS and Linux.

## worktree-links.mjs, 12-31-26

`node scripts/probes/worktree-links.mjs`. Asked: how does git take a link to a folder in a worktree (#53), as a junction and as a true symlink? In throwaway repositories under `sandbox/`, each with ignored folders and a worktree with links to them, one at the top and one a folder down. It pays for nothing. Windows 11 with Developer Mode on, git 2.53.0.windows.2:

| | junction | true symlink |
| --- | --- | --- |
| `git worktree remove` | **deletes** what is behind it | keeps it |
| `git worktree remove --force` | **deletes** what is behind it | keeps it |
| `git clean -fdx` in the worktree | keeps it | keeps it |
| rule `node_modules/` | matches, the tree is clean | does not match: `?? node_modules` |
| rule `node_modules` | matches | matches |
| `ls-files --others` | lists the files behind it | lists the link alone |

- Each removal ended with 0 and said nothing, also the ones that deleted.
- The true symlink did the same with `core.symlinks` set to false.
- So `folder` makes a true symlink and never a junction, and puts its exact path into `info/exclude` where no rule matches it.
- **Node shows the two alike** (`lstat` and `readlink`, Node 24.22.1), so a link that was there already is not known to be either.
- **Not looked at:** macOS and Linux, other git versions, Windows without Developer Mode.

## kit-decide.mjs, 12-31-26

Do decisions given with `engine continue --decide` settle a stop in the kit's own scripts, and at which stops? The task and the wave script of sdd-kit (tare 1.7.26) are run with made-up agents. Free: no model, no git.

- **At `ruler-review` they do, for a task and for a wave's task:** with each escalated item decided and an earlier answer kept, the run completes and the ruler is not asked again.
- **At `fixer-r<n>` what the run left does not say what is open:** a finding parked before the round and the one open in it stand in one `parked` list. So no decision is taken there; the answer is written into the args.
- **Not looked at:** `ruler-concerns`, real agents.

## review-real-kit.mjs, 12-31-26

Runs a wave with `--then pr` whose review is the kit's real `branch-review.js` (0.2.1), with fake seats. The kit is not in this repo, so its folder is named. It starts no vendor's program, pushes nothing and pays for nothing.

- **The reviewer and the re-reviewer were the vendor that did not build, and the fix was the builder's**: with Claude building, `claude-only`, Codex building in a linked worktree, and a map where Codex implements and Claude fixes. The head checks, the ruler and the progress check were Claude's.
- **2 calls when it approved at once, 6 with one fix.** The ruler, a seventh, was not asked: no finding was contested.
- **What was pushed** was the commit the re-review approved, by its sha.
- **Not looked at:** real seats, so also not whether Codex's sandbox lets the fix of a linked worktree be committed (`codex-worktree-commit.mjs` is about that).
