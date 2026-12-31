// The kit's workflows, known from data and never by running them: which script is one of the
// kit's (sdd-task, sdd-wave, branch-review), what the kit stamped into it at install, and which
// roles it will dispatch, under which labels, with which model and effort. Reading a script's text
// runs nothing of it; importing it would run its metadata, so nothing here imports a script.
//
// The roles follow the kit versions in KIT_VERSIONS: sdd-task's presets, common roles, layers and
// escalation ladder; branch-review's presets, slices and fast path; sdd-wave's head check and the
// arguments it hands each task. A change to those in the kit is a change here, and a script of
// another kit version is not described: its roles are said to be not known. A version is added
// only after `node scripts/probes/kit-roles-diff.mjs` shows its role text the same as the others'.

import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { isModelTier } from './seats/tiers.ts'
import type { ModelTier } from './seats/tiers.ts'

export const KIT_SCRIPTS = ['sdd-task', 'sdd-wave', 'branch-review']
export const MANIFEST = 'sdd-kit.json'
// The kit versions whose roles are written below: 0.2.1 (the sdd-kit this repo installed) and the
// tare plugin's releases up to 1.7.0, each checked by scripts/probes/kit-roles-diff.mjs (12-14-26;
// 1.0.0 and 0.2.1 differ from the rest only in sdd-wave's report file name and ledger lines, which
// decide no role). A release not listed, such as 1.5.x, was not in the cache and is not known. A kit
// that ships dispatch.mjs (tare 1.7.3 on) says its own roles and needs no entry here; the list is
// for installs without one.
export const KIT_VERSIONS = ['0.2.1', '1.0.0', '1.3.2', '1.3.3', '1.3.4', '1.4.0', '1.4.1', '1.6.0', '1.6.1', '1.6.2', '1.6.3', '1.6.4', '1.7.0', '1.7.1']

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const obj = (v: unknown): Record<string, unknown> => (isObj(v) ? v : {})
const str = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

// One line of a script the installer stamped, as JSON. Null when it has none or it cannot be read.
function stamped(script: string, name: 'STAMPED_PROFILE' | 'KIT', mark: string): unknown {
  try {
    const m = new RegExp(`^const ${name} = (\\{.*\\}) \\/\\/ sdd-kit:${mark}\\s*$`, 'm').exec(fs.readFileSync(script, 'utf8'))
    return m ? JSON.parse(m[1] as string) : null
  } catch {
    return null
  }
}

// The profile a kit script carries, stamped into one line at install.
export const stampedProfile = (script: string): unknown => stamped(script, 'STAMPED_PROFILE', 'profile')
// The kit the script was installed from: its version, profile and folder.
export const stampedKit = (script: string): Record<string, unknown> | null => {
  const k = stamped(script, 'KIT', 'kit')
  return isObj(k) ? k : null
}

// The kit's merge of a profile and an override: objects merge, arrays and scalars replace, null
// removes the key.
export function kitMerge(base: unknown, over: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = { ...obj(base) }
  for (const [k, v] of Object.entries(obj(over))) {
    if (v === null) delete out[k]
    else out[k] = isObj(v) && isObj(out[k]) ? kitMerge(out[k], v) : v
  }
  return out
}

// A script's profile as the kit runs it: the stamped one with the args' own over it.
export const profileOf = (script: string, args: unknown): Record<string, unknown> => kitMerge(stampedProfile(script), obj(args).profile)

const real = (p: string): string => {
  try {
    return fs.realpathSync.native(p)
  } catch {
    return path.resolve(p)
  }
}
const same = (a: string, b: string): boolean => {
  const [x, y] = [real(a), real(b)]
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y
}

