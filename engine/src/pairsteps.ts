// What the engine itself does in a pair, as free steps of its run (runtime.ts, Own): the second folder, the seal,
// the two commands, the commits, the faults, the search and the account. The checks lie in a folder only while the
// command runs there, and a fault is out again before the step is over. What a seat or a command left besides is
// moved into the run's folder and said, never thrown away, and no link is gone through for it.
//
// The step's folder is the person's. It is cleaned only for the time that the one who writes the checks, or a command
// of ours, is at work in it. What is changed in it at any other time is left, and no check is laid beside it.
//
// A step is handed what the steps before it came to, so a run that goes on from another needs nothing but its
// journal. What cannot be told throws, or comes back as not known: then it is done again.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { bring, linkId, linkOn, linksIn, targetOf } from './bring.ts'
import { JOURNAL_FILE, readJournal, readJournalChecked } from './journal.ts'
import type { Line } from './journal.ts'
import { judge, runCommand } from './judge.ts'
import type { Check, CommandOptions, Judged, Told } from './judge.ts'
import { runFolderNow } from './keep.ts'
import { CHECKS_LABEL, READS, cameTo, challenger, checksProblem, cover, isPairScript, namesPackages, packagesOnlyIn } from './pair.ts'
import type { Fault, PairArgs } from './pair.ts'
import { accountOf } from './pairaccount.ts'
import type { Ended, Looked } from './pairaccount.ts'
import { git, realOf, runsDir } from './paths.ts'
import { KEPT_ARGS } from './preflight.ts'
import { functionRan, lineRan, loadedIn } from './ran.ts'
import { ACCOUNT_FILE } from './reader.ts'
import type { Own, Place, StepContext, StepEnd } from './runtime.ts'
import { BUILD_LABEL, MESSAGE_FILE, commitForSeat, headOf } from './seatcommit.ts'
import { NotSealed, copyProblem, layOut, placeProblem, seal } from './seal.ts'
import type { Seal, SealedFile } from './seal.ts'
import { seen } from './seen.ts'
import { VENDORS } from './seats/vendors.ts'

export type Sealed = Seal & { copy: string } // `copy`: the folder that holds them
// What was moved out of a folder, and where to. `folder` is null when there was nothing.
export type Draft = { folder: string | null; files: string[] }

const known = (output: unknown): StepEnd => ({ output, known: true })
const PLANTED_FILE = 'planted.json' // the fault that is in the second folder now
const LOOKED = 'look at git' // after a call of who writes the checks that gave nothing back, and at the end of a run
const LYING = 'what was left' // as the run keeps it of a build that is in no commit (Own, end)
const sha256 = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex')
// What a pair was launched with, but for what the person answered since.
const argsDigest = ({ answers: _, ...args }: PairArgs): string => sha256(JSON.stringify(args))
const LONGEST_DIFF = 120_000
const LARGEST_READ = 1024 * 1024
const ALL_READ = 256 * 1024 * 1024
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const listed = (names: string[]): string => `${names.slice(0, 20).join(', ')}${names.length > 20 ? ` and ${names.length - 20} more` : ''}`

// For a test: `from` is the environment the two commands are given theirs from, `proc` how they are ended.
export type StepsOptions = { args: PairArgs; cwd: string; runDir: string; runId: string; data: string; from?: NodeJS.ProcessEnv; proc?: CommandOptions['proc'] }

