import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { gather } from '../../web/src/gather.ts'

test('stream messages within 150 ms of each other cause one fetch, not one each', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    let fetches = 0
    const message = gather(() => (fetches += 1), 150)
    for (let i = 0; i < 5; i += 1) {
      message()
      mock.timers.tick(30)
    }
    assert.equal(fetches, 1)
    mock.timers.tick(200)
    assert.equal(fetches, 1)
    // A message after the window is its own fetch.
    message()
    mock.timers.tick(149)
    assert.equal(fetches, 1)
    mock.timers.tick(1)
    assert.equal(fetches, 2)
  } finally {
    mock.timers.reset()
  }
})

test('a steady stream still fetches, once in each 150 ms', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    let fetches = 0
    const message = gather(() => (fetches += 1), 150)
    for (let i = 0; i < 30; i += 1) {
      message()
      mock.timers.tick(50)
    }
    // 1.5 s of a message every 50 ms: ten fetches, not thirty and not none.
    assert.equal(fetches, 10)
  } finally {
    mock.timers.reset()
  }
})

test('a cancelled gather fetches nothing more', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    let fetches = 0
    const message = gather(() => (fetches += 1), 150)
    message()
    message.cancel()
    mock.timers.tick(500)
    assert.equal(fetches, 0)
  } finally {
    mock.timers.reset()
  }
})