// Which of the kit's workflows a script is, by where it is and never by what it says it is: a file
// named for the workflow in an installed kit's folder. The folder is an installed kit when it holds
// the kit's manifest and the manifest names this file for that workflow; with no manifest, when
// the file carries the kit's stamp naming its own folder. Null for any other script, whatever its
// meta says.
export function kitName(script: string): string | null {
  const file = real(script)
  const name = path.basename(file).replace(/\.js$/, '')
  if (!KIT_SCRIPTS.includes(name) || !file.endsWith('.js')) return null
  const dir = path.dirname(file)
  const manifest = path.join(dir, MANIFEST)
  if (fs.existsSync(manifest)) {
    try {
      const named = obj(obj(JSON.parse(fs.readFileSync(manifest, 'utf8'))).scriptPaths)[name]
      return str(named) && same(named, file) ? name : null
    } catch {
      return null
    }
  }
  const kit = stampedKit(file)
  return kit && str(kit.dir) && same(kit.dir, dir) ? name : null
}

// Whether the roles written here describe a script: they do for a kit version in KIT_VERSIONS,
// read from the script's own stamp and its folder's manifest, and for no other, nor for a script
// with no version, or whose stamp and manifest name two.
export const COMMIT_MODES = ['implementer', 'none', 'controller']
// The first kit version with sdd-task's `commit` mode and its committer role (tare 1.7.0).
export const COMMIT_MODES_FROM = '1.7.0'
// The first kit version whose own seats judge a tree by content, not by `git status` (tare 1.7.2).
// The engine does too from then on; an older kit's implementer still reads `git status`, and passing
// it a tree it will refuse would throw a paid call away, so for those the old check stays.
export const CONTENT_CLEAN_FROM = '1.7.2'
// The first kit version whose committer also commits each fixer round (tare 1.7.1: committer-pre, committer-r<n>).
export const COMMITTER_ROUNDS_FROM = '1.7.1'

// -1, 0 or 1 for two versions of whole numbers joined by dots; null when either is not one.
export function compareVersions(a: string, b: string): number | null {
  const parts = (v: string): number[] | null => (/^\d+(\.\d+)*$/.test(v) ? v.split('.').map(Number) : null)
  const [x, y] = [parts(a), parts(b)]
  if (!x || !y) return null
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d) return d < 0 ? -1 : 1
  }
  return 0
}

// The kit version a script says it is, from its stamp and its folder's manifest: one version, or
// why not.
export function kitVersionOf(script: string): { version: string } | { why: string } {
  const file = real(script)
  const seen = new Set<string>()
  const k = stampedKit(file)
  if (k && str(k.version)) seen.add(k.version)
  try {
    const v = obj(JSON.parse(fs.readFileSync(path.join(path.dirname(file), MANIFEST), 'utf8'))).version
    if (str(v)) seen.add(v)
  } catch {
    // No manifest, or none that can be read: the stamp alone says.
  }
  if (seen.size === 0) return { why: `no kit version is stamped in it or listed beside it (${file})` }
  if (seen.size > 1) return { why: `its stamp and its manifest name different kit versions (${[...seen].join(', ')})` }
  return { version: [...seen][0] as string }
}

export function rolesKnown(script: string): { ok: true } | { ok: false; why: string } {
  const got = kitVersionOf(script)
  if ('why' in got) return { ok: false, why: got.why }
  const v = got.version
  if (KIT_VERSIONS.includes(v)) return { ok: true }
  const last = KIT_VERSIONS[KIT_VERSIONS.length - 1] as string
  // A kit newer than the last one checked is said plainly: its roles may differ, and are not guessed.
  if (compareVersions(v, last) === 1) return { ok: false, why: `kit ${v} is newer than the last one checked (${last}), so its roles may differ; run scripts/probes/kit-roles-diff.mjs against it, read what changed, and add it to KIT_VERSIONS in engine/src/kit.ts` }
  return { ok: false, why: `it is kit ${v}, and the roles known here are those of kit ${KIT_VERSIONS.join(', ')}` }
}

// Whether a script's kit has a committer after each fixer round.
export function hasCommitterRounds(script: string): boolean {
  const got = kitVersionOf(script)
  return 'version' in got && compareVersions(got.version, COMMITTER_ROUNDS_FROM) !== -1 && compareVersions(got.version, COMMITTER_ROUNDS_FROM) !== null
}

