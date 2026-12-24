[Centimanus](../README.md) / [Reference](../docs/README.md)

# Talk

You say what a screen should be, in plain words, and somebody answers with pieces to put on it. This part has the conversation: it passes your message on, holds the answer to the rules, and keeps every line. It draws nothing, and nothing it passes on is applied until you accept it on the page.

**Nobody answers until you say who.**

| `CENTIMANUS_TALK` | who answers |
| --- | --- |
| not set | Nobody. The page is told so, and no process is started. |
| `offline` | A script. It asks no model and opens no connection, and `offline` is on every line it makes. It knows two requests and says so to any other. |
| `codex` | Nobody yet. The adapter comes after this part. |

`CENTIMANUS_TALK_PACE` is the script's wait between two events, in milliseconds (400).

## What is shared, and what is kept

For each message the provider is given one text: the label and the key of what you selected, the kept revision of the design, the design itself as you see it with what you did to it by hand, which piece you have picked, and your words. All but your words is data: one line each, before the line that says they are yours, so nothing written in a piece can pass for them (`src/shared.ts`). A design of another project or revision, or with a field that is not known, is refused, and nothing is sent. That exact text is kept as `shared` in the message's line, so you can read back what went out.

A conversation is one file, `<data>/talk/<conversation>/journal.jsonl`. It is only added to, and a line is written before the page is told of it. What you wait on (a message, a thread, an end) is also flushed to the disk itself before that. A piece of an answer (`event`), a `note`, `stopping` and `cut` are not, so after a power cut a page may have had a few that the file has not.

## The lines

Each line has `line` (its place, from 1), `at`, `provider` and `kind`. `event` lines carry the canvas contract, whole. The rest is what only the transport knows.

| `kind` | what it says |
| --- | --- |
| `conversation` | the project, and what was selected when it began |
| `message` | what you typed, and `shared`. It begins attempt 0 of a turn |
| `retry` | the same turn again, with a higher `attempt` |
| `thread` | `how`: `new`, or `resumed`. `resumed` is said only when the thread's id, its creation time and our last turn in it all match |
| `taken` | the provider has the message |
| `event` | one event of the answer |
| `note` | something to know that changes nothing: a refused proposal or request, a late event, another model |
| `stopping` | you asked for a stop. Nothing more of the answer is let in |
| `ended` | how the attempt ended: `done`, `failed`, `cancelled` or `broken off`. This is the end to go by |
| `new thread` | you asked for a new thread |
| `cut` | the line before, `of`, was cut short by a crash, and is passed over. With `from`, so was every line from that one on |

`failed` and `broken off` have a `problem` (one of `PROBLEMS` in `src/lines.ts`) and words for a person. A `cancelled` with `confirmed: false` means that we closed it and the provider never said it had stopped. The contract's own `cancelled` event is only there when it did.

## The protocol

`node talk/src/main.ts serve --data <dir>` speaks JSON lines on its standard input and output, for a server that starts it (`src/main.ts` has the form). It ends when its input closes.

- `start`, `send`, `cancel`, `retry`, `new thread`: something to do. With the script, also `direct`.
- `state`: who would answer, and why not if nobody. `kept`: every line of a conversation.
- `follow`: every line after one, then those to come, until `unfollow`. `gone` says that there is no more, and why.

A request that is refused is answered `{ "ok": false, "code", "error" }`: a short code (`Code` in `src/talk.ts`) and words for a person.

- One answer at a time in a conversation. A second message is refused, not queued.
- `start` and `send` carry `provider`, the one the page showed as the person pressed. Where another answers they are refused as `other provider`, and nothing is written or asked.
- `send` takes `design`, `{ "brief", "picked" }`: what the canvas's own `brief` says of it, and the id of the picked piece or `null`. It may be left out.
- `message` is an id the page makes up. Sent again with the same words and the same design it is the same message, not a second one.
- When a line cannot be written, the conversation takes nothing more until the inbox is started again: every request to add to it or follow it is `not written`, also one sent again. `kept` still has every line that was kept, and says `closed`, with the reason.
- Every request names its project. A conversation of another project is answered as if it were not there.

**Directing the script.** `{ "do": "direct", "hold": 4 }` holds the next answer before its event 4, and `{ "do": "direct", "go": true }` lets it go on. `"fault"` is `fail`, `break off`, `repeat`, `late` or `deaf`, at event `"at"`, for one answer. `"pace"` changes the wait.

## Limits

- One process has the conversations of a data folder. A second inbox on the same folder is told so.
- A conversation takes no new message past 3 MB. A message is at most 8,000 characters.
- A stop that is not confirmed within 8 seconds is closed by our side.
- Nothing here removes a conversation. Delete its folder with the inbox closed.

Tests: `talk/test/`.
