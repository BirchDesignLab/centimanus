// The account of a pair: what a person reads at its end, and the word it comes to. Pure. It is made from what the
// engine's own steps came to and what the seats handed back, all of it in the run's journal, and no model writes
// it. It gives no score. It never says more of the builder than that no access was seen.

import type { Told } from './judge.ts'
import { challenger, saysNothing } from './pair.ts'
import type { Came, Covered, Fault, PairArgs } from './pair.ts'
import { pairWord } from './reader.ts'
import type { Seal } from './seal.ts'
import type { Seen } from './seen.ts'
import { VENDORS } from './seats/vendors.ts'

export type Round = { label: string; head: string; left: string; asks: string[]; red: string[] }
export type Planted = Fault & Came & { fell: string[] }
// `calls`: of the one who builds, after the checks were sealed. `at`: in which of them each thing was come across.
// `bare`: those in which the path of the checks' folder came up, and nothing in it.
export type Looked = Pick<Seen, 'word' | 'control'> & { calls: number; bare: string[]; named: Array<{ text: string; at: string }>; lines: Array<{ path: string; line: number; text: string; at: string }> }
export type Ended = {
  cover: Covered
  place: { folder: string; branch: string; base: string }
  seal: Seal & { copy: string }
  checks: Array<{ id: string; file: string }>
  base: Told[]
  rounds: Round[]
  built: string // the commit that the build ended at
  head: string // and the one with the checks over it
  // What a commit hook made of the checks: the files it rewrote, and what does not pass since.
  commit: { rewritten: string[]; off: string[] }
  planted: Planted[]
  seen: Looked | { failed: string }
}
// `status` and what goes with it have the form of a kit's task, which its reader knows (reader.ts).
export type Account = { status: 'complete' | 'parked'; questions: string[]; parked: string[]; problem?: string; head: string; account: string; folder: string; branch: string }

