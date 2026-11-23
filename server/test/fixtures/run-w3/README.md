# run-w3

A real workflow run of this repo (`wf_5a9bbcc2-452`), scrubbed to an allowlist by `scripts/probes/scrub-run.mjs`. Do not edit by hand: run the script again.

- `journal.jsonl`: the run's own journal. Line types, agent ids renumbered (`a1`, `a2`, ...), labels and phases cut at the first colon and to 32 characters. A result keeps only `status`, `verdict`, `ok`, the one enum of each item of `cases`, `checks`, `verdicts`, `results`, `declined` and `rulings`, and the length of each question list (as that many nulls).
- `agent-<n>.jsonl`: one agent's transcript. Each line's `type` and `timestamp`; on assistant lines `message.id` (renumbered), `message.model` and the four counts of `message.usage`.
- `agent-<n>.meta.json`: `model`.
- `hooks.json`: the session's hook events about this run, each as `{ at, source, event }`, ready for `Store.ingest(event, source, at)`. The run's agents' starts, stops and tool batches; the turn ends that listed a workflow (only the workflow's entry of `background_tasks`); the wake that ended it. The session's other events are left out.

Stand-ins: `{session}` is the session's transcript path without `.jsonl`. Paths after it are as the vendor wrote them, separators included: the wake's `<diagnostics>` names the run's folder with backslashes and then a forward slash. Tags of the wake other than `task-id`, `status` and `diagnostics` read "left out".

No prompt text, no reply text, no real path, no real id.