// Whether a script's kit has sdd-task's commit modes.
export function hasCommitModes(script: string): boolean {
  const got = kitVersionOf(script)
  return 'version' in got && compareVersions(got.version, COMMIT_MODES_FROM) !== -1 && compareVersions(got.version, COMMIT_MODES_FROM) !== null
}

// Whether a script's kit judges a clean tree by content.
export function hasContentClean(script: string): boolean {
  const got = kitVersionOf(script)
  return 'version' in got && compareVersions(got.version, CONTENT_CLEAN_FROM) !== -1 && compareVersions(got.version, CONTENT_CLEAN_FROM) !== null
}

// The task script a wave runs for each task: its own sddTaskPath, else the one in the kit it was
// stamped from. Null when neither names one. `relative`: sddTaskPath was given and is not
// absolute, which the kit refuses before anything runs.
export function waveTaskScript(wave: string, args: unknown): { path: string | null; relative: boolean } {
  const given = obj(args).sddTaskPath
  if (str(given)) return /^(?:[A-Za-z]:[\\/]|[\\/])/.test(given) ? { path: given, relative: false } : { path: null, relative: true }
  const kit = stampedKit(wave)
  return { path: kit && str(kit.dir) ? `${String(kit.dir).replace(/\\/g, '/').replace(/\/+$/, '')}/sdd-task.js` : null, relative: false }
}

// ---------- the roles a kit workflow dispatches ----------

// What a call asks for: a model and an effort in Claude's names, or a model tier
// (seats/tiers.ts). `tier` in a task's args and `tiers` in a profile are the kit's risk tiers, another thing.
export type Ask = { model?: string; effort?: string; tier?: string }

// The model tier an ask comes to, for every seat that goes by the role's. One it names is taken as it is. A
// model that is not known, or none, is build: a call never becomes cheaper because nobody knew it.
export function modelTierOf(ask: Ask): ModelTier {
  if (isModelTier(ask.tier)) return ask.tier
  const is = (name: string): boolean => new RegExp(`\\b${name}\\b`, 'i').test(ask.model ?? '')
  if (is('opus')) return 'top'
  if (is('haiku')) return 'probe'
  return is('sonnet') && ask.effort === 'low' ? 'small' : 'build'
}

// One role, the labels it is called under, and what the kit asks agent() for it.
export type Dispatch = { role: string; labels: string[] } & Ask
// The roles of one workflow, or of each part of a wave: `who` names the part. `unknown`: why the
// part's roles are not known; `roles` is then empty and nothing is said of its seats or costs.
export type Dispatched = Array<{ who: string; roles: Dispatch[]; unknown?: string }>

type Roles = Record<string, Ask>

const roleOf = (r: Ask): Ask => (r.model === 'haiku' ? { model: 'haiku' } : { ...(r.model ? { model: r.model } : {}), ...(r.effort ? { effort: r.effort } : {}) })
const rolesIn = (v: unknown): Roles => obj(v) as Roles
const withRetry = (labels: string[]): string[] => labels.flatMap((l) => [l, `${l}-retry`])
const range = (from: number, to: number): number[] => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i)

// sdd-task's numeric cap: a number or numeric string, truncated, clamped.
function capArg(raw: unknown, dflt: number, lo: number, hi: number): number {
  if (raw === undefined || raw === null) return dflt
  const n = typeof raw === 'number' || (typeof raw === 'string' && raw.trim() !== '') ? Number(raw) : Number.NaN
  const v = Number.isFinite(n) ? Math.trunc(n) : dflt
  return Math.min(hi, Math.max(lo, v))
}

