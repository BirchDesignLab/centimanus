// Who is here: one file per hand, live for LIVE_MS after its last touch.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { mk, tmp } from '../../records/test/helpers.ts'
import { called, handFile, handsDir, IDLE_MIN_DEFAULT, idleMinutes, isLive, LIVE_MS, readHand, readHands, touch } from '../src/hands.ts'
import type { Caller } from '../src/hands.ts'
import { A, B, T0, world } from './helpers.ts'

const MIN = 60_000

test('a wire call writes the hand with its project and worktree, and keeps what it said it was doing', () => {
  const { data, lab } = world()
  const wt = mk(lab, 'sandbox', 'wt')
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${lab}/.git/worktrees/wire\n`)
  const caller: Caller = { hand: A, vendor: 'claude', session: 's1', pid: 7, cwd: wt }
  assert.equal(called(data, { ...caller, doing: 'the\nwire  ' }, T0), true)
  assert.deepEqual(readHand(data, A), { hand: A, vendor: 'claude', session: 's1', pid: 7, cwd: wt, project: 'lab', worktree: 'wire', doing: 'the wire', startedAt: T0, touchedAt: T0, calledAt: T0 })
  called(data, caller, T0 + MIN)
  assert.deepEqual([readHand(data, A)?.doing, readHand(data, A)?.startedAt, readHand(data, A)?.calledAt], ['the wire', T0, T0 + MIN])
  called(data, { ...caller, doing: '' }, T0 + MIN)
  assert.equal(readHand(data, A)?.doing, null)
  assert.match(path.basename(handFile(data, A)), /^[0-9a-f]{20}\.json$/)
  assert.deepEqual(fs.readdirSync(handsDir(data)), [path.basename(handFile(data, A))], 'no temp file is left')
})

test('a hand is live for LIVE_MS after its last touch, and a touch keeps it', () => {
  const { data, lab } = world()
  called(data, { hand: A, vendor: 'claude', session: 's', pid: 1, cwd: lab }, T0)
  assert.equal(isLive(readHand(data, A), T0 + LIVE_MS), true)
  assert.equal(isLive(readHand(data, A), T0 + LIVE_MS + 1), false)
  assert.equal(touch(data, A, T0 + 10_000), true)
  assert.equal(isLive(readHand(data, A), T0 + LIVE_MS + 1), true)
  assert.equal(readHand(data, A)?.calledAt, T0, 'a touch is not a call')
  assert.equal(touch(data, B, T0), false, 'a hand with no file is not made by a touch')
})

test('a Codex hand with no wire call for the idle time is left to go quiet; a Claude hand is not', () => {
  const { data, lab } = world()
  called(data, { hand: A, vendor: 'claude', session: 's', pid: 1, cwd: lab }, T0)
  called(data, { hand: B, vendor: 'codex', session: 't', pid: 1, cwd: lab }, T0)
  const edge = T0 + IDLE_MIN_DEFAULT * MIN
  assert.equal(touch(data, B, edge), true)
  assert.equal(touch(data, B, edge + 1), false)
  assert.equal(readHand(data, B)?.touchedAt, edge)
  assert.equal(touch(data, A, edge + 1), true)
  assert.equal(touch(data, B, T0 + 6 * MIN, 5), false, 'the minutes can be set')
})

test('CENTIMANUS_WIRE_IDLE_MIN sets the idle time; anything that is not a number above 0 is 120', () => {
  assert.equal(idleMinutes({ CENTIMANUS_WIRE_IDLE_MIN: '5' }), 5)
  for (const v of [undefined, '', '0', '-3', 'soon']) assert.equal(idleMinutes({ CENTIMANUS_WIRE_IDLE_MIN: v }), 120, String(v))
})

test('a file that is missing, half written, not a hand or another hand is "not here", never an error', () => {
  const data = tmp('wire')
  assert.equal(readHand(data, A), null)
  assert.deepEqual(readHands(data), [])
  fs.mkdirSync(handsDir(data), { recursive: true })
  for (const body of ['', '{"hand":"cla', '"text"', '{"hand":"x"}']) {
    fs.writeFileSync(handFile(data, A), body)
    assert.equal(readHand(data, A), null, body)
    assert.deepEqual(readHands(data), [], body)
  }
  called(data, { hand: B, vendor: 'codex', session: 't', pid: 1, cwd: data }, T0)
  fs.copyFileSync(handFile(data, B), handFile(data, A))
  assert.equal(readHand(data, A), null)
})

test('a data folder that cannot be written is answered with false', () => {
  const dir = tmp('wire')
  const data = path.join(dir, 'a-file')
  fs.writeFileSync(data, 'not a folder')
  assert.equal(called(data, { hand: A, vendor: 'claude', session: 's', pid: 1, cwd: dir }, T0), false)
})
