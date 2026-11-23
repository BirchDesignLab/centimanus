# run-live

A real workflow run of this repo (`wf_4642ebf4-2d0`), captured while it ran by `scripts/probes/capture-live.mjs` and scrubbed by the same allowlist as `run-w3` (see that folder's README for what each file keeps). Do not edit by hand.

`ticks.json` is what makes it a capture: `ticks` lists each moment something changed, as `{ at, files: { name: [whole lines, 1 if a half-written line trailed them] }, hooks: n }`, only what changed since the tick before. The run's files only grow, so the inputs as they stood at a tick are each file's first `lines` lines and the first `hooks` events of `hooks.json`. `journalSeen` gives, for each line of `journal.jsonl`, when it was first seen, to within `pollMs.journal`. `rewritten` lists any file seen to change other than by growing; it should be empty.
