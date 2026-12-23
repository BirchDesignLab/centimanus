// What each version of a run holds, what is refused, and that the commands a refusal prints work as
// they are printed. The rules first, on chains in memory; then the real commands on a repository.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { choose } from '../src/choice.ts'
import type { Ask } from '../src/choice.ts'
import type { RunRecord, Unit } from '../src/compare.ts'
import { couldSit, main } from '../src/main.ts'
import { bytesCheck, bytesIn, inShell, lines, recipe, storeDir, tmp, world, write } from './helpers.ts'
import { planOf, reference } from './oracle.ts'

/** What a choice comes to on captures of these files: each version's units, or the words of the refusal. */
function asked(captures: Record<string, string>[], pinned: string[] = [], names: string[] = []) {
  const { plan } = planOf(captures.map((c) => Object.fromEntries(Object.entries(c).map(([p, text]) => [p, reference.lines(new Uint8Array(Buffer.from(text)))]))))
  plan.units.forEach((u, i) => (u.name = names[i] ?? `u${i + 1}`))
  const command = (more: { a: string[]; b: string[]; hold?: string[]; off?: string[]; onTop: boolean }): string => JSON.stringify(more)
  return (ask: Ask): Record<string, number[]> | string => {
    try {
      const c = choose(plan, ask, { pinned: (u) => (pinned.includes(u.path) ? u.path : null), shell: 'a test', command })
      return Object.fromEntries(c.versions.map((v) => [v.name, v.ids]))
    } catch (e) {
      return (e as Error).message
    }
  }
}

// Every command a refusal printed, each run in turn: it must come to versions, not to another refusal.
function printed(ask: (a: Ask) => Record<string, number[]> | string, said: Record<string, number[]> | string): Record<string, number[]>[] {
  assert.equal(typeof said, 'string')
  const commands = (said as string).split('\n').filter((l) => l.startsWith('  {'))
  return commands.map((line) => {
    const r = ask(JSON.parse(line) as Ask)
    assert.notEqual(typeof r, 'string', `${line}\n${r as string}`)
    return r as Record<string, number[]>
  })
}

// 1 and 2 on the first edge, 3 on 1, 4 on 3, and 5 beside.
const STORY = [
  { f: 'a\nb\n', g: 'g\n', h: 'h\n' },
  { f: 'a\npay(1)\nb\n', g: 'G\n', h: 'h\n' },
  { f: 'a\npay(2)\nb\n', g: 'G\n', h: 'h\n' },
  { f: 'a\npay(3)\nb\n', g: 'G\n', h: 'H\n' },
]

test('with nothing else named every other unit is on in all four versions', () => {
  const ask = asked(STORY)
  assert.deepEqual(ask({ a: [4], b: [2] }), { neither: [1, 3, 5], A: [1, 3, 4, 5], B: [1, 2, 3, 5], both: [1, 2, 3, 4, 5] })
  assert.deepEqual(ask({ a: [4], b: [2], off: [5] }), { neither: [1, 3], A: [1, 3, 4], B: [1, 2, 3], both: [1, 2, 3, 4] })
  assert.deepEqual(ask({ a: [2], b: [5], hold: [] }), { neither: [], A: [2], B: [5], both: [2, 5] })
})

test('a side that requires the other is refused in the exact words, whichever letter it has, and the command it prints works', () => {
  const ask = asked(STORY)
  const said = ask({ a: [3], b: [4] })
  assert.equal(said, 'B requires A. Compare A with A+B to see what B changes.\n  B requires #3 u3 f:1\n  {"a":["u3"],"b":["u4"],"onTop":true}\nWritten for a test.')
  assert.deepEqual(printed(ask, said), [{ A: [1, 2, 3, 5], both: [1, 2, 3, 4, 5] }])
  const turned = ask({ a: [4], b: [1] })
  assert.match(turned as string, /^A requires B\. Compare B with B\+A to see what A changes\.\n/)
  // What is asked beside is kept in the command.
  assert.deepEqual(printed(ask, ask({ a: [3], b: [4], off: [5] })), [{ A: [1, 2, 3], both: [1, 2, 3, 4] }])
})

