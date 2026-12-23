// A few hundred random steps beside a second model written another way: it keeps what is behind and
// what is ahead as two stacks, and knows the place left by which entry it was, not by a number.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { back, forward, go, here, linkOf, load, look, openLink, overview, parent, resume, save, settle, start } from '../../src/nav/index.ts'
import type { Nav, Place } from '../../src/nav/index.ts'
import type { Ref } from '../../src/ids.ts'
import { area, change, freeze, lab, R1, R2, result, run } from './help.ts'

const SEED = 20261223
const STEPS = 800

function random(seed: number): () => number {
  let s = seed
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

type Entry = { is: Place }

class Model {
  behind: Entry[] = []
  now: Entry = { is: { ref: lab, area: null, selection: null, viewport: { x: 0, y: 0, zoom: 1 }, time: null } }
  ahead: Entry[] = []
  left: { was: Place; entry: Entry } | null = null

  enter(is: Place): void {
    if (JSON.stringify(is) === JSON.stringify(this.now.is)) return
    if (this.left?.entry === this.now) this.left = null
    this.behind.push(this.now)
    this.now = { is }
    this.ahead = []
  }

  go(ref: Ref, through?: string | null): void {
    const from = this.now.is
    let way: string | null = null
    if (ref.kind !== 'project' && ref.kind !== 'area') {
      if (from.ref.kind === 'area') way = from.ref.area
      else if (from.ref.kind !== 'project' && from.ref.change === ref.change) way = from.area
      if (through !== undefined) way = through
    }
    if (JSON.stringify(ref) === JSON.stringify(from.ref) && way === from.area) return
    this.enter({ ref, area: way, selection: null, viewport: { x: 0, y: 0, zoom: 1 }, time: from.time })
  }

  back(): void {
    const to = this.behind.pop()
    if (to === undefined) return
    this.ahead.unshift(this.now)
    this.now = to
  }

  forward(): void {
    const to = this.ahead.shift()
    if (to === undefined) return
    this.behind.push(this.now)
    this.now = to
  }

  parent(): void {
    const { ref, area: way } = this.now.is
    if (ref.kind === 'result') this.go(run(ref.change, ref.revision, ref.run))
    else if (ref.kind === 'run') this.go(change(ref.change, ref.revision))
    else if (ref.kind === 'change' && way !== null) this.go(area(way))
    else this.go(lab)
  }

  overview(): void {
    if (this.now.is.ref.kind === 'project') return
    const entry = this.now
    this.go(lab)
    this.left ??= { was: entry.is, entry }
  }

  resume(): void {
    if (this.left === null) return
    this.enter(this.left.was)
    this.left = null
  }
}

test(`a random walk agrees with a second model (seed ${SEED})`, (t) => {
  t.diagnostic(`seed ${SEED}, ${STEPS} steps`)
  const rand = random(SEED)
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)] as T
  const anyRef = (): Ref => {
    const name = pick(['writers', 'readers'])
    const rev = pick([R1, R2])
    return pick<Ref>([lab, area(pick(['storage', 'speed'])), change(name), change(name, rev), run(name, rev), result(name, rev, pick(['w1', 'w2']))])
  }
  const steps = ['go', 'go', 'go', 'through', 'look', 'look', 'back', 'back', 'back', 'forward', 'parent', 'overview', 'resume', 'settle', 'restart', 'link']
  const model = new Model()
  let nav: Nav = freeze(start(lab))
  const seen = new Set<string>()
  for (let i = 0; i < STEPS; i++) {
    const step = pick(steps)
    const was = nav
    const before = JSON.stringify(nav)
    if (step === 'go') {
      const ref = anyRef()
      nav = go(nav, ref)
      model.go(ref)
    } else if (step === 'through') {
      const ref = change(pick(['writers', 'readers']), R1)
      const way = pick(['storage', 'speed', null])
      nav = go(nav, ref, { area: way })
      model.go(ref, way)
    } else if (step === 'look') {
      const to = { viewport: { x: rand() * 100 - 50, y: rand(), zoom: rand() + 0.1 }, time: pick([null, i]), selection: pick([null, anyRef()]) }
      nav = look(nav, to)
      model.now.is = { ...model.now.is, ...to }
    } else if (step === 'back') {
      nav = back(nav)
      model.back()
    } else if (step === 'forward') {
      nav = forward(nav)
      model.forward()
    } else if (step === 'parent') {
      nav = parent(nav)
      model.parent()
    } else if (step === 'overview') {
      nav = overview(nav)
      model.overview()
    } else if (step === 'resume') {
      if (nav.left !== null) seen.add(nav.left.at === null ? 'resume, dropped' : 'resume')
      nav = resume(nav)
      model.resume()
    } else if (step === 'settle') {
      nav = settle(nav)
      model.left = null
    } else if (step === 'restart') {
      const read = load(save(nav))
      assert.ok(read.ok)
      nav = read.value
    } else {
      const place = pick(nav.places)
      const read = openLink(nav, linkOf(place))
      assert.ok(read.ok)
      nav = read.value
      model.enter(place)
    }
    freeze(nav)
    const say = `seed ${SEED}, step ${i}: ${step}`
    assert.equal(JSON.stringify(was), before, say)
    assert.deepEqual(nav.places, [...model.behind, model.now, ...model.ahead].map((e) => e.is), say)
    assert.equal(nav.at, model.behind.length, say)
    assert.deepEqual(here(nav), model.now.is, say)
    assert.deepEqual(nav.left?.place ?? null, model.left?.was ?? null, say)
    assert.deepEqual(load(save(nav)), { ok: true, value: nav }, say)
  }
  assert.deepEqual([...seen].sort(), ['resume', 'resume, dropped'], 'the walk came to the rare cases')
})