const TASK_PRESETS: Record<string, { maxRounds: number; checkerIsRuler: boolean; progressInGate: boolean; roles: Roles }> = {
  lean: { maxRounds: 1, checkerIsRuler: true, progressInGate: true, roles: {} },
  standard: { maxRounds: 1, checkerIsRuler: false, progressInGate: false, roles: {} },
  strict: {
    maxRounds: 2, checkerIsRuler: false, progressInGate: false,
    roles: { implementer: { model: 'opus', effort: 'medium' }, ruler: { model: 'opus', effort: 'medium' }, reReviewer: { model: 'opus', effort: 'medium' }, escalatedFixer: { model: 'opus', effort: 'high' } },
  },
}
const TASK_COMMON: Roles = {
  implementer: { model: 'sonnet', effort: 'medium' },
  reviewer: { model: 'opus', effort: 'medium' },
  ruler: { model: 'opus', effort: 'low' },
  checker: { model: 'sonnet', effort: 'low' },
  progressChecker: { model: 'sonnet', effort: 'low' },
  reReviewer: { model: 'sonnet', effort: 'medium' },
  gate: { model: 'sonnet', effort: 'low' },
  verifyHead: { model: 'haiku' },
  // Kit 1.7.0, commit "controller" only: stages the implementer's files and commits them.
  committer: { model: 'sonnet', effort: 'low' },
}
const LADDER: Record<string, Ask> = {
  'haiku/': { model: 'sonnet', effort: 'medium' },
  'sonnet/low': { model: 'sonnet', effort: 'medium' },
  'sonnet/medium': { model: 'sonnet', effort: 'high' },
  'sonnet/high': { model: 'opus', effort: 'medium' },
  'sonnet/xhigh': { model: 'opus', effort: 'medium' },
  'opus/low': { model: 'opus', effort: 'medium' },
  'opus/medium': { model: 'opus', effort: 'high' },
  'opus/high': { model: 'opus', effort: 'high' },
}

// sdd-task's roles for its args under a profile already merged.
export function taskDispatch(profile: Record<string, unknown>, args: unknown, o: { commitModes?: boolean; committerRounds?: boolean } = {}): Dispatch[] {
  const a = obj(args)
  const tiers = obj(profile.tiers)
  const tier = str(a.tier) && a.tier !== 'ordinary' ? a.tier : 'ordinary'
  const tierCfg = tier === 'ordinary' ? {} : obj(tiers[tier])
  const budget = String(a.budget || tierCfg.budget || profile.budget || 'standard')
  const preset = TASK_PRESETS[budget] ?? (TASK_PRESETS.standard as (typeof TASK_PRESETS)['standard'])
  const R = capArg(a.maxRounds, preset.maxRounds, 1, 8)
  const layers = [preset.roles, profile.roles, tierCfg.roles, a.roles].map(rolesIn)
  const layered = (name: string): Ask => layers.reduce<Ask>((acc, l) => (l[name] ? Object.assign(acc, l[name]) : acc), {})
  const resolve = (name: string): Ask => {
    if (name === 'fixer') return { ...resolve('implementer'), ...layered('fixer') }
    if (name === 'escalatedFixer') {
      const f = resolve('fixer')
      return { ...(LADDER[`${f.model}/${f.effort ?? ''}`] ?? f), ...layered('escalatedFixer') }
    }
    return { ...TASK_COMMON[name], ...layered(name) }
  }
  const rounds = range(1, R)
  const out: Array<[string, string[]]> = [
    ['implementer', a.implemented !== undefined && a.implemented !== null ? [] : ['implementer', 'implementer-retry', 'implementer-continue']],
    ['reviewer', ['review']],
    ['ruler', withRetry(['ruler-concerns', 'ruler-review', ...rounds.map((r) => `ruler-r${r}`)])],
    ['checker', preset.checkerIsRuler ? [] : ['checker', 'checker-retry']],
    // From the third round the kit may escalate the fixer, under the same label; from the fourth it always does.
    ['fixer', ['fixer-pre', ...range(1, Math.min(R, 3)).map((r) => `fixer-r${r}`)]],
    ['escalatedFixer', range(3, R).map((r) => `fixer-r${r}`)],
    ['progressChecker', preset.progressInGate ? [] : ['progress-pre', ...rounds.map((r) => `progress-r${r}`)]],
    ['reReviewer', rounds.map((r) => `re-review-r${r}`)],
    ['gate', withRetry(['gate-0', ...rounds.map((r) => `gate-r${r}`)])],
    ['verifyHead', withRetry(['verify-head-impl', 'verify-head-pre', ...rounds.map((r) => `verify-head-r${r}`)])],
    ['committer', o.commitModes && a.commit === 'controller' && !(a.implemented !== undefined && a.implemented !== null) ? ['committer', ...(o.committerRounds ? ['committer-pre', ...rounds.map((r) => `committer-r${r}`)] : [])] : []],
  ]
  return out.filter(([, labels]) => labels.length).map(([role, labels]) => ({ role, labels, ...roleOf(resolve(role)) }))
}

