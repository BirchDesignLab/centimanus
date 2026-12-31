[Centimanus](../README.md) / [Reference](../docs/README.md)

# The wire

A Claude Code session and a Codex session open in one repository cannot see each other. Neither can see that the other is training on the GPU. The wire is one local bus both join. A session claims a thing before it uses it, is told when another holds it, and can send that one a message or put a question to you.

[Commands](#commands) · [Install](#install) · [The MCP server](#the-mcp-server) · [The model](#the-model) · [Proofs](#guarantees) · [Limits](#limits)

A **hand** is one session of either vendor, its subagents included ([how far that holds for Codex](#limits), and [what a subagent hears](#helpers)). You are a hand too, from the command line. The wire stops nothing: it tells.

## At a glance

| what | where |
| --- | --- |
| The command line | `npm run wire -- <command>` |
| The MCP server | `node wire/src/main.ts mcp`, on standard input and output |
| The log | the records list `machine` / `wire` / `log` (see `records/`), append only |
| Who is here | one small file per hand under `<data>/wire/hands/` |
| The inbox page's pairing | `<data>/page-key.json`, a hash of [the key](#the-inbox-page) |
| The code | `wire/src/` |
| The tests | `wire/test/` |

The wire may import `records/`. It never imports `engine/` or `server/`. Needs Node 24. No dependencies.

A session has the tools once you [install](#install) the server into its client.

## Commands

```
npm run wire -- who
```
The hands here now: handle, project and worktree, what each says it is doing, what it holds, when it was last seen and how many messages wait for it unheard.

```
npm run wire -- claims
```
Every claim that stands, with its holder and reason.

```
npm run wire -- claim <thing>... --for <minutes> [--why <text>] [--in <dir>]
```
Claims a folder, a file or a shared thing. A command has no process to keep a claim, so `--for` is required. A thing another hand holds is answered `HELD`, with who and why. Several things are one [set](#sets-and-folders): all or none.

```
npm run wire -- release <thing>... [--in <dir>] | --all [--force]
```
Gives up your claim. `--force` releases another hand's claim, on your word, and that hand is told. It needs a terminal, as `say` and `answer` do.

```
npm run wire -- say <to> <text> [--re <id>] [--done | --refused] [--blocking] [--file <path>]... [--in <dir>]
```
`to` is a handle such as `claude:7a63`, a hand id, `all`, or `project:<name>`. Only hands that are here now can receive it, except the sender of the message a reply answers. A handle is cut from the start of the session id. A Codex thread id starts with a time, so a Codex handle is cut from its last part, the random one. The options are under [Messages](#messages).

```
npm run wire -- hear [--again | --sent]
```
Your unheard messages. Every command that acts for you (`who`, `claim`, `release`, `say`, `hear`, `ask`, `answer`) also prints them, once, when standard input and standard output are both terminals. Without both, the command does its work, shows no new message, marks none heard and says how many wait: what a session runs through pipes must not tell a sender that you have it. One result is about 12,000 characters at most, its own answer included; it ends with how many messages wait, and `hear` shows those. Each is headed with its number and whose it is: from the developer's command line, from another agent, not the developer, from the wire (a [notice](#messages)), or from a command line with no terminal, not shown to be the developer.

`--again` adds what you heard in the last 24 hours, newest first: a message shown once is gone when a session's context is cut down. It goes by when you heard it, not when it was sent. `--sent` shows what you sent in the last 24 hours and where each stands, and takes no mail.

```
npm run wire -- ask <text>
npm run wire -- asks
npm run wire -- answer <id> <text>
```
Puts a question, lists the open ones, answers one. The answer goes to the hand that asked.

```
npm run wire -- log [--since <id>]
npm run wire -- state [--page]
```
The log as it was written, and everything the wire knows as one JSON object (with `--page`, [what the inbox page is given](#the-inbox-page)). `claims`, `asks`, `log` and `state` take no messages and mark no hand.

```
npm run wire -- pair
npm run wire -- answer --page
npm run wire -- key --page
```
Yours, and the inbox page's. See [The inbox page](#the-inbox-page).

`--as <name>` says which person you are (default `you`). `--json` prints a result as JSON. `--db <file>` names the records file and `--data <dir>` the data folder; without them `CENTIMANUS_RECORDS` and `CENTIMANUS_DATA`, else the machine's own. `--data` takes the records file with it unless one is named. Words that start with `--` go after a bare `--`.

`say`, `answer` and `release --force` speak as you, so they are refused unless standard input and standard output are both terminals. `pair` is refused the same way, and in a Claude Code session's shell too, and then wants the word `pair` typed. `answer --page` asks for the pairing key instead of a terminal, and `key --page` only checks one.

Exit codes: 0 done, 2 refused or wrong usage (the reason on standard error), 3 held.

A held claim looks like this:

```
HELD: C:/work/shop/web/app.ts is not yours. claude:7a63 holds C:/work/shop/web, since 4 min ago.
They are doing: the checkout redesign
Do not go on there. Say something to claude:7a63, or ask the developer.
```

## The inbox page

The inbox server starts the wire as a process to read it and to answer an ask. It never imports it.

**`state --page`** is `state` cut to what a page can hold, as one line of JSON: the hands that are here (no `human:` hand: each command makes one for 30 seconds, though its claims and messages show), every standing claim, and of the last 24 hours at most 100 messages, 50 refusals and 20 answered asks, with at most 50 open asks. `more` says how many of each were left out. Messages that still wait on somebody come first (not heard, left before hearing, or blocking with no done or refused; blocking ones before the rest), then the newest. Refusals are one line per hand, thing and holder, with a count, and the claim that caused it while that stands. An open ask older than a day whose asker is gone is the first left out. It takes no mail and marks no hand.

**`pair`** makes a key that says a browser is yours. It prints the key once, to paste into the page: the pairing field is on the wire's sheet, `http://127.0.0.1:<port>/#/wire` (the port is `CENTIMANUS_PORT`, else 7717), for as long as the browser is unpaired. Pasting is the only way to pair: no address holds the key, so it is not left in a browser's history. Only the key's hash is kept, in `<data>/page-key.json`:

```json
{ "sha256": "<hex>", "made": 1797940800000 }
```

Only the wire checks a key: another part of the inbox asks it with `key --page`. Pairing again ends the key before.

It is refused unless both ends are terminals, and in a Claude Code session's shell. It then says that the key in use ends and asks you to type `pair`; any other line changes nothing. Those are the installer's guards that apply here, not its whole check (`install` is refused from a linked worktree too, `pair` is not). This stops the plain case: a session that just runs the command, in a pseudo-terminal or not, gets no key. It does not stop an agent with a real terminal that types the word.

**`answer --page`** reads `{ "key", "ask", "text" }` and nothing else from standard input, so neither the key nor your words are in an argument. The key is compared in constant time before the records file is opened. A right key answers the ask as `human:you`, as `answer` does, but it takes no mail: nothing waiting for you is marked heard, since the page would not show it, and your next `hear` returns it. It prints `{ "ok": true, "ask": 412 }`, or `{ "ok": false, "error": "...", "key": true or false }` with exit 2, where `key` says it was the key that was refused: a wrong one, or no `page-key.json` at all. A key file that is there and cannot be read (a passing refusal is tried again), or holds no hash, is an error with `key: false`, so the page keeps its key.

**`key --page`** reads `{ "key" }` and nothing else from standard input, and says only whether it is the right one: `{ "ok": true }`, or the same refusals as `answer --page` with exit 2. It opens no records file and makes no hand. The inbox server asks it before it starts, stops or records anything on a browser's word ([Start from the page](../server/README.md#start-from-the-page)).

## Install

```
npm run wire -- print     [--vendor claude|codex]   what install would do, exactly; writes nothing
npm run wire -- status    [--vendor claude|codex]   whether each vendor has it, and which checkout it points at
npm run wire -- install   [--vendor claude|codex]   yours: a terminal on both ends, and you type the word
npm run wire -- uninstall [--vendor claude|codex]   the same
```

No `--vendor` means both. The server is named `centimanus`, so a session's tools are `mcp__centimanus__claim` and the rest. What is registered is `<node> --disable-warning=ExperimentalWarning <main checkout>/wire/src/main.ts mcp`, with the node that ran the command. From a linked worktree `install` is refused, since a worktree goes away.

`install` and `uninstall` first show what `print` shows, then ask you to type `install` or `uninstall`; anything else changes nothing, and no flag skips it. They are refused in a shell that has `CLAUDECODE` or `CLAUDE_CODE_ENTRYPOINT` set, as a Claude Code session's does (if your own terminal has one set, use a terminal that does not). No marker of a Codex session is proved by a capture, so none is checked: the typed word covers the rest. See [the limit](#limits).

`install` changes what every session of both vendors may do without asking, on the whole machine. Run it from the main checkout:

| vendor | what changes | what `uninstall` does |
| --- | --- | --- |
| Claude Code | the server at user scope, by `claude mcp add`; `mcp__centimanus` in `permissions.allow` of `settings.json` under `$CLAUDE_CONFIG_DIR`, else `~/.claude` | `claude mcp remove`, and takes that one entry out |
| Codex | the table `[mcp_servers.centimanus]` at the end of `config.toml` under `$CODEX_HOME`, else `~/.codex`, with `default_tools_approval_mode = "approve"` | removes that table and any table under it |

- `~/.claude.json` is never edited here: the vendor's command does that. `claude` has to be a program on `PATH`; a `.cmd` or `.ps1` shim does not count, and a `node_modules/.bin` folder is passed over (`npm run` puts those first). `print`, `install` and `uninstall` show the full path of the one they start.
- A server already at user scope with the same command and args is left as it is. Another one under this name is shown (scope, command, args), then removed; it is shown again if the add then fails. Its environment variables are not shown.
- Only Claude Code's own "No MCP server named" answer is read as "not there". Any other failure of `claude mcp get` stops with nothing changed. A call that does not answer is followed by another `get`, and what is said is what that found, or that it is not known.
- `claude mcp get` shows one scope: when a local or project server of this name answers in the folder, a user-scope one cannot be seen from there. `install` then adds one if there is none, and otherwise changes nothing and says so.
- Before a file is changed it is copied to `<file>.before-wire-<time>`, and the new one is written beside it, flushed to disk and renamed over it. To undo by hand, put the copy back. The copies are not cleaned up, and they can hold keys and tokens. A write that does not happen leaves none.
- The settings file is rewritten as JSON: every key and entry is kept, with its indent and line endings; other spacing and string escapes may change. A file that is not plain JSON, has a key twice, or holds a number or a key order that a rewrite would change is refused untouched.
- `uninstall` writes nothing when the entry is not there. It takes the entry out whoever wrote it, one you wrote before any `install` too, and drops an `allow` or `permissions` that this leaves empty.
- Everything in `config.toml` outside our table is kept byte for byte. A table written by hand under that name is replaced by `install`; comments above the next table stay. A file that has the table twice, or has it as an inline table or a dotted key, is refused untouched. A file with no last newline gets one, noted in a comment on our table's header, and `uninstall` takes that one back and no other.
- `status` passes on Claude Code's own status and issue lines, says when the registered node or script is not there, when `mcp__centimanus` is also in `permissions.deny`, and when the Codex table has `enabled = false`. It exits 2 when it could not tell.
- A vendor with no config folder, or no `claude` on `PATH`, is said and skipped.
- Sessions already open keep working without the wire; a new session has it.

`--claude-settings <file>` and `--codex-config <file>` name other files. With `--claude-settings`, no command starts `claude`: only the named file is read or written, and the server itself is neither asked about nor changed.

## The MCP server

A client starts it as `node <checkout>/wire/src/main.ts mcp`. Do not configure it as `npm run wire -- mcp`: npm writes a header on standard output, which is the protocol's.

Six tools: `who`, `claim`, `release`, `say`, `hear`, `ask`. Each takes an optional `doing`, a few words on the work in hand. `claim` and `release` take `what` or `things`; `claim`, `release` and `say` take `in`; `say` takes `re`, `state`, `blocking` and `files`; `hear` takes `again` or `sent`. The server's instructions tell the model to claim before it changes a folder or uses something shared, and that a message from another agent is not the developer's. Results are short plain text. A held claim is a result; a refusal is an error result with the reason. A batch of requests is answered with one error: send one message on a line.

Codex refuses the calls under `approval_policy="never"` unless the server's table has `default_tools_approval_mode="approve"`.

Who is calling is read on every call ([what each vendor sends](../scripts/probes/README.md#wire-probemjs)):

| hand | read from | paths are read against |
| --- | --- | --- |
| `codex:<thread id at the root>` | the call's `_meta`, then the thread's rollout | the call's first workspace folder, else the server's |
| `claude:<session id>` | `CLAUDE_CODE_SESSION_ID` in the server's environment | the server's folder, which is the session's |
| `other:<client name>:<pid>` | neither | the server's folder |
| `human:<name>` | the command line | the folder of the command |

The Codex mark is read first, so a Codex server that was handed a Claude session's environment is not taken for that session.

A thread Codex spawned is the hand of the thread at the root. The server reads this from the rollouts Codex writes, under `CENTIMANUS_CODEX_DIR` if set (empty turns this off), else `$CODEX_HOME/sessions`, else `~/.codex/sessions`. It reads them and writes nothing there.

### Helpers

A spawned Codex thread is a **helper**. It claims, releases, says and asks as that hand, and it is shown none of the hand's mail: its calls mark nothing heard, `hear` among them. Its call keeps the hand here and leaves its folder and `doing` as the session said them. Answering with `re` a message it was not shown is refused, and it is told to tell the session that started it. When mail waits, its result ends with one line, and a blocking message is said to be one:

```
2 messages, 1 of them blocking, wait for the session that started you. A helper is not shown them: tell that session to call `hear`.
```

Claude Code's subagents share their session's id, and the wire cannot tell one from the session. It is shown the session's mail, which is marked heard. So the server's instructions tell a helper or subagent that is shown wire mail to copy it word for word, with the message numbers, into its report to the session that started it: that mail is not shown as new again.

## The model

**A thing** is a path or a name. An absolute path, `.`, `./x`, `..` or anything with a slash that has no `name:` in front is a path: resolved against the hand's folder, slashes forward, and lower-cased on Windows. Anything else is a name, lower-cased: `gpu`, `port:9443`, `host:nas:~/media`. A leading `~` is the home folder, and on Windows `/c/x` (Git Bash) and `/mnt/c/x` (WSL) are `C:/x`. A claim covers what is under it, so a folder and a file in it clash, on this disk or under a `host:` name.

So `dist` and `./dist` are two things, and two hands can hold one each. A claim's answer says so, one line under what it came to, held or not:

```
`dist` was taken as a shared name, not as the folder here: `./dist` claims the folder.
claude:7a63 holds the shared name `dist`, which is not C:/git/lab/dist: the two are different things.
```

The first comes with a bare word (no slash, no colon) that, read as a path in the hand's folder (`in` when it is given), is a file or a folder there, or is a path some claim holds. The second comes with a path directly in that folder whose last part some claim holds as a bare word. Each is a hint: nothing is claimed, released or refused by it. One stat looks for each bare word, 8 in a call, under the rules for [a message's files](#messages): a link is not followed, and a network or device path is not asked about. Five lines at most, then a count.

**A claim stands** while its holder is here, or until the time given with `--for` (`forMinutes` for a tool). A command line claim stands by its time alone.

**A hand is here** when its file was touched in the last 30 seconds. The server touches its hands every 10 seconds, and the Claude session named in its environment from its own start, so a restarted server keeps that hand before the first call. Codex shares one server across threads, so a Codex hand that has made no wire call for `CENTIMANUS_WIRE_IDLE_MIN` minutes (default 120) is left to go quiet. A hand file that is there and cannot be opened (another program holds it) is not a gone hand: its claims stand. No hand's file is deleted.

**Making a claim**, so that of any number of hands claiming at once one holds. All of it is one write transaction on the records file, so claims are made one at a time and who is here is read inside it:

```mermaid
flowchart TD
  A["read the log"] --> B{"held by another hand?"}
  B -->|yes| R["write refused, answer HELD"]
  B -->|no| C["write the claim"]
  C --> D["read the log again"]
  D --> E{"a clashing claim with a lower id?"}
  E -->|yes| F["release ours, answer HELD"]
  E -->|no| G["held"]
```

A claim made over the claim of a hand that has gone releases it in the log, so it does not come back beside the new one, and the wire tells that hand. A gone hand that nobody claimed over has its claim again when it returns.

### Sets and folders

`things` takes up to 64 at once, in the one transaction above. If another hand holds anything that clashes with any of them, none is taken, and the answer names the clashes with their holders, 12 at most and then how many more. The lowest-id rule holds for the set as a whole: one thing lost at the second look is the set lost. Things in a claimed set that cover each other are folded to the wider one.

A release does not fold. Each thing named is let go if you hold it, so `./web` and `./web/a.ts`, both claimed, are both released by naming both, and naming `./web` alone leaves the claim on `./web/a.ts`. A thing you hold only through a wider one goes when that one is named too. A set is released whole or not at all: one that is another hand's, or that nobody holds, releases none.

`in` is the folder relative paths are read against, for claims, releases and the files of a message. It is itself read against the hand's folder. A claim's answer always names in full what was claimed. When a relative path comes with no `in` from a main checkout that has linked worktrees (entries in `.git/worktrees`; git is not run), the answer adds `Read against <folder>. If you work in a worktree, name it with "in".`

### Messages

Each message has a number, the id of its row. A reply names it with `re`, which has to be a message sent to the one replying and already shown to it (before that it is refused, saying to call `hear`); with no `to` it goes to that sender, here or not. `state` (`done` or `refused`) goes only with `re`. A sent message stands, for each receiver:

| state | meaning |
| --- | --- |
| `open` | not heard yet |
| `heard` | shown to it |
| `answered` | it replied, with no state |
| `done`, `refused` | it replied so; the last reply that says a state decides, and a plain one after it changes nothing |
| `gone` | it left before hearing it (the developer is never gone: the message waits) |

`blocking` says the sender cannot go on without an answer. Such a message is shown before the others, headed `BLOCKING`. Every result ends with up to two lines when they are true, five names at most and then a count, never a message's text:

```
Not yet heard: #412 by claude:7a63 (4 min)
Still open and blocking: #398 from codex:9f2c
```

The first is your own messages still open after 60 seconds. The second is blocking messages you have heard and not answered with a state.

A **notice** is what the wire itself has to say: that your claim lapsed and another hand took it, or that it was released by force. It is headed `from the wire`, never as the developer's or a hand's; words a hand chose (the name of what it claims) are quoted and said to be that hand's. It is nobody's sent message, so it is not in anyone's `hear --sent` or "Not yet heard", and a reply to it needs a `to`.

A message from a `human:` hand whose command had no terminal on both ends is headed `from a command line with no terminal, as <name>: not shown to be the developer`, and a notice names such a hand the same way.

`files` points at up to 8 files by version. A link (a symlink, or a junction) is not followed: it is recorded as a link and not read. When the message is written the wire records each one's full path, size and the first 12 hex digits of its SHA-256, or why it has none (over 2 MB, missing, not a file, unreadable, a link, a network or device path); the message is sent either way. A bare word here is a file, not a name. The receiver sees `path @ hash (size)` and, looked at again at that moment, `same`, `changed since it was sent` or `gone`. One call looks at 8 files at most, those it sends and those it shows together, a stat being a look, and looks at one path once; past that it says `not looked at again in this result`.

**The log** holds one JSON event per entry: `claim`, `release`, `refused`, `say`, `heard`, `ask`, `answer`. The row's id is the order. The state is a pure fold over it. A row that is not an event is skipped. `say` may carry `re`, `state`, `blocking` and `files`; `heard` marks everything up to `upto`, and `ids` names more above it, since a blocking message goes first.

**Messages** are pull only. A hand hears on its next wire call, and that result carries them. A [helper](#helpers)'s call is not one.

## Guarantees

- Of any number of hands claiming one thing at once, exactly one holds, and so for a folder against a file under it. Proved with eight processes in `wire/test/claim.test.ts`, which also forces the case where another claim lands between the look and the write, and the case where a gone hand comes back while another takes its thing over.
- Of eight processes claiming sets that overlap in one thing, one holds all of its set and the rest hold nothing. A set with a thing another hand holds takes none and names the clashes, 12 and then a count. A release does not fold, and releases all it names or nothing. Proved in `wire/test/claim.test.ts` and `wire/test/sets.test.ts`.
- `in` is what relative paths are read against, on either slash and as Git Bash and WSL spell a drive, and the worktree line comes only when it should. Proved in `wire/test/sets.test.ts` and `wire/test/files.test.ts`.
- Of several processes answering one ask at once, one writes the answer and the others are told it is already answered. Proved with four processes in `wire/test/page.test.ts`.
- A reply names a message sent to the replier and shown to it, each receiver has its own state, a plain reply does not take a state back, `hear --again` goes by when a message was heard, `hear --sent` takes no mail, `--again` writes nothing for what was heard before, a blocking message is shown first and leaves no older one marked heard, and the two closing lines say only what is true. Proved in `wire/test/messages.test.ts`.
- A notice is headed as the wire's own, is in no hand's sent messages, and quotes the words a hand chose. A command line with no terminal is never headed as the developer's. Proved in `wire/test/messages.test.ts` and `wire/test/main.test.ts`.
- A file is recorded as it was when sent and shown as same, changed or gone. One over 2 MB is asked about once and never opened, a link at the end of a path is not followed, one call looks at 8 paths at most and at each once, and a network path is not asked about. Proved in `wire/test/files.test.ts`.
- Rows written before messages had a state fold as they did, and a new field in a wrong shape skips its row. Proved in `wire/test/fold.test.ts`.
- A bare word that is also a file, a folder or a claimed path where the hand works is said to have been taken as a name, and a path whose last part is held as a name is said to be another thing. Neither changes who holds what, a link is not followed and a device path is not looked at. Proved in `wire/test/bare.test.ts`.
- These spellings of one thing come out the same: either slash, a last slash, upper or lower case on Windows, a path written against the hand's folder, a leading `~`, and a Git Bash or WSL drive. Two things clash when either covers the other. Proved in `wire/test/things.test.ts`; [what does not clash](#limits) is under Limits.
- A claim stands by liveness or by its time, a row that is not an event or cannot be folded is skipped, no hand id in a row reaches what every object has, a release row lets everything go only when `all` is exactly `true`, and the same rows, answers and time give the same state. Proved in `wire/test/fold.test.ts`.
- A hand is live for 30 seconds after a touch, an idle Codex hand is left to go quiet, and a hand file that is missing or half written is "not here". Proved in `wire/test/hands.test.ts`.
- A hand whose file cannot be opened keeps its claims. Proved in `wire/test/operations.test.ts`.
- Only you release another hand's claim, and the hand is told. A message is shown once, headed with whose it is. Proved in `wire/test/operations.test.ts`.
- The whole of a result counts toward its 12,000 characters, the answer of a claim included, and a message that does not fit is not marked heard. Proved in `wire/test/sets.test.ts`.
- From the command line, a message is shown and marked heard only with a terminal on both ends. Proved in `wire/test/main.test.ts`.
- `say`, `answer` and `release --force` are refused without a terminal on both ends. Proved in `wire/test/main.test.ts`.
- A spawned Codex thread is the hand of the thread at the root, within [the limit below](#limits). Proved in `wire/test/threads.test.ts` and `wire/test/mcp.test.ts`, on made-up rollouts in the shape of real ones.
- A spawned Codex thread's call takes no mail: nothing is marked heard, it is told how many wait and how many are blocking, and the session that started it is shown them on its next call. Proved in `wire/test/helper-mail.test.ts`.
- A records file that is busy or unreadable is a refusal, never a throw. Proved in `wire/test/operations.test.ts`.
- The MCP server answers every request at once, skips a line that is not JSON, answers a batch with one error, gives a write to a busy records file two seconds before it says so, lives through an unreadable one, writes nothing but protocol lines to standard output and ends when its input ends. Nothing it imports starts a program. Proved in `wire/test/mcp.test.ts`.
- A Claude call and a Codex call are each told apart as above. Proved in `wire/test/mcp.test.ts`, in the shape a probe captured.
- The command line's exit codes hold, and a wrong command line makes no file. Proved in `wire/test/main.test.ts`.
- `wire/src` imports only Node's own modules, `records/` and itself. Proved in `wire/test/boundary.test.ts`.
- The page is given no more than its bounds, unsettled messages before settled ones, how many were left out, and nothing is marked by reading it. Proved in `wire/test/page.test.ts`.
- `pair` is refused without a terminal on both ends, in a Claude Code session's shell, or without `pair` typed, and then writes nothing; its file holds no key; a second `pair` ends the first key. `answer --page` with no key file, a wrong key or other input writes no row and opens no records file, and with the right key answers once and takes no mail. `key --page` checks a key by the same code, and makes nothing. Proved in `wire/test/page.test.ts`.
- `print` writes and starts nothing; `install` and `uninstall` are refused without a terminal on both ends, in a Claude Code session's shell, and without their own word typed, and `install` from a linked worktree. Proved in `wire/test/install.test.ts`.
- A config file is copied before it is changed, and replaced by a flushed file renamed over it; a failed write, a shape not understood, or a file seen to have changed meanwhile leaves it as it is. Proved in `wire/test/install.test.ts`.
- Installing twice leaves one server, one entry and one table; `uninstall` takes out only those, and gives a `config.toml` back byte for byte. Proved in `wire/test/install.test.ts`, on temp files with a stand-in for `claude`.

## Limits

- **The installer was not run against a real `claude` by its tests.** They use a stand-in that says what Claude Code 2.1.331 said on Windows ([the probe](../scripts/probes/README.md#wire-install-probemjs)). Another version may word it otherwise: a `get` that is not understood stops `install` and `uninstall`.
- **A write by another program in the instant between the last look and the rename is lost.** The file is read again before every try, which narrows the gap and cannot close it.
- **It is advice.** Nothing stops a session that does not call it, or that goes on after `HELD`.
- **The pairing key stops a program that only finds the inbox's address.** It does not stop one that drives your own paired browser, reads that browser's storage, replaces the key file or writes a row into the records file: they are all yours to the system.
- **On the inbox page, clicking an ask's option replaces what you had typed**, with no undo.
- **The inbox's tally stops at 50 open asks**, which is all the page is given. The wire's sheet says how many were left out.
- **"Asks you" and the tally can differ.** An ask over a day old whose asker is gone is listed there and not counted.
- **It cannot always tell you from an agent with a shell.** `say`, `answer`, `release --force`, `pair`, `install` and `uninstall` need a terminal on standard input and output, so a command run through pipes is refused. An agent that can type into a real terminal is not stopped by this. `install`, `uninstall` and `pair` also refuse a Claude Code session's shell and ask for a typed word; a session that sets out to get around that can (it can clear the variable, open its own console, edit the code or edit the files itself). The guards stop the plain case. The MCP tools have no `answer`, no force and no install. Without a terminal a command still claims, asks and releases its own, and `hear --again`, `state` and `log` show what was already there to read.
- **Some spellings of one thing do not clash:** `\\?\C:\...`, `file:///C:/...`, a trailing dot (`web.`), a glob (`web/*` against `web/a.ts`), `gpu` against `gpu:0`, a space after a prefix's colon (`port: 9443` against `port:9443`), `..` inside a `host:` name, and 8.3 short names. Name a thing the plain way.
- **A spawned Codex thread is found only through recent rollouts.** A rollout is read only from the three newest day folders, by local date, with a first line under 1 MB. A thread whose own rollout cannot be read is a hand of its own, and its parent's claim is held against it. The server looks again on that thread's later calls, once a second at most; the first call 30 seconds or more after the first look takes one last look, and what that says is kept. What it claimed meanwhile stays with that hand. When a parent's rollout cannot be read, that parent is taken as the root, so a thread two or more levels under an old one can still be another hand. Only five levels up are followed. A thread taken for a hand of its own is shown that hand's mail, not its parent's.
- **A Claude Code subagent can be shown its session's mail.** The two have one session id. Handing it back is asked of the subagent and not enforced.
- **After the machine wakes, every hand looks gone for up to 10 seconds**, until the servers touch again. A claim made in that window releases the sleeper's.
- **`who` lists live hands only**, and only a live hand can be sent a message. A person at the command line is live for 30 seconds after a command: a session reaches you with `ask`.
- **Links and junctions are not followed.** A link to a folder is a thing of its own.
- **A Codex hand's relative path** is read against its first workspace folder, which may not be the folder it works in. Name paths in full.
- **A busy records file costs more than two seconds.** Each write waits up to two seconds, and one call can make several. A new records file held by another process can keep the first call up to ten seconds, the records' own wait.
- **Every operation reads the whole log:** a claim took 8 ms on an empty log, 133 ms at 10,000 rows and 557 ms at 50,000. A claim reads it while it holds the file, so other writers wait that long. Reading from the last seen row is a later change.
- **A result's own answer is never cut.** A claim of many things with long paths, or `who` on a busy machine, can be longer than 12,000 characters alone; messages then wait for `hear`. `hear` shows one message even when it alone is longer, so that it is not stuck.
- **A bare word is a name, with `in` too.** `claim package.json` claims the name; write `./package.json` for the file. In `files` a bare word is a file. The line that says so is only a hint. A name is kept with no folder, so the wire goes by the claiming hand's folder alone: a full path to a folder elsewhere gets no line, and a name meant for one checkout is mentioned to a hand that claims the same-named path in another.
- **The line for a path claimed while a bare name is held is given only when the path is directly in the claiming hand's folder.** A name claim records no folder.
- **A file is read with the wire's own rights.** A session that may not open a file itself can still learn its size and the start of its hash. A mapped network drive cannot be told from a local one and is read as any file, however long it takes. Only a link at the end of a path is refused: a folder on the way that is a link or a junction is followed, to a network path too.
- **A reply counts wherever it is sent.** One sent with `re` and another `to` still sets the state the first sender sees.
- **Nothing expires a blocking message.** It is named until it is answered with a state. A message to you is named as not yet heard until your next command at a terminal.
- **A server started before this version** ignores the new fields, can show a message a newer one already showed, and heads a notice as another agent's, from `wire:wire`.

## Code map

| file | what it does |
| --- | --- |
| `wire/src/things.ts` | What a claim names, and when two clash. Pure. |
| `wire/src/log.ts` | The events, the fold that turns them into the state, and the one append. |
| `wire/src/hands.ts` | Who is here: the hand files, liveness and the idle rule. |
| `wire/src/threads.ts` | The thread at the root of a spawned Codex thread, from its rollouts. |
| `wire/src/files.ts` | What a file was when a message pointed at it, and what it is now. Whether a bare name is also a file or a folder. |
| `wire/src/wire.ts` | The operations, the claim rule and the words results come back in. |
| `wire/src/page.ts` | What the inbox page is given, the pairing key and an answer from the page. |
| `wire/src/mcp.ts` | The MCP server: identity per call, the six tools, the touch timer. |
| `wire/src/install.ts` | Registering the server with each vendor, and taking it out. |
| `wire/src/main.ts` | The command line. |
