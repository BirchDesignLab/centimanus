## What this changes

<!-- One or two sentences. Link the issue: Closes #123 -->

## What was run

<!-- The commands and what they showed. -->

- [ ] `npm test`
- [ ] `npm run typecheck`
- [ ] `npm run build` (if `web/` changed)
- [ ] `npm run mutants` (if `server/src/reduce.ts` changed; a new rule gets a mutant)

## What was not run

<!-- Anything paid, anything by hand, anything on another system. Say so plainly. -->

## Checks

- [ ] It goes against `main` and is the whole feature: nothing in it waits for another open pull request
- [ ] A reducer rule change bumps `REDUCER_VERSION` and adds a test
- [ ] No new dependencies in `server/` or `engine/`
- [ ] No em dashes in anything a person reads
- [ ] A change to a sensitive path (`scripts/ci/sensitive.json`) changes one of its proof tests, or this body has a line `No proof test for S<n>: <reason>`