const REVIEW_ORDER = ['lean', 'standard', 'strict']
const REVIEW_PRESETS: Record<string, Roles> = {
  lean: { reviewer: { model: 'opus', effort: 'medium' }, ruler: { model: 'opus', effort: 'low' }, fixer: { model: 'sonnet', effort: 'medium' }, progressChecker: { model: 'sonnet', effort: 'low' }, reReviewer: { model: 'sonnet', effort: 'medium' }, verifyHead: { model: 'haiku' } },
  standard: { reviewer: { model: 'opus', effort: 'medium' }, ruler: { model: 'opus', effort: 'low' }, fixer: { model: 'opus', effort: 'medium' }, progressChecker: { model: 'sonnet', effort: 'low' }, reReviewer: { model: 'opus', effort: 'medium' }, verifyHead: { model: 'haiku' } },
  strict: { reviewer: { model: 'opus', effort: 'high' }, ruler: { model: 'opus', effort: 'medium' }, fixer: { model: 'opus', effort: 'medium' }, progressChecker: { model: 'sonnet', effort: 'low' }, reReviewer: { model: 'opus', effort: 'high' }, verifyHead: { model: 'haiku' } },
}

// The slices a branch review runs, as the kit reads them: each with its files and its budget.
export function reviewSlices(profile: Record<string, unknown>, args: unknown): Array<{ tier: string; files: string[]; budget: string }> {
  const tiers = obj(profile.tiers)
  const slices = obj(args).slices
  if (!Array.isArray(slices)) return []
  return slices.map((s) => {
    const o = obj(s)
    const tier = String(o.tier ?? '')
    const files = Array.isArray(o.files) ? o.files.filter(str) : []
    const budget = String(o.budget || obj(tiers[tier]).budget || 'standard')
    return { tier, files, budget: REVIEW_PRESETS[budget] ? budget : 'standard' }
  }).filter((s) => s.files.length)
}

