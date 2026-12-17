# How it is built

This tool spends money and sits in the path of every agent session on the machine. So it is built to be checked, not trusted. This page is how.

## The gate

Every change lands on `main` by pull request, through one required check on Windows with Node 24. `npm run ci` runs the same checks locally, in the same order. Details: [CONTRIBUTING.md](../CONTRIBUTING.md).

| Check | What it holds |
|---|---|
| Typecheck | Server, engine, records, conductor and interface |
| Tests | The whole suite, with a report of counts, the slowest ten, and each failure with its place |
| Tests on a short-named TEMP | The suite again on an 8.3 temp path, as the CI runner has it |
| Build | The interface into `web/dist` |
| House rules | No em dash in what a pull request adds; no dependencies in `server/` or `engine/`; relative imports end in `.ts`; the sensitive-path rule below |
| Mutants | Only when `server/src/reduce.ts` changes: every mutant must fail a test |

## Mutation testing on the reducer

The reducer turns a journal of vendor events into what the page shows. If it is wrong, the developer misses a session that is waiting on them. So a test passing is not enough; a test must fail when a rule breaks.

`npm run mutants` breaks the reducer one rule at a time, in a copy, and runs the suite against each break. There are more than 120 mutants, each named for the rule it breaks ("A snooze lasts until the time given", "A subagent's transcript does not replace the session's"). The gate is no unexplained survivor: a mutant that lives gets a test, or an `accept` that says why the change makes no difference. A mutant whose text no longer matches the code fails the run, so the list keeps up with the code.

## Sensitive paths

`scripts/ci/sensitive.json` names the areas where a bug costs the most:

| Area | Why it is sensitive |
|---|---|
| S1 Money | A wrong ask spends without consent; a cap or a reserve that slips spends more than allowed |
| S2 Where runs write | A run must not write outside the worked checkout, through a link, a junction or a subfolder |
| S3 The hook address | A slow or hung inbox delays every hook in every session on the machine |
| <!-- TODO: list the remaining areas from sensitive.json as they settle --> | |

Every file under a watched path is placed in an area or marked not sensitive, so a new file is placed when it is added. A pull request that changes a file of an area must also change one of that area's proof tests, or say in its body why not, one line per area. Review goes deep there, and every fix in an area is proved by a test that failed first. Outside the areas, a finding must name a scenario that bites in normal use.

## Shapes come from captures

The reducer relies on what the vendors send. Every shape it relies on comes from a real capture or the vendor's docs, and the test that relies on it says which. The probes that took those captures are committed under [`scripts/probes/`](../scripts/probes/README.md); their raw output stays out of the repository.

## No dependencies

The server, the engine, the records and the conductor take no runtime dependencies. Node 24 runs their TypeScript directly, so only erasable syntax is allowed: no enums, no parameter properties, imports end in `.ts`. There is no back-end build step and no supply chain beyond Node itself. The interface uses React and Vite, built ahead of time.

## Paid work is asked for, every time

A run starts a vendor's CLI on the developer's own login. Before its first paid call, a run:

- checks the tree is clean and takes the checkout for itself;
- checks every seat, its model, effort and permission mode, and prints them;
- reserves each call against a cap before it starts;
- checks the vendor's five-hour and weekly windows against their limits, which are a setting the developer can see and change, and stops with the command that changes them.

`continue` goes on from a run that stopped; calls the earlier run made are answered from its journal and not paid for again.

## Saying what was run

Every pull request and its issue say what was run and what was not. A change that could not be checked on a real session says so, and how it would be.

<!-- TODO: figures that belong here once they are measured on real use: hook latency under load, the cost of a wave against its forecast, how often `continue` saves a paid call. -->
