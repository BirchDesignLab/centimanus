[Centimanus](../README.md) / [Reference](../docs/README.md)

# Records

Two agents read version 1 of a handoff. One updates the migration steps. The other adds a rollback plan. Both writes survive. Records marks the split and asks the next writer to reconcile both heads.

[Reproduce that split](../docs/programs.md#let-two-writers-disagree) · [Commands](#commands) · [Storage model](#the-model) · [Proofs](#guarantees)

Every write appends to SQLite. A drop retires a name while its earlier bodies remain readable. Keep credentials and raw client logs out of this store.

## At a glance

| what | where |
| --- | --- |
| The file | `data/records.db` in the data folder, or the path in `CENTIMANUS_RECORDS` |
| The data folder (scratch folders live here) | `data/` in the main checkout (a linked worktree uses its main checkout's, found by reading files, so every worktree shares one file), or the path in `CENTIMANUS_DATA` |
| The command line | `npm run records -- <command>` |
| The code | `records/src/` |
| The tests | `records/test/` |
| What reads it | the conductor (`conductor/`), the wire (`wire/`), which also keeps its log here, and the atlas (`atlas/`), which only reads. All three may import this package |
| Engine and server | neither imports this package |

Needs Node 24 (`node:sqlite`). No dependencies.

## Commands

Every command takes `--project <name>` (default: the repository of the current folder, read from its `.git` entry) and `--db <file>`. Reads take `--json`. A body comes from `--file`, `--text`, or standard input.

```
npm run records -- put <kind> <name> [--over <id>[,<id>...]] [--file <path> | --text <text>] [--who <text>]
```
Writes a versioned record. A name that exists needs `--over` with the version or versions it replaces. An unchanged body over the single current version writes nothing.

```
npm run records -- add <kind> <name> [--file <path> | --text <text>] [--who <text>]
```
Adds an entry to a list. Always lands. Takes no `--over`.

```
npm run records -- drop <kind> <name> --over <id>[,<id>...]
```
Retires a versioned record. The rows stay; a later `put` over the drop brings it back.

```
npm run records -- get <kind> <name> [--id <n>]
```
Prints the body and nothing else on standard output. The header (id, time, how, who, other heads) goes to standard error. `--id` reads one past version. A list prints every entry.

```
npm run records -- list [kind] [--all] [--all-projects]
```
One line per name, with version count, head, and `split` or `dropped` when so. `--all` includes dropped names.

```
npm run records -- history <kind> <name>
```
Every row of a name in order, each with the ids it was written over and a short hash.

```
npm run records -- search <words...> [--kind <k>] [--all] [--all-projects]
```
Full-text search over name and body. Current versions and list entries only, unless `--all`. Newest first, at most 50. Punctuation is read as text.

```
npm run records -- projects
```
Every project, its record count, when it was first seen and its checkout.

```
npm run records -- import <folder> --kind <k> [--ext .md,.txt] [--dry]
```
Reads a folder of text files into versioned records named by their path inside the folder, extension off. `--dry` says what it would do and writes nothing.

```
npm run records -- scratch [--label <l>]
npm run records -- scratch --list
npm run records -- scratch --sweep --older <days>
```
Makes a new empty folder under `data/scratch/<project>/` for throwaway files and records it. `--list` shows each and whether it still exists. `--sweep` prints the folders older than the limit that still exist and removes nothing.

Exit codes: 0 done (an unchanged write is done), 2 refused or wrong usage (the reason is on standard error), 3 the write landed and the record is now split, or a read found it split.

## The model

One file for the machine, one `records` table for every project beside a `projects` table. A table per project would make a new project a schema change and would hide a search across projects.

| table | columns |
| --- | --- |
| `projects` | `id`, `name` (unique), `root` (the main checkout last seen, may change), `first_at` |
| `records` | `id`, `at`, `project_id`, `kind`, `name`, `how` (`put`, `add` or `drop`), `body`, `sha` (SHA-256 of the body), `meta` (JSON: who, cwd, worktree, branch, source) |
| `overs` | `record_id`, `over_id`: the version a row was written over |
| `records_text` | an FTS5 index over `name` and `body` |

A record is `(project, kind, name)`. A name is one of two shapes, never both: versioned (`put`, `drop`) or a list (`add`). A kind is a lower-case word of up to 32 characters. A name is 1 to 200 characters with no control characters; a backslash is kept as a slash. A body is 5 MB at most.

The current versions of a versioned name, its heads, are the `put` and `drop` rows that no later row names as written over. Normally there is one. When two writers wrote over the same version there are two, the record is split, both rows stay, and it stays split until a later write is over all of them.

```mermaid
flowchart LR
  v1["1: put plan, no over"] --> v2["2: put plan, over 1"]
  v2 --> a["3: put plan, over 2 (writer A)"]
  v2 --> b["4: put plan, over 2 (writer B)"]
  a --> s{{"heads 3 and 4: split, exit 3"}}
  b --> s
  s --> m["5: put plan, over 3,4"]
  m --> h{{"head 5: whole again"}}
```

A write that names a stale version does not win silently: it lands beside the newer one and shows as a split. A writer cannot write over a version it did not read, because it has to name the id.

## Guarantees

- Nothing is updated or deleted. Triggers refuse it, including `insert or replace` over an existing id. Proved in `records/test/records.test.ts`.
- A put on a name that exists is refused unless it names the version it replaces, and the refusal gives the ids. Proved in `records/test/records.test.ts` and `records/test/main.test.ts`.
- Two writes over one version both land and the record shows as split until one write is over both. Proved in `records/test/records.test.ts` and `records/test/main.test.ts`.
- Six processes writing at once lose nothing: every row lands, six list writers keep all 300 entries, and six processes opening a new file at once all succeed. Proved in `records/test/writers.test.ts`.
- A row and its `overs` land together or not at all. Proved in `records/test/records.test.ts`.
- A file made by a newer version of the tool is refused and left alone, and a file that cannot be put in WAL mode is refused. Proved in `records/test/records.test.ts`.
- A name is a versioned record or a list, never both. Proved in `records/test/records.test.ts`.
- Search treats quotes, dashes, colons and control characters as text and never as syntax. Proved in `records/test/records.test.ts`.
- Import never writes to the folder it reads, writes nothing for an unchanged file, and skips (and reports) a record that is split, dropped or a list. Proved in `records/test/import.test.ts`.
- The scratch sweep removes nothing, and two folders drawn with the same name are not shared. Proved in `records/test/scratch.test.ts`.
- The project and branch come from the folder's own `.git` entry without running git; anything unreadable is nothing known, not an error. Proved in `records/test/where.test.ts`.

`records/src/db.ts` and `records/src/records.ts` are a sensitive area (S6 in `scripts/ci/sensitive.json`): a change to either changes one of `records/test/records.test.ts` or `records/test/writers.test.ts`.

## Reading across projects

Use `--all-projects` with search or list when your current checkout isn't the whole scope. Records are available through the CLI, the conductor, the wire and the atlas. There is no records search in the inbox yet.

## Code map

| file | what it does |
| --- | --- |
| `records/src/db.ts` | Opens the file, puts it in WAL mode, makes the schema once under one lock, holds the append-only triggers, refuses a newer file. |
| `records/src/records.ts` | The writes (`put`, `add`, `drop`) and the reads (`get`, `list`, `history`, `search`, `projects`, `entries`). Holds the versioning and split rules. |
| `records/src/main.ts` | The command line: parses arguments, calls, prints, sets the exit code. Decides nothing about what a record is. |
| `records/src/where.ts` | The data folder (and why it is that one), the records file, and which project and branch a folder belongs to. |
| `records/src/env.ts` | Reads a `CENTIMANUS_*` variable, or its old `ONETOOL_*` name with a notice. |
| `records/src/import.ts` | Reads a folder of text files into versioned records. |
| `records/src/scratch.ts` | Makes, lists and sweeps (prints only) scratch folders. |
