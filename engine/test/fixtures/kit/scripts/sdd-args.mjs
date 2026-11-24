// sdd-args.mjs: build the Workflow args for sdd-task from the installed kit's profile, a plan and
// task numbers, and extract each task's brief from the plan. Node only, no dependencies.
//
// Usage (PowerShell or Git Bash; every path may be relative, every path written is absolute):
//   node <kit>/scripts/sdd-args.mjs brief <plan.md> <N> <out.md>
//     Writes the "Task N" section of the plan to out (a port of an earlier shell script).
//     Exit codes: 0 written, 2 usage or missing plan, 3 task not found.
//   node <kit>/scripts/sdd-args.mjs build [--kit <installed workflows dir>] --plan <plan.md> --task <N[,M...]>
//       --repo <repoDir> [--wave <name>] [--work-dir <dir>] [--label <prefix>] [--branch <b>] [--base <sha>]
//       [--budget lean|standard|strict] [--tier <name>] [--ui] [--ticket <ref>] [--ids <ids>]
//       [--spec-refs <text>] [--global-constraints <text|@file>] [--carries <text|@file>]
//       [--trailer <text>] [--profile <json|file>] [--force] [--sdd-home <dir>]
//     For each task: extracts the brief to <workDir>/task-<N>-brief.md and writes
//     <workDir>/<label>-t<N>-args.json, then prints the launch line with the absolute scriptPath.
//     --wave <name>: one sdd-wave args file instead, <workDir>/<label>-<name>-wave-args.json, with a
//     tasks entry per task in the order given (base is the first task's; the wave chains the rest).
//     --kit omitted: the kit install.mjs put in <repo>/.claude/sdd-kit for the repo's own profile,
//     ~/.claude/sdd/profiles/<repo folder>.json; a warning when that profile changed since the
//     install. --profile stays the per-run override.
//     base and branch come from git in repoDir (git rev-parse HEAD, git branch --show-current) unless
//     given. workDir defaults to ~/.claude/sdd/runs/<repo folder>/<plan file name>, outside the repo.
//     Optional fields are written only when given, so the profile supplies the rest at run time.
//     An existing args file with different content is refused without --force: a resume needs the
//     same args, and a changed file silently re-runs every agent from the first changed prompt.
//     Exit codes: 0 written, 2 usage, a bad kit or a missing field, 3 task not found.
// Brief rules: the section starts at the heading "Task N" (followed by ":" or any non-digit) and
// ends before the next heading of the same or a higher level. Headings inside fenced code blocks
// (``` or ~~~, any length, any info string) are ignored; a fence closes only on a bare run of the
// same character at least as long as the one that opened it (CommonMark).
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { PRESETS, defaultSddHome, fwd, loadProfile, localKitDir, readText, repoProfile } from './lib/profile.mjs'

const usage = (msg) => Object.assign(new Error(msg), { exitCode: 2 })

