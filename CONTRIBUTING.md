# Contributing to Centimanus

Every change lands on `main` by pull request. `main` is protected: no direct pushes, no force pushes, and the CI gate must pass.

## First change

Use Node 24 and `npm ci` from the root. Read the [architecture](docs/architecture.md) before crossing a package boundary. Pick an [issue](https://github.com/BirchDesignLab/centimanus/issues) and work on a branch.

- **Docs and UI** · Run `npm run build` and `npm run demo`. Check the [guided tour](docs/tour.md) against the sample data. Capture only demo content. Keep the demo account-free.
- **Vendor behavior** · Link the [capture or source](scripts/probes/README.md), add a failing test and show what happens when the data is absent. Never commit live transcripts, hook URLs or credentials.
- **Paid work** · Get explicit approval for the vendor, model, effort, permissions and cap before any paid call. Include possible fallback and freshness pings. The regular suite uses test doubles.
- **Pull request** · Follow the [template](.github/pull_request_template.md). Report what ran, what didn't and how to reproduce the change. Include the relevant issue and update it with verification results.

## One feature, one pull request

A feature goes in as one pull request against `main`, however many tasks it took. Its tasks are commits in it. No pull request goes against the branch of another one: every layer of a stack is one more thing to review, merge and bring up to date, and a fix to a lower one goes through all of those above it.

- **One owner.** One person or session holds the branch and is the only one who writes to it. Others hand over commits, and the owner brings them in and runs the checks on the whole.
- **One draft, early.** Once a pull request is allowed, open it as a draft against `main` and push to that one. It is ready when the feature is.
- **A fix goes where the work is.** While the pull request is open, that is the same one, also for what a review found. Once it is merged, it is a new one against `main`.
- **Side by side only what stands alone.** Two features may be open at once when each could be merged first, or alone. If one needs the other, they are one feature, or the second waits.

An example, in the words of a [program](conductor/README.md): a feature of three tasks is one `wave` with `"tasks": "1,2,3"` and one `branch`, and so one pull request. Three waves with a branch each, where the second needs `merged:` of the first, are three features, and the second starts from the `main` that has the first.

The house rules refuse a pull request with any other base than `main`. There is no line for the body that lets one through. Change the base on the page of the pull request, and the check starts again. Before you close one whose changes went into another, check that all of them are there.

## When something went wrong

Leave behind what would have caught it, in the place where it was made:

1. Make it happen again in the smallest way: one input, one test, no network.
2. Put that test where the mistake was made, not where it was noticed, and see it fail before the fix.
3. If a person or an agent broke a habit, and not the code, and a program can see it, make it a house rule (`scripts/ci/rules.mjs`) with a test for what it refuses and one for what it lets through. Its message says what to do next.
4. If no program can see it, write one sentence in the text that is read right before the mistake: `CLAUDE.md` and `AGENTS.md` for how to work, the template for a pull request, a package's README for its own rules. Say what happened, in a few words, so that the rule can be dropped when it no longer fits.

The section above came about in this way: one feature stood as nine pull requests on top of each other, and somebody had to merge every one.

## The gate

CI runs on Windows with Node 24, one job per check, side by side; each of the two test runs is split into four shards, one job a shard. The job named `Gate (Windows, Node 24)` waits for them all and is the check the ruleset requires; do not rename it.

- Typecheck: `npm run typecheck`, server, engine, records, conductor, wire and interface. Errors are annotated on their lines.
- Tests: the files of `npm test`, dealt to the shards by weight (below), with a report in each job's summary (counts, the slowest ten, each failure with its place). There is no list to keep: a new test file falls in a shard by itself, and a new test folder needs its glob in the `test` script.
- Tests on a short-named TEMP: `npm run test:short-temp`, the suite again with TEMP on an 8.3 name, as the runner has it, in shards too.
- Every test file ran once: after every shard passed, a job holds the lists of what they ran to the files on disk (`scripts/ci/shards.mjs`). It fails when a file ran in no shard, ran twice or ran no case, and when no glob of `npm test` matches a test file.
- Build: `npm run build`, the interface into `web/dist`.
- House rules: `node scripts/ci/rules.mjs`. No em dash and no merge conflict marker in what a pull request adds, no dependencies in `server/` or `engine/`, relative imports there end in `.ts`, and a pull request goes against `main`.
- House rules also read `scripts/ci/sensitive.json`: see "Sensitive paths" below.
- Mutants: `npm run mutants`, run only when the pull request changes `server/src/reduce.ts`. It breaks the reducer one rule at a time, and every break must fail a test.

`npm run ci` runs the same checks here, the two test runs whole, and stops at the first failure. A failed shard prints a command for just the files that failed, and the one for the shard: `node scripts/ci/check.mjs test --shard <1 to 4>`, or `test-short-temp` in place of `test`. To change the number of shards, change `SHARDS` in `scripts/ci/shards.mjs` and the two `shard:` lines in the workflow. Each check logs to `ci-results/` (not committed) and a check that outlasts its time is ended, never left hanging. A failed job keeps `ci-results/` as an artifact for 7 days.

The heaviest file is dealt first, each to the lightest shard so far. `scripts/ci/weights.json` holds the seconds of the slow files alone (15 s and up); every other file, a new one too, has its default. A weight only balances: a wrong or missing one makes a shard slower and changes no result. "Every test file ran once" notes a weight for a file that is gone, and a file that ran over three times its weight and over 30 s more than it. To make the weights anew, take the lists of a few runs that passed (kept for 30 days), each run in a folder of its own, and write the file from them:

```
gh run download <run id> --pattern "ran-*" --dir ci-results/weigh/<run id>
node scripts/ci/weigh.mjs ci-results/weigh
```

CI uses `actions/checkout`, `actions/setup-node` and `actions/upload-artifact` at v7 and `actions/download-artifact` at v8 (they run on Node 24); Dependabot proposes updates weekly.

## Sensitive paths

`scripts/ci/sensitive.json` lists the areas where review goes deep and every fix is proved by a test that failed first (money, where runs write, the hook address, a run's record, hangs, flakes, the records store and the wire). Each area has `files` and `proofs`. The house rules check three things: a new file under a watched path is placed in an area or in `notSensitive`; no glob in the file matches nothing; and a pull request that changes a file of an area also changes one of that area's proof tests. If a change needs no proof test, say so in the pull request body, one line per area: `No proof test for S2: <reason>`. Editing the body reruns the check.

## Rules that hold everywhere

- The server and the engine take no dependencies. Node 24 runs the TypeScript directly, so only erasable syntax: no enums, no parameter properties, imports end in `.ts`.
- The hook address and the engine's post address answer an empty 200, always.
- State comes from the vendor's own events, not from output text.
- The reducer is pure. When its rules change, bump `REDUCER_VERSION` and add a test.
- No em dashes in anything a person reads.
- Say what was run and what was not, in the pull request and on its issue.

## Issues and the board

Use the issue forms: a bug, a task, or a review finding. The [project board](https://github.com/users/BirchDesignLab/projects/9) tracks every issue by status, area, slice and priority.
