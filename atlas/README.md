[Centimanus](../README.md) / [Reference](../docs/README.md)

# Atlas

One piece of work, followed from the whole project down to a single result and back. The atlas reads what the other parts know. It starts nothing and writes nothing.

## Names

`src/ids.ts` is what every part calls a thing by: a project, an area, a change, a change at a revision, a run, a result. A revision is the full id of a commit, never a branch. An area is not part of a change's name, so a change keeps its name when it is shown under another area.