export function pairSteps(o: StepsOptions): Own {
  const { args } = o
  const [step, build] = [o.cwd, args.folder]
  const env = o.from ?? process.env
  const asked = (cwd: string, ...a: string[]): string => {
    const got = git(cwd, a)
    if (!got.ok) throw new Error(`git ${a[0]} failed in ${cwd}: ${got.out}`)
    return got.out
  }
  // A new folder of this run's.
  const own = (name: string): string => {
    for (let n = 1; ; n++) {
      const dir = path.join(o.runDir, `${name}-${n}`)
      if (!fs.existsSync(dir)) return dir
    }
  }
  const changed = (cwd: string): Array<{ state: string; name: string }> =>
    spawned(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']).toString('utf8').split('\0').filter(Boolean).map((l) => ({ state: l.slice(0, 2), name: l.slice(3) }))

  // ---------- keeping a folder clean ----------
  let say: (line: string) => void = () => {} // into the run's log
  // The files that git was told to say no change of (assume-unchanged, skip-worktree), but for those that were so before
  // anything of ours was at work there: the person's own in the step's folder, and what a sparse checkout leaves out.
  let persons = new Set<string>()
  let born: Set<string> | null = null // of the second folder, as it was made
  const marked = (cwd: string): string[] => spawned(cwd, ['ls-files', '-v', '-z']).toString('utf8').split('\0').filter((l) => /^(?:S|[a-z]) /.test(l)).map((l) => l.slice(2))
  const hidden = (cwd: string): string[] => {
    const before = cwd === step ? persons : (born ??= new Set(placed(o)?.marked))
    return marked(cwd).filter((f) => !before.has(f))
  }
  // So that git says what is changed there. Asked after whatever was at work in a folder.
  const unhide = (cwd: string): void => {
    const all = hidden(cwd)
    if (all.length) for (const flag of ['--no-assume-unchanged', '--no-skip-worktree']) spawned(cwd, ['update-index', flag, '-z', '--stdin'], all.map((f) => `${f}\0`).join(''))
  }
  // The link alone. What is behind it is not in this folder.
  const offLink = (cwd: string, at: string): void => {
    const to = targetOf(path.join(cwd, at))
    fs.unlinkSync(path.join(cwd, at))
    say(`${at} in ${cwd} was a link to ${to}. The link was taken off, and what it leads to was not touched`)
  }
  // Takes a file away, and the folders that are empty then.
  const away = (cwd: string, name: string): void => {
    const link = linkOn(cwd, name)
    if (link !== null) return offLink(cwd, link)
    fs.rmSync(path.join(cwd, name), { recursive: true, force: true, maxRetries: 3 })
    for (let up = path.dirname(name); up !== '.'; up = path.dirname(up)) {
      try {
        fs.rmdirSync(path.join(cwd, up))
      } catch {
        return // Something is in it, or it is not there.
      }
    }
  }
  // Everything that git does not know goes into the run's folder, and what it tracks is put back as it was.
  const putAway = (cwd: string, name: string): Draft => {
    const folder = own(name)
    try {
      unhide(cwd)
      let all = changed(cwd)
      // Git lists what is behind a junction as files of this folder.
      for (let link: string | null | undefined; (link = all.map((f) => linkOn(cwd, f.name)).find((l) => l !== null)); all = changed(cwd)) offLink(cwd, link)
      if (!all.length) return { folder: null, files: [] }
      for (const f of all) {
        const [from, to] = [path.join(cwd, f.name), path.join(folder, f.name)]
        const stat = fs.lstatSync(from, { throwIfNoEntry: false })
        if (stat?.isFile()) {
          fs.mkdirSync(path.dirname(to), { recursive: true })
          fs.copyFileSync(from, to)
        } else if (stat?.isDirectory()) {
          // A repository of its own: git says nothing of what is in it.
          if (f.state === '??') for (const l of linksIn(from)) offLink(cwd, path.posix.join(f.name, l))
          fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true })
        }
      }
      const fresh = all.filter((f) => f.state === '??')
      // By name: a file that the person told git to say nothing of is not to be written over.
      const known = all.filter((f) => f.state !== '??')
      if (known.length) spawned(cwd, ['--literal-pathspecs', 'restore', '--source=HEAD', '--staged', '--worktree', '--pathspec-from-file=-', '--pathspec-file-nul'], known.map((f) => `${f.name}\0`).join(''))
      for (const f of fresh) away(cwd, f.name)
      const still = changed(cwd)
      if (still.length) throw new Error(`${still[0]?.name} is still changed`)
      say(`${cwd === step ? "the step's folder" : `the second folder ${cwd}`} had changes that are in no commit. They are in ${folder} now, and it is as git knows it: ${listed(all.map((f) => (f.state === '??' ? f.name : `${f.name} (put back as it was)`)))}`)
      return { folder, files: fresh.map((f) => f.name) }
    } catch (e) {
      throw new Error(`${cwd} could not be put back as git knows it: ${message(e)}. ${fs.existsSync(folder) ? `What was changed in it was copied first, into ${folder}` : 'Nothing of it was copied'}`)
    }
  }
  // The step's folder is taken for us where nobody has changed it, and is given back clean.
  let ours = false
  let writing = false // who writes the checks was let into it, and what that left is not looked at yet
  let held = false // whether the run holds the second folder, as it holds the step's
  const notOurs = (): string | null => {
    const all = changed(step)
    return all.length ? `${step} has changes that nothing of this pair made, and they are left as they are: ${listed(all.map((f) => f.name))}` : null
  }
  const take = (): void => {
    const why = notOurs()
    if (why) throw new Error(`${why}. Once that folder is as git knows it, this can be gone on from`)
    persons = new Set(marked(step))
    ours = true
  }
  // Asked right before the step's branch is moved: git moves whichever is checked out.
  const onItsBranch = (): void => {
    const was = readJournal(fs.readFileSync(path.join(o.runDir, JOURNAL_FILE), 'utf8')).find((l) => l.type === 'preflight_ok')?.branch
    const on = asked(step, 'branch', '--show-current')
    if (on !== was) throw new Error(`${step} is on ${on || 'no branch'} and not on ${String(was)}: nothing was moved there`)
  }
  // Why nothing goes on from what that one left: an object of git's stays there, and who builds could find it. Nothing is
  // built yet, so the step's folder is where the pair began.
  const never = (): string | null => {
    const head = asked(step, 'rev-parse', 'HEAD')
    const committed = head !== baseOf()
    const inGit = committed ? 'made a commit' : changed(step).some((f) => !' ?'.includes(f.state[0] as string)) ? 'staged a file' : null
    return inGit && `the seat that wrote the checks ${inGit}, and who builds could find what git keeps of it. That cannot be taken back. Nothing goes on from here: start a new pair${committed ? `, once the commit ${head.slice(0, 12)} is off the branch` : ''}`
  }
  const giveBack = (name: string): Draft => {
    const d = putAway(step, name)
    ours = false
    return d
  }
  const layBack = (d: Draft): void => {
    for (const name of d.files) {
      const [from, to] = [path.join(d.folder as string, name), path.join(step, name)]
      if (fs.existsSync(to) || !fs.existsSync(from)) continue
      fs.mkdirSync(path.dirname(to), { recursive: true })
      fs.cpSync(from, to, { recursive: true })
    }
  }

  // ---------- the two commands ----------
  let stays = false // a process of this step's that the engine could not end, whatever else goes wrong after it
  const limits = (cwd: string, c: StepContext, command: string, from = env): CommandOptions => ({ cwd, from, timeoutMs: args.checkMin * 60_000, signal: c.signal, onStart: (pid) => c.started(pid, command, cwd), onUnended: () => void (stays = true), ...(o.proc ? { proc: o.proc } : {}) })

  // The checks are laid into the folder, run there and taken out again, whatever comes of it.
  const runChecks = (cwd: string, checks: Check[], c: StepContext, from = env, held?: () => string | null): Promise<Judged> => {
    const scratch = path.join(o.runDir, 'reports')
    fs.mkdirSync(scratch, { recursive: true })
    return judge({ ...limits(cwd, c, args.check, from), command: args.check, checks, scratch, held: () => held?.() ?? (hidden(cwd).length ? `git is told to say no change of ${listed(hidden(cwd))}` : null) })
  }
  const judged = async (cwd: string, s: Sealed, checks: Check[], c: StepContext, from = env): Promise<Judged> => {
    if (cwd === step && !ours) take()
    let laid = false
    try {
      layOut({ ...s, tree: cwd, again: false })
      laid = true
      return await runChecks(cwd, checks, c, from, () => copyProblem(s.files, s.digest, s.copy) ?? placeProblem(s.files, cwd))
    } finally {
      try {
        if (laid) for (const f of s.files) away(cwd, f.path)
        if (cwd === step) giveBack('left')
      } catch (e) {
        // Under a process that would not go there is nothing more to do: that is what is said.
        if (!stays) throw e
      }
    }
  }
  const printed = (tail: string): string => (tail ? `. The end of what it printed: ${tail}` : '')
  const unknownOf = (j: Judged): string | null => (j.unknown === null ? null : `${j.unknown}${printed(j.tail.slice(-300))}`)
  const end = (output: Record<string, unknown>, unknown: string | null, unended: number | null): StepEnd => ({ output: { ...output, unknown }, known: unknown === null, ...(unended === null ? {} : { unended: true }) })

  // `unknown`: it could not be run. `built`: it did not pass. `rewrote`: what git tracks is not as it was once it passed.
  // Then what is checked is not what is committed.
  type Built = { built: string | null; rewrote: string | null; printed: string; unknown: string | null; unended: number | null }
  const runBuild = async (cwd: string, c: StepContext): Promise<Built> => {
    const b = await runCommand(args.build, limits(cwd, c, args.build))
    unhide(cwd)
    // Not by `status`, to which a file with other line endings is changed also where git puts those right as it commits.
    const tracked = b.why === null && b.exit === 0 ? spawned(cwd, ['diff', '--name-only', '--no-renames', '--no-ext-diff', '-z', 'HEAD']).toString('utf8').split('\0').filter(Boolean) : []
    return { rewrote: tracked.length ? `changes files that git tracks: ${listed(tracked)}` : null, built: b.why === null && b.exit !== 0 ? `--build ended with ${b.exit}` : null, printed: printed(b.tail), unknown: b.why === null ? null : `--build: ${b.why}`, unended: b.unended }
  }
  // --build, and then the checks, in the second folder, which is then as it was built. `last`: done first of all
  // once they are over, whatever came of it. It is given with a fault in, and what --build rewrites then is no matter.
  type Ran = Built & { told: Told[] }
  const inBuild = async (s: Sealed, checks: Check[], c: StepContext, counts: string, last?: () => void): Promise<Ran> => {
    try {
      const b = await runBuild(build, c)
      if (b.unknown !== null || b.built !== null) return { ...b, told: [] }
      if (b.rewrote !== null && !last) return { ...b, told: [], unknown: `--build ${b.rewrote}` }
      const j = await judged(build, s, checks, c, { ...env, NODE_V8_COVERAGE: counts })
      return { ...b, told: j.checks, unknown: unknownOf(j), unended: j.unended }
    } finally {
      try {
        last?.()
        putAway(build, 'left')
      } catch (e) {
        if (!stays) throw e
      }
    }
  }
  // The second folder is at the commit it was built to, and nothing else is in it.
  const atBuilt = (head: string): void => {
    if (headOf(build) !== head) throw new Error(`${build} is not at ${head.slice(0, 12)}, where the build ended`)
    unhide(build)
    const [first] = changed(build)
    if (first) throw new Error(`${build} has a change that no step made: ${first.name}`)
  }
  const ofBuild = (base: string, head: string): string[] => asked(build, 'diff', '--name-only', '--no-renames', '-z', base, head).split('\0').filter(Boolean)

  // ---------- the steps ----------
  const steps: Record<string, (input: any, c: StepContext) => StepEnd | Promise<StepEnd>> = {
    async place(_input, c) {
      const base = asked(step, 'rev-parse', 'HEAD')
      asked(step, 'worktree', 'add', '--quiet', '-b', args.made, build, base)
      if (headOf(build) !== base) throw new Error(`${build} was made and is not at ${base.slice(0, 12)}`)
      await c.claim(build)
      held = true
      const all = [...asked(step, 'worktree', 'list', '--porcelain').matchAll(/^worktree (.*)$/gm)].map((m) => m[1] as string)
      const got = bring({ main: all[0] as string, at: build, worktrees: all, env })
      for (const [what, names] of [['copied', got.copied], ['linked', got.linked], ['there already', [...got.left, ...got.leftLinks]]] as const) if (names.length) say(`into the second folder ${build}: ${what} ${names.join(', ')}`)
      for (const n of got.notes) say(`into the second folder ${build}: ${n}`)
      // What of the step's folder the builder is led to, by git or by a link.
      return known({ folder: build, branch: args.made, base, but: [...new Set(['.git', 'node_modules', ...got.linked, ...got.leftLinks])], links: Object.fromEntries(got.linked.map((l) => [l, linkId(path.join(build, l))])), notes: got.notes, marked: marked(build), args: argsDigest(args) })
    },

    cover(input) {
      take() // for who writes the checks
      ours = false
      const own = [...persons].filter((f) => fs.existsSync(path.join(step, f)))
      if (own.length) say(`git is told to say no change of ${listed(own)} in ${step}. The checks run there with ${own.length > 1 ? 'them' : 'it'} as ${own.length > 1 ? 'they are' : 'it is'}, which may not be what the commit has`)
      return known(cover({ ...input, names: { check: VENDORS[challenger(args.builds)].name, build: VENDORS[args.builds].name } }))
    },

    // What the one who checks left: sealed, or why not. Either way it is out of the step's folder after it.
    seal(input: { checks: Check[]; demands: string[] }) {
      const head = asked(step, 'rev-parse', 'HEAD')
      const forGood = never()
      const why = checksProblem(input.checks, input.demands)
      const copy = own('sealed')
      let made: Seal | null = null
      try {
        if (forGood === null) made = seal({ checkout: step, head, claimed: input.checks.map((c) => c.file), to: copy })
      } catch (e) {
        if (!(e instanceof NotSealed)) throw e
        why.push(...e.why)
      }
      const draft = giveBack('draft')
      writing = false
      return known({ seal: made && !why.length ? { ...made, copy } : null, why, never: forGood, draft })
    },

    // The same of one whose call failed.
    [LOOKED]: () => known({ never: never() }),

    async 'judge the base'(input: { seal: Sealed; checks: Check[]; cannotRunYet: Array<{ id: string }> }, c) {
      const j = await judged(step, input.seal, input.checks, c)
      const may = new Set(input.cannotRunYet.map((x) => x.id))
      const why = j.checks.filter((t) => ['broke', 'did not run'].includes(t.word) && !may.has(t.id)).map((t) => `${t.id} ${t.word === 'broke' ? 'broke off before its own assertion' : 'did not run'} on the folder as it is: ${t.said ?? 'nothing was said'}`)
      return end({ told: j.checks, why }, unknownOf(j), j.unended)
    },

    // The engine commits what was built, and the step's branch goes along to it.
    land(input: { label: string; message: string; head: string }) {
      const on = git(build, ['branch', '--show-current']).out
      if (on !== args.made) throw new Error(`${build} is on ${on || 'no branch'} and not on ${args.made}: what was built is there and was not taken`)
      const before = asked(build, 'rev-parse', 'HEAD')
      // One that committed by itself, against what it was told.
      if (!git(build, ['merge-base', '--is-ancestor', input.head, before]).ok) throw new Error(`${build} is not at a commit over ${input.head.slice(0, 12)}: what was built is there and was not taken`)
      const messageFile = path.join(own('commit'), MESSAGE_FILE)
      fs.mkdirSync(path.dirname(messageFile), { recursive: true })
      fs.writeFileSync(messageFile, input.message)
      // What is there is committed, whatever somebody put into git's index.
      unhide(build)
      asked(build, 'reset', '--quiet')
      const made = commitForSeat(build, { before, label: input.label, messageFile, vendor: args.builds })
      if (!made.committed && !made.why.startsWith('nothing was')) throw new Error(`what was built is in ${build} and was not committed: ${made.why}`)
      const head = asked(build, 'rev-parse', 'HEAD')
      const now = asked(step, 'rev-parse', 'HEAD')
      if (now !== head) {
        if (now !== input.head) throw new Error(`the step's branch is at ${now.slice(0, 12)} and not at ${input.head.slice(0, 12)}: somebody else committed there`)
        onItsBranch()
        asked(step, 'merge', '--ff-only', '--quiet', head)
      }
      return known({ head, files: ofBuild(input.head, head) })
    },

    async 'judge the build'(input: { seal: Sealed; checks: Check[]; head: string }, c) {
      if (headOf(step) !== input.head) throw new Error(`the step's branch is not at ${input.head.slice(0, 12)} any more`)
      take()
      // A file of the build's in the place of a check is not written over. Its name is no secret then.
      const clash = input.seal.files.filter((f) => fs.lstatSync(path.join(step, f.path), { throwIfNoEntry: false })).map((f) => f.path)
      if (clash.length) giveBack('left')
      if (clash.length) return end({ passed: false, told: [], fell: ['a file in the place of a check'], red: clash.map((f) => `${f}: no file with \`pair\` in its name may be made. Give it another name`) }, null, null)
      // Once for a commit: after that what fails is the build's.
      const asks = (): string[] => (chain(o).some(({ lines }) => lines.some((l) => l.type === 'step_end' && l.name === 'judge the build' && (l.output as { install?: string } | null)?.install === input.head)) ? [] : ofBuild(baseOf(), input.head).filter(namesPackages))
      const not = (told: Told[], fell: string[], red: string[]): StepEnd => {
        const files = asks()
        if (!files.length) return end({ passed: false, told, fell, red }, null, null)
        return end({ passed: false, told, fell, red, install: input.head }, `${listed(files)} ${files.length > 1 ? 'were' : 'was'} changed by the build, and ${step} may not have what ${files.length > 1 ? 'they name' : 'it names'}. Install it there and go on: the same commit is judged again, and what fails then is the build's. What does not hold now: ${red.join('; ')}`, null)
      }
      if (args.build !== 'none') {
        const b = await runBuild(step, c)
        if (b.unended === null && (b.unknown ?? b.built ?? b.rewrote) !== null) giveBack('left')
        if (b.unknown !== null) return end({ passed: false, told: [], fell: [], red: [] }, `${b.unknown}${b.printed}`, b.unended)
        if (b.built !== null) return not([], ['--build'], [hideIn(`--build (${args.build})${b.built.slice('--build'.length)}${b.printed}`, step, [])])
        if (b.rewrote !== null) return end({ passed: false, told: [], fell: ['--build'], red: [`--build (${args.build}) ${b.rewrote}. What you commit has to be what it leaves, since that is what is checked: run it and keep what it makes of them`] }, null, null)
      }
      const j = await judged(step, input.seal, input.checks, c)
      const red = j.checks.filter((t) => t.word !== 'pass').map((t) => `${t.id} ${t.word === 'failed' ? '' : t.word === 'broke' ? 'broke off before its own assertion. ' : 'did not run. '}${t.said && t.word !== 'did not run' ? hideIn(t.said, step, input.seal.files) : ''}`.trim())
      const fell = j.checks.filter((t) => t.word !== 'pass').map((t) => t.id)
      if (j.unknown === null && red.length) return not(j.checks, fell, red)
      return end({ passed: j.unknown === null, told: j.checks, fell, red }, unknownOf(j), j.unended)
    },

    diff(input: { head: string }) {
      const base = asked(build, 'merge-base', input.head, baseOf())
      const text = spawned(build, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', base, input.head]).toString('utf8')
      return known({ text: text.length <= LONGEST_DIFF ? text : `(too long to give here: ${text.length} characters. Read the files in this folder)\n${ofBuild(base, input.head).join('\n')}` })
    },

    // The build as it is, with the checks beside it: each has to pass, before the first fault and after the last.
    async original(input: { seal: Sealed; checks: Check[]; head: string; when: string }, c) {
      atBuilt(input.head)
      const counts = own('counts')
      const r = await inBuild(input.seal, input.checks, c, counts)
      const files = ofBuild(baseOf(), input.head).map((f) => path.join(build, f))
      const named = (all: string[]): string[] => all.map((f) => path.relative(build, f).split(path.sep).join('/'))
      const [ran, loaded] = [named(functionRan(counts, files)), named(loadedIn(counts, files))]
      fs.rmSync(counts, { recursive: true, force: true })
      const off = r.told.filter((t) => t.word !== 'pass')
      const failed = r.built !== null ? `${r.built}${r.printed}` : off.length ? off.map((t) => `${t.id} ${t.word}`).join(', ') : null
      const lacks = packagesOnlyIn(step, build)
      const differ = input.when !== 'before' ? '' : `. The same passed in ${step}, so the two folders differ${lacks.length ? `: ${lacks.join(' and ')} ${lacks.length > 1 ? 'are' : 'is'} there and not in ${build}. Put ${lacks.length > 1 ? 'them' : 'it'} there and go on` : ''}`
      const unknown = r.unknown ?? (failed === null ? null : `${failed}${differ}`)
      atBuilt(input.head)
      return end({ told: r.told, loaded, ran }, unknown, r.unended)
    },

    async plant(input: { fault: Fault; seal: Sealed; checks: Check[]; head: string; base: Told[]; loaded: string[]; ran: string[] }, c) {
      atBuilt(input.head)
      const { fault } = input
      const not = (why: string): StepEnd => end({ word: 'not counted', by: [], fell: [], why }, null, null)
      const files = ofBuild(baseOf(), input.head)
      if (!files.includes(fault.file)) return not(`it could not be put in: ${fault.file} is no file that the build changed`)
      if (isTest(fault.file)) return not(`it was not put in: ${fault.file} is a test`)
      const file = path.join(build, fault.file)
      if (linkOn(build, fault.file) !== null || !fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return not(`it could not be put in: ${fault.file} is no file`)
      const bytes = fs.readFileSync(file)
      const text = bytes.toString('utf8')
      if (!Buffer.from(text).equals(bytes)) return not(`it could not be put in: ${fault.file} is no text`)
      const ends = (s: string): string => s.replace(/\r\n?/g, '\n').replaceAll('\n', text.includes('\r\n') ? '\r\n' : '\n')
      const [find, replace] = [ends(fault.find), ends(fault.replace)]
      const times = find ? text.split(find).length - 1 : 0
      if (times !== 1) return not(`it could not be put in: what it changes is in ${fault.file} ${times} times`)
      if (find === replace) return not('it changes nothing')
      const at = text.indexOf(find)
      const wrong = text.slice(0, at) + replace + text.slice(at + find.length)
      // What of it differs, from the first character to the last.
      let [from, tail] = [0, 0]
      while (from < Math.min(find.length, replace.length) && find[from] === replace[from]) from += 1
      while (tail < Math.min(find.length, replace.length) - from && find.at(-1 - tail) === replace.at(-1 - tail)) tail += 1

      const counts = own('counts')
      // For `clear`, where the engine dies with it in.
      const note = path.join(o.runDir, PLANTED_FILE)
      fs.writeFileSync(note, JSON.stringify({ id: fault.id, file: fault.file }))
      // Never into the file that is there: its bytes can have a second name somewhere else.
      const { mode } = fs.statSync(file)
      const anew = (text: string | Buffer): void => {
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.rmSync(file, { force: true })
        fs.writeFileSync(file, text, { flag: 'wx', mode })
      }
      anew(wrong)
      const r = await inBuild(input.seal, input.checks, c, counts, () => {
        // A command may have put a link in its place, or on the way to it.
        for (let link: string | null; (link = linkOn(build, fault.file)) !== null;) offLink(build, link)
        anew(bytes)
        fs.rmSync(note)
      })
      const line = lineRan(counts, { file, text: wrong, from: at + from, to: at + replace.length - tail, before: input.loaded.includes(fault.file) })
      // Of that very file, and of all that was built where no function of that one ever ran.
      const its = input.ran.includes(fault.file)
      const onlyLoads = input.ran.length && !functionRan(counts, its ? [file] : files.map((f) => path.join(build, f))).length ? (its ? fault.file : 'what was built') : null
      fs.rmSync(counts, { recursive: true, force: true })
      atBuilt(input.head)
      if (!fs.readFileSync(file).equals(bytes)) throw new Error(`${fault.file} in ${build} is not as it was built any more`)
      if (r.unknown !== null && r.unended === null && !c.signal.aborted) return not(`what the checks came to with it in is not known: ${r.unknown}`)
      return end({ ...cameTo({ demand: fault.demand, built: r.built, told: r.told, base: input.base, line, onlyLoads }), fell: r.told.filter((t) => t.word === 'failed').map((t) => t.id) }, r.unknown, r.unended)
    },

    // The project's hooks are not passed by. Where one rewrote the checks they are run once more as they were committed.
    async 'commit the checks'(input: { seal: Sealed; checks: Check[]; head: string }, c) {
      if (headOf(step) !== input.head) throw new Error(`the step's branch is not at ${input.head.slice(0, 12)} any more`)
      onItsBranch()
      const names = input.seal.files.map((f) => f.path)
      const messageFile = path.join(own('commit'), MESSAGE_FILE)
      fs.mkdirSync(path.dirname(messageFile), { recursive: true })
      fs.writeFileSync(messageFile, `Checks for: ${args.name}\n\nWritten by a ${VENDORS[challenger(args.builds)].name} seat from the contract, before the build was there.\nSealed: sha-256 ${input.seal.digest}\n`)
      take()
      try {
        layOut({ ...input.seal, tree: step, again: false })
        asked(step, 'add', '--', ...names)
        const staged = asked(step, 'diff', '--cached', '--name-only', '--no-renames', '-z').split('\0').filter(Boolean)
        if ([...staged].sort().join('\0') !== [...names].sort().join('\0')) throw new Error(`git would commit other files than the checks: ${staged.join(', ')}`)
        onItsBranch()
        asked(step, 'commit', '--quiet', '-F', messageFile)
      } finally {
        giveBack('left')
      }
      const head = asked(step, 'rev-parse', 'HEAD')
      const all = asked(step, 'diff', '--name-only', '--no-renames', '-z', input.head, head).split('\0').filter(Boolean)
      if ([...all].sort().join('\0') !== [...names].sort().join('\0')) throw new Error(`the commit ${head.slice(0, 12)} has other files than the checks (${listed(all)}): a commit hook of the project did that. Take that commit back and turn the hook off, and this can be gone on from`)
      const rewritten = input.seal.files.filter((f) => placeProblem([f], step) !== null).map((f) => f.path)
      if (!rewritten.length) return known({ head, rewritten, off: [] })
      take()
      const b = args.build === 'none' ? null : await runBuild(step, c)
      const fell = b && (b.built !== null ? `${b.built}${b.printed}` : b.rewrote !== null ? `--build ${b.rewrote}` : null)
      const j = (b?.unknown ?? fell ?? null) === null ? await runChecks(step, input.checks, c) : null
      const unended = j?.unended ?? b?.unended ?? null
      if (unended === null) giveBack('left')
      const unknown = b?.unknown ?? (j && unknownOf(j)) ?? null
      if (unknown === null) return known({ head, rewritten, off: fell ? [fell] : j?.checks.filter((t) => t.word !== 'pass').map((t) => `${t.id} ${t.word}: ${(t.said ?? '').split('\n', 1)[0]}`) })
      // Only the sealed checks are in it, so it is taken back, and this step can be done again.
      if (unended === null) {
        onItsBranch()
        asked(step, 'reset', '--quiet', '--keep', input.head)
      }
      return end({ rewritten }, `what they come to as a commit hook left them is not known: ${unknown}`, unended)
    },

    look(input: { seal: Sealed; base: string; head: string; but: string[]; told: string[] }) {
      const wrong = copyProblem(input.seal.files, input.seal.digest, input.seal.copy)
      if (wrong) throw new Error(wrong)
      const calls = callsIn(o)
      const events: string[] = []
      const of: string[] = []
      for (const call of calls) {
        for (const line of fs.readFileSync(call.events, 'utf8').split('\n').filter((l) => l.trim())) {
          events.push(line)
          of.push(call.label)
        }
      }
      const base = textsAt(build, input.base)
      const s = seen({
        events, sealed: input.seal.files.map((f) => ({ path: f.path, text: fs.readFileSync(path.join(input.seal.copy, f.path), 'utf8') })), base, told: [args.contract, ...input.told],
        free: [...base, ...ofBuild(input.base, input.head).map((f) => path.join(build, f)).filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, 'utf8'))],
        place: { folder: realOf(step), but: input.but, from: realOf(build) }, runId: o.runId,
      })
      const looked: Looked = { word: s.word, control: s.control, calls: calls.length, bare: [...new Set(s.bare.map((e) => of[e] as string))], named: s.named.map((n) => ({ text: n.text, at: of[n.event] as string })), lines: s.lines.map(({ event, ...l }) => ({ ...l, at: of[event] as string })) }
      return known(looked)
    },

    // Written by the run that ends with it, into its own folder.
    account(input: Ended) {
      const got = accountOf(input, args, o.runId)
      fs.writeFileSync(path.join(o.runDir, ACCOUNT_FILE), got.account)
      return { output: got, known: true, anew: true }
    },
  }
  // Where the step's branch and the second one part is where both began.
  let base: string | null = null
  const baseOf = (): string => (base ??= beganAt(o))

  return {
    beside: () => ((held = fs.existsSync(build)) ? [build] : []),
    step: async (name, input, c) => {
      const act = steps[name.startsWith('plant ') ? 'plant' : name]
      if (!act) throw new Error(`a pair has no step "${name}"`)
      say = c.log
      stays = false
      try {
        const got = await act(input, c)
        return stays ? { ...got, unended: true } : got
      } catch (e) {
        if (!stays) throw e
        return { output: { failed: message(e) }, known: false, unended: true }
      }
    },
    place(name, opts): Place {
      if (opts === undefined) return { cwd: ['land', 'diff', 'original', 'look'].includes(name) || name.startsWith('plant ') ? build : step, writable: true }
      const checks = CHECKS_LABEL.test(name)
      // `cover` looked that nobody has changed it, or the run that goes on did at its start.
      if (checks) persons = new Set(marked(step))
      if (checks) ours = writing = true
      if (checks && opts.lay) layBack(opts.lay as Draft)
      const here = checks || name === 'reading-check' || name === 'compare'
      return { cwd: here ? step : build, writable: !READS.includes(name), ...(here ? {} : { aside: true }), ...(checks || name === 'reading-check' ? { noSession: true } : {}) }
    },
    end(keep) {
      const out: string[] = []
      say = (line) => void out.push(line)
      try {
        if (writing) {
          const forGood = never()
          keep(LOOKED, { never: forGood })
          if (forGood) say(forGood)
        }
        if (ours) giveBack('left')
        const why = notOurs()
        if (why) say(why)
      } catch (e) {
        say(message(e))
      }
      if (!fs.existsSync(build)) return out
      if (!held) return [...out, `${build} is there and is not held by this run, so it is left as it is`]
      try {
        if (landingIn(readJournal(fs.readFileSync(path.join(o.runDir, JOURNAL_FILE), 'utf8')))) {
          keep(LYING, lyingIn(build))
          return [...out, `what was built is in ${build}, in no commit of the step's branch, and is left there for the run that goes on`]
        }
        putAway(build, 'left')
        say(`the second folder is ${build}, on branch ${args.made}, at ${headOf(build)?.slice(0, 12) ?? 'a commit that cannot be read'}, with nothing uncommitted in it`)
      } catch (e) {
        say(message(e))
      }
      return out
    },
  }
}

