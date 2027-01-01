// One command for a wave of a plan's tasks: the kit is installed in the worked repo if it is not
// there, the wave's args are built by the kit's own builder, and the wave is run. What main.ts
// needs for that, and what is said when any kit run ends: what it came to, what it asks, and the
// command that goes on from it.
//
// The kit's source folder (the one holding scripts/install.mjs and scripts/sdd-args.mjs) is named
// with --kit or CENTIMANUS_KIT. Its two scripts are used as their own header comments describe them
// (tare 1.7.1, read 12-14-26): install.mjs --for <repo>, and sdd-args.mjs's exported build().

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { ACCOUNT_FILE, BRIEF_LEFT, PAIR, REVIEW } from './reader.ts'
import { branchMoved, decidable } from './continue.ts'
import type { Prior } from './continue.ts'
import { linkId, linksIn, targetOf } from './bring.ts'
import { envVar } from './env.ts'
import { realOf, within } from './paths.ts'
import { MANIFEST, compareVersions } from './kit.ts'
import { pushArgs } from './outgoing.ts'
import { againLine, byHand, isFile, nothingAsked, openPull, reviewLine, stoppedAtPush, tail, takeReview, thenNamed, track, word } from './review.ts'
import type { Asked, Held, Left, Runs, Steps } from './review.ts'
import { noGate, takeGate, wholeGate } from './show.ts'
import type { Gate } from './show.ts'

export type Then = 'push' | 'pr'
export type WaveOptions = {
  plan: string
  tasks: string
  repo: string
  name: string
  budget?: string
  carries?: string
  commit?: string
  kit: string | null
  // The seat's time limit as the kit is told it (whole minutes, 1 to 1440), from the run's own
  // --timeout-min. Absent when that is under a minute: the kit is told nothing then.
  timeoutMin?: number
  // How many times a run whose calls failed is gone on from without asking: only the failed calls
  // are made again, so nothing is decided by it.
  retries: number
  then: Then | null
  review: Asked // --review, --review-cap: who reviews the branch before its pull request (review.ts)
  gate: Gate // --show, --expect, --run-id-file (show.ts)
  rest: string[] // run's own options, passed on as they are
}

export const WAVE_USAGE = 'usage: npm run engine -- wave --plan <plan.md> --task <n[,m...]> --repo <dir> --cap <n> [--name <wave>] [--budget lean|standard|strict] [--carries <text|@file>] [--commit implementer|none|controller] [--kit <dir>] [--retries <n>] [--then push|pr] [--review claude|codex|none] [--review-cap <n>] [--show [--seats-only] | --expect <digest>] [--run-id-file <file>] [run\'s options]'

// One task's name, as the kit's builder takes it (sdd-args.mjs): the engine refuses the rest before
// anything is built.
const TASK_NAME = /^(?!0)[A-Za-z0-9](?:[A-Za-z0-9._-]{0,38}[A-Za-z0-9])?$/

// What the kit is told of the seat's time limit: the run's --timeout-min (default 30) floored, none
// under a minute, at most a day. A seat told less time than it has is safe; told more, it is not.
export function seatMinutes(rest: string[]): number | undefined {
  const at = rest.lastIndexOf('--timeout-min')
  const n = at < 0 ? 30 : rest[at + 1] === undefined || rest[at + 1]?.trim() === '' ? Number.NaN : Number(rest[at + 1])
  if (!Number.isFinite(n)) return undefined
  return n < 1 ? undefined : Math.min(1440, Math.floor(n))
}

export const FLAGS_ALONE = new Set(['--default-context', '--fallback', '--wait'])

