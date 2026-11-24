export const meta = {
  name: 'returns-circular',
  description: 'Returns an object that holds itself',
}

const o = { a: 1 }
o.self = o
return o