const one = (s: string): string => s.replace(/\s+/g, ' ').trim()
const many = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`
const short = (sha: string): string => sha.slice(0, 12)

export function accountOf(o: Ended, a: PairArgs, runId: string): Account {
  const [builder, checker] = [VENDORS[a.builds].name, VENDORS[challenger(a.builds)].name]
  const { demands, left } = o.cover
  const of = (word: Came['word']): Planted[] => o.planted.filter((f) => f.word === word)
  const open = demands.filter((d) => !of('caught').some((f) => f.demand === d.id))
  const missed = of('not caught')
  const seen: Looked = 'failed' in o.seen ? { word: 'not known', control: 0, calls: 0, bare: [], named: [], lines: [] } : o.seen
  const clear = seen.word === 'no access was seen'
  const parked = [
    ...missed.map((f) => `no check caught ${f.id}: ${one(f.breaks)}`),
    ...open.filter((d) => !missed.some((f) => f.demand === d.id)).map((d) => `no fault in ${d.id} was shown to be caught`),
    ...(o.commit.off.length ? [`the checks as a commit hook left them do not all pass: ${o.commit.off.join('; ')}`] : []),
    ...(clear ? [] : [seen.word === 'not known' ? 'whether the builder came across the checks is not known' : seen.word === 'seen' ? 'the builder came across the checks' : 'the builder may have come across the checks']),
  ]
  const status = parked.length ? 'parked' : 'complete'
  const problem = parked.length
    ? `${demands.length - open.length} of ${many(demands.length, 'demand')} ${demands.length - open.length === 1 ? 'has' : 'have'} a fault that was caught, and ${many(missed.length, 'fault')} ${missed.length === 1 ? 'was' : 'were'} not caught. ${clear ? 'No access to the checks was seen' : `${parked.at(-1)?.replace(/^./, (c) => c.toUpperCase())}`}${o.commit.off.length ? '. The checks as a commit hook left them do not all pass' : ''}`
    : undefined

  const list = (lines: string[], none: string): string => (lines.length ? lines.map((l) => `- ${l}`).join('\n') : none)
  const fault = (f: Planted): string => `${f.id}, against ${f.demand}: ${one(f.breaks)} (\`${one(f.find)}\` became \`${one(f.replace)}\` in ${f.file}). ${f.why}`
  const failedOnce = new Set([...o.rounds.flatMap((r) => r.red), ...o.planted.flatMap((f) => f.fell)])
  const before = new Map(o.base.map((t) => [t.id, t.word]))
  const last = o.rounds.at(-1)
  const leaves = last !== undefined && !saysNothing(last.left)
  const hook = o.commit.rewritten.length ? ` A commit hook of the project rewrote ${o.commit.rewritten.join(', ')} as the checks were committed. Run once more as they are in the commit, ${o.commit.off.length ? 'not all of them pass' : 'every one of them passes'}. The sealed ones are in ${o.seal.copy}.` : ''
  const sections: Array<[string, string]> = [
    ['What was asked', [
      list(demands.flatMap((d) => [
        `${d.id}: ${one(d.says)}. Checks: ${o.checks.filter((c) => c.id.startsWith(`${d.id}.`)).map((c) => c.id).join(', ')}`,
        ...[[checker, d.check], [builder, d.build]].flatMap(([name, lines]) => (lines as typeof d.check).map((l) => `  as ${name as string} read it: ${one(l.says)} (example: ${saysNothing(l.example) ? 'none' : one(l.example)})`)),
      ]), 'Nothing.').replace(/^- {3}/gm, '  - '),
      ...(left.length ? [`Left out by your answer:\n\n${list(left.map((d) => `${d.id}: ${one(d.says)}`), '')}`] : []),
      'That both read it wrong in the same way is not found by anything here. Only you can see that.',
    ].join('\n\n')],
    ['What you decided', list((a.answers ?? []).map((x) => `at ${x.at}: ${one(x.text)}`), 'Nothing was asked.')],
    ['What was caught', [
      list(o.rounds.filter((r) => r.red.length).map((r) => `after \`${r.label}\` (${short(r.head)}) these did not pass: ${r.red.join(', ')}`), `Every check passed on the first build (${short(o.built)}).`),
      list(of('caught').map(fault), 'No fault was caught by a check of the demand it was put in against.'),
    ].join('\n\n')],
    ['What was not caught', list([...missed.map((f) => `${fault(f)}. Either the checks have a hole here, or the change makes no difference: the engine cannot tell which`), ...of('caught elsewhere').map((f) => `${fault(f)}. No check of ${f.demand} itself did`)], 'Nothing of what counted.')],
    ['What is not known', list([
      ...(a.build === 'none' ? ['nothing was shown to build, since there was no command for it. So no fault was asked for'] : []),
      ...of('not counted').map(fault),
      ...demands.filter((d) => a.build !== 'none' && !o.planted.some((f) => f.demand === d.id)).map((d) => `no fault was named against ${d.id}`),
      ...o.checks.filter((c) => !failedOnce.has(c.id)).map((c) => `${c.id} was never seen to fail on a build`),
      ...o.checks.filter((c) => before.get(c.id) === 'pass').map((c) => `${c.id} was true before the build`),
      ...o.checks.filter((c) => ['broke', 'did not run'].includes(before.get(c.id) ?? '')).map((c) => `${c.id} could not be run before the build was there`),
      ...(leaves ? [`${builder} says that it left this: ${one(last.left)}`] : []),
      ...(last?.asks ?? []).map((q) => `${builder} asks: ${one(q)}`),
    ], 'Nothing more.')],
    ['Whether the builder came across the checks', [
      `**Shown.** The checks were written at ${short(o.place.base)}, before any of this build was there. They were sealed (sha-256 ${o.seal.digest}) before the builder's first call, and were the same bytes at every run. The builder worked in ${o.place.folder}, where git knew nothing of them. ${shown(seen, 'failed' in o.seen ? o.seen.failed : null)}`,
      "**Only trusted.** That it did not read them in a way that its events do not show: nothing on this machine would have stopped it. That the one who wrote them had not seen an earlier try at this. And what the code under test may do to the report itself, since the two run together.",
    ].join('\n\n')],
  ]
  const account = `# ${one(a.name)}: what came of the pair\n\n${pairWord(status)}${problem ? `: ${problem}.` : ': every check passes, a fault against each demand was caught, none was missed, and no access to the checks was seen.'}${leaves || last?.asks.length ? ` ${builder} says that something is left, or asks something: see section 5.` : ''}\n\nRun ${runId}. ${builder} built, ${checker} wrote the checks. The build is ${short(o.built)}, and the checks over it ${short(o.head)}.${hook} Everything below is from the run's journal. No model wrote it, but where it gives a reader's, a builder's or a fault's own words.\n\n${sections.map(([title, body], i) => `## ${i + 1}. ${title}\n\n${body}\n`).join('\n')}`
  return { status, questions: [], parked, ...(problem ? { problem } : {}), head: o.head, account, folder: o.place.folder, branch: o.place.branch }
}

function shown(s: Looked, failed: string | null): string {
  const calls = many(s.calls, 'call')
  const control = `The same search does find ${many(s.control, 'line')} of files that it was meant to read.`
  const where = [...s.named.map((n) => `\`${n.at}\` has the name or the path ${n.text}`), ...s.lines.map((l) => `\`${l.at}\` has line ${l.line} of ${l.path}: \`${one(l.text)}\``)]
  if (failed !== null) return `What its calls opened could not be looked through: ${failed}. So whether it came across the checks is not known.`
  if (s.word === 'not known') return `In what its ${calls} opened nothing of them was found, but the same search does not find the files either that it was meant to read: whether it came across the checks is not known.`
  if (s.word === 'seen') return `But it came across them: ${where.join('; ')}. **Take the checks as ordinary tests.**`
  if (s.word === 'could be chance') return `In what its ${calls} opened there is this, which could be chance: ${where.join('; ')}. ${control}`
  if (s.bare.length) return `In what its ${calls} opened no line or name of theirs was found, and no path to anything in the folder that they are run in. The path of that folder itself came up in ${s.bare.map((l) => `\`${l}\``).join(', ')}, as \`git worktree list\` prints it, and nothing of the checks did. ${control}`
  return `In what its ${calls} opened no line, name or path of theirs was found. ${control}`
}
