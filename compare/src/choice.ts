// Which units are on in each version of a run, or why the run cannot be made as it was asked.
//
// S is what is on in every version. The developer names A and B, and may name S: what else to hold,
// or what to leave off. A version must hold all its units require, so a choice can force a unit on
// or off. Nothing is ever put in or left out to make a choice hold: each such unit is named, the run
// is refused, and what could be asked instead is printed as commands that work as they stand.

import { Refused } from './git.ts'
import type { ChainUnit, Lineage } from './lineage.ts'

// A unit as the developer names it: its number in the last `now`, or its name.
export type Pick = number | string
export type Side = 'A' | 'B'
export type Ask = { a: Pick[]; b: Pick[]; hold?: Pick[]; off?: Pick[]; onTop?: boolean }
export type Version = { name: string; ids: number[] }
export type Choice = {
  a: ChainUnit[]
  b: ChainUnit[]
  s: ChainUnit[]
  off: ChainUnit[]
  // The side that requires the other. It is never on alone, so the versions are two.
  top: Side | null
  versions: Version[]
}
export type Told = {
  // The pinned file a unit touches, or null.
  pinned: (u: ChainUnit) => string | null
  // The shell the commands are written for.
  shell: string
  // The whole command for a choice, its units given as they are to be typed.
  command: (ask: { a: string[]; b: string[]; hold?: string[]; off?: string[]; onTop: boolean }) => string
}

/** A unit's number as it is written. A name can be six digits too, so a number has a sign of its own. */
export const ordinal = (id: number): string => `#${id}`

const named = (u: ChainUnit): string => `${ordinal(u.id)} ${u.name} ${u.path}:${u.line}`
const list = (some: ChainUnit[]): string => some.map(named).join(', ')
const MANY = 10
const some = (units: ChainUnit[]): string => `${list(units.slice(0, MANY))}${units.length > MANY ? ` and ${units.length - MANY} more` : ''}`

