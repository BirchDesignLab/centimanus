// The example in the README is run as it stands there.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import * as nav from '../../src/nav/index.ts'

test('the example in the README does what it says', () => {
  const readme = fs.readFileSync(path.resolve(import.meta.dirname, '..', '..', 'README.md'), 'utf8')
  const example = /## Navigation[\s\S]*?```js\r?\n([\s\S]*?)```/.exec(readme)?.[1]
  assert.ok(example !== undefined, 'the README has an example')
  const [first, ...body] = example.split('\n')
  const names = /^import \{ (.+) \} from '\.\/src\/nav\/index\.ts'/.exec(first as string)?.[1]?.split(', ')
  assert.ok(names !== undefined, 'its first line is the import')
  const values = names.map((name) => {
    assert.ok(name in nav, name)
    return nav[name as keyof typeof nav]
  })
  new Function('assert', ...names, body.join('\n'))(assert, ...values)
})
