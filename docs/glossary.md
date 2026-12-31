[Centimanus](../README.md) / [Docs](README.md)

# A short glossary

## At the inbox

| Term | Meaning |
| --- | --- |
| Session | A conversation or execution in a vendor's tool. The [supported sources](roadmap.md#vendor-coverage) differ by vendor. |
| Lane | A separate piece of work, often a manually launched `codex exec`. |
| Thread | A conversation opened in the Codex desktop app. One it starts as its helper is counted on its row. |
| Need | Why a row asks for attention, such as a permission, question, plan, failure or finished turn. |
| Sheet | The detail opened by selecting a row. |
| Trail | The session's events, with filters and access to the journaled payload. |
| Reducer | The pure function that folds one event into the previous session state. |
| Journal | An event history. The inbox keeps one in SQLite and each engine run has its own JSONL file. |
| Books | The attempt-level account of an engine run, including missing reports, cache reads, prices and refusals. |
| Replay | In the browser, moving through recorded history. In the engine, reusing a recorded result during continuation. |

## At launch

| Term | Meaning |
| --- | --- |
| Run | One engine launch with its own ID, folder and journal. |
| Brief | A free-form task supplied as a file or standard input. |
| Wave | A set of numbered tasks from a plan, run through the workflow kit. |
| Kit | Workflow scripts, role definitions and helpers installed in a target repository. [Where it comes from](runs.md#where-a-waves-kit-comes-from). |
| Seat | The vendor, model, effort and permissions assigned to a role. |
| Model tier | A size of model by its job: `probe`, `small`, `build` or `top`. Each vendor says [which model fills it](../engine/README.md#seats). |
| Risk tier | The kit's word for how much care a task gets, set in its args and profile. It names no model. |
| Attempt | One reservation for a seat. A launch failure and its retry can consume two reservations. |
| Cap | Maximum reserved seat attempts in a launch. See [exceptions and costs](runs.md#check-before-spending). |
| Room | Whether the vendor can take another call given usage readings, configured limits, reserves and outstanding calls. |
| Limit | The highest allowed usage reading for a window. |
| Reserve | Percentage points held back per call when deciding whether another call fits. |
| Stop | A run outcome requiring attention. Some stops ask for an answer. |
| Continue | Start a new run that reuses the matching successful prefix of an earlier run. |
| Rework | Fixes and follow-up checks after review, as classified by the [run model](../web/src/run/model.ts). |

## Across runs

| Term | Meaning |
| --- | --- |
| Record | A stored item identified by project, kind and name. Writes append history. |
| Head | A version with no successor. |
| Split | Multiple heads on one versioned record. [Resolve one](programs.md#let-two-writers-disagree) by writing over all current heads. |
| Program | A build's steps and dependencies. The conductor checks them against current evidence. |
| Build | A program as [the inbox draws it](../web/README.md#builds). |
| Step | One part of a program: a wave, a session's brief, or something only you can do. |
| Assignment | A record that says who was offered a step or holds it, so that a second start is withheld. |
| Atlas | The [commands](../atlas/README.md) that follow a piece of work to a result and back, and the [page](../web/README.md#atlas) with a map of your own. |
| Canvas | Where a conversation's design takes shape on the Atlas page. |
| Receipt | What [the check](../check/README.md) says of one run: what came of it, and whether the folder still is what it ran on. |
| Ruling | A recorded human decision that can satisfy a `ruled:` dependency. |
| Probe | A script that captures vendor behavior to check an assumption. |
| Mutant | A deliberate change to a reducer rule that a test should detect. |

## Between sessions

| Term | Meaning |
| --- | --- |
| The wire | The [local bus](../wire/README.md) sessions of both vendors join to see each other, claim shared things and pass messages. |
| Hand | One session of either vendor on the wire, its subagents included. A person at the command line is one too. |
| Claim | A hand's word that a folder, a file or a shared thing is in its use. Another hand that claims it is told it is held. It stops nothing. |
| Refusal | A claim that was turned away because another hand holds the thing. The wire keeps who, from what, by whom and when. |
| Ask | A question a hand puts to the developer. It stays open until it is answered, and the answer waits for the hand's next call. |
| Pairing | Proving once that a browser is the developer's, with a key made by `npm run wire -- pair` in a terminal, so that the inbox page can answer an ask, start, answer and stop runs, say a step done, and rule. |