export function parseWave(argv: string[], env: Record<string, string | undefined> = process.env, now = Date.now()): WaveOptions {
  const o: Partial<WaveOptions> & { rest: string[] } = { rest: [] }
  const gate = noGate()
  const review = nothingAsked()
  let retries = 1
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    const next = (): string => {
      const v = argv[++i]
      if (v === undefined) throw new Error(`${a} needs a value`)
      return v
    }
    if (a === '--plan') o.plan = path.resolve(next())
    else if (a === '--task') o.tasks = next()
    else if (a === '--repo') o.repo = path.resolve(next())
    else if (a === '--name') o.name = next()
    else if (a === '--budget') o.budget = next()
    else if (a === '--carries') o.carries = next()
    else if (a === '--commit') o.commit = next()
    else if (a === '--kit') o.kit = path.resolve(next())
    else if (a === '--retries') {
      retries = Number(next())
      if (!Number.isInteger(retries) || retries < 0 || retries > 5) throw new Error('--retries must be a whole number from 0 to 5')
    } else if (a === '--then') o.then = thenNamed(next())
    else if (a === '--seats-only') gate.seatsOnly = true
    else if (takeReview(review, a, next) || takeGate(gate, a, next)) continue
    else if (a === '--cwd' || a === '--args') throw new Error(`${a} is not taken: a wave works in --repo, on the args the kit builds`)
    else if (a.startsWith('--')) {
      o.rest.push(a)
      if (!FLAGS_ALONE.has(a) && i + 1 < argv.length) o.rest.push(argv[++i] as string)
    } else throw new Error(`unexpected argument ${a}`)
  }
  if (!o.plan || !o.tasks || !o.repo) throw new Error(WAVE_USAGE)
  const names = o.tasks.split(',')
  const bad = names.find((n) => !TASK_NAME.test(n))
  if (bad !== undefined) throw new Error(`--task must be task names joined by commas; "${bad}" is not one: a name is a positive whole number, or letters, digits, dots, dashes and underscores that start and end with a letter or digit, at most 40 characters, with no leading zero`)
  if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) throw new Error(`--task names a task twice: "${o.tasks}"`)
  const name = o.name ?? `w${now.toString(36)}`
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/.test(name)) throw new Error(`--name must be letters, digits, dots, dashes and underscores, not "${name}"`)
  const kit = o.kit ?? (envVar('CENTIMANUS_KIT', env) ? path.resolve(envVar('CENTIMANUS_KIT', env) as string) : null)
  const timeoutMin = seatMinutes(o.rest)
  return { plan: o.plan, tasks: o.tasks, repo: o.repo, name, ...(timeoutMin === undefined ? {} : { timeoutMin }), ...(o.budget ? { budget: o.budget } : {}), ...(o.carries ? { carries: o.carries } : {}), ...(o.commit ? { commit: o.commit } : {}), kit, retries, then: o.then ?? null, review, gate: wholeGate(gate), rest: o.rest }
}

export const installedKit = (repo: string): string => path.join(repo, '.claude', 'sdd-kit')

// The kit's own version, as its source folder says it: the kitVersion() of scripts/lib/profile.mjs.
// Null when the module or the function is not there, or throws: then it is not known.
async function sourceVersion(kit: string): Promise<string | null> {
  const file = path.join(kit, 'scripts', 'lib', 'profile.mjs')
  if (!fs.existsSync(file)) return null
  try {
    const mod = (await import(pathToFileURL(file).href)) as { kitVersion?: () => unknown }
    const v = typeof mod.kitVersion === 'function' ? mod.kitVersion() : null
    return typeof v === 'string' && v.trim() !== '' ? v.trim() : null
  } catch {
    return null
  }
}

// The version the repo's installed kit says it is, from its manifest. Null when it says none.
function installedVersion(repo: string): string | null {
  try {
    const v = (JSON.parse(fs.readFileSync(path.join(installedKit(repo), MANIFEST), 'utf8')) as { version?: unknown }).version
    return typeof v === 'string' && v.trim() !== '' ? v.trim() : null
  } catch {
    return null
  }
}