// Returns the section text (LF, trailing newline) or null when there is no "Task N" heading.
export function extractBrief(planText, n) {
  if (!/^[1-9]\d*$/.test(String(n))) throw usage(`task number must be a positive integer: ${n}`)
  const head = new RegExp(`^#+[ \\t]+Task[ \\t]+${n}([^0-9]|$)`)
  const out = []
  let inFence = false, fchar = '', flen = 0, inTask = false, tlevel = 0
  for (const raw of planText.split('\n')) {
    const line = raw.replace(/\r$/, '')
    const fm = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (inFence) {
      if (fm && fm[1][0] === fchar && fm[1].length >= flen && /^[ \t]*$/.test(line.slice(fm[0].length))) inFence = false
      if (inTask) out.push(line)
      continue
    }
    if (fm) {
      inFence = true
      fchar = fm[1][0]
      flen = fm[1].length
      if (inTask) out.push(line)
      continue
    }
    const hm = /^(#+)[ \t]/.exec(line)
    if (hm) {
      if (inTask && hm[1].length <= tlevel) break
      if (!inTask && head.test(line)) {
        inTask = true
        tlevel = hm[1].length
      }
    }
    if (inTask) out.push(line)
  }
  return inTask ? `${out.join('\n')}\n` : null
}

// The title from a brief's heading: "### Task 7: SiteConfig schema" -> "SiteConfig schema".
export function briefTitle(brief, n) {
  const first = brief.split('\n')[0]
  const m = new RegExp(`^#+[ \\t]+Task[ \\t]+${n}[ \\t]*[:.)\\u2014-]?[ \\t]*(.*)$`).exec(first)
  return m && m[1].trim() ? m[1].trim() : `Task ${n}`
}

const textArg = (v) => (v !== undefined && v.startsWith('@') ? readText(path.resolve(v.slice(1))).replace(/\r\n?/g, '\n').trim() : v)
const gitDefault = (repo, gitArgs) => execFileSync('git', ['-C', repo, ...gitArgs], { encoding: 'utf8' }).trim()

// The installed kit folder: --kit, else the kit of the repo's own profile
// (<sddHome>/profiles/<repo folder>.json; the kit install.mjs put in <repo>/.claude/sdd-kit).
export function findKit(o) {
  const sddHome = o.sddHome ? path.resolve(o.sddHome) : defaultSddHome()
  if (o.kit) return { kitDir: path.resolve(o.kit), warnings: [] }
  const rp = repoProfile(o.repo, sddHome)
  const kitDir = localKitDir(o.repo)
  if (!fs.existsSync(path.join(kitDir, 'sdd-kit.json'))) throw usage(`build: ${fwd(kitDir)} has no sdd-kit.json; run install.mjs --for ${fwd(path.resolve(o.repo))} first (it stamps ${rp.file})`)
  const warnings = []
  const installed = path.join(kitDir, 'profile.json')
  if (fs.existsSync(installed) && JSON.stringify(JSON.parse(readText(installed))) !== JSON.stringify(rp.profile)) {
    warnings.push(`${rp.file} changed since the kit was installed; re-run install.mjs to stamp it (this run uses the installed profile)`)
  }
  return { kitDir, warnings, profileFile: rp.file }
}

// Writes text to file unless an existing file differs (refused without force). Returns the status.
function writeArgs(file, text, o) {
  let status = 'written'
  if (fs.existsSync(file)) {
    const old = readText(file)
    if (old === text) status = 'unchanged'
    else if (!o.force) throw usage(`build: ${fwd(file)} exists with different args; a resume needs the same args. Pass --force to replace it (a fresh run), or use another --label`)
    else status = 'replaced'
  }
  if (!o.dryRun && status !== 'unchanged') {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
  }
  return status
}

// o: parsed options. git: (repo, args) => stdout, injectable for the harness.
// Returns { scriptPath, budget, preset, tasks: [{ task, title, briefPath, argsFile?, args, status? }],
// wave?: { argsFile, args, status }, warnings }. With --wave, one sdd-wave args file holds every task.
export function build(o, git = gitDefault) {
  for (const k of ['plan', 'task', 'repo']) if (!o[k]) throw usage(`build: --${k} is required`)
  const kit = findKit(o)
  const kitDir = kit.kitDir
  const manifestFile = path.join(kitDir, 'sdd-kit.json')
  if (!fs.existsSync(manifestFile)) throw usage(`build: ${fwd(kitDir)} has no sdd-kit.json; pass the folder install.mjs printed`)
  const manifest = JSON.parse(readText(manifestFile))
  const wave = o.wave
  if (wave !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(wave)) throw usage('build: --wave must be letters, digits, dot, dash and underscore, at most 40 characters')
  const scriptName = wave ? 'sdd-wave' : 'sdd-task'
  const scriptPath = manifest.scriptPaths && manifest.scriptPaths[scriptName]
  if (!scriptPath) throw usage(`build: sdd-kit.json names no ${scriptName} scriptPath; re-run install.mjs`)
  const stamped = fs.existsSync(path.join(kitDir, 'profile.json')) ? JSON.parse(readText(path.join(kitDir, 'profile.json'))) : {}
  const override = o.profile ? loadProfile(o.profile) : null
  const view = Object.assign({}, stamped, override || {})
  const budget = o.budget || (o.tier && view.tiers && view.tiers[o.tier] && view.tiers[o.tier].budget) || view.budget || 'standard'
  if (!PRESETS[budget]) throw usage(`build: --budget must be one of ${Object.keys(PRESETS).join(', ')}`)
  if (o.tier && o.tier !== 'ordinary' && !(view.tiers && view.tiers[o.tier])) throw usage(`build: tier "${o.tier}" is not in the profile's tiers (${Object.keys(view.tiers || {}).join(', ') || 'none'})`)
  const globalConstraints = textArg(o.globalConstraints)
  if (!globalConstraints && !view.globalConstraints) throw usage('build: no global constraints: pass --global-constraints <text|@file> or set profile.globalConstraints')
  if (!o.trailer && !view.trailer) throw usage('build: no commit trailer: pass --trailer or set profile.trailer')

  const plan = path.resolve(o.plan)
  if (!fs.existsSync(plan)) throw usage(`build: no such plan file: ${fwd(plan)}`)
  const planText = readText(plan)
  const repo = path.resolve(o.repo)
  const warnings = kit.warnings.slice()
  const branch = o.branch || git(repo, ['branch', '--show-current'])
  if (!branch) throw usage('build: detached HEAD in the repo and no --branch')
  const current = git(repo, ['branch', '--show-current'])
  if (o.branch && current !== o.branch) warnings.push(`branch ${o.branch} is not checked out (current: ${current || 'detached'}); the implementer's precondition will fail`)
  const base = o.base || git(repo, ['rev-parse', 'HEAD'])
  if (!/^[0-9a-f]{40}$/.test(base)) throw usage(`build: base must be a full 40-hex sha, got ${base}`)
  if (git(repo, ['status', '--porcelain'])) warnings.push('the working tree is not clean; the implementer\'s precondition will fail')
  const slug = path.basename(plan).replace(/\.md$/i, '')
  const sddHome = o.sddHome ? path.resolve(o.sddHome) : defaultSddHome()
  const workDir = path.resolve(o.workDir || path.join(sddHome, 'runs', path.basename(repo), slug))
  const label = o.label || slug
  const nums = String(o.task).split(',').map((s) => s.trim()).filter(Boolean)
  if (new Set(nums).size !== nums.length) throw usage(`build: --task repeats a task number (${nums.join(',')})`)
  if (wave) {
    for (const [flag, v] of [['--title', o.title], ['--ids', o.ids], ['--spec-refs', o.specRefs]]) {
      if (v !== undefined && nums.length > 1) throw usage(`build: ${flag} names one task; with --wave and several tasks, edit the wave args file instead`)
    }
  } else if (nums.length > 1) warnings.push(`base is HEAD now (${base.slice(0, 7)}); only task ${nums[0]} can launch with it. Re-run build for each later task after the one before it completes, or use --wave to chain them`)

  const tasks = []
  for (const n of nums) {
    const brief = extractBrief(planText, n)
    if (brief === null) throw Object.assign(new Error(`task ${n} not found in ${fwd(plan)} (no heading matching 'Task ${n}')`), { exitCode: 3 })
    const briefPath = path.join(workDir, `task-${n}-brief.md`)
    const title = o.title && nums.length === 1 ? o.title : briefTitle(brief, n)
    const reportPath = fwd(path.join(workDir, `task-${n}-report.md`))
    const runLabel = `${label}-t${n}`
    const perTask = { ticket: o.ticket, ids: o.ids, specRefs: o.specRefs, carries: textArg(o.carries) }
    if (!o.dryRun) {
      fs.mkdirSync(workDir, { recursive: true })
      fs.writeFileSync(briefPath, brief)
    }
    if (wave) {
      const entry = { task: Number(n), title, briefPath: fwd(briefPath), reportPath, runLabel }
      for (const [k, v] of Object.entries(perTask)) if (v !== undefined && v !== '') entry[k] = v
      tasks.push({ task: entry.task, title, briefPath: entry.briefPath, args: entry })
      continue
    }
    const args = { task: Number(n), title, repoDir: fwd(repo), branch, base, briefPath: fwd(briefPath), reportPath, workDir: fwd(workDir), scratchRoot: fwd(path.join(workDir, 'scratch')), runLabel }
    const opt = { budget: o.budget, tier: o.tier, ui: o.ui ? true : undefined, ...perTask, globalConstraints, trailer: o.trailer, profile: override || undefined }
    for (const [k, v] of Object.entries(opt)) if (v !== undefined && v !== '') args[k] = v
    const argsFile = path.join(workDir, `${runLabel}-args.json`)
    const status = writeArgs(argsFile, `${JSON.stringify(args, null, 2)}\n`, o)
    tasks.push({ task: args.task, title, briefPath: args.briefPath, argsFile: fwd(argsFile), args, status })
  }
  const out = { scriptPath, budget, preset: PRESETS[budget], tasks, warnings }
  if (wave) {
    const args = { wave, repoDir: fwd(repo), branch, base, workDir: fwd(workDir), scratchRoot: fwd(path.join(workDir, 'scratch')) }
    const opt = { budget: o.budget, tier: o.tier, ui: o.ui ? true : undefined, globalConstraints, trailer: o.trailer, profile: override || undefined }
    for (const [k, v] of Object.entries(opt)) if (v !== undefined && v !== '') args[k] = v
    args.tasks = tasks.map((t) => t.args)
    const argsFile = path.join(workDir, `${label}-${wave}-wave-args.json`)
    out.wave = { argsFile: fwd(argsFile), args, status: writeArgs(argsFile, `${JSON.stringify(args, null, 2)}\n`, o) }
  }
  return out
}

function parse(argv) {
  const o = {}
  const names = { '--kit': 'kit', '--plan': 'plan', '--task': 'task', '--repo': 'repo', '--work-dir': 'workDir', '--label': 'label', '--branch': 'branch', '--base': 'base', '--budget': 'budget', '--tier': 'tier', '--ticket': 'ticket', '--ids': 'ids', '--spec-refs': 'specRefs', '--global-constraints': 'globalConstraints', '--carries': 'carries', '--trailer': 'trailer', '--profile': 'profile', '--title': 'title', '--wave': 'wave', '--sdd-home': 'sddHome' }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--ui') o.ui = true
    else if (a === '--force') o.force = true
    else if (a === '--dry-run') o.dryRun = true
    else if (names[a]) {
      const v = argv[++i]
      if (v === undefined) throw usage(`${a} needs a value`)
      o[names[a]] = v
    } else throw usage(`unknown option ${a}`)
  }
  return o
}

