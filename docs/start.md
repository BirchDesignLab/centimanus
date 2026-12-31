[Centimanus](../README.md) / [Guides](README.md)

# Connect your first session

You can use the inbox without ever launching an engine run. Pick the source you already use. Setup examples use PowerShell from the Centimanus checkout.

## Start locally

Use Node.js 24, npm and Git. If you already [ran the demo](../README.md#try-it), skip installation and build. Stop the demo with **Ctrl+C**.

```powershell
node --version
npm ci
npm run build
npm start
```

Open [the inbox](http://127.0.0.1:7717/) and [health](http://127.0.0.1:7717/api/health). Expect `ok: true`. Leave the server running. Use a second terminal for the following commands. One inbox covers every project on the machine.

After a `git pull`, stop it with **Ctrl+C** and run `npm ci`, `npm run build` and `npm start` again.

The real inbox follows recent Codex rollout files and looks for optional Claude desktop records by default. The page polls Room, which can query vendor accounts. To exclude either file source, set its variable to an empty string **before** starting the server. This example uses PowerShell 7.5 or later, which preserves empty environment variables.

```powershell
$env:CENTIMANUS_CODEX_DIR = ''
$env:CENTIMANUS_DESKTOP_DIR = ''
npm start
```

These switches affect file discovery. For an account-free walkthrough use `npm run demo`. [See the data boundaries](architecture.md#where-the-data-goes).

## Claude Code

Inspect what would be registered. The printed URL masks the token.

```powershell
npm run hooks -- print
```

If you want hooks across your user account, the next command changes `~/.claude/settings.json`. It preserves other hooks. Check the result before opening a new Claude Code session.

```powershell
npm run hooks -- install
npm run hooks -- status
```

Look for your next ordinary session in **Working**. A tool waiting on permission can move to **Needs you**. Answer in Claude Code. When desktop records are available, **Open in Claude** can take you back there. Vendor activity uses your own plan.

To remove Centimanus hooks, run `npm run hooks -- uninstall`. Stopping the inbox alone leaves the settings installed. Removing hooks leaves the local journal intact.

## Codex

There is no installation step. The server checks recent rollouts on startup and every 15 seconds. It reads those written to in the last 48 hours, from the folders of today and the 30 dates before it under `$CODEX_HOME/sessions`, defaulting to `~/.codex/sessions`. Codex files a thread under the day it was opened.

Look under the repository name for a Codex row. Two kinds get one:

- **A `codex exec` run.** It works until its one task is complete.
- **A thread you open in the Codex desktop app.** It works while a turn runs and is your move when the turn ends. A question Codex asks with its question tool puts it under **Needs you**, and Codex goes on working while it waits. A helper the thread starts gets no row of its own: the thread's row counts it.

A need on a thread stops asking after 24 hours, because a rollout cannot say you read the reply in the Codex app. A rollout also cannot show that a thread is waiting for your approval of a command: after 20 silent minutes in a turn the row says it is not running. Threads started from a terminal and Codex's own approval reviewer aren't shown. [Compare vendor coverage](roadmap.md#vendor-coverage).

## What else is on the page

**Builds** is drawn once the [records](../records/README.md) keep a [program](programs.md). [The wire](../wire/README.md) is drawn once a session has joined it. **Atlas**, in the head of the page, opens [a map of your own](../web/README.md#atlas).

## When a row is missing

| Symptom | Check first | Next action |
| --- | --- | --- |
| You see sample projects | Port 7718 | Switch to [7717](http://127.0.0.1:7717/). |
| Page says the interface isn't built | `web/dist` | Run `npm run build` at the root and reload. |
| No Claude events | `npm run hooks -- status` and `staleToken` in health | Verify the running port and data folder. Reinstall hooks if the URL has changed. |
| Hook answered 200 but nothing appeared | `dropped` and `staleToken` in health | A 200 carries no decision. Check for an outdated token or rejected payload. |
| Missing Codex row | Session type (a terminal session and a helper have no row), when it was opened and last written to, and `CENTIMANUS_CODEX_DIR` | Check the server's startup line and allow one scan. |
| History looks different in a worktree | `data.dir` and `data.why` in health | Compare with `npm run engine -- room`. An explicit `CENTIMANUS_DATA` wins. |
| You need a different port | `CENTIMANUS_PORT` | Set it consistently for the server and hook installer. Reinstall if you use hooks. |

Avoid posting raw health responses, hook URLs or journal excerpts in public issues. They can identify your machine or reveal client work.

[Server reference](../server/README.md) · [Interface and keys](../web/README.md) · [Paid run guide](runs.md)
