[Centimanus](../README.md) / [Reference](../docs/README.md)

# Talk

You say what a screen should be, in plain words, and somebody answers with pieces to put on it. This part has the conversation: it passes your message on, holds the answer to the rules, and keeps every line. It draws nothing, and nothing it passes on is applied until you accept it on the page.

**Nobody answers until you say who.** `CENTIMANUS_TALK` takes one name, or several with commas and no spaces between them. The first is whom a new conversation starts with.

| name | who answers |
| --- | --- |
| not set | Nobody. The page is told so, and no process is started. |
| `offline` | A script. It asks no model and opens no connection, and `offline` is on every line it makes. It knows two requests and says so to any other. |
| `codex` | Codex, but only with a second yes in `CENTIMANUS_TALK_LIVE` as well. A message then leaves this machine, goes to OpenAI on your own sign-in, and uses your Codex allowance. |
| `claude` | Claude, through the installed Claude Code, but only with a second yes in `CENTIMANUS_TALK_LIVE` as well. A message then leaves this machine, goes to Anthropic on a sign-in of its own that you make first ([below](#can-a-conversation-start)), and uses that account's allowance. |

`CENTIMANUS_TALK_LIVE` is the second yes, for each by name: `codex`, `claude` or `codex,claude`. `yes` alone means Codex and nobody else, so whoever says it for one has not said it for two. A name that nobody has is said and starts nothing: in the first setting nobody answers then, and in the second nobody is let through. The yes is held for everybody whose messages leave this machine, in `src/settings.ts` and before the adapter is asked, so an adapter that forgets it sends nothing either.

`CENTIMANUS_TALK_PACE` is the script's wait between two events, in milliseconds (400).

**No conversation with the real Codex or the real Claude has been had yet.** Codex's adapter was written from the schema of version 0.177.4, tested against a stand-in for the program, and run with the program itself against a made-up model ("What Codex can do", below). It refuses any other version.

Claude's is held to the same tests, and was run with the installed Claude Code against a made-up model ([below](#what-claude-can-do)). It refuses any version that was not tested so.

## Can a conversation start?

`GET /api/talk/look?provider=<name>` says, for the one that is named or for the first, what a first message needs, whether it is there, and what would put it right (`src/look.ts`). It is a click, never a poll: neither the state nor a page that is drawn asks for it. It sends no message, starts no thread, holds no call and changes no file. With nobody named, or with the script, it is one line. With Codex it is six, in this order:

| `what` | where it comes from |
| --- | --- |
| `second yes` | `CENTIMANUS_TALK_LIVE`. Yours to give, and nobody else's. A name in it that nobody has is said here. |
| `program` | `codex` in a folder on `PATH`. |
| `version` | `codex --version`, held to the one version the adapter was written for. |
| `sign-in`, `windows`, `one more call` | the engine's `room --json`, as the inbox's Room has it, on the data folder of the conversations. For Codex's figures the engine asks Codex's own app server, and it asks both programs whether you are signed in, on your own sign-ins (`codex login status`, `claude auth status`), whoever the look is at. No model is asked. |

Each is `{ "what", "is", "words", "fix" }`, and `is` is `ready`, `missing` or `not known`. All of it is looked at, so you see everything that is missing at once; what hangs on a missing thing says `Not looked at`. Something that could not be learned is `not known`, never ready and never called missing: a program that is silent, says something else or says too much, or figures of Codex's that are not from just now. `ready` beside the items is true only when all of them are.

**With Claude** it is the same six (`src/look-claude.ts`), and three of them say something else:

- `version` is `claude --version`, held to the versions that were tested.
- `sign-in` is always `not known`, so a look at Claude never says that everything is there. These conversations have a sign-in of their own, in the folder `talk/claude` of the data folder, and the engine knows only your own, which its runs use. `claude auth status` would say it, but no documentation says that it asks nobody, and the vendor's changelog says that it may renew a sign-in as it runs. So nothing asks it of that folder. Of your own sign-in the engine does ask it, for a look as for the inbox's Room. You read the one command that signs in, with that folder in it, for a terminal of your own.
- `windows` is what the last call of these conversations left, with its age. What your engine runs saw is not shown there; `one more call` goes by both ([below](#before-a-message-goes-out)). When the figures are older than `claude.ping-after`, or not there, that is said as `not known`. It does not stop a message, so `one more call` can be `ready` beside it.

It is no promise. A message asks for its own room all the same, and what a look cannot learn for free stands in `unseen`: how it goes with the real model on your own sign-in.

Two looks at once at the same one are one, and no answer is kept. The program has 10 seconds and the engine 40, and what does not answer is ended.

## Several who answer

Each says of itself what it is: its id, its name, whether it is a script or a model, where the text goes, which model is asked for, who gets the text in its own sentences, and what it can (`src/provider.ts`). `propose` is to change the design, `stop` to stop when it is asked to, `resume` to go on with its thread, `account` to see by itself that the account of a thread is still the one that is signed in. What is not said is a no. The page draws from that list and knows nobody by name. Another one needs an adapter, an entry in `KNOWN` (`src/settings.ts`) and a rig in `test/contract.test.ts`, where all of them pass the same tests.

One conversation can have turns with several. A message goes to the one it names, once the answer under way is over, and trying again is for the one that had it. Each has a thread of its own, and nothing that one says touches the thread of another. An id that is not in the list can be read and not sent to.

**What the next one has not seen.** One that answers knows only the turns its own thread has. A turn counts as seen when that thread is known to have it: the provider said that it took the message, or something of an answer came. So does one that went along with a message that it took. So a turn with somebody else is unseen, and so are one that failed before it got there and all that came before a new thread. A message that is tried again after a new thread is in the new one, though it was typed before. A message to one that has not seen every turn before is refused as `unseen turns`, unless the request says three things:

- `include`: which of those turns go along, by name and in their order. `[]` is none. A turn that is not of the conversation, or one twice, is a `bad request`. One that is seen by now is `unseen turns`, for a `preview` too: the list is another one, and the refusal says what would go out with those that are still unseen.
- `unseen`: the very turns that the person was told of. If the list is another by the time the message is there, since something was said or a new thread was asked for in between, it is refused again as `unseen turns`.
- `digest`: what the person was shown, as `preview` gave it: the sha-256, in hex, of who gets the text, where that is, and the text itself. In one form: the JSON list of the id, `at` and `scope` of who answers, a line end, and `shared` as UTF-8. If any of it would be another now, the message is refused as `other text`. That can be a design that changed, a word, a choice of turns, an answer that was tried again since, or another recipient: a yes for one is none for another, though the text is the same.

`preview` gives all of that, and so does each of these refusals, for the request as it was made. Nothing is written or sent by a refused one. A `digest` that is given where every turn was seen is held as well.

**What goes along** is data in `shared`, one line for each turn: what was typed, what was answered as far as it came, who answered, and how that ended. Of a turn that was tried again it is the last answer. What an answer proposed is not repeated, since the design as it is now goes along anyway. Characters that nobody sees, or that turn the direction of a text, are written out there as JSON does it (`\u202e`), so what you read is all there is. Another line names the turns that were left out. The message's line keeps both lists.

**Trying again** sends the text of its message as it was, as long as the same turns are unseen. If others are by then, after a new thread or because what went along did get there, the `retry` line has a text of its own that says so. Of the earlier turns it carries only those that the person let go along with that message, where they are not in the thread. All else in it stays as it was. That text is not shown to you before it goes, since it carries no more than you let go before. The line has it, and the thread shows it afterward. A try that is given what the one before it was given has a line that says nothing of it, so failed tries do not fill the conversation. Where it would be longer than a text may be, the try is refused, and the way on is a new message.

### Where a message goes

The same name can come to stand for another place: another data folder, another home of Codex. So each who answers has a `scope` in the state, 32 characters that say nothing to a person. They are made of its id, `at`, and what it says of itself where `at` is not enough (`src/scope.ts`). For Codex and Claude that is the folder on this machine with their sign-in and their threads, in the one form it has on the disk: `CODEX_HOME` or its default, and `talk/claude` in the data folder. Neither the path nor its hash is shown or given to anybody; only what is made of all three is. After a restart where nothing changed it is the same. A folder that is not there yet, or a link to one that is away, can count as another place than the folder that is there later, and all that comes of it is a refusal or a new thread.

- **A page gives it back** with `start`, `preview`, `send`, `retry` and `new thread`. If messages go somewhere else by now, that is refused as `other provider`, before a line is written or a program is started. Without it, one whose messages leave this machine is not sent to: a page that does not know of it is asked to be loaded again (`start`, `send` and `retry`). For others it can be left out. It is compared once more right before the program is started, since the engine's word may take a while: if the folder came to be another one by then, nothing is started and the answer ends as `place changed`.
- **What is there already is told of, wherever messages go by now.** A message sent again under its id, and a try that is there, are answered with `again: true`, with an old `scope` or none too, and also where the one who had it is not in the list any more. Nothing is sent for it.
- **A thread belongs to where it was made.** Its line keeps the scope of a model. Where that is another one now, or is not there, as in conversations from before, the thread is not gone on with: the next message is in a new one, `preview` says `new`, and every turn is unseen. Nobody has to ask for that. The old thread stays as it is with the vendor. If you go back to the first place, the newest thread counts, which is not of that place, so it is a new one again. A `resumed` line that says no scope, of a thread that had one, is from code of before the scopes: where the thread is is not known from there, so the next message is in a new one. A line that says another scope is damage.
- **A message is tried again only where it was to go.** Elsewhere it is a new message, since what you let go along was for the first place.

### Whose account it is

A folder can be signed in to another account and look the same. So a thread is gone on with like this:

- **Made since the conversations were started:** without a question. Codex still ends it where the sign-in is known to be another one.
- **From before, with one that cannot check it:** you are asked, once for each conversation and each start. `preview` says `account: "not known"` beside `resumed`, and `send` and `retry` are refused as `account not known`. You go on with `goOn: true`, or ask for a new thread. The yes is kept in memory only. Claude is always one of these: nothing that is free and documented says which account is signed in. A script has no account, and nobody is asked.
- **With Codex:** it is asked for the account before each message anyway (`account/read`, over the pipe), and what it says is compared part by part with the thread's line: the kind of sign-in (ChatGPT, an API key, another), the user, and the account they work in.
  - Any part that both have and that differs is another sign-in. The thread is never gone on with there, whatever you said, and the answer ends as `thread moved on`.
  - Both ids are there and all is the same: it is checked, and gone on with.
  - Else it cannot be told. If the line has both ids and Codex does not say them this time, the answer ends as `account not known` before the thread is touched, and when you try again you are asked. If the line has less, as with an API key, you are asked as in the point above.
  - A check that went well ends an earlier yes, and so does an answer that ended as one of these two.

The line keeps the kind as Codex names it, and a hash for each id. No address, name or id is kept or shown. Two API keys look the same here. If a line says nothing of the account, though the thread had one, it is not known from there on. If it says less, what was known still counts. The schema of Codex's version has both ids, and says of the first that it is there "when available". By that schema Codex may also name the account a moment later than it is asked: `account/updated` has a reason for when it has found it out. We ask once, right after the start, so a thread's line may lack the account, or you may be asked though nothing changed. With nobody signed in, the real one gave neither id. **What it gives on a real sign-in was not seen, and the first one is to be looked at for just this.**

## What is shared, and what is kept

For each message the provider is given one text: the label and the key of what you selected, the kept revision of the design, the design itself as you see it with what you did to it by hand, which piece you have picked, and your words. All but your words is data: one line each, before the line that says they are yours, so nothing written in a piece can pass for them (`src/shared.ts`). A design of another project or revision, or with a field that is not known, is refused, and nothing is sent. That exact text is kept as `shared` in the message's line, so you can read back what went out. It can be read before as well: `preview` takes what `send` takes and gives the text made by the same code, writes nothing and asks nobody. The whole of it is at most 300,000 characters (`LONGEST_SHARED`). A longer one is refused as `too much` before anything is written, and nothing is cut: what to leave out is yours to say. Codex also gets our fixed instructions and the description of its one tool (`src/design.ts`), and it remembers its own thread. If it loads instruction files of its own, the conversation says so.

A conversation is one file, `<data>/talk/<conversation>/journal.jsonl`. It is only added to, and a line is written before the page is told of it. What you wait on (a message, a thread, an end) is also flushed to the disk itself before that. A piece of an answer (`event`), a `note`, `stopping` and `cut` are not, so after a power cut a page may have had a few that the file has not. Codex keeps its thread in its own home as well.

## What Codex can do

It can call one tool, `design.propose`, with the operations of the canvas (`../atlas/src/canvas/events.ts`). It has no environment to run anything in, no approvals, a read-only sandbox, no network, an empty folder, and your MCP servers and every tool of its own that we found a switch for are turned off. One has none for this model: `exec`, which runs JavaScript with no files and no network, and can read the time. What it runs is not told here. Anything else Codex asks of us is refused and said. What it refuses the model by itself it does not tell us, so no note says so. If it starts anything else, in whatever thread or turn, it is ended. One of your MCP servers that says it is starting or ready before your message goes out means that the message does not go out, and after that Codex is ended.

The `notify` program in your Codex settings is turned off for these conversations (`notify=[]`), since it may be run after each turn with the text.

These limits hold the model, not the program: `codex` itself runs with your rights.

**What Codex adds to a message by itself:** its own instructions (about 18,000 characters), the descriptions of the tools above, and the `AGENTS.md` of its home, if there is one. A note in the conversation says when it loaded such a file. What it would tell the model of its sandbox, the date and your time zone is turned off. The request around it still has a number that stands for this installation of Codex, the version of Windows, the kind of sandbox and the time.

**What was seen of the real one.** Version 0.177.4 on Windows was run with these settings against a made-up model on the same machine, with a home of its own (`scripts/probes/talk-real-codex.mjs`, which pays for nothing):

- The model was offered `design.propose`, `exec` and the `wait` that goes with it, on the first message and on every one after.
- Asked for a shell, a patch, a tool server or another agent, it did nothing, and no file was written. A patch through `exec` did nothing either. A read from a tool server of its settings, through `exec`, was refused: Codex knew of none by that name. A question what the tool servers have ends the answer, whatever Codex says to it.
- The tool servers and the `notify` program in its settings, and the tool server of a project above its folder, were not started, and that project's instructions were not given to the model. The same home without our settings did all of it, and tried to reach GitHub and OpenAI as well. A skill in its home was not given to the model either; without our settings the model was told of it.
- Text and proposals came through, a stop was confirmed, and a conversation was gone on with after an end, after a stop and after Codex was ended in the middle of an answer.
- It tried to reach nothing but the made-up model, as far as its proxy settings and one look at its connections, during one answer, show.

**What was not:** a message to the real model, a signed-in account and its limits, the connection a signed-in Codex opens as a thread starts, and another system than Windows. Whether Codex looks for skills in the person's own `.agents` folder was not settled: the one made up for the test was not found even without our settings. Which tools there are hangs on what Codex knows of the model, which it may renew from its account.

## What Claude can do

The adapter is `src/claude.ts`. Each answer is one start of the installed Claude Code (`claude -p`, with JSON lines both ways), for `claude-haiku-5-5` at `low`, and it is closed when the answer is over.

It can call the same one tool, over the same pipe, with no process of its own for it. Every tool of Claude Code itself is off. No settings, hooks, skills, instructions, tool servers or memory of yours are read, nothing can be approved, and its folder is an empty one. Settings that an organization put on this machine for everybody still hold, their hooks included: nothing here turns those off. What it begins with is held to that: our one tool, our one tool server, no skill, no plugin but the three that are built into the tested version, nothing to be asked for, the version, the model, and that Anthropic serves it. If anything is other than it was given, the program is ended.

**It is ended as well** when a line of it, of whatever kind, has a tool that is not ours in it: a call, the name of one, the answer of one, a task, a hook or a permission that was refused. A line of a kind that is not known, with none of that in it, is passed over, and a note says so once in an answer. The known kinds are those that were seen and those in the documentation of the Agent SDK. An answer that is over before Claude Code has said what it has is never called whole.

**What is not held:** which sign-in or key it uses. It says where a key is from (`apiKeySource`), but what it says there once it is signed in was never seen. By its documentation one kind of sign-in is kept elsewhere, for the whole machine: a profile, from `ant auth login` or from a Console sign-in without a key. Whether Claude Code would use one here was not looked at.

**That is seen late.** Claude Code says what it has only as it takes the message, a few milliseconds before it asks the model. So where a limit did not hold, you read that the message may have gone out, never that nothing was sent. And ending it takes a moment: after a tool that it was not given, one more request reached the model before it had gone.

**A version is asked for before each message** (`claude --version`), and only one that was tested is taken: 2.1.331. Claude Code brings itself up to date, so it will be refused often. A new version goes into the list (`VERSIONS`) after a run of the probe.

**Its sessions are its own.** Its config folder is `talk/claude` in the data folder, so your own sign-in, settings and history are not used, and it needs a sign-in of its own there. Of the variables here it is handed those of a short list (`ALONG`): what a program needs to start on Windows, macOS and Linux, your proxy, and your certificates (`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `SSL_CERT_DIR`). Nothing else goes along, an API key or an address among it. The id of a session is made by us, and a message has an id made from its name.

**Before a session is gone on with, its file is read**, and only read, twice: before the engine is asked for room, and right before the start. This is what is looked at:

- its id, on every line, and the time of its first entry;
- every line that holds a message is the person's or the model's, and going back from the last line, each to the one it hangs on, comes through all of them to one beginning. Beside that way there are only answers of our tool, each at its call. The one other line with a message is the copy of a request that Claude Code keeps beside the session, which has no place in it;
- after our last message there are only answers, answers of our tool, the mark of a stop, and what Claude Code asks of the model when an answer was cut by its length;
- no other tool is in it, it was not shortened, and its last line is whole.

If any of that is not so, it is not gone on with, and you read that the thread is not as it was left. A session in which Claude reached for another tool is one of those. **What this cannot see:** other words under an id of ours, and an answer that somebody else wrote in the right place. Nobody but Claude Code writes in that folder. A line of a kind that is not known and holds no message is passed over.

**A thread is never shortened.** Claude Code would put a summary in the place of a long conversation, and go on as if nothing were missing. That is turned off (`DISABLE_COMPACT`, `DISABLE_AUTO_COMPACT`). If it began all the same, it is ended at the first word of it. A thread that is full ends with words that say so, and a new one goes on from there. By its documentation Claude Code removes a session after 30 days. The conversation is then still here, and its thread is gone.

**What Claude Code adds to a message by itself**, with no switch found for it: a line that it is a Claude agent, and a text about where it runs. That has the path of its empty folder (which can hold your name), whether it is in a git repository, the system and its version, the shell, the name of the model and the date. The request around it has a number that stands for this installation.

**What was seen of the real one.** Version 2.1.331 on Windows was run by the adapter against a made-up model on the same machine, with folders of its own and a made-up key (`scripts/probes/talk-real-claude.mjs`, which pays for nothing):

- The model was offered our one tool and nothing else, on every request.
- Asked for Bash, Write, Read, Task, ToolSearch, `EndConversation` or another tool server, it was ended, and nothing was written.
- The hooks, tool servers, skill and instructions (`CLAUDE.md`) in its config folder and in a project above its folder did nothing. Without our settings they did, and it tried to reach Anthropic as well.
- An `AGENTS.md` above its folder, and one in it, was not given to the model, though a setting asked for it. Without our settings it was. With our switch for instructions left out it was still not given, so something else of ours keeps it out too. One in the config folder was not read either way.
- A model that said that nearly all of its window was used, and one that refused a message as too long: the thread ended as full. With both switches against shortening left out, Claude Code began to shorten the session each time and was ended, after one or two more requests to the model. Where the window was nearly full, one of the two alone was enough to keep it from that.
- After an answer that was cut by its length Claude Code asked the model for the rest by itself, and the session was gone on with. So it was after a stop in the middle of two calls.
- At a made-up address it says that Anthropic does not serve it, which would end every answer. The probe changes that one field before the adapter reads it, and prints that it did.
- With one flag changed on purpose (the permission mode, a tool, the model) it was ended as it began. The request had gone out by then.
- `/cost` and `@file` in a message reached the model as text.
- Text and proposals came through, a stop was confirmed, also one asked for before Claude had begun, and a session was gone on with after an end, after a stop and after it was ended in the middle of an answer.
- It tried to reach nothing but the made-up model, as far as its proxy settings and one look at its connections, during one answer, show.
- Asked for its version by a look, with a config folder that was not there, it made nothing and tried to reach nobody.

**What was not:** a message to the real model, a sign-in, what it says of its key or its server then, the limits of an account and what is said when they are reached (with a made-up key it wrote no `rate_limit_event`, whatever the made-up model said; that its lines have the windows is known from the engine's own calls), a session that is long in fact, settings for the whole machine, and another system than Windows. The stop, the tool over the pipe and the form of a session's file are in no document.

## Before a message goes out

A message to Codex is held to the limits you set in the inbox's Room, as every call of an engine run is. Once Codex itself is in order (its version, your sign-in, its own word on the account, its settings) and before any thread is started or gone on with, the adapter starts one fixed command of the engine, `room --hold codex` (`src/hold.ts`). The engine reads Codex's windows, looks at the limits, the reserve for each call and the calls that are out in every run, and says yes or no.

- **After a yes** the call is counted as one that is out, so a run beside it sees it. That lasts until the answer is over and its Codex has gone, however that comes.
- **After a no** nothing is sent. You read the engine's own words, the setting that would change it, and when there is room again if a window is in the way. Nothing waits, and nothing is tried again by itself.
- **With no clear yes** nothing is sent either: the engine cannot be started, says nothing for 45 seconds, says something else, or ends early. Figures it does not know are a no here.
- **If the engine's side dies while an answer comes**, the answer goes on, since it is paid for, and a note says that it was no longer counted.
- **A stop while it is asked** ends the asking, and nothing is sent.

**For Claude** it is `room --hold claude`, after its version and its session are in order, and all of the above holds with two differences, since there is no free way to read Claude's windows:

- **The figures are those that the last call of these conversations left.** Where a window was full and has not reset, that is a no, however old it is. Where they are older than `claude.ping-after` (60 minutes, in the Room's settings), or nothing is known, the message goes all the same, and a note beside the answer says how old they are. No small paid call is made to learn more: it would cost about what the message does.
- **What the call itself shows of the windows is handed back** (`rate_limit_event`, as Claude Code writes it) and the engine keeps it for the next message, also after a stop and when the answer is over. The adapter reads two words of it (`status` and `errorCode`). A call that Claude refused for its limits ends as `no room`, but only when nothing of an answer came. One that needs usage credits to be bought says that, since waiting does not help then.

**The two sets of figures are kept apart.** Your engine runs use your own sign-in, these conversations one of their own, and the two may be of two accounts; nobody here can tell. So what a conversation shows is kept in a file beside the one of the runs, and no run and no ping goes by it. A message is held to both, each alone, and a no of either is a no. One by the figures of the runs says that it is. If the accounts are two, such a no can be about the other one, and it lasts until that window resets or a run brings newer figures.

Both look at one data folder: the one the conversations are in. The script never asks the engine, and neither does Codex or Claude without its second yes.

## The lines

Each line has `line` (its place, from 1), `at`, `provider` and `kind`. `provider` is whose line it is: who the message of the turn went to, whose thread is let go, and on `conversation` and `cut` who the conversation began with. A file from before there could be several reads as it did. `event` lines carry the canvas contract, whole. The rest is what only the transport knows.

| `kind` | what it says |
| --- | --- |
| `conversation` | the project, and what was selected when it began |
| `message` | what you typed, and `shared`. It begins attempt 0 of a turn. `model` is the one that was asked for, where there is one, and `scope` [where it was to go](#where-a-message-goes), for a model. `unseen` has the turns that the thread did not have, oldest first, and `included` those of them that went along. Both are only there when there were any unseen |
| `retry` | the same turn again, with a higher `attempt`. It has `unseen`, `included` and `shared` of its own where that is not what the try before it was given: the last line that says so counts, and the message's own if none does |
| `thread` | `how`: `new`, or `resumed`. `scope` is where it is, for a model, and `account` what was said of [the sign-in](#whose-account-it-is), with a hash for each id. `resumed` is said only when the thread's id, its creation time and our last turn in it all match. Codex's own record may say up to a minute earlier than it did as it made the thread; the first time stays. For Claude, whose sessions we read ourselves, it is a minute either way, and [more is looked at](#what-claude-can-do) |
| `taken` | the provider has the message |
| `event` | one event of the answer |
| `note` | something to know that changes nothing: a refused proposal or request, a late event, a line of a kind that is not known, another model, a call the engine stopped counting, figures of the windows that are old or not there |
| `stopping` | you asked for a stop. Nothing more of the answer is let in |
| `ended` | how the attempt ended: `done`, `failed`, `cancelled` or `broken off`. This is the end to go by |
| `new thread` | you asked for a new thread of that provider. The others keep theirs |
| `cut` | the line before, `of`, was cut short by a crash, and is passed over. With `from`, so was every line from that one on |

`failed` and `broken off` have a `problem` (one of `PROBLEMS` in `src/lines.ts`) and words for a person. A `cancelled` with `confirmed: false` means that we closed it and the provider never said it had stopped, or that Codex started something it was not given after the stop. The words say which. The contract's own `cancelled` event is only there when it did.

## The page's side

The server starts `talk serve` when a page first asks, and never imports it (`../server/src/talk.ts`).

- `POST /api/talk` with `{ "do": ... }`: `start`, `preview`, `send`, `cancel`, `retry`, `new thread`. With the script, also `direct`.
- `GET /api/talk/state`: who can answer, and why not if nobody. It starts no program. `providers` has each of them, as [above](#several-who-answer), with its `scope`, `ready` and, if not, `why`. `first` is whom a new conversation starts with, or `null`. `provider`, `ready` and `why` beside them are those of the first.
- `GET /api/talk/look`: [whether a conversation can start](#can-a-conversation-start). Only for the page itself, as a post is, since it starts programs. One that has not come after a minute is given up, and the conversations go on.
- `GET /api/talk?project=&conversation=`: every line.
- `GET /api/talk/stream?project=&conversation=&after=<line>`: every line after that one, then those to come. The id of each is its number, so a browser that lost the connection goes on where it was. A page that takes nothing of what waits for it for 15 seconds is let go. An event named `gone` says that there is no more for now, and why.

A request that is refused is answered `{ "ok": false, "code", "error" }`: a short code for the page (`Code` in `src/talk.ts`, and `stopped` when the process is not there) and words for a person. `unseen turns`, `other text` and `account not known` also carry what `preview` would answer now; for a `retry`, with the text of that try.

- One answer at a time in a conversation. A second message is refused, not queued.
- `start`, `preview`, `send`, `retry` and `new thread` carry `provider`, the one the page showed as the person pressed, and its [`scope`](#where-a-message-goes). One that is not in the list is refused as `other provider`, and nothing is written or asked. So is a `retry`, or a message sent again under its id, for another than the one that had it: it says who that was.
- `preview` takes `include` and answers `{ "provider", "shared", "digest", "thread", "unseen", "included" }`, and `"account": "not known"` where [the person is asked](#whose-account-it-is): the exact text that `send` would share with the same fields, the digest of it and of who gets it, whether the thread would be `new` or `resumed`, the turns it has not seen, and which of them are in the text. It needs no conversation and no message id, and whoever is named need not be ready. With an empty `text`, `shared` and `digest` are `null`, `included` is empty, and the other fields of the message can be left out.
- `send` takes `design`, `{ "brief", "picked" }`: what the canvas's own `brief` says of it, and the id of the picked piece or `null`. It may be left out.
- `message` is an id the page makes up. Sent again to the same one, with the same words, the same design and the same `include` (or none), it is the same message and not a second one.
- When a line cannot be written, the conversation takes nothing more until the inbox is started again: every request to add to it or follow it is `not written`, also one sent again. `GET /api/talk` still has every line that was kept, and says `closed`, with the reason.
- `send` and `retry` take `goOn`, `true` for a thread whose account is not known. Where nothing is asked it changes nothing.
- A thread is called gone only when Codex names that thread as missing. Any other refusal is said in Codex's words. A new one is started only when you ask for it, or when messages go to another place by now.
- Every request names its project. A conversation of another project is answered as if it were not there.

**Directing the script.** Where the script is among those who answer, `{ "do": "direct", "hold": 4 }` holds the next answer before its event 4, and `{ "do": "direct", "go": true }` lets it go on. `"fault"` is `fail`, `break off`, `repeat`, `late` or `deaf`, at event `"at"`, for one answer. `"pace"` changes the wait.

## Limits

- One process has the conversations of a data folder. A second inbox on the same folder is told so.
- A conversation takes no new message past 3 MB. A message is at most 8,000 characters, and with all that goes along at most 300,000.
- A stop that is not confirmed within 8 seconds is closed by our side, and Codex is ended.
- If Codex never says that a turn has started, and the whole answer comes at once with its reply to the message, that answer is missed and is broken off after five minutes.
- A message is one call to the limits, however long its answer. What an answer uses shows in the figures only afterwards; the reserve is there for that.
- An engine run counts the calls that are out and then marks its own. One that is halted for longer than a quarter of a second just between the two can start beside a message where there was room for one.
- If the inbox is killed outright, the call stops being counted at once, and Codex may take a moment longer to go.
- Nothing here removes a conversation. Delete its folder with the inbox closed.

Tests: `talk/test/`, and `server/test/talk.test.ts` for the page's side.