function main(argv) {
  const [cmd, ...rest] = argv
  if (cmd === 'brief') {
    if (rest.length !== 3) throw usage('usage: node sdd-args.mjs brief <plan.md> <N> <out.md>')
    const [plan, n, out] = rest
    if (!fs.existsSync(plan)) throw usage(`no such plan file: ${plan}`)
    const brief = extractBrief(readText(plan), n)
    if (brief === null) throw Object.assign(new Error(`task ${n} not found in ${plan} (no heading matching 'Task ${n}')`), { exitCode: 3 })
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true })
    fs.writeFileSync(out, brief)
    console.log(`wrote ${out}: ${brief.split('\n').length - 1} lines`)
    return
  }
  if (cmd === 'build') {
    const r = build(parse(rest))
    for (const w of r.warnings) console.log(`warning: ${w}`)
    console.log(`budget ${r.budget}: maxRounds ${r.preset.maxRounds}, maxAgents ${r.preset.maxAgents} (${r.preset.note})`)
    if (r.wave) {
      for (const t of r.tasks) console.log(`task ${t.task} "${t.title}": brief ${t.briefPath}`)
      console.log(`wave ${r.wave.args.wave}: args ${r.wave.argsFile} (${r.wave.status})`)
      console.log(`  Workflow({ scriptPath: "${r.scriptPath}", args: <contents of ${r.wave.argsFile}> })`)
      return
    }
    for (const t of r.tasks) {
      console.log(`task ${t.task} "${t.title}": brief ${t.briefPath}; args ${t.argsFile} (${t.status})`)
      console.log(`  Workflow({ scriptPath: "${r.scriptPath}", args: <contents of ${t.argsFile}> })`)
    }
    return
  }
  throw usage('usage: node sdd-args.mjs brief <plan.md> <N> <out.md> | build [--kit <dir>] --plan <plan.md> --task <N[,M...]> --repo <dir> [--wave <name>] [options]')
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try {
    main(process.argv.slice(2))
  } catch (e) {
    console.error(`sdd-args: ${e.message}`)
    process.exit(e.exitCode || 2)
  }
}