// branch-review's roles for its args under a profile already merged.
export function reviewDispatch(profile: Record<string, unknown>, args: unknown): Dispatch[] {
  const a = obj(args)
  const review = obj(profile.review)
  const tiers = obj(profile.tiers)
  const tierCfg = str(a.tier) && a.tier !== 'ordinary' ? obj(tiers[a.tier]) : {}
  const slices = reviewSlices(profile, args)
  const strictest = slices.reduce((acc, s) => (REVIEW_ORDER.indexOf(s.budget) > REVIEW_ORDER.indexOf(acc) ? s.budget : acc), slices.length ? 'lean' : '')
  const b = String(a.budget || tierCfg.budget || strictest || review.budget || profile.budget || 'standard')
  const preset = REVIEW_PRESETS[b] ?? (REVIEW_PRESETS.standard as Roles)
  const fastMax = Number.isInteger(review.fastPathMaxLines) && (review.fastPathMaxLines as number) >= 0 ? (review.fastPathMaxLines as number) : 50
  const fast = Number.isInteger(a.reviewedLines) && (a.reviewedLines as number) >= 0 && (a.reviewedLines as number) <= fastMax
  const own = rolesIn(review.roles)
  const over = rolesIn(a.roles)
  const role = (name: string): Ask => roleOf({ ...preset[name], ...own[name], ...over[name] })
  const out: Dispatch[] = []
  if (slices.length && !fast) {
    for (const s of slices) {
      const name = `reviewer-${s.tier}`
      out.push({ role: name, labels: withRetry([name]), ...roleOf({ ...(REVIEW_PRESETS[s.budget] as Roles).reviewer, ...own.reviewer, ...own[name], ...over.reviewer, ...over[name] }) })
    }
  } else out.push({ role: 'reviewer', labels: withRetry(['reviewer']), ...role('reviewer') })
  out.push(
    { role: 'ruler', labels: ['ruler'], ...role('ruler') },
    { role: 'fixer', labels: withRetry(['fixer']), ...role('fixer') },
    { role: 'progressChecker', labels: ['progress'], ...role('progressChecker') },
    { role: 'reReviewer', labels: ['re-reviewer'], ...role('reReviewer') },
    { role: 'verifyHead', labels: withRetry(['verify-head-review', 'verify-head-fix']), ...role('verifyHead') },
  )
  return out
}

// The arguments sdd-wave hands one task's sdd-task run, as far as roles and inputs go.
export function waveChildArgs(args: unknown, task: unknown): Record<string, unknown> {
  const a = obj(args)
  const t = obj(task)
  const out: Record<string, unknown> = {}
  const put = (k: string, v: unknown): void => {
    if (v !== undefined && v !== null) out[k] = v
  }
  for (const k of ['repoDir', 'branch', 'workDir', 'scratchRoot', 'ledgerPath', 'globalConstraints', 'trailer', 'requirementsDoc', 'profile']) put(k, a[k])
  for (const k of ['task', 'title', 'ticket', 'ids', 'specRefs', 'briefPath', 'budget', 'tier', 'ui', 'criticFocus', 'maxAgents', 'maxRounds', 'implemented', 'commit']) put(k, t[k])
  for (const k of ['budget', 'tier', 'ui', 'maxAgents', 'maxRounds', 'commit']) if (!(k in out)) put(k, a[k])
  put('reportPath', t.reportPath || `${String(a.workDir ?? '').replace(/\\/g, '/').replace(/\/+$/, '')}/task-${String(t.task)}-report.md`)
  if (a.roles || t.roles) {
    const roles: Roles = {}
    for (const src of [rolesIn(a.roles), rolesIn(t.roles)]) for (const [k, v] of Object.entries(src)) roles[k] = { ...roles[k], ...obj(v) }
    out.roles = roles
  }
  return out
}

// The task script a wave will run, when its roles are known: the sdd-task of an installed kit, of
// a kit version the roles here describe. Otherwise why not.
function knownChild(child: { path: string | null; relative: boolean }): { script: string } | { why: string } {
  if (child.relative) return { why: "the args' sddTaskPath is relative, which the kit refuses before anything runs" }
  if (!child.path) return { why: 'no task script is named: the args have no sddTaskPath and the wave carries no kit stamp' }
  if (kitName(child.path) !== 'sdd-task') return { why: `the wave's task script ${child.path} is not the sdd-task of an installed kit, so the calls it makes, and what they cost, are not known` }
  const known = rolesKnown(child.path)
  return known.ok ? { script: child.path } : { why: `the wave's task script ${child.path}: ${known.why}` }
}

export const DISPATCH_FILE = 'dispatch.mjs'

