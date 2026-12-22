// A test that fails on purpose with a server up and its input open, for mcp.test.ts to run: the
// harness has to end the server, or this process never ends. Not run with the other tests.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { start, world } from './server.ts'

test('fails with a server running', async () => {
  const s = start(world())
  await s.request('ping')
  fs.writeFileSync(process.env.WIRE_TEST_PID as string, String(s.pid))
  assert.fail('failed on purpose')
})