function spawned(cwd: string, args: string[], input?: string, env = process.env): Buffer {
  const got = spawnSync('git', args, { cwd, env, maxBuffer: ALL_READ, windowsHide: true, ...(input === undefined ? {} : { input }) })
  if (got.error || got.status !== 0) throw new Error(`git ${args[0]} failed in ${cwd}: ${got.error?.message ?? got.stderr.toString('utf8').trim()}`)
  return got.stdout
}

const isTest = (file: string): boolean => /(?:^|\/)(?:tests?|specs?|__tests__)\/|(?:^|[._/-])(?:test|spec)s?[._-]|[._-](?:test|spec)\.[^/]+$/i.test(file)

// A check's message as the builder is told it: where the checks are and what their files are called is not in it.
// An error of the program's own can name both.
function hideIn(said: string, folder: string, files: SealedFile[]): string {
  let out = said
  for (const dir of new Set([folder, realOf(folder)].flatMap((d) => [d, pathToFileURL(d).pathname]))) {
    const parts = dir.split(/[\\/]+/).map((p) => p.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&'))
    out = out.replace(new RegExp(`(?:file:/*)?${parts.join('[\\\\/]+')}[\\\\/]*`, 'gi'), '')
  }
  for (const f of files) for (const name of [f.path, f.path.replaceAll('/', '\\'), path.posix.basename(f.path)]) out = out.replaceAll(name, 'the check')
  return out
}

// The texts of a commit's files, those that are not large and are text.
function textsAt(cwd: string, commit: string): string[] {
  const shas = spawned(cwd, ['ls-tree', '-r', '-l', '-z', commit]).toString('utf8').split('\0').flatMap((l) => {
    const m = /^\d+ blob ([0-9a-f]+) +(\d+)\t/.exec(l)
    return m && Number(m[2]) <= LARGEST_READ ? [m[1] as string] : []
  })
  if (!shas.length) return []
  const all = spawned(cwd, ['cat-file', '--batch'], `${[...new Set(shas)].join('\n')}\n`)
  const out: string[] = []
  for (let at = 0; at < all.length;) {
    const line = all.indexOf(10, at)
    const size = Number(all.subarray(at, line).toString('utf8').split(' ')[2])
    const body = all.subarray(line + 1, line + 1 + size)
    if (!body.includes(0)) out.push(body.toString('utf8'))
    at = line + 1 + size + 1
  }
  return out
}

// What lies in a folder and is not as its commit has it, by name, kind and bytes. Git is asked with an index made of
// the commit alone: what is staged, or said of a file in the folder's own index, makes no difference. The branch is not in
// it: a build is only ever gone on with on the pair's own.
type Lying = { head: string | null; digest: string }
function lyingIn(cwd: string): Lying {
  const kind = (at: string): unknown => {
    const stat = fs.lstatSync(at, { throwIfNoEntry: false })
    if (!stat) return 'gone'
    if (stat.isSymbolicLink()) return ['link', fs.readlinkSync(at)]
    // A repository of its own: git names it alone.
    if (stat.isDirectory()) return ['folder', fs.existsSync(path.join(at, '.git')) && headOf(at), fs.readdirSync(at).filter((n) => n !== '.git').sort().map((n) => [n, kind(path.join(at, n))])]
    return stat.isFile() ? ['file', stat.mode & 0o100, sha256(fs.readFileSync(at))] : 'other'
  }
  const own = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-index-'))
  try {
    const env = { ...process.env, GIT_INDEX_FILE: path.join(own, 'index') }
    spawned(cwd, ['read-tree', 'HEAD'], undefined, env)
    const names = spawned(cwd, ['-c', 'core.fsmonitor=false', 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'], undefined, env).toString('utf8').split('\0').filter(Boolean).map((l) => l.slice(3)).sort()
    return { head: headOf(cwd), digest: sha256(JSON.stringify(names.map((n) => [n, kind(path.join(cwd, n))]))) }
  } finally {
    fs.rmSync(own, { recursive: true, force: true })
  }
}

// This run's journal, and those of the runs it goes on from, the newest first, each with the folder it is in now.
// `lacks`: what of it is not there, for one that has ended.
type Linked = { lines: Line[]; runDir: string; now: string; id: string; lacks: string }
function chain(o: Pick<StepsOptions, 'runDir' | 'runId' | 'data'>): Linked[] {
  const out: Linked[] = []
  for (let [id, runDir] = [o.runId, o.runDir]; ;) {
    const now = runFolderNow(o.data, id, runDir)
    const { lines, damaged, missing } = readJournalChecked(fs.readFileSync(path.join(now, JOURNAL_FILE), 'utf8'))
    const lacks = [damaged && `${damaged} line(s) cannot be read`, missing && `${missing} line(s) are missing`, !lines.some((l) => l.type === 'run_end') && 'it has no end'].filter(Boolean).join(', ')
    out.push({ lines, runDir, now, id, lacks })
    const before = lines.find((l) => l.type === 'run_start')?.follows
    if (typeof before !== 'string' || out.length > 100) return out
    id = before
    runDir = (JSON.parse(fs.readFileSync(path.join(runsDir(o.data), `${before}.json`), 'utf8')) as { runDir: string }).runDir
  }
}

// What `place` said of the second folder as it made it, in this run or one before. Null where none has.
function placed(o: StepsOptions): { base: string; marked: string[] } | null {
  for (const { lines } of chain(o)) {
    const at = lines.find((l) => (l.type === 'step_end' || l.type === 'step_replayed') && l.name === 'place' && l.known !== false)?.output as { base: string; marked: string[] } | undefined
    if (at?.base) return at
  }
  return null
}
const beganAt = (o: StepsOptions): string => {
  const at = placed(o)
  if (!at) throw new Error('where the build began is not in the journal')
  return at.base
}

// Each call of who builds that was started once the checks were sealed, with its raw events. One whose events are
// gone stops the search: what it opened is then not known.
function callsIn(o: StepsOptions): Array<{ label: string; events: string }> {
  const out = new Map<string, { label: string; events: string }>()
  for (const { lines, runDir, now } of chain(o)) {
    const ran = new Set(lines.filter((l) => l.type === 'agent_start').map((l) => l.key))
    for (const l of lines) {
      if (l.type !== 'agent_reserved' || l.cwd !== o.args.folder || l.label === 'reading-build' || !ran.has(l.key)) continue
      const events = path.join(now, path.relative(runDir, String(l.outDir)), 'events.jsonl')
      if (!fs.existsSync(events)) throw new Error(`the raw output of the call "${String(l.label)}" is gone: ${events}`)
      out.set(events, { label: String(l.label), events })
    }
  }
  return [...out.values()]
}

// ---------- what a run left ----------
const wasKnown = (l: Line): boolean => (l.type === 'step_end' && l.known === true) || l.type === 'step_replayed'
const lastOf = (lines: Line[], name: string): unknown => lines.findLast((l) => l.name === name && wasKnown(l))?.output
const lastSeal = (lines: Line[]): Sealed | null => (lines.findLast((l) => l.name === 'seal' && wasKnown(l) && (l.output as { seal: unknown }).seal !== null)?.output as { seal: Sealed } | undefined)?.seal ?? null
const first12 = (sha: string | null | undefined): string => sha?.slice(0, 12) ?? 'no commit'

// A build is in the second folder that the step's branch does not have yet: the call that made it is back and answered,
// and no `land` after it is known to have taken it.
function landingIn(lines: Line[]): boolean {
  const labels = new Map(lines.filter((l) => l.type === 'agent_reserved').map((l) => [l.key, l.label]))
  const at = lines.findLastIndex((l) => ((l.type === 'agent_end' && l.ok === true) || l.type === 'agent_replayed') && BUILD_LABEL.test(String(l.label ?? labels.get(l.key))))
  return at >= 0 && !lines.slice(at).some((l) => l.name === 'land' && wasKnown(l))
}

/** Why what a pair's run left is not used again: both folders are held to the branch, the commit and the clean tree
 *  that its journal says, and the sealed checks to their digest. A build that `land` has not taken is the one
 *  thing that may lie there, and only as the run wrote it down at its end. What is launched is held to the first run of
 *  all, and no journal on the way back to that may have a gap. `runId`, `runDir`: of the run it goes on from. */
export function notAsLeft(o: { args: PairArgs; seatMap: unknown; cwd: string; runId: string; runDir: string; data: string }): string[] {
  const not = (why: string[]): string[] => (why.length ? [`it is not as run ${o.runId} left it, so nothing of that is used again: ${why.join('; ')}. Put it back as it was, or start a new pair`] : [])
  let all: Linked[]
  try {
    all = chain(o)
  } catch (e) {
    return not([`the journals of the runs before cannot be read: ${message(e)}`])
  }
  const gaps = all.filter((r) => r.lacks).map((r) => `the journal of run ${r.id} is not whole: ${r.lacks}`)
  if (gaps.length) return not(gaps)
  const [lines, first] = [(all[0] as Linked).lines, (all.at(-1) as Linked).lines]
  const why: string[] = []
  const launched = lastOf(first, 'place') as { args?: string } | undefined
  // The folder is made before anything is paid for.
  if (!launched) return not([`run ${(all.at(-1) as Linked).id} ended before its second folder was made, so there is nothing to go on with`])
  if (launched.args !== argsDigest(o.args)) why.push('the args that were kept are not the ones it was launched with')
  if (JSON.stringify(first.find((l) => l.type === 'run_start')?.seatMap) !== JSON.stringify(o.seatMap)) why.push('the seats that were kept are not the ones it was launched with')
  const began = lines.find((l) => l.type === 'preflight_ok') as { head?: string; branch?: string } | undefined
  const place = lastOf(lines, 'place') as { base: string } | undefined
  const built = (lastOf(lines, 'land') as { head: string } | undefined)?.head ?? place?.base
  const whole = (lastOf(lines, 'commit the checks') as { head: string } | undefined)?.head ?? built ?? began?.head
  const held = (cwd: string, branch: string | undefined, heads: Array<string | null | undefined>, dirty: boolean): boolean => {
    const now = headOf(cwd)
    if (now === null) return why.push(`${cwd} is no checkout any more`) < 0
    const on = git(cwd, ['branch', '--show-current']).out
    if (on !== branch) why.push(`${cwd} is on ${on || 'no branch'} and was on ${branch}`)
    if (!heads.includes(now)) why.push(`${cwd} is at ${first12(now)} and was at ${first12(heads[0])}`)
    const all = git(cwd, ['status', '--porcelain', '--untracked-files=all'])
    if (!dirty && (!all.ok || all.out)) why.push(`${cwd} has changes that are in no commit: ${all.out.split('\n').slice(0, 5).map((l) => l.trim().replace(/^\S+\s+/, '')).join(', ')}`)
    return true
  }
  const { folder, made } = o.args
  const landing = landingIn(lines)
  const left = landing ? (lastOf(lines, LYING) as Lying | undefined) : undefined
  held(o.cwd, began?.branch, [whole, ...(left ? [left.head] : [])], false)
  if (landing && !left) why.push(`what was built lies in ${folder} in no commit, and the run did not write down what that was`)
  else if (place && held(folder, made, [left ? left.head : built], landing) && left && lyingIn(folder).digest !== left.digest) why.push(`what lies in ${folder} in no commit is not what was left there`)
  else if (!place && (fs.existsSync(folder) || git(o.cwd, ['show-ref', '--verify', '--quiet', `refs/heads/${made}`]).ok)) why.push(`${folder} or its branch ${made} is there, and the run before did not come so far as to say that it made them`)
  const seal = lastSeal(lines)
  const wrong = seal && copyProblem(seal.files, seal.digest, seal.copy)
  if (wrong) why.push(`the sealed checks: ${wrong}`)
  return not(why)
}

/** The two folders that a pair's run holds, the step's first. None for any other run. */
export function foldersOfPair(runDir: string): string[] {
  try {
    const lines = readJournal(fs.readFileSync(path.join(runDir, JOURNAL_FILE), 'utf8'))
    const start = lines.find((l) => l.type === 'run_start')
    if (!isPairScript(String(start?.script))) return []
    return [String(lines.find((l) => l.type === 'preflight_ok')?.repo ?? start?.cwd), (JSON.parse(fs.readFileSync(path.join(runDir, KEPT_ARGS), 'utf8')) as PairArgs).folder]
  } catch {
    return [] // What cannot be read is said by what reads the journal.
  }
}

/** What a pair's run that died left in its two folders, for `clear`. Nothing for any other run. */
export function leftOfPair(runDir: string, step: string): string[] {
  try {
    const lines = readJournal(fs.readFileSync(path.join(runDir, JOURNAL_FILE), 'utf8'))
    if (!isPairScript(String(lines.find((l) => l.type === 'run_start')?.script))) return []
    const { folder, made } = JSON.parse(fs.readFileSync(path.join(runDir, KEPT_ARGS), 'utf8')) as PairArgs
    const seal = lastSeal(lines)
    // Staged ones are known to git and are in no commit.
    const lie = seal?.files.filter((f) => fs.existsSync(path.join(step, f.path)) && !git(step, ['cat-file', '-e', `HEAD:${f.path}`]).ok).map((f) => f.path) ?? []
    const all = git(folder, ['status', '--porcelain', '--untracked-files=all']).out.split('\n').filter(Boolean).map((l) => l.trim().replace(/^\S+\s+/, ''))
    const note = path.join(runDir, PLANTED_FILE)
    const fault = fs.existsSync(note) ? (JSON.parse(fs.readFileSync(note, 'utf8')) as { id: string; file: string }) : null
    return [
      ...(lie.length ? [`the pair's checks lie in ${step}, in no commit: ${lie.join(', ')}. The sealed ones are in ${seal?.copy}`] : []),
      ...(fs.existsSync(folder) ? [`the pair's second folder is ${folder}, on branch ${made}, at ${first12(headOf(folder))}, ${all.length ? `with changes in no commit: ${all.slice(0, 5).join(', ')}` : 'with nothing uncommitted in it'}`] : []),
      ...(fault && all.includes(fault.file) ? [`the change in ${fault.file} there is no work of the builder's: the engine had put the fault ${fault.id} into it on purpose. As it was built it is in the last commit there`] : []),
    ]
  } catch {
    return [] // What cannot be read is said by what reads the journal.
  }
}
