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

Open [the inbox](http://127.0.0.1:7717/) and [health](http://127.0.0.1:7717/api/health). Expect `ok: true`. Leave the server running. Use a second terminal for the following commands.

The real inbox follows recent Codex exec files and looks for optional Claude desktop records by default. The page polls Room, which can query vendor accounts. To exclude either file source, set its variable to an empty string **before** starting the server. This example uses PowerShell 7.5 or later, which preserves empty environment variables.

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

There is no installation step. The server checks recent `codex exec` rollouts on startup and every 15 seconds. It looks in today's folder and the two preceding dates under `$CODEX_HOME/sessions`, defaulting to `~/.codex/sessions`.

Look under the repository name for a Codex row. An interactive Codex conversation or a nested subagent won't produce its own row. A completed standalone lane behaves differently from a Claude turn. [Compare vendor coverage](roadmap.md#vendor-coverage).

## When a row is missing

| Symptom | Check first | Next action |
| --- | --- | --- |
| You see sample projects | Port 7718 | Switch to [7717](http://127.0.0.1:7717/). |
| Page says the interface isn't built | `web/dist` | Run `npm run build` at the root and reload. |
| No Claude events | `npm run hooks -- status` and `staleToken` in health | Verify the running port and data folder. Reinstall hooks if the URL has changed. |
| Hook answered 200 but nothing appeared | `dropped` and `staleToken` in health | A 200 carries no decision. Check for an outdated token or rejected payload. |
| Missing Codex row | Session type, date and `CENTIMANUS_CODEX_DIR` | Check the server's startup line and allow one scan. |
| History looks different in a worktree | `data.dir` and `data.why` in health | Compare with `npm run engine -- room`. An explicit `CENTIMANUS_DATA` wins. |
| You need a different port | `CENTIMANUS_PORT` | Set it consistently for the server and hook installer. Reinstall if you use hooks. |

Avoid posting raw health responses, hook URLs or journal excerpts in public issues. They can identify your machine or reveal client work.

[Server reference](../server/README.md) · [Interface and keys](../web/README.md) · [Paid run guide](runs.md)