function dispatchedOf(v: unknown): Dispatched | null {
  if (!Array.isArray(v) || !v.length) return null
  const out: Dispatched = []
  for (const part of v) {
    if (!isObj(part) || !str(part.who) || !Array.isArray(part.roles)) return null
    const roles: Dispatch[] = []
    for (const r of part.roles) {
      if (!isObj(r) || !str(r.role) || !Array.isArray(r.labels) || !r.labels.every(str)) return null
      if ((r.model !== undefined && !str(r.model)) || (r.effort !== undefined && !str(r.effort)) || (r.tier !== undefined && !str(r.tier))) return null
      roles.push({ role: r.role, labels: r.labels as string[], ...(str(r.model) ? { model: r.model } : {}), ...(str(r.effort) ? { effort: r.effort } : {}), ...(str(r.tier) ? { tier: r.tier } : {}) })
    }
    out.push({ who: part.who, roles, ...(str(part.unknown) ? { unknown: part.unknown } : {}) })
  }
  return out
}

// What a kit says of itself: an installed kit that has `dispatch.mjs` beside its scripts, exporting
// `dispatch(name, args)`, is asked which roles it will call, under which labels, on which model and
// effort. A kit that says so is believed over what is written here, whatever its version, so a new
// kit needs no change in the engine. Null when the kit says nothing, or what it says is not that
// shape: then the roles written here are used, for the versions they describe.
export async function declaredDispatch(name: string | null, script: string, args: unknown): Promise<Dispatched | null> {
  if (name === null || !KIT_SCRIPTS.includes(name)) return null
  const file = path.join(path.dirname(real(script)), DISPATCH_FILE)
  if (!fs.existsSync(file)) return null
  try {
    const mod = (await import(pathToFileURL(file).href)) as { dispatch?: (name: string, args: unknown) => unknown }
    return typeof mod.dispatch === 'function' ? dispatchedOf(mod.dispatch(name, args)) : null
  } catch {
    return null
  }
}

// What a kit workflow will dispatch, by name, from its script's stamp and its args. Null for a
// script that is not one of the kit's. A part whose roles are not known says so and lists none.
export function kitDispatch(name: string | null, script: string, args: unknown): Dispatched | null {
  if (name === null || !KIT_SCRIPTS.includes(name)) return null
  const own = rolesKnown(script)
  if (!own.ok) return [{ who: name, roles: [], unknown: own.why }]
  if (name === 'sdd-task') return [{ who: 'sdd-task', roles: taskDispatch(profileOf(script, args), args, { commitModes: hasCommitModes(script), committerRounds: hasCommitterRounds(script) }) }]
  if (name === 'branch-review') return [{ who: 'branch-review', roles: reviewDispatch(profileOf(script, args), args) }]
  const a = obj(args)
  const tasks = Array.isArray(a.tasks) ? a.tasks.map(obj) : []
  const out: Dispatched = []
  // The wave reads git after each task but the last: the last one's head is carried into no later task.
  const head = roleOf({ model: 'haiku', ...obj(rolesIn(a.roles).verifyHead) })
  const between = tasks.slice(0, -1)
  if (between.length) out.push({ who: 'the wave', roles: [{ role: 'verifyHead', labels: between.map((t) => `verify-head-t${String(t.task)}`), ...head }] })
  const child = knownChild(waveTaskScript(script, args))
  if (!('script' in child)) {
    out.push({ who: `${tasks.length === 1 ? 'task' : 'tasks'} ${tasks.map((t) => String(t.task)).join(', ')} (task script not known)`, roles: [], unknown: child.why })
    return out
  }
  // Tasks whose roles come out the same are shown once.
  const groups = new Map<string, { tasks: string[]; roles: Dispatch[] }>()
  for (const t of tasks) {
    const ca = waveChildArgs(args, t)
    const roles = taskDispatch(kitMerge(stampedProfile(child.script), ca.profile), ca, { commitModes: hasCommitModes(child.script), committerRounds: hasCommitterRounds(child.script) })
    const key = JSON.stringify(roles)
    const g = groups.get(key) ?? { tasks: [], roles }
    g.tasks.push(String(t.task))
    groups.set(key, g)
  }
  for (const g of groups.values()) out.push({ who: `${g.tasks.length > 1 ? 'tasks' : 'task'} ${g.tasks.join(', ')} (sdd-task)`, roles: g.roles })
  return out
}
