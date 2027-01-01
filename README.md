<h1 align="center">
  <img src="docs/img/inlay.png" width="100%" alt="Centimanus. One mind. A hundred hands.">
</h1>

<p align="center"><strong>A local inbox and workflow engine for Claude Code and Codex.</strong></p>

<p align="center">
  <a href="#try-it">Run the demo</a> ·
  <a href="docs/tour.md">Take the tour</a> ·
  <a href="docs/architecture.md">Under the hood</a> ·
  <a href="docs/roadmap.md">Roadmap</a> ·
  <a href="docs/README.md">All docs</a>
</p>

**Which agent needs you right now?** Centimanus puts stalled sessions first, shows the decision each one needs and lets you replay the work behind a finished run.

## Fifteen sessions. One push you need to catch.

[![Demo diagram. The checkout agent wants to push a branch. Its original instruction was to stop before anything leaves the machine.](docs/img/inbox.svg)](docs/tour.md#find-the-decision)

You step away. An import fails, a plan comes in for review and an agent asks where to store rate-limit counters. In another terminal, Claude Code is waiting for permission to push a release branch.

**The pending push and your original instruction are in one view.** Check the events behind the request. Make the call in Claude Code. Everything else keeps moving.

## Both tasks finished. What did it take?

[![Diagram of a simulated 24-minute run. Task 4 passes. Task 6 goes through a fix and a second review.](docs/img/run.svg)](docs/tour.md#follow-the-second-review)

In this simulated run, task 4 passed on the first try. Task 6 went back for a fix. **Checking the fix took 22,900 tokens. Writing it took 12,238.** Replay the run to see the review that sent it back.

[The books](docs/tour.md#read-the-books) count cache reads separately. One attempt reported no usage. Centimanus leaves that gap visible.

<details>
<summary><strong>What if you cut the run from ten attempts to nine?</strong></summary>

At 22:24, the fix is in. The next reservation would have paid for Codex to review it. That's the first call the smaller cap would block.

Try the [offline experiment](docs/research.md) with Node 24 from a clone. It uses the demo journal, stops at the first difference and makes no vendor calls.

```sh
node docs/examples/rehearse.mjs 9
```

</details>

## Try it

You'll need **Node.js 24**, npm and Git.

```sh
git clone https://github.com/BirchDesignLab/centimanus.git
cd centimanus
npm ci
npm run build
npm run demo
```

The demo uses sample sessions and a recorded workflow. It needs no vendor login, installs no hooks and makes no paid calls. Room shows read-only sample figures.

With the demo running, open [the waiting push](http://127.0.0.1:7718/#/checkout), [the 90-second replay](http://127.0.0.1:7718/#/replay), [the two-task run](http://127.0.0.1:7718/#/en_demowave1) or [a question on the wire](http://127.0.0.1:7718/#/wire). Press **Ctrl+C** to stop. You can also [walk through the evidence on GitHub](docs/tour.md).

## Run it for real

The inbox is another server, on another port. From this folder, once:

```sh
npm ci
npm run build
npm start
```

Leave it running and open [127.0.0.1:7717](http://127.0.0.1:7717/). One inbox covers every project on the machine, so don't start one for each. After a `git pull`, stop it and run the same three again. [Connect your first session](docs/start.md) says what it reads and how to connect Claude Code.

## Bring your own work

| Goal | Start here |
| --- | --- |
| Find the sessions waiting on you | [Connect the inbox](docs/start.md). Claude Code sends hooks. Centimanus reads recent Codex rollouts from disk: `codex exec` runs and threads you open in the Codex desktop app. Terminal Codex sessions aren't included yet. |
| Give one agent a task | [Run a brief](docs/runs.md). Choose the vendor, permissions and call cap. A writable brief can commit changes. |
| Have one vendor check what the other builds | [A pair](docs/runs.md#let-one-vendor-check-what-the-other-builds). One writes the checks before anything is built, the other builds, and the engine runs them. Its account says what was shown and what is only trusted. |
| Pick up a stopped run | [Continue with an answer](docs/runs.md#answer-a-stop). A new run can reuse matching successful calls from the previous journal. A paired browser can answer it on the page. |
| Keep two agents from overwriting each other's decisions | [Try a concurrent edit](docs/programs.md#let-two-writers-disagree). Both versions survive in SQLite. |
| Find which changes, together, made a check fail | [Compare the versions](compare/README.md). Two sessions and you edit one folder; compare builds neither, A, B and both, and only reads the folder. |
| Know whether a check passes on what is in the folder now, and whether that still holds | [The check](check/README.md). You approve a check once; each run tests one captured version, looks at the folder again and prints a receipt. |
| See which step can start | [Check a program](docs/programs.md). The conductor reads merges, runs and decisions, then prints the next command for you to review. [The inbox draws the same build](web/README.md#builds) and can start a step from a paired browser. |
| Keep two sessions off the same folder, port or GPU | [Join the wire](wire/README.md). Claim before you use it, message the holder, ask you a question. [You install it](wire/README.md#install) in a terminal. |
| See what sessions hold and say, and answer their questions | [The inbox shows the wire](web/README.md#the-wire). Answering there needs the browser paired once, with a key you make in a terminal. The same pairing lets the page start, answer and stop runs. |
| Arrange what you know on a map, or say what a screen should be | [The Atlas page](web/README.md#atlas), at `/?atlas`. Nobody answers [a conversation](talk/README.md) there until you name who in `CENTIMANUS_TALK`. A real model needs a second setting too. |

## What you control

**Observation and execution are separate.** The inbox listens on `127.0.0.1`. Its hook response carries no approval or refusal. From a browser you paired, the page can answer a question on the wire, and start, answer or stop a run. Starting and answering a run are paid: the page shows the launch first and takes one confirm. The engine starts vendor CLIs on your machine using your logins. A run cap counts reserved attempts. Dollar costs vary, and a Claude freshness check can cost extra.

**A local journal can contain private work.** Prompts, paths, commands and replies can be on disk. The real Room panel checks account status and can change shared limits. [See what gets stored and what goes online](docs/architecture.md#where-the-data-goes) before connecting client work.

**You can check the machinery.** [Windows CI](https://github.com/BirchDesignLab/centimanus/actions/workflows/ci.yml) runs the suite twice with different temp paths. No other system is checked. Changes to the rules that classify a session trigger [mutation tests](docs/engineering.md). The back end runs TypeScript directly on Node 24. The interface uses React and Vite.

[Contribute](CONTRIBUTING.md) · [Issues](https://github.com/BirchDesignLab/centimanus/issues) · [Project board](https://github.com/users/BirchDesignLab/projects/9) · [Research proposals](docs/research.md)

**License** · [MIT](LICENSE).
