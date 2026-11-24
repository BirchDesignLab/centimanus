# Contributing

Every change lands on `main` by pull request. `main` is protected: no direct pushes, no force pushes, and the CI gate must pass.

## The gate

CI runs on Windows with Node 24:

- `npm run typecheck`: server, engine and interface.
- `npm test`: the server's and the engine's tests.
- `npm run build`: the interface into `web/dist`.

Run `npm run mutants` yourself after any change to `server/src/reduce.ts`: it breaks the reducer one rule at a time, and every break must fail a test.

## Rules that hold everywhere

- The server and the engine take no dependencies. Node 24 runs the TypeScript directly, so only erasable syntax: no enums, no parameter properties, imports end in `.ts`.
- The hook address and the engine's post address answer an empty 200, always.
- State comes from the vendor's own events, not from output text.
- The reducer is pure. When its rules change, bump `REDUCER_VERSION` and add a test.
- No em dashes in anything a person reads.
- Say what was run and what was not. The README's two lists are the record; keep them true.

## Issues and the board

Use the issue forms: a bug, a task, or a review finding. The project board tracks every issue by status, area, slice and priority.