// The wave script installed in the worked repo, installed first when it is not there, and again when
// the kit folder named is newer than what is installed (a repo keeps running the kit it was given
// until it is told otherwise, so the kit's fixes would never reach it). A kit folder older than the
// installed one is left, and said. Throws, saying why, when there is no kit to install from or the
// install did not leave one. `dry`: nothing is installed, and where it would be it throws, since the kit is
// what says who a wave asks.
export async function ensureKit(o: Pick<WaveOptions, 'kit' | 'repo'>, say: (line: string) => void, dry = false): Promise<string> {
  const script = path.join(installedKit(o.repo), 'sdd-wave.js')
  const there = fs.existsSync(script)
  let was: string | null = null
  if (there) {
    if (!o.kit) return script
    was = installedVersion(o.repo)
    const now = await sourceVersion(o.kit)
    const order = was !== null && now !== null ? compareVersions(now, was) : null
    if (order === -1) say(`the kit in ${installedKit(o.repo)} is ${was}, newer than ${now} in ${o.kit}; it is left as it is`)
    if (order !== 1) return script
    was = was as string
  }
  if (!o.kit) throw new Error(`no kit is installed in ${o.repo}, and none is named to install from: name the kit's folder with --kit <dir> or CENTIMANUS_KIT`)
  const installer = path.join(o.kit, 'scripts', 'install.mjs')
  if (!fs.existsSync(installer)) throw new Error(`${o.kit} is not the kit's folder: it has no scripts/install.mjs`)
  if (dry) throw new Error(`${was === null ? `the kit is not installed in ${o.repo}` : `the kit in ${installedKit(o.repo)} is ${was}, and a start installs a newer one`}, and the kit is what says who a wave asks. To install it: node "${installer}" --for "${o.repo}"`)
  const got = spawnSync(process.execPath, [installer, '--for', o.repo], { encoding: 'utf8', timeout: 120_000 })
  if (got.status !== 0 || !fs.existsSync(script)) throw new Error(`the kit could not be installed in ${o.repo}: ${(got.stderr || got.stdout || String(got.error ?? 'no output')).trim().split('\n').slice(-3).join(' ')}`)
  say(was === null ? `the kit was installed in ${installedKit(o.repo)}` : `the kit in ${installedKit(o.repo)} was ${was}; installed ${installedVersion(o.repo) ?? (await sourceVersion(o.kit)) ?? 'a newer one'} from ${o.kit}`)
  return script
}

type Built = { warnings?: string[]; tasks?: Array<{ task: unknown; title?: unknown }>; wave?: { argsFile?: unknown; args?: unknown } }

// The kit's own builder, asked for this wave's args. `dry`: it writes nothing, and is told of a branch and a
// commit, so that git is not asked: neither has a say in who a wave asks. `force` is for the args that a look or a
// start left here: they name another commit, and the builder refuses to go over them, also where it writes nothing.
async function askBuilder(o: WaveOptions, dry = false): Promise<Built> {
  if (!o.kit) throw new Error("the wave's args are built by the kit's own builder: name the kit's folder with --kit <dir> or CENTIMANUS_KIT")
  const builder = path.join(o.kit, 'scripts', 'sdd-args.mjs')
  if (!fs.existsSync(builder)) throw new Error(`${o.kit} is not the kit's folder: it has no scripts/sdd-args.mjs`)
  if (!isFile(o.plan)) throw new Error(`the plan does not exist, or is no file: ${o.plan}`)
  const mod = (await import(pathToFileURL(builder).href)) as { build?: (o: Record<string, unknown>, git?: () => string) => Built }
  if (typeof mod.build !== 'function') throw new Error(`${builder} exports no build(): this kit is not one the wave command knows how to ask`)
  // One that does not know the word would write them.
  if (dry && !/\bdryRun\b/.test(fs.readFileSync(builder, 'utf8'))) throw new Error(`${builder} cannot say a wave's args without writing them`)
  const workDir = path.join(o.repo, 'sandbox', 'sdd', `${path.basename(o.plan, path.extname(o.plan))}-${o.name}`)
  return mod.build({
    kit: installedKit(o.repo), plan: o.plan, task: o.tasks, repo: o.repo, wave: o.name, workDir,
    // An older kit's build() ignores it, so it is always safe to pass.
    ...(o.timeoutMin === undefined ? {} : { timeoutMin: o.timeoutMin }),
    ...(o.budget ? { budget: o.budget } : {}), ...(o.carries ? { carries: o.carries } : {}), ...(o.commit ? { commit: o.commit } : {}),
    ...(dry ? { dryRun: true, force: true, branch: 'to-come', base: '0'.repeat(40) } : {}),
  }, ...(dry ? [() => ''] : []))
}

