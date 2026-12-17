# Words used here

The code, the interface and the docs use these words in one sense each.

| Word | Means |
|---|---|
| **Session** | One agent conversation in a vendor's tool: a Claude Code session, a Codex exec |
| **Lane** | A session doing one piece of a larger job, often started by hand beside others |
| **Seat** | A role in a run (builder, reviewer, fixer) bound to a vendor, model, effort and permission mode |
| **Run** | One start of the engine: a workflow script or a brief, with its own folder and journal |
| **Brief** | A free-form task in a file, run on one seat of either vendor |
| **Wave** | Several of a plan's tasks run back to back in one run |
| **Stop** | A run waiting on the developer: a question, a ruling, a failed check |
| **Continue** | A new run that goes on from one that stopped; calls the earlier run made are answered from its journal and not paid for |
| **Cap** | The most paid calls a run may make |
| **Room** | Whether a vendor's five-hour and weekly windows have space for one more paid call, against their limits |
| **Limit** | How full a window may get before no paid call starts; 90 percent by default, a setting |
| **Journal** | An append-only log of events. The inbox has one; every run has its own |
| **Reducer** | The pure function that folds the inbox's journal into each session's state |
| **Trail** | A session's events as the page shows them, by kind |
| **Record** | A versioned entry in the records store: a plan, ruling, handoff, brief, finding, note or ledger line |
| **Split** | A record two writers wrote over the same version; it stays split until a later write is over both |
| **Program** | A build's steps and what each needs, kept in the records and read by the conductor |
| **Ruling** | The developer's word on a finding or a step, kept as a record |
| **Kit** | The workflow scripts and roles a wave runs, installed into the worked repository |
| **Probe** | A script that captures what a vendor really sends, so the code relies on a capture, not a guess |
| **Mutant** | One rule of the reducer broken on purpose, to prove a test notices |

<!-- TODO: add words as views and pieces land; keep one sense each. -->
