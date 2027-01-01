[Centimanus](../README.md) / [Guides](README.md)

# Would you let this push go through?

Fifteen sessions and two engine runs. The import hit a limit. The search plan is ready. A developer needs to pick a store for the rate limiter. And the checkout branch wants to leave the machine.

![Diagram of the demo inbox. Checkout flow asks to run git push origin release/checkout-3 after being told to stop before anything leaves the machine.](img/inbox.svg)

*Illustrations use the sample events in [demo.mjs](../scripts/demo.mjs) and [demo-engine.mjs](../scripts/demo-engine.mjs). The live interface changes as events arrive. To follow along, [start the demo](../README.md#try-it) and leave its terminal open.*

## Find the decision

Open [Checkout flow, wave 3](http://127.0.0.1:7718/#/checkout). In **Trail**, look for the original prompt and the tool request. The trail opens newest first. Read these three events in time order.

| Time from prompt | Event | What the record says |
| --- | --- | --- |
| 0:00 | `UserPromptSubmit` | Run wave 3. Stop before anything leaves the machine. |
| 34:00 | `PermissionRequest` | Bash wants to run `git push origin release/checkout-3`. |
| 34:06 | `Notification` | Claude still needs permission. |

<details>
<summary><strong>Does that last event mean the branch is on GitHub?</strong></summary>

No. It's evidence of a pending request. Nothing here proves the command ran. For real work, return to the originating session to refuse the push or authorize it after review. Marking a row seen only changes the inbox.

The [hook handler](../server/src/http.ts) returns an empty response. The [reducer](../server/src/reduce.ts) uses the event type to classify the wait. Centimanus hasn't interpreted the sentence as a policy or blocked the command itself.

</details>

Try [Rate limiter rewrite](http://127.0.0.1:7718/#/limiter) next. It needs a choice between Redis, Postgres and memory. Then open [Flaky test hunt](http://127.0.0.1:7718/#/flaky). Its turn ended, but a test watcher is still running. A finished turn and an idle machine are different things.

## Follow the second review

Open [sdd-wave.js](http://127.0.0.1:7718/#/en_demowave1). This is a different project, **field-notes**. The run is complete. Switch from **What it cost** to **As it ran**, then replay it at **Fast**. A 24-minute run takes 20 seconds.

![Elapsed time by task. The gate overlaps the review. After the first review of task 6 fails, a fix and a second review run in sequence.](img/run.svg)

| Pause at | What to look for |
| --- | --- |
| 0:06 | The first attempt to verify the checkout never starts. Its retry succeeds. |
| 7:12 | Task 4's gate and review overlap. Adding their durations would overstate elapsed time. |
| 19:18 | Task 6's gate has passed. The reviewer still says no. |
| 22:24 | The fix is in. Another review starts. |
| 24:00 | Both tasks are done. Open **To look at** for the failed start and two refused tool uses. |

<details>
<summary><strong>Which part of the second round used more tokens?</strong></summary>

The fix used 12,238. Checking it used 22,900. The second review accounts for 65% of the 35,138 tokens spent on rework. To investigate, start with what the reviewer had to read a second time. The count alone can't tell you whether the review was wasteful.

</details>

## Read the books

In **The books**, compare the first two attempts. Then compare what Claude and Codex reported. These are simulated values, useful for checking the arithmetic.

| Measure | Demo value | Interpretation |
| --- | ---: | --- |
| Attempts | 10 | Nine supplied usage. One never started. |
| Recorded tokens | 244,148 | Fresh input, cache writes and output |
| Cache reads | 1,498,182 | Kept separate from the chart area |
| Rework | 35,138 | 14.39% of recorded tokens, rounded to 14% on screen |
| Reported prices | $1.132 | Partial sum. Three attempts with usage supplied no price. |

For the calculation, follow [the engine journal reader](../server/src/engine-run.ts), [the chart model](../web/src/run/model.ts) and [the books](../web/src/run/books.ts). To watch a different run build up in real time, open [Wave 3, replayed at speed](http://127.0.0.1:7718/#/replay). That loop uses a [recorded fixture](../server/test/fixtures/run-w3/README.md), plays for 90 seconds and rests for 20.

## Answer a question the sessions cannot

The demo's sessions are on a made-up [wire](../wire/README.md). Open [the wire](http://127.0.0.1:7718/#/wire). The rate limiter session asks whether to drop an old table. A Codex thread was turned away from `web/checkout` twice and has sent the checkout session a blocking message it has not heard. A blocking message to the docs session says why it sits: that turn is over.

The ask shows a command to copy, since this browser is not paired. In the demo any 32 letters or digits pair, and it prints a set to paste when it starts. Choose an option, which only fills the box, and press **Answer**. The ask reads "not heard yet", and eight seconds later "heard". On a real machine the key comes from `npm run wire -- pair`, and the answer is heard on the session's next call to the wire.

## See what a build waits on

The demo has five made-up builds. Open [the checkout](http://127.0.0.1:7718/#/build/harbor-site/checkout). The sheet says what waits on you and what may start, and draws the steps by what they need. In the paired browser, **Look first** shows a launch and one more click starts it. In the demo a stand-in writes a made-up run of 25 seconds and nothing is paid. The build **search-index** cannot be read, and says why.

## Say what a screen should be

Open [the Atlas page](http://127.0.0.1:7718/?atlas), then **Thread**, and say what you need. A script answers and no model is called. The pieces take shape where the map is, and none is added to your map until you press **Keep**.

**Next** · [Connect your first session](start.md) · [Explore the interface](../web/README.md) · [Run a brief](runs.md)
