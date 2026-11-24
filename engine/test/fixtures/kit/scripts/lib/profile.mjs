// profile.mjs: read, check and stamp sdd-kit repo profiles. Node only, no dependencies.
// The workflow re-checks the merged profile at run time; this catches mistakes at install.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const KIT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
// The user-scope home of per-repo profiles (<home>/profiles/<repo folder>.json) and run work
// folders (<home>/runs). --sdd-home moves it. Node reads it; Workflow scripts never load from it.
export const defaultSddHome = () => path.join(os.homedir(), '.claude', 'sdd')
// The installed kit of a repo: <repo>/.claude/sdd-kit, git-excluded (Workflow loads scripts only
// from folders the session can read, and ~/.claude cannot be added as one).
export const localKitDir = (repoDir) => path.join(path.resolve(repoDir), '.claude', 'sdd-kit')
export const WORKFLOW_FILES = ['sdd-task.js', 'sdd-wave.js', 'branch-review.js']
export const PROFILE_MARKER = 'const STAMPED_PROFILE = null // sdd-kit:profile'
export const KIT_MARKER = 'const KIT = null // sdd-kit:kit'
// Mirrors PRESETS in workflows/sdd-task.js (the harness checks they agree).
export const PRESETS = {
  lean: { maxRounds: 1, maxAgents: 12, note: 'cannot-verify items go to the ruler; progress checks fold into the gate' },
  standard: { maxRounds: 1, maxAgents: 18, note: 'checker and progress checker as their own agents' },
  strict: { maxRounds: 2, maxAgents: 24, note: 'Opus implementer, ruler and re-reviewer; guarded ruler rule' },
}

const VERIFY_STEPS = ['lint', 'typecheck', 'test', 'coverage', 'all']
const nonEmpty = (v) => typeof v === 'string' && v.trim() !== ''
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

export function kitVersion() {
  return JSON.parse(readText(path.join(KIT_DIR, '.claude-plugin', 'plugin.json'))).version
}

// UTF-8 or UTF-16 (PowerShell 5.1 Out-File) by BOM; CRLF kept, callers strip it where it matters.
export function readText(file) {
  const buf = fs.readFileSync(file)
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le')
  if (buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2)).swap16().toString('utf16le')
  const s = buf.toString('utf8')
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s
}

// A profile argument: inline JSON (starts with "{") or a path to a JSON file.
export function loadProfile(arg) {
  const text = String(arg).trim().startsWith('{') ? String(arg) : readText(path.resolve(arg))
  let p
  try {
    p = JSON.parse(text)
  } catch (e) {
    throw new Error(`profile is not valid JSON: ${e.message}`)
  }
  if (!isObj(p)) throw new Error('profile must be a JSON object')
  return p
}