export function choose(plan: Lineage, ask: Ask, told: Told): Choice {
  const found = plan.units
  const one = (pick: Pick): ChainUnit => {
    const [u, ...more] = found.filter((u) => (typeof pick === 'number' ? u.id : u.name) === pick)
    if (u && more.length) throw new Refused(`${more.length + 1} units are named ${pick}: use their numbers, ${[u, ...more].map((x) => ordinal(x.id)).join(' or ')}`)
    if (u) return u
    if (typeof pick === 'number') throw new Refused(`there is no unit ${ordinal(pick)}: \`now\` lists ${found.length}`)
    throw new Refused(`there is no unit named ${pick} between the pin and the last \`now\`: list again and choose from that${/^\d+$/.test(pick) ? `. If it is a number, write ${ordinal(Number(pick))}` : ''}`)
  }
  const side = (picks: Pick[], name: Side): ChainUnit[] => {
    if (!picks.length) throw new Refused(`${name} names no unit`)
    return [...new Set(picks.map(one))]
  }
  const [a, b] = [side(ask.a, 'A'), side(ask.b, 'B')]
  const sides: [Side, ChainUnit[]][] = [['A', a], ['B', b]]
  for (const u of a) if (b.includes(u)) throw new Refused(`unit ${ordinal(u.id)} is in both A and B`)
  // The check is the same in every version, or a verdict says nothing about the change. A unit that
  // touches one of the check's own files can only be held.
  for (const [name, units] of sides) {
    for (const u of units) {
      const file = told.pinned(u)
      if (file !== null) throw new Refused(`unit ${ordinal(u.id)} in ${name} touches ${file}, which is pinned: the check must be the same in every cell. Leave the unit out of A and B, and every cell has it`)
    }
  }
  if (ask.hold && ask.off) throw new Refused('name what to hold or what to leave off, not both')
  const beside = (picks: Pick[], flag: string): ChainUnit[] => {
    const units = [...new Set(picks.map(one))]
    for (const [name, mine] of sides) for (const u of units) if (mine.includes(u)) throw new Refused(`unit ${ordinal(u.id)} is in ${name} and in ${flag}`)
    return units
  }
  const hold = ask.hold && beside(ask.hold, '--hold')
  const off = ask.off && beside(ask.off, '--off')

  const needs = new Map(found.map((u) => [u, new Set(plan.closure([u.id]))]))
  // Those of `some` that one of `units` requires, itself or through others.
  const required = (units: ChainUnit[], some: ChainUnit[]): ChainUnit[] => some.filter((x) => units.some((u) => u !== x && needs.get(u)?.has(x.id)))

  const [byA, byB] = [required(a, b), required(b, a)]
  if (byA.length && byB.length) throw new Refused(`A requires B (${list(byA)}) and B requires A (${list(byB)}). Neither can be on without the other, so there is nothing to compare: choose fewer units`)
  const top: Side | null = byA.length ? 'A' : byB.length ? 'B' : null
  const low: Side = top === 'A' ? 'B' : 'A'
  // What is off in some version. A side that the other is made on is on in both of the two.
  const switches = sides.filter(([name]) => !top || name === top)
  const switched = switches.flatMap(([, units]) => units)
  const rest = found.filter((u) => !a.includes(u) && !b.includes(u))
  const without = (some: ChainUnit[]): ChainUnit[] => rest.filter((u) => !some.includes(u))

  // Each unit that cannot be as these two would have it, in words.
  const forced = (on: ChainUnit[], out: ChainUnit[]): string[] => {
    const wrong: string[] = []
    const say = (who: string, what: string, hit: ChainUnit[]): void => void (hit.length && wrong.push(`${who} requires ${what} (${list(hit)})`))
    for (const u of on) {
      for (const [name, units] of switches) say(named(u), name, required([u], units))
      say(named(u), 'what is off', required([u], out))
    }
    for (const [name, units] of sides) say(name, 'what is off', required(units, out))
    for (const u of out) if (told.pinned(u) !== null) wrong.push(`${named(u)} touches ${told.pinned(u)}, which is pinned: every version must have it`)
    return wrong
  }

  const out = hold ? without(hold) : (off ?? [])
  const s = without(out)
  const wrong = forced(s, out)
  if (wrong.length || (top !== null) !== (ask.onTop === true)) throw new Refused(refusal())

  const ids = (...some: ChainUnit[][]): number[] => some.flat().map((u) => u.id).sort((x, y) => x - y)
  const both = { name: 'both', ids: ids(s, a, b) }
  const alone = sides.filter(([name]) => name !== top).map(([name, units]) => ({ name, ids: ids(s, units) }))
  const versions = top ? [...alone, both] : [{ name: 'neither', ids: ids(s) }, ...alone, both]
  // The words above say why. This is the rule itself.
  for (const v of versions) if (!plan.check(v.ids).ok) throw new Refused(`the version ${v.name} does not hold all it requires, so nothing was run`)
  return { a, b, s, off: out, top, versions }

  function refusal(): string {
    const lines: string[] = []
    let shown = false
    const typed = (units: ChainUnit[]): string[] => units.map((u) => (found.filter((x) => x.name === u.name).length > 1 ? ordinal(u.id) : u.name))
    const command = (more: { hold?: ChainUnit[] | undefined; off?: ChainUnit[] | undefined }): string => {
      shown = true
      return `  ${told.command({ a: typed(a), b: typed(b), onTop: top !== null, ...(more.hold && { hold: typed(more.hold) }), ...(more.off && { off: typed(more.off) }) })}`
    }
    const said = (): string => [...lines, ...(shown ? [`Written for ${told.shell}.`] : [])].join('\n')
    if (top && !ask.onTop) lines.push(`${top} requires ${low}. Compare ${low} with ${low}+${top} to see what ${top} changes.`, `  ${top} requires ${list(top === 'A' ? byA : byB)}`)
    if (ask.onTop && !top) lines.push('Neither of A and B requires the other, so --on-top has no place here.')
    // Nothing else is in the way: the same choice with the right flag.
    if (!wrong.length) {
      if (!top) lines.push('Without it all four versions are run.')
      lines.push(command({ hold, off }))
      return said()
    }
    lines.push('Nothing was run. A choice cannot be as it is asked:', ...wrong.map((w) => `  ${w}`))

    // Who named what is on beside is told what a way on would change of it.
    const changes = (on: ChainUnit[]): string[] => {
      if (!hold && !off) return []
      const [more, less] = [on.filter((u) => !s.includes(u)), s.filter((u) => !on.includes(u))]
      return [...(more.length ? [`Not on as you asked it, on here: ${some(more)}`] : []), ...(less.length ? [`On as you asked it, off here: ${some(less)}`] : [])]
    }

    const gone = rest.filter((u) => off?.includes(u) || required([u], [...switched, ...(off ?? [])]).length)
    if (!forced(without(gone), gone).length) {
      const why = (u: ChainUnit): string => {
        if (off?.includes(u)) return 'left off as you asked'
        const who = switches.filter(([, units]) => required([u], units).length).map(([name]) => name)
        return `requires ${who.length ? who.join(' and ') : 'what you leave off'}`
      }
      lines.push(gone.length ? 'Leave these off in every version. Everything else stays on.' : 'Leave nothing off. Every other unit is on in every version.')
      lines.push(...gone.map((u) => `  ${named(u)}, ${why(u)}`), ...changes(without(gone)), command({ off: gone }))
    }

    const check = rest.filter((u) => told.pinned(u) !== null)
    const kept = (hold ?? []).filter((u) => !required([u], switched).length)
    const context = new Set(plan.closure([a, b, check, kept].flat().map((u) => u.id)))
    const common = rest.filter((u) => context.has(u.id))
    if (!forced(common, without(common)).length) {
      const by = (u: ChainUnit): string[] => [...sides, ['the check', check] as const].filter(([, units]) => units.includes(u) || required(units, [u]).length).map(([name]) => name)
      const needed = common.filter((u) => by(u).length)
      // What is held only because it was asked for is no requirement of A or B.
      const chosen = common.filter((u) => !by(u).length)
      lines.push(`Hold ${needed.length} required edits in ${top ? 'both' : 'all four'} versions.`, ...needed.map((u) => `  ${named(u)}, required by ${by(u).join(' and ')}`))
      if (chosen.length) lines.push('Held beside, as you asked:', ...chosen.map((u) => `  ${named(u)}${kept.includes(u) ? '' : `, required by ${list(kept.filter((x) => required([x], [u]).length))}`}`))
      lines.push('Everything else is off.', ...changes(common), command({ hold: common }))
    }

    // Where neither way is open, A and B themselves have to change.
    for (const [name, units] of switches) {
      const between = rest.filter((u) => required(units, [u]).length && required([u], units).length)
      if (between.length) lines.push(`${name} requires ${list(between)}, and that requires ${name}. Put it in ${name} too.`)
    }
    for (const u of check) if (required([u], switched).length) lines.push(`${named(u)} touches ${told.pinned(u)}, which is pinned, so it cannot be left off: this check cannot compare these.`)
    return said()
  }
}
