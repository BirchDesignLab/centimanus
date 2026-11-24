export const meta = {
  name: 'returns-nested',
  description: 'Returns an object that holds, deep inside, a value JSON would drop or change',
}

const bad = { fn: () => 1, sym: Symbol('s'), undef: undefined, nan: Number.NaN }[args.which]
if (args.inArray) return { ok: true, items: [1, bad] }
return { ok: true, items: [1, { x: bad }] }