// Returns a list of problems; [] when the profile is usable as the stamped base.
export function checkProfile(p) {
  const errs = []
  if (!isObj(p)) return ['profile must be an object']
  if (p.name !== undefined && !/^[A-Za-z0-9._-]+$/.test(String(p.name))) errs.push('name: letters, digits, dot, dash and underscore only')
  if (!isObj(p.verify)) errs.push('verify: an object with lint, typecheck, test, coverage or all')
  else {
    for (const [k, v] of Object.entries(p.verify)) {
      if (!VERIFY_STEPS.includes(k)) errs.push(`verify.${k}: not a verify step (${VERIFY_STEPS.join(', ')})`)
      else if (!nonEmpty(v)) errs.push(`verify.${k}: must be a non-empty command`)
    }
    const v = p.verify
    if (!v.all && !v.lint && !v.typecheck && !v.coverage && !v.test) errs.push('verify: needs at least one command')
  }
  if (p.shell !== undefined && !['bash', 'powershell'].includes(p.shell)) errs.push('shell: "bash" or "powershell"')
  if (p.budget !== undefined && !PRESETS[p.budget]) errs.push(`budget: one of ${Object.keys(PRESETS).join(', ')}`)
  const lists = [['noRemote', p.noRemote], ['guards.files', p.guards && p.guards.files], ['guards.suppressions', p.guards && p.guards.suppressions], ['guards.skipMarkers', p.guards && p.guards.skipMarkers]]
  for (const [k, v] of lists) if (v !== undefined && (!Array.isArray(v) || !v.every(nonEmpty))) errs.push(`${k}: a list of non-empty strings`)
  if (p.tiers !== undefined) {
    if (!isObj(p.tiers)) errs.push('tiers: an object of named tiers')
    else {
      for (const [k, t] of Object.entries(p.tiers)) {
        if (k === 'ordinary') errs.push('tiers.ordinary: reserved (an ordinary task has no tier)')
        if (!isObj(t)) errs.push(`tiers.${k}: an object (focus, guarded, budget, roles, rulerRule)`)
        else if (t.budget !== undefined && !PRESETS[t.budget]) errs.push(`tiers.${k}.budget: one of ${Object.keys(PRESETS).join(', ')}`)
      }
    }
  }
  for (const k of ['trailer', 'globalConstraints', 'formatFix', 'testSummaryHint', 'dataPolicy']) {
    if (p[k] !== undefined && !nonEmpty(p[k])) errs.push(`${k}: a non-empty string when given`)
  }
  if (p.review !== undefined) {
    const r = p.review
    if (!isObj(r)) errs.push('review: an object (roles, artifactDir, fastPathMaxLines, budget)')
    else {
      if (r.roles !== undefined && !isObj(r.roles)) errs.push('review.roles: an object of branch-review role overrides')
      if (r.artifactDir !== undefined && !nonEmpty(r.artifactDir)) errs.push('review.artifactDir: a non-empty repo-relative folder when given')
      if (r.fastPathMaxLines !== undefined && !(Number.isInteger(r.fastPathMaxLines) && r.fastPathMaxLines >= 0)) errs.push('review.fastPathMaxLines: a non-negative integer')
      if (r.budget !== undefined && !PRESETS[r.budget]) errs.push(`review.budget: one of ${Object.keys(PRESETS).join(', ')}`)
    }
  }
  return errs
}

// A repo's own profile: <sddHome>/profiles/<repo folder name>.json. A profile with no name takes the
// folder name, so each repo installs to its own kit folder. Throws (exitCode 2) when there is none.
export function repoProfile(repoDir, sddHome = defaultSddHome()) {
  const folder = path.basename(path.resolve(repoDir))
  const dir = path.join(sddHome, 'profiles')
  const file = path.join(dir, `${folder}.json`)
  if (!fs.existsSync(file)) {
    const have = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')) : []
    throw Object.assign(new Error(`no profile for repo "${folder}": ${fwd(file)} does not exist (${have.length ? `profiles there: ${have.join(', ')}` : 'no profiles yet'}); copy a starter from ${fwd(path.join(KIT_DIR, 'profiles'))} there, or pass --profile`), { exitCode: 2 })
  }
  const profile = loadProfile(file)
  if (profile.name === undefined) profile.name = folder
  return { file: fwd(file), folder, profile }
}

// JSON as a one-line JS literal. U+2028 and U+2029 are escaped so the line cannot break.
export function literal(v) {
  return JSON.stringify(v).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

// Characters Workflow({ scriptPath }) refuses ("control characters that would be hidden in the
// approval dialog"): CR and other C0 controls except tab and LF, DEL, and bidi overrides.
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/

// Returns the stamped script text with LF endings; throws when a marker is not there exactly once.
export function stamp(src, profile, kit) {
  let out = src.replace(/\r\n?/g, '\n')
  for (const [marker, value] of [[PROFILE_MARKER, profile], [KIT_MARKER, kit]]) {
    const n = out.split(marker).length - 1
    if (n !== 1) throw new Error(`stamp: marker "${marker}" found ${n} times (expected once)`)
    out = out.replace(marker, marker.replace('null', literal(value)))
  }
  const bad = HIDDEN.exec(out)
  if (bad) throw new Error(`stamp: the stamped script holds a hidden control character U+${bad[0].charCodeAt(0).toString(16).padStart(4, '0')}`)
  return out
}

export const fwd = (p) => String(p).replace(/\\/g, '/')