test('--on-top where neither side requires the other promises four versions only when they can be run', () => {
  const ask = asked(STORY)
  const plain = ask({ a: [2], b: [4], onTop: true })
  assert.equal(plain, 'Neither of A and B requires the other, so --on-top has no place here.\nWithout it all four versions are run.\n  {"a":["u2"],"b":["u4"],"onTop":false}\nWritten for a test.')
  assert.deepEqual(printed(ask, plain), [{ neither: [1, 3, 5], A: [1, 2, 3, 5], B: [1, 3, 4, 5], both: [1, 2, 3, 4, 5] }])
  // 4 is on and requires 3: leaving the flag out alone would be refused.
  const stuck = ask({ a: [3], b: [2], onTop: true })
  assert.match(stuck as string, /^Neither of A and B requires the other, so --on-top has no place here\.\nNothing was run\./)
  assert.doesNotMatch(stuck as string, /all four versions are run/)
  assert.match(stuck as string, /^ {2}#4 u4 f:1 requires A \(#3 u3 f:1\)$/m)
  assert.deepEqual(printed(ask, stuck), [
    { neither: [1, 5], A: [1, 3, 5], B: [1, 2, 5], both: [1, 2, 3, 5] },
    { neither: [1], A: [1, 3], B: [1, 2], both: [1, 2, 3] },
  ])
})

test('a unit that cannot stay on with a switch off is named with that switch, and both ways on work', () => {
  const ask = asked(STORY)
  const said = ask({ a: [3], b: [2] }) as string
  assert.match(said, /^Nothing was run\./)
  assert.match(said, /^ {2}#4 u4 f:1 requires A \(#3 u3 f:1\)$/m)
  assert.match(said, /^Hold 1 required edits in all four versions\.\n {2}#1 u1 f:1, required by A$/m)
  assert.doesNotMatch(said, /as you asked/, 'nothing was asked to be held')
  assert.deepEqual(printed(ask, said), [
    { neither: [1, 5], A: [1, 3, 5], B: [1, 2, 5], both: [1, 2, 3, 5] },
    { neither: [1], A: [1, 3], B: [1, 2], both: [1, 2, 3] },
  ])
  // Nothing has to be held: that is said, and can be typed.
  const none = ask({ a: [1], b: [2] }) as string
  assert.match(none, /^Hold 0 required edits in all four versions\.$/m)
  assert.deepEqual(printed(ask, none)[1], { neither: [], A: [1], B: [2], both: [1, 2] })
  // One side on the other, and a third on both.
  const over = ask({ a: [1], b: [3] }) as string
  assert.match(over, /^B requires A\. Compare A with A\+B to see what B changes\.$/m)
  assert.match(over, /^ {2}#4 u4 f:1 requires B \(#3 u3 f:1\)$/m)
  assert.match(over, /^Hold 0 required edits in both versions\.$/m)
  assert.deepEqual(printed(ask, over), [{ A: [1, 2, 5], both: [1, 2, 3, 5] }, { A: [1], both: [1, 3] }])
})

test('a unit the choice itself would force on or off is named, and nothing is filled in', () => {
  const ask = asked(STORY)
  const held = ask({ a: [3], b: [2], hold: [5] }) as string
  assert.match(held, /^ {2}A requires what is off \(#1 u1 f:1\)$/m)
  assert.deepEqual(printed(ask, held).at(-1), { neither: [1, 5], A: [1, 3, 5], B: [1, 2, 5], both: [1, 2, 3, 5] }, 'what was held stays held')
  // What was asked to be held is no requirement, and each way says what it would change of the asking.
  assert.ok(held.includes('Hold 1 required edits in all four versions.\n  #1 u1 f:1, required by A\nHeld beside, as you asked:\n  #5 u5 h:1\nEverything else is off.\nNot on as you asked it, on here: #1 u1 f:1\n  {'), held)
  assert.ok(held.includes('  #4 u4 f:1, requires A\nNot on as you asked it, on here: #1 u1 f:1\n  {'), held)
  const more = asked([...STORY, { f: 'a\npay(3)\nb\n', g: 'G\n', h: 'HH\n' }])({ a: [4], b: [2], hold: [6] }) as string
  assert.ok(more.includes('Leave nothing off. Every other unit is on in every version.\nNot on as you asked it, on here: #1 u1 f:1, #3 u3 f:1, #5 u5 h:1\n'), more)
  assert.ok(more.includes('Hold 2 required edits in all four versions.\n  #1 u1 f:1, required by A\n  #3 u3 f:1, required by A\nHeld beside, as you asked:\n  #5 u5 h:1, required by #6 u6 h:1\n  #6 u6 h:1\n'), more)
  const forcing = ask({ a: [3], b: [2], hold: [1, 4] }) as string
  assert.match(forcing, /^ {2}#4 u4 f:1 requires A \(#3 u3 f:1\)$/m)
  assert.match(forcing, /^On as you asked it, off here: #4 u4 f:1$/m)
  assert.deepEqual(printed(ask, forcing).at(-1), { neither: [1], A: [1, 3], B: [1, 2], both: [1, 2, 3] })
  const off = ask({ a: [2], b: [5], off: [3] }) as string
  assert.match(off, /^ {2}#4 u4 f:1 requires what is off \(#3 u3 f:1\)$/m)
  assert.deepEqual(printed(ask, off)[0], { neither: [1], A: [1, 2], B: [1, 5], both: [1, 2, 5] })
  assert.equal(ask({ a: [3], b: [2], hold: [3] }), 'unit #3 is in A and in --hold')
  assert.equal(ask({ a: [3], b: [2], off: [2] }), 'unit #2 is in B and in --off')
  assert.equal(ask({ a: [3], b: [2], off: [4], hold: [1] }), 'name what to hold or what to leave off, not both')
})

test('units that share a name are written by their numbers, and the refusal of the name says which', () => {
  const back = [{ f: 'a\n', g: 'g\n' }, { f: 'b\n', g: 'g\n' }, { f: 'a\n', g: 'g\n' }, { f: 'b\n', g: 'G\n' }]
  const ask = asked(back, [], ['aaaaaa', 'bbbbbb', 'aaaaaa', '100000'])
  assert.equal(ask({ a: ['aaaaaa'], b: ['100000'] }), '2 units are named aaaaaa: use their numbers, #1 or #3')
  assert.match(ask({ a: [1], b: [2] }) as string, /\{"a":\["#1"\],"b":\["bbbbbb"\]/)
  assert.deepEqual(ask({ a: ['100000'], b: [3] }), { neither: [1, 2], A: [1, 2, 4], B: [1, 2, 3], both: [1, 2, 3, 4] })
  assert.match(ask({ a: ['200000'], b: [3] }) as string, /no unit named 200000 .*If it is a number, write #200000$/)
})

test('sides that require each other, and a unit between two of one side, are said, with no command that would not work', () => {
  const both = asked([{ f: '1\n', g: '1\n' }, { f: '2\n', g: '2\n' }, { f: '3\n', g: '3\n' }])
  assert.match(both({ a: [1, 4], b: [2, 3] }) as string, /^A requires B \(#2 u2 g:1\) and B requires A \(#1 u1 f:1\)\. Neither can be on without the other/)
  const ask = asked(STORY)
  const between = ask({ a: [1, 4], b: [2] })
  assert.match(between as string, /^A requires #3 u3 f:1, and that requires A\. Put it in A too\.$/m)
  assert.deepEqual(printed(ask, between), [])
  assert.deepEqual(ask({ a: [1, 3, 4], b: [2] }), { neither: [5], A: [1, 3, 4, 5], B: [2, 5], both: [1, 2, 3, 4, 5] })
})

test('a unit on the check\'s own files is on in every version: it cannot be left off, and the printed --hold has it', () => {
  const ask = asked(STORY, ['h'])
  assert.match(ask({ a: [4], b: [2], off: [5] }) as string, /#5 u5 h:1 touches h, which is pinned: every version must have it/)
  const said = ask({ a: [3], b: [2] }) as string
  assert.match(said, /^Hold 2 required edits in all four versions\.$/m)
  assert.match(said, /#5 u5 h:1, required by the check$/m)
  assert.deepEqual(printed(ask, said)[1], { neither: [1, 5], A: [1, 3, 5], B: [1, 2, 5], both: [1, 2, 3, 5] })
  // The check was changed twice, and the first change is a switch.
  const own = asked([{ f: '1\n', g: '1\n' }, { f: '2\n', g: '2\n' }, { c: '2\n', g: '2\n' }], ['c'])
  const stuck = own({ a: [1], b: [2] })
  assert.match(stuck as string, /#3 u3 c:1 touches c, which is pinned, so it cannot be left off: this check cannot compare these\.$/m)
  assert.deepEqual(printed(own, stuck), [])
})

// From here on: the commands, on a repository, with three captures after the pin.
const NAMES = ['f.txt', 'g.txt', 'h.txt']
function shop(label?: string) {
  const w = world({ 'f.txt': lines('a', 'b'), 'g.txt': 'g\n', 'h.txt': 'h\n' }, label)
  const data = tmp('compare-cli-data')
  const c = async (...argv: string[]) => {
    let out = ''
    let err = ''
    const code = await main(argv, { cwd: w.root, env: { ...process.env, CENTIMANUS_DATA: data }, out: (t) => void (out += t), err: (t) => void (err += t) })
    return { code, out, err }
  }
  return { root: w.root, data, c, file: recipe(bytesCheck(NAMES)) }
}

const recordOf = (out: string): RunRecord => JSON.parse(fs.readFileSync(path.join(/^traces: (.+)$/m.exec(out)?.[1] ?? '', 'run.json'), 'utf8')) as RunRecord
const bytes = (r: RunRecord): Record<string, string> => Object.fromEntries(r.cells.map((c) => [c.name, NAMES.map((n) => bytesIn(r, c.name)[n]).join('|')]))
const commandsIn = (err: string): string[] => err.split('\n').filter((l) => l.startsWith('  npm run compare -- ')).map((l) => l.trim())
// The arguments as a shell would give them: with nothing unusual in them these commands quote with double quotes alone.
const argvOf = (command: string): string[] => [...command.slice('npm run compare -- '.length).matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? (m[2] as string))

test('three captures through the commands: what now lists, what is refused, and each printed command run as printed', async () => {
  const { root, c, file } = shop()
  await c('pin', '--root', root)
  const f = (...middle: string[]): string => lines('a', ...middle, 'b')
  write(root, 'f.txt', f('pay(1)'))
  write(root, 'g.txt', 'G\n')
  await c('now', '--root', root)
  write(root, 'f.txt', f('pay(2)'))
  await c('now', '--root', root)
  write(root, 'f.txt', f('pay(3)'))
  write(root, 'h.txt', 'H\n')
  const { out } = await c('now', '--root', root)
  assert.match(out, /^the chain: 4 captures with the start's, 3 edges between those that differ$/m)
  const name = (id: number): string => new RegExp(`^ *#${id} +([0-9a-f]{6}) `, 'm').exec(out)?.[1] ?? ''
  assert.match(out, new RegExp(`^capture 1, \\S+\\n +#1 +${name(1)} +f\\.txt:2 +-0 \\+1 +pay\\(1\\)\\n +#2 +${name(2)} +g\\.txt:1 +-1 \\+1 +G\\ncapture 2, \\S+\\n +#3 +${name(3)} +f\\.txt:2 +-1 \\+1 +pay\\(2\\)\\n +requires #1 ${name(1)}\\ncapture 3, `, 'm'))
  assert.match(out, new RegExp(`^ +#4 +${name(4)} .*\\n +requires #3 ${name(3)}\\n +#5 +${name(5)} +h\\.txt:1 `, 'm'))

  const run = (...more: string[]) => c('run', '--root', root, '--recipe', file, ...more)
  // The dependent alone.
  const alone = await run('--a', '3', '--b', '4')
  assert.equal(alone.code, 2)
  assert.match(alone.err, /^compare: B requires A\. Compare A with A\+B to see what B changes\.$/m)
  const [pair, ...none] = commandsIn(alone.err)
  assert.deepEqual(none, [])
  const paired = recordOf((await c(...argvOf(pair as string))).out)
  assert.deepEqual(bytes(paired), { A: `${f('pay(2)')}|G\n|H\n`, both: `${f('pay(3)')}|G\n|H\n` })
  assert.deepEqual([paired.top, paired.requires, paired.s], ['B', { a: [1], b: [1, 3] }, [1, 2, 5]])

  // One left on that is made on a switch.
  const left = await run('--a', '3', '--b', '2', '--twice')
  assert.equal(left.code, 2)
  const commands = commandsIn(left.err)
  assert.equal(commands.length, 2)
  assert.ok(commands[0]?.includes(` --off "${name(4)}" `) && commands[1]?.includes(` --hold "${name(1)}" `), left.err)
  assert.ok(commands.every((l) => l.endsWith(' --twice')))
  // Without --twice: each attempt is a check of its own, and one is enough here.
  const [off, hold] = commands.map((l) => l.replace(' --twice', ''))
  const four = (h: string): Record<string, string> => ({ neither: `${f('pay(1)')}|g\n|${h}`, A: `${f('pay(2)')}|g\n|${h}`, B: `${f('pay(1)')}|G\n|${h}`, both: `${f('pay(2)')}|G\n|${h}` })
  const { out: said } = await c(...argvOf(off as string))
  assert.deepEqual(bytes(recordOf(said)), four('H\n'))
  assert.match(said, /^off in every cell: 1 unit, so no cell is the finish: #4 f\.txt:2$/m)
  const held = await c(...argvOf(hold as string))
  assert.equal(held.code, 0, held.err)
  assert.deepEqual(bytes(recordOf(held.out)), four('h\n'))
  assert.match(held.out, /^A requires: #1 f\.txt:2$/m)
  assert.deepEqual([recordOf(held.out).s, recordOf(held.out).off], [[1], [4, 5]])
  assert.match((await c('show', '--root', root)).out, /^A requires: #1 f\.txt:2$/m)
})

test('a printed command is run by the real shell as printed, from a folder whose name no shell takes bare', async () => {
  const { root, data, c, file } = shop("compare O'Brien $demo")
  await c('pin', '--root', root)
  write(root, 'f.txt', lines('A', 'b'))
  write(root, 'g.txt', 'G\n')
  await c('now', '--root', root)
  write(root, 'f.txt', lines('AA', 'b'))
  await c('now', '--root', root)
  const said = await c('run', '--root', root, '--a', '#1', '--b', '2', '--recipe', file)
  assert.match(said.err, new RegExp(`^Written for ${process.platform === 'win32' ? 'PowerShell' : 'a POSIX shell'}\\.$`, 'm'))
  const [off] = commandsIn(said.err)
  const out = inShell(off as string, { cwd: path.resolve(import.meta.dirname, '..', '..'), env: { ...process.env, CENTIMANUS_DATA: data } })
  assert.deepEqual(bytes(recordOf(out)), { neither: `${lines('a', 'b')}|g\n|h\n`, A: `${lines('A', 'b')}|g\n|h\n`, B: `${lines('a', 'b')}|G\n|h\n`, both: `${lines('A', 'b')}|G\n|h\n` })
})

test('chain lists the captures and takes none, and now --flat over more than one edge has nothing run could take', async () => {
  const { root, c } = shop()
  assert.match((await c('chain', '--root', root)).err, /pin first/)
  await c('pin', '--root', root)
  assert.match((await c('chain', '--root', root)).out, /^ +0 +\S+ +the start\n`run` has no finish yet: `now` takes one\n$/)
  write(root, 'g.txt', '2\n')
  await c('now', '--root', root)
  await c('now', '--root', root)
  write(root, 'g.txt', '3\n')
  write(root, 'h.txt', 'H\n')
  const { out } = await c('now', '--root', root, '--flat')
  assert.match(out, /^ +- +g\.txt:1 +-1 \+1 +3\n +- +h\.txt:1 +-1 \+1 +H\nas one diff, to read: /m)
  // A save no capture has: chain does not look.
  write(root, 'f.txt', 'never captured\n')
  const listed = await c('chain', '--root', root)
  assert.match(listed.out, /^ +0 +\S+ +the start\n +1 +\S+ +1 unit in 1 file: g\.txt\n +2 +\S+ +as the one before\n +3 +\S+ +2 units in 2 files: g\.txt, h\.txt\n`run` takes the chain up to capture 3\n$/)
  assert.equal((await c('chain', '--root', root)).out, listed.out)
})

test('now --flat on one edge freezes that edge before it prints numbers, and is what now prints', async () => {
  const { root, data, c, file } = shop()
  write(root, 'f.txt', lines('x', 'x'))
  await c('pin', '--root', root)
  write(root, 'f.txt', lines('x'))
  write(root, 'g.txt', 'G\n')
  const flat = await c('now', '--root', root, '--flat')
  const record = fs.readdirSync(path.join(storeDir(data), 'edges'))
  assert.equal(record.length, 1, 'written down')
  assert.match(flat.out, /^ +#1 +[0-9a-f]{6} +f\.txt:1 .*\n +Unit [0-9a-f]{6} could remove either line 1 or 2\. Replay uses line 2\.\n +#2 /m)
  const numbered = (out: string): string[] => out.split('\n').filter((line) => /#\d/.test(line))
  assert.deepEqual(numbered((await c('now', '--root', root)).out), numbered(flat.out))
  assert.equal((await c('run', '--root', root, '--a', '#1', '--b', '#2', '--recipe', file)).code, 0)
})

test('a change made, undone and made again has one name twice: it is refused, and its numbers work', async () => {
  const { root, c, file } = shop()
  await c('pin', '--root', root)
  for (const text of ['b\n', 'g\n', 'b\n']) {
    write(root, 'g.txt', text)
    await c('now', '--root', root)
  }
  write(root, 'h.txt', 'H\n')
  const { out } = await c('now', '--root', root)
  const names = [...out.matchAll(/^ +#\d +([0-9a-f]{6}) /gm)].map((m) => m[1])
  assert.equal(names[0], names[2])
  const run = (a: string) => c('run', '--root', root, '--a', a, '--b', '#4', '--recipe', file)
  assert.match((await run(names[0] as string)).err, /2 units are named [0-9a-f]{6}: use their numbers, #1 or #3/)
  assert.deepEqual(recordOf((await run('#3')).out).a, [3])
  assert.match((await c('--help')).out, /can repeat: a change made, undone and made again has one name twice\. #n always works\./)
})

test('a capture that was kept and could not be listed is warned of, beside the last one run takes', async () => {
  const { root, data, c, file } = shop()
  await c('pin', '--root', root)
  write(root, 'f.txt', lines('A', 'b'))
  write(root, 'g.txt', 'G\n')
  await c('now', '--root', root)
  const listing = path.join(storeDir(data), 'edges.json')
  const good = fs.readFileSync(listing)
  fs.writeFileSync(listing, 'damaged')
  write(root, 'h.txt', 'H\n')
  assert.equal((await c('now', '--root', root)).code, 2)
  fs.writeFileSync(listing, good)
  const { out, err } = await c('chain', '--root', root)
  assert.match(out, /^ +1 +\S+ +2 units in 2 files: f\.txt, g\.txt\n +2 +\S+ +not listed\n`run` takes the chain up to capture 1\nnot listed: capture 2\. A `now` kept it and could not list the units/m, err)
  assert.equal(recordOf((await c('run', '--root', root, '--a', '1', '--b', '2', '--recipe', file)).out).captures, 2)
  await c('now', '--root', root)
  assert.match((await c('chain', '--root', root)).out, /^ +2 +\S+ +1 unit in 1 file: h\.txt\n +3 +\S+ +as the one before\n`run` takes the chain up to capture 3\n$/m)
})

test('a unit that could sit elsewhere is said in the exact words, and the general sentence only where a marked unit is on', async () => {
  const general = 'Lineage is reconstructed from snapshots. Unmarked matches may also have alternatives. This does not identify the writer.\n'
  const times = (text: string, part: string): number => text.split(part).length - 1
  const { root, c, file } = shop()
  write(root, 'f.txt', lines('x', 'x'))
  await c('pin', '--root', root)
  write(root, 'f.txt', lines('x'))
  write(root, 'g.txt', 'G\n')
  write(root, 'h.txt', 'H\n')
  await c('now', '--root', root)
  write(root, 'f.txt', lines('v'))
  const { out } = await c('now', '--root', root)
  const name = (id: number): string => new RegExp(`^ *#${id} +([0-9a-f]{6}) `, 'm').exec(out)?.[1] ?? ''
  const sits = `Unit ${name(1)} could remove either line 1 or 2. Replay uses line 2.\n`
  assert.ok(out.includes(`     ${sits}`), out)
  assert.ok(out.includes(`     depends on a match at unit #1 ${name(1)}\n`), out)
  assert.ok(out.endsWith(general) && times(out, general) === 1, out)
  assert.doesNotMatch(out, /inferred/i)

  const run = async (...more: string[]): Promise<string> => (await c('run', '--root', root, '--a', '2', '--b', '3', '--recipe', file, ...more)).out
  const goes = `Unit ${name(4)} depends on a match at unit ${name(1)}.\n`
  const held = await run()
  assert.ok(held.includes(`${sits}${goes}${general}`) && times(held, general) === 1, held)
  assert.deepEqual(recordOf(held).units.map((u) => [u.match && [u.match.up, u.match.down], u.depends, u.inferred]), [[[1, 0], [], true], [null, [], false], [null, [], false], [null, [1], true]])
  // Only the one that goes by it, though it is off itself.
  const by = await run('--off', '1')
  assert.ok(by.includes(goes + general) && !by.includes(sits), by)
  assert.doesNotMatch(await run('--off', '1,4'), /Lineage|could remove/)
  assert.ok((await c('show', '--root', root)).out.includes('off in every cell: 2 units'))
})

test('where else a unit could sit is said by what it does, in lines as they apply', () => {
  const said = (range: [number, number, number, number], up: number, down: number): string => {
    const [oldAt, oldCount, newAt, newCount] = range
    return couldSit({ range: { oldAt, oldCount, newAt, newCount } } as Unit, { up, down, lines: [], joins: [0, 0] }, 'c4b12d')
  }
  assert.equal(said([1, 1, 1, 0], 1, 0), 'Unit c4b12d could remove either line 1 or 2. Replay uses line 2.')
  assert.equal(said([4, 0, 6, 1], 0, 1), 'Unit c4b12d could add either line 7 or 8. Replay uses line 7.')
  assert.equal(said([4, 1, 6, 2], 1, 1), 'Unit c4b12d could change either line 4, 5 or 6. Replay uses line 5.')
  assert.equal(said([4, 2, 4, 0], 0, 1), 'Unit c4b12d could remove either lines 5-6 or 6-7. Replay uses lines 5-6.')
  assert.equal(said([4, 0, 4, 1], 4, 10), 'Unit c4b12d could add line 1 or any place down to 15. Replay uses line 5.')
})