// The wave's args, built by the kit's own builder, in a work folder of the wave's own inside the
// worked repo. Returns the args file.
export async function buildWave(o: WaveOptions, say: (line: string) => void): Promise<string> {
  const r = await askBuilder(o)
  for (const w of r.warnings ?? []) say(`the kit warns: ${w}`)
  for (const t of r.tasks ?? []) say(`task ${String(t.task)}${typeof t.title === 'string' ? `: ${t.title}` : ''}`)
  const file = r.wave?.argsFile
  if (typeof file !== 'string' || !fs.existsSync(file)) throw new Error("the kit's builder returned no wave args file")
  return file
}

// The script and args of the same wave with nothing installed, built or written, for who would be paid
// (--seats-only). Throws where they cannot be told.
export async function dryWave(o: WaveOptions): Promise<{ script: string; args: unknown }> {
  const script = await ensureKit(o, () => {}, true)
  const args = (await askBuilder(o, true)).wave?.args
  if (args === null || typeof args !== 'object') throw new Error("the kit's builder returned no wave args")
  return { script, args }
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

// What a run that ended came to, what it asks, and the command that goes on from it. Pure.
export function whatNow(p: Prior): string[] {
  const go = `npm run engine -- continue ${p.runId}`
  const failed = p.failed > 0 ? [`${p.failed} call(s) failed in it; going on makes only those again: ${go}`] : []
  if (p.how !== 'returned') {
    if (p.never) return [`it ended ${p.how}: ${p.never}`]
    if (p.how === 'capped') return [`it ended at its cap of ${p.cap} paid attempt(s). To go on with more: ${go} --cap <n>`]
    if (p.reason) return [`it ended ${p.how}: ${p.reason}`, `to go on from where it was: ${go}`]
    return [`it ended ${p.how}. To go on from where it was: ${go}`]
  }
  const out = p.outcome
  const result = path.join(p.runDir, 'result.json')
  // The way on from a review that wants a fresh one. The bare command is refused once the branch is past
  // the head its args name.
  const moved = p.unread || p.next === 'fresh-review' || p.next === 'adjudicate' ? branchMoved(p) : null
  // The command that writes a review's args by itself, for one whose own args say of what plan it is.
  const again = moved || p.next === 'adjudicate' ? againLine(p) : null
  const fresh = [
    moved ? `to run it fresh on ${moved.to?.slice(0, 12) ?? "the branch's head"}${again ? `, checked out: ${again}` : `, write the args with that head: ${go} --args <file>`}` : `to run it again fresh, with nothing answered from this run: ${go}`,
    'it is paid for again and can end the same way: if it does with the branch as it is, look at how the review is set up',
  ]
  if (p.root === PAIR && out) return pairNow(p, out, go, failed)
  if (p.unread) return [`the review returned a result that cannot be read, so it is not an approval: ${result}`, ...fresh]
  // A script nobody can read the result of (a brief): what is known is whether its calls came back.
  if (!out) return failed
  const where = out.task === undefined ? '' : `task ${String(out.task)}`
  const many = Number(out.residual ?? 0)
  // An approval is of the commit it read, whatever the branch holds by now.
  const approved = p.root === REVIEW && typeof out.head === 'string' ? `complete: the review approves ${out.head.slice(0, 12)}, and no commit after it` : null
  if (out.what === 'complete') return [approved ?? `complete${typeof out.head === 'string' ? `, at HEAD ${out.head.slice(0, 12)}` : ''}`, ...(many > 0 ? [`  ${many} minor finding(s) left, which stop nothing: ${result}`] : [])]
  // A review's file that stands for no approval, on whichever ending reports it.
  const stray = typeof out.strayArtifact === 'string' ? [`  it reports a stray artifact, which stands for no approval and is to be deleted: ${out.strayArtifact}`] : []
  if (p.next === 'fresh-review') {
    return [
      'not approved: a fresh review is needed',
      ...(typeof out.problem === 'string' ? [`  why: ${out.problem}`] : []),
      ...(out.stopPoint === 'minorsOnly' ? [`  ${many ? `${many} ` : ''}minor finding(s) to file, and no fix pass ran: ${result}`] : []),
      ...stray,
      ...fresh,
    ]
  }
  if (p.next === 'adjudicate') {
    return [
      `not approved: ${many} finding(s) left after the ${moved?.fixed ? 'one fix pass' : 'review'}${typeof out.residualBlocking === 'number' ? `, ${out.residualBlocking} of them critical or important` : ''}`,
      ...(typeof out.problem === 'string' ? [`  it says: ${out.problem}`] : []),
      ...stray,
      ...(moved ? [] : failed),
      `rule on each: ${result}`,
      `once the branch has a new head, review that one${again ? `: ${again}` : `, named in the args: ${go} --args <file>`}`,
    ]
  }
  if (p.next === 'new-wave' || out.what === 'parked') {
    return [`${where || 'it'} is parked with ${String(out.parked ?? 0)} item(s) to rule on: ${result}`, `to run the tasks not done, leaving it parked: ${go}`]
  }
  if (out.stopPoint === BRIEF_LEFT) {
    return [
      'returned with part of the brief not done',
      ...(typeof out.problem === 'string' ? [`  left: ${out.problem}`] : []),
      ...failed,
      `to go on with what is left: ${go} --answer "go on with what is left"`,
      'or take what is done as it is: its work is committed, so open its pull request',
    ]
  }
  const r = obj(p.result)
  const stop = Object.keys(obj(r.stop)).length ? obj(r.stop) : r
  // What a ruler escalated is decided item by item. An item is a model's word: only a plain one is printed in a command.
  const items = decidable(p.root ?? null, p)
  const plain = items?.every((id) => /^[\w.:/-]+$/.test(id))
  const decide = (id: string): string => `--decide "${id}=<fix|stands|verified>:<reason>"`
  const lines = [`stopped${where ? ` at ${where}` : ''}${typeof out.stopPoint === 'string' ? `, at ${out.stopPoint}` : ''}`]
  if (typeof out.problem === 'string') lines.push(`  it says: ${out.problem}`)
  lines.push(...stray)
  for (const q of strings(stop.questions)) lines.push(`  it asks: ${q}`)
  if (Number(out.escalated ?? 0) > 0 || Number(out.parked ?? 0) > 0) lines.push(`  ${String(out.escalated ?? 0)} escalated and ${String(out.parked ?? 0)} parked item(s) are in ${result}`)
  if (failed.length) return [...lines, ...failed]
  const fixer = typeof out.stopPoint === 'string' && /^fixer-r/.test(out.stopPoint)
  if (fixer) lines.push(`to go on, with a ruling on each item written into the args: ${go} --args <file>`)
  // --answer is refused for a review.
  else if (p.root === REVIEW) lines.push(`to go on, with your answer written into the args: ${go} --args <file>`)
  else if (items) lines.push(`to go on, every finding decided: ${go} ${plain ? items.map(decide).join(' ') : `${decide('<item>')}   (once for each finding)`}`)
  else lines.push(`to go on: ${go} --answer "<your answer>"`)
  return lines
}

// The same of a pair. Its account says the rest.
function pairNow(p: Prior, out: Record<string, unknown>, go: string, failed: string[]): string[] {
  const [args, r] = [obj(p.args), obj(p.result)]
  const account = path.join(p.runDir, ACCOUNT_FILE)
  const why = typeof out.problem === 'string' ? [`  it says: ${out.problem}`] : []
  if (p.never && p.never !== out.problem) why.push(`  ${p.never}`)
  const folder = typeof args.folder === 'string' && fs.existsSync(args.folder) ? folderLeft(p, args.folder, String(args.made)) : []
  if (out.what === 'complete') {
    return [
      `complete${typeof out.head === 'string' ? `, at HEAD ${out.head.slice(0, 12)}` : ''}. What was shown, and what is only trusted: ${account}`,
      `to have the branch reviewed and its pull request opened, which is paid for: ${reviewLine({ repo: p.cwd, plan: typeof args.file === 'string' ? args.file : '<contract.md>', on: null, then: 'pr' })}`,
      ...folder,
    ]
  }
  if (out.what === 'parked') return ['parked', ...why, `what it came to: ${account}`, 'nothing goes on from here: take the branch as it is, or start a new pair', ...folder]
  return [
    `stopped${typeof out.stopPoint === 'string' ? `, at ${out.stopPoint}` : ''}`, ...why, ...strings(r.questions).map((q) => `  it asks: ${q}`),
    ...(failed.length && !p.never ? failed : r.answer === true ? [`to go on: ${go} --answer "<your answer>"`] : ['nothing goes on from here: start a new pair', ...folder]),
  ]
}

// How the second folder is removed. Git empties what is behind a junction as it removes a folder, so the line is only
// given where no link leads out of it, but for those that the engine made itself (bring.ts): git takes those for files.
// Each is known as the very link that was made, since one that somebody put in its place may be a junction.
function folderLeft(p: Prior, folder: string, made: string): string[] {
  const own = obj([...p.results.values()].map(obj).find((v) => v.folder === folder && v.links)?.links)
  let out: string[]
  try {
    out = linksIn(folder).filter((l) => own[l] !== linkId(path.join(folder, l))).map((l) => [l, targetOf(path.join(folder, l))] as const).filter(([, to]) => !within(realOf(folder), realOf(to))).map(([l, to]) => `${l} leads to ${to}`)
  } catch (e) {
    return [`the second folder ${folder} could not be looked through for links that lead out of it (${(e as Error).message}): look yourself before you remove it, since git can empty what is behind one`]
  }
  if (out.length) return [`the second folder ${folder} has ${out.length === 1 ? 'a link that leads' : 'links that lead'} out of it, and git can empty what is behind one as it removes the folder: ${out.join('; ')}. Once you are done with it take ${out.length === 1 ? 'it' : 'them'} off first, the link alone. Then "npm run engine -- wait ${p.runId}" prints how the folder is removed`]
  return [`the second folder is not needed any more once you are done with it: git -C ${word(p.cwd)} worktree remove ${word(folder)} ; git -C ${word(p.cwd)} branch -d ${word(made)}`]
}

// What is done with a wave that came out complete and is not reviewed, named when it was launched: its
// branch pushed, and with `pr` a pull request opened from its commits. Never a merge. After a review it is
// pushApproved (review.ts), which pushes the commit that was approved. Null when all of it is done, else what
// was not. `what` names the run in what is said of it: a wave, or a brief. `held`: asked of the very commit
// that is then pushed, and before the last question for a stop. `onto`: the branch the pull request goes into,
// named to gh, which may have another in mind than the one that was looked through from.
export async function afterWave(o: { then: Then; say: (line: string) => void; run: Runs; held: Held; onto?: string | undefined; steps?: Steps | undefined; what?: string }): Promise<Left | null> {
  const what = o.what ?? 'the wave'
  const [branch, sha] = [o.run('git', ['branch', '--show-current']), o.run('git', ['rev-parse', 'HEAD'])]
  if (branch.status !== 0 || !branch.out || sha.status !== 0 || !sha.out) throw new Error(`${what} is complete, and its branch cannot be read, so nothing was pushed`)
  const held = o.held(sha.out, branch.out)
  if (held) return { ...held, pushed: false }
  if (await o.steps?.stopped()) return { why: 'the launch was stopped', pushed: false }
  const free = (done: boolean): string[] => ['what is left of this is free, by hand in its checkout:', ...byHand({ sha: sha.out, branch: branch.out, onto: o.onto, then: o.then, pushed: done }).map((c) => `  ${c}`)]
  o.steps?.pushing()
  const pushed = o.run('git', pushArgs(sha.out, branch.out))
  if (pushed.status !== 0) return { why: `${what} is complete, and its branch ${branch.out} was not pushed: ${tail(pushed)}`, pushed: false, failed: true, lines: free(false) }
  o.say(`pushed ${branch.out}`)
  track(o.run, branch.out)
  if (o.then !== 'pr') return null
  if (o.steps && !(await o.steps.opening())) return { why: stoppedAtPush(branch.out), pushed: true, lines: free(true) }
  const left = openPull({ run: o.run, say: o.say, branch: branch.out, sha: sha.out, ...(o.onto ? { onto: o.onto } : {}) })
  return left && { ...left, lines: free(true) }
}
