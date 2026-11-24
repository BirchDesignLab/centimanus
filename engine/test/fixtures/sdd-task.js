export const meta = {
  name: 'sdd-task',
  description: 'Implement one plan task with TDD, review it (one reviewer: spec, quality and critic lenses), rule, fix and gate it to a clean head',
  whenToUse: 'Running one task of an implementation plan on a branch in place of hand-dispatched subagent-driven development',
  phases: [
    { title: 'Implement', detail: 'implementer builds the task from its brief with TDD and commits' },
    { title: 'Rule', detail: 'ruler decides implementer concerns, plan-mandated or contested findings and items the checker could not settle' },
    { title: 'Review', detail: 'one reviewer (spec, quality and critic lenses) and gate-0 in parallel' },
    { title: 'Check', detail: 'checker runs the suggested check for each cannot-verify item' },
    { title: 'Fix', detail: 'fixer, progress checker and re-reviewer per round, up to maxRounds' },
    { title: 'Gate', detail: "independent run of the profile's verify commands, head and clean-tree check" },
    { title: 'Verify', detail: 'verifyHead reads the head sha from git after each stage that commits' },
  ],
}

/*
 * sdd-task (sdd-kit): one implementation-plan task through implement, review, rule, fix and an
 * independent gate. Reference: plugins/sdd-kit/README.md.
 * Test the control flow after any edit: node plugins/sdd-kit/test/harness.mjs
 *
 * The repo profile (verify commands, shell, guards, requirements, tiers, no-remote list, trailer)
 * is stamped into STAMPED_PROFILE by scripts/install.mjs; args.profile overrides it field by field
 * (objects merge, arrays and strings replace, null removes). Build the args with
 * scripts/sdd-args.mjs, which also extracts the brief.
 *
 * Invoke (always an absolute scriptPath; a cd in the session moves the cwd a relative path uses):
 *   Workflow({ scriptPath: "<abs>/sdd-task.js", args: {
 *     task: 7, title: "...", repoDir, branch, base: "<full sha, HEAD before the task>",
 *     briefPath, reportPath, workDir, scratchRoot, runLabel,   // required
 *     budget: "lean" | "standard" | "strict",   // optional preset (PRESETS below); default from the
 *                                               // tier, else the profile, else "standard"
 *     tier: "<a key of profile.tiers>",        // optional: adds that tier's critic focus and the
 *                                               // guarded ruler rule; may set budget and roles
 *     ui: false, criticFocus: "...",           // optional: shape the reviewer's critic lens
 *     ticket: "ABC-12", ids: "FR-1, FR-2", specRefs: "spec 4.1 lines 140-260",
 *     requirementsDoc,                         // optional; default profile.requirements.doc
 *     globalConstraints,                       // required here or in the profile: product and code
 *                                               // constraints only, never process bullets
 *     carries: "<rulings, interfaces>",        // never edit between re-runs of one task
 *     trailer,                                 // required here or in the profile
 *     roles: { implementer: { model, effort } }, maxAgents, maxRounds,
 *     answers: [{ at, text?, decisions?, noCode? }],   // only on a re-run after a stop
 *     implemented: { head: "<full sha>" },     // optional: review stages only
 *     profile: { ... }                         // optional per-run profile override
 *   } })
 *
 * Budget presets: lean (maxRounds 1, maxAgents 12, cannot-verify items go to the ruler instead of a
 * checker, and the progress checks fold into the gate, so a fix round costs no progress agent),
 * standard (maxRounds 1, maxAgents 18), strict (maxRounds 2, maxAgents 24, Opus implementer, ruler
 * and re-reviewer, Opus high escalated fixer, the guarded ruler rule). Per-agent cost is small, so
 * the presets cut agent count first; the reviewer (Opus medium) is the same in all three.
 * Roles: implementer, reviewer, checker, ruler, fixer, escalatedFixer, progressChecker, reReviewer,
 * gate, verifyHead. Precedence: preset < profile.roles < tier roles < args.roles. No default is
 * xhigh or max; an override that asks for one is logged. Models: haiku, sonnet, opus.
 *
 * Returns { task, status, base, head, commits, rounds, budget, rulings (in force, one per item, each
 * with source "ruler" | "checker" | "controller"), supersededRulings, carryForward, deferredMinors,
 * parked, controllerActions (a fixer's needsDeveloper items, to relay to the developer), questions,
 * concerns, agents, answersUnconsumed?, ledgerLines } and, when status is "stopped", also stopped:
 *   "implementer"     -> implementer-continue finishes on top of the existing commits
 *   "precondition"    -> stopPoint precondition:<label> (implementer, gate-0, checker, ruler-review,
 *                        gate-r<r> or verifyHead); fix the repo, the agent re-runs once as <label>-retry
 *   "ruler-concerns"  -> ruler-concerns        "fixer-pre" -> fixer-pre
 *   "review"          -> ruler-review, then the fixers (a reviewer returned nothing)
 *   "ruler-review"    -> ruler-review          "fixer-r<r>" -> fixer-r<r>
 *   "gate-0" | "gate-r<r>" -> fixer-r1 | fixer-r<r+1> (the gate returned nothing)
 *   "budget"          -> no agent: each answer raises maxAgents by the preset's default; the run
 *                        resumes from cache where it stopped
 * plus escalated: [ruling] when a ruler escalated, and problem on a precondition or budget stop.
 *   status "complete": review clean and the gate passed.
 *   status "parked": the fix cap was reached or an item got no ruling. Adjudicate parked.
 *   status "stopped": a controller decision is needed (questions, escalated, problem).
 *
 * Answering a stop (never re-implements): re-run with resumeFromRunId and the SAME args plus
 * answers, a list with one entry per answered stop, appended across re-runs and never replaced:
 * [{ at: <the returned stopped value, or stopPoint for a precondition>, text, decisions: [{ item,
 * decision: "fix" | "stands" | "verified", reason, fixInstruction? }] }]. noCode: true (only on a
 * fixer-r<r> entry with text) closes every finding open in round r with no code change. Each
 * entry's text goes to exactly one agent (the first consumer at or after its stop point), so earlier
 * calls replay from cache. A resume always re-passes the full args.
 * Head shas come only from verifyHead, a Haiku role that runs git rev-parse HEAD and git cat-file.
 * This script never pushes or merges; every agent is told the same.
 */

// Stamped by scripts/install.mjs. Keep each on one line: the installer replaces the null.
const STAMPED_PROFILE = {"name":"onetool","shell":"bash","budget":"lean","verify":{"lint":"npm run build","typecheck":"npm run typecheck","test":"npm test && npm run mutants"},"testSummaryHint":"the node test runner's \"tests\", \"pass\" and \"fail\" lines, then the mutants line \"N mutants: N killed, N accepted, N survived, N stale\"","guards":{"files":["tsconfig*.json","package.json scripts","scripts/mutants.mjs","scripts/sdd/profile.json",".gitignore","CLAUDE.md"],"suppressions":["@ts-ignore","@ts-expect-error","@ts-nocheck","eslint-disable"],"skipMarkers":[".skip(",".only(","test.todo","{ skip:","{ todo:"],"testFiles":"server/test/*.test.ts"},"dataPolicy":"fixtures are synthetic or scrubbed captures: no prompt text, no reply text, no home folder path, no account or session id of a real person","globalConstraints":"- The server takes no dependencies. Node 24 runs the TypeScript directly, so only erasable syntax: no enums, no parameter properties, and imports end in .ts.\n- TDD: a failing test before each behaviour change. Tests are node:test files under server/test.\n- The reducer (server/src/reduce.ts) is pure. If its rules change, bump REDUCER_VERSION, add a test and add a mutant to scripts/mutants.mjs. Do not change it unless the task says so.\n- server/src/view.ts stays pure: no file or network reads in it.\n- Anything read from outside the journal (transcripts, the desktop app's records) is read only and optional: every failure degrades to \"nothing known\", never to an error.\n- The hook address answers an empty 200, always. Do not change that.\n- Do not start, stop or connect to anything on ports 7717 or 7718: a live inbox may be running there. Tests listen on port 0.\n- Do not touch ~/.claude, do not run `npm run hooks`, and do not edit anything under docs/private.\n- No em dashes in anything a person reads: interface copy, README, comments.\n- The look is fixed: the tokens at the top of web/src/styles.css, hairlines, no glass, no glow, no gradients.\n- Keep README.md's two lists (what was checked, what was not) true for what you changed.\n- Commit on the current branch. No push, no remote, no new branch.","trailer":"Co-Authored-By: Claude Mythos 5.2 <noreply@anthropic.com>"} // sdd-kit:profile
const KIT = {"version":"0.2.1","profile":"onetool","dir":"C:/src/onetool/.claude/sdd-kit"} // sdd-kit:kit

// ---------- arguments ----------
const A = args || {}
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
// Objects merge, arrays and scalars replace, null removes the key.
function merge(base, over) {
  const out = Object.assign({}, isObj(base) ? base : {})
  for (const [k, v] of Object.entries(isObj(over) ? over : {})) {
    if (v === null) delete out[k]
    else out[k] = isObj(v) && isObj(out[k]) ? merge(out[k], v) : v
  }
  return out
}
if (A.profile !== undefined && A.profile !== null && !isObj(A.profile)) throw new Error('sdd-task: profile must be an object when given')
const PROFILE = merge(STAMPED_PROFILE, A.profile)
const nonEmpty = (v) => typeof v === 'string' && v.trim() !== ''

// ---------- profile ----------
const V = isObj(PROFILE.verify) ? PROFILE.verify : {}
for (const k of Object.keys(V)) {
  if (!['lint', 'typecheck', 'test', 'coverage', 'all'].includes(k)) throw new Error(`sdd-task: profile.verify.${k} is not a verify step (lint, typecheck, test, coverage, all)`)
  if (!nonEmpty(V[k])) throw new Error(`sdd-task: profile.verify.${k} must be a non-empty command`)
}
// The gate runs these in order; the implementer and fixers run them before each commit.
const GATE_CMDS = V.all ? [V.all] : [V.lint, V.typecheck, V.coverage || V.test].filter(Boolean)
if (!GATE_CMDS.length) throw new Error('sdd-task: profile.verify needs at least one command (lint, typecheck, test, coverage or all); stamp a profile with install.mjs or pass args.profile')
const TEST_CMD = V.test || V.coverage || V.all
const SHELL = PROFILE.shell || 'bash'
if (!['bash', 'powershell'].includes(SHELL)) throw new Error(`sdd-task: profile.shell must be "bash" or "powershell", got ${JSON.stringify(SHELL)}`)
const and = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)
const CMDS = and(GATE_CMDS)
const TEST_SUMMARY = nonEmpty(PROFILE.testSummaryHint) ? PROFILE.testSummaryHint : "the test runner's final summary lines (test files and tests)"
const GUARDS = isObj(PROFILE.guards) ? PROFILE.guards : {}
const strList = (v, what) => {
  if (v === undefined) return []
  if (!Array.isArray(v) || !v.every(nonEmpty)) throw new Error(`sdd-task: ${what} must be a list of non-empty strings`)
  return v
}
const GUARD_FILES = strList(GUARDS.files, 'profile.guards.files')
const GUARD_SUPPRESS = strList(GUARDS.suppressions, 'profile.guards.suppressions')
const GUARD_SKIPS = strList(GUARDS.skipMarkers, 'profile.guards.skipMarkers')
const TEST_FILES = nonEmpty(GUARDS.testFiles) ? GUARDS.testFiles : "test files (the repo's test file naming)"
const REQ = isObj(PROFILE.requirements) ? PROFILE.requirements : {}
const REQ_DOC = A.requirementsDoc || REQ.doc || ''
const REQ_IDS = nonEmpty(REQ.idHint) ? REQ.idHint : ''
const DATA_POLICY = nonEmpty(PROFILE.dataPolicy) ? PROFILE.dataPolicy.trim() : ''
const NO_REMOTE_CMDS = PROFILE.noRemote === undefined ? ['git push', 'gh pr (any subcommand)', 'gh api writes', 'glab mr', 'az repos pr'] : strList(PROFILE.noRemote, 'profile.noRemote')

const globalConstraints = nonEmpty(A.globalConstraints) ? A.globalConstraints : PROFILE.globalConstraints
const trailerText = nonEmpty(A.trailer) ? A.trailer : PROFILE.trailer
const REQUIRED = ['task', 'title', 'repoDir', 'branch', 'base', 'briefPath', 'reportPath', 'workDir', 'scratchRoot', 'runLabel']
for (const k of REQUIRED) {
  const v = A[k]
  if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) {
    throw new Error(`sdd-task: required arg "${k}" is missing or empty (build the args with scripts/sdd-args.mjs)`)
  }
}
if (!nonEmpty(globalConstraints)) throw new Error('sdd-task: globalConstraints is missing or empty (args.globalConstraints or profile.globalConstraints)')
if (!nonEmpty(trailerText)) throw new Error('sdd-task: trailer is missing or empty (args.trailer or profile.trailer)')
const N = A.task
const SPEC = nonEmpty(A.specRefs) ? A.specRefs : ''
const SPEC_TEXT = SPEC ? `the spec sections ${SPEC}` : 'the brief (no spec sections given)'

// ---------- tier and budget ----------
const TIERS = isObj(PROFILE.tiers) ? PROFILE.tiers : {}
if (A.tier !== undefined && A.tier !== null && A.tier !== 'ordinary' && !isObj(TIERS[A.tier])) {
  throw new Error(`sdd-task: tier ${JSON.stringify(A.tier)} is not in profile.tiers (${Object.keys(TIERS).join(', ') || 'none'}); omit it for an ordinary task`)
}
const TIER = A.tier && A.tier !== 'ordinary' ? A.tier : 'ordinary'
const TIER_CFG = TIER === 'ordinary' ? {} : TIERS[TIER]
// Per-agent cost is small, so the presets cut agent count and controller calls first and keep
// the reviewer. checker: 'ruler' sends cannot-verify items to the ruler; progress: 'gate' folds
// the progress checks into the next gate.
const PRESETS = {
  lean: { maxRounds: 1, maxAgents: 12, checker: 'ruler', progress: 'gate', guarded: false, roles: {} },
  standard: { maxRounds: 1, maxAgents: 18, checker: 'agent', progress: 'agent', guarded: false, roles: {} },
  strict: {
    maxRounds: 2,
    maxAgents: 24,
    checker: 'agent',
    progress: 'agent',
    guarded: true,
    roles: {
      implementer: { model: 'opus', effort: 'medium' },
      ruler: { model: 'opus', effort: 'medium' },
      reReviewer: { model: 'opus', effort: 'medium' },
      escalatedFixer: { model: 'opus', effort: 'high' },
    },
  },
}
const BUDGET = A.budget || TIER_CFG.budget || PROFILE.budget || 'standard'
if (!PRESETS[BUDGET]) throw new Error(`sdd-task: budget must be one of ${Object.keys(PRESETS).join(', ')}, got ${JSON.stringify(BUDGET)}`)
const PRESET = PRESETS[BUDGET]
// GUARDED: the guarded ruler rule and the script's rule (c) apply (a strict budget or any named tier,
// unless the tier sets guarded: false).
const GUARDED = PRESET.guarded || (TIER !== 'ordinary' && TIER_CFG.guarded !== false)
const CHECKER_IS_RULER = PRESET.checker === 'ruler'
const PROGRESS_IN_GATE = PRESET.progress === 'gate'
const UI = !!A.ui
if (A.criticFocus !== undefined && A.criticFocus !== null && !nonEmpty(A.criticFocus)) throw new Error('sdd-task: criticFocus must be a non-empty string when given')
const CRITIC_FOCUS = A.criticFocus ? A.criticFocus.trim() : ''
const DEFAULT_CRITIC_FOCUS = 'correctness and security risk: fail-open paths, data that crosses a trust boundary, contract drift from the spec, tests that cannot fail'

// Numeric caps: numeric strings and floats are coerced (logged); the result is clamped.
function capArg(name, raw, dflt, lo, hi) {
  if (raw === undefined || raw === null) return dflt
  const n = typeof raw === 'number' || (typeof raw === 'string' && raw.trim() !== '') ? Number(raw) : Number.NaN
  let v = dflt
  if (!Number.isFinite(n)) log(`cap: ${name} ${JSON.stringify(raw)} is not a number; using ${dflt}`)
  else if (typeof raw !== 'number' || !Number.isInteger(n)) {
    v = Math.trunc(n)
    log(`cap: ${name} ${JSON.stringify(raw)} coerced to ${v}`)
  } else v = n
  const c = Math.min(hi, Math.max(lo, v))
  if (c !== v) log(`cap: ${name} ${v} clamped to ${c}`)
  return c
}
// A task still open after the fix cap parks for a controller ruling.
const MAX_ROUNDS = capArg('maxRounds', A.maxRounds, PRESET.maxRounds, 1, 8)
// Agent budget: every agent() call in the run counts, cached replays included. The call that would
// exceed MAX_AGENTS is not made; the run stops at "budget". Each answer at "budget" raises the cap
// by the preset's default once.
const DEFAULT_MAX_AGENTS = PRESET.maxAgents
let MAX_AGENTS = capArg('maxAgents', A.maxAgents, DEFAULT_MAX_AGENTS, 1, 1000)

// ---------- answers ----------
// One entry per answered stop, appended across re-runs and never replaced. Each entry's text is
// delivered to exactly one agent: the first consumer at or after its stop point that runs, so a
// later entry never changes an earlier agent's prompt (earlier calls replay from cache). Decisions
// from all entries become controller rulings; a later entry wins for the same item.
const STOP_POINTS = 'implementer, precondition (or precondition:<label> from stopPoint), ruler-concerns, fixer-pre, review, ruler-review, fixer-r<r>, gate-0, gate-r<r>, budget'
function stopPos(at) {
  const fixed = { implementer: 0, 'ruler-concerns': 1, 'fixer-pre': 2, review: 3, 'ruler-review': 4 }
  if (at in fixed) return fixed[at]
  let m = /^fixer-r([1-9]\d*)$/.exec(at)
  if (m) return 10 + 2 * Number(m[1])
  if (at === 'gate-0') return 11
  m = /^gate-r([1-9]\d*)$/.exec(at)
  if (m) return 11 + 2 * Number(m[1])
  return -1
}
const PRECONDITION_AT = /^precondition(?::(implementer|gate-0|checker|ruler-review|verifyHead|gate-r[1-9]\d*))?$/
let ANSWERS = null
const CONTROLLER = new Map()
// Items decided at or before the review stop. Only these keep an item away from the checker; later
// decisions apply after the checker, so the checker prompt stays cache-stable.
const EARLY_DECIDED = new Set()
if (A.answers !== undefined && A.answers !== null) {
  const list = Array.isArray(A.answers) ? A.answers : [A.answers]
  if (!list.length) throw new Error('sdd-task: answers is an empty list')
  const entries = list.map((e, i) => {
    const at = String((e && e.at) || '')
    const pre = PRECONDITION_AT.exec(at)
    const isBudget = at === 'budget'
    if (!isBudget && !pre && stopPos(at) < 0) {
      throw new Error(`sdd-task: answers[${i}].at "${at}" is not a stop point; use the returned stopped value: ${STOP_POINTS}`)
    }
    const text = typeof e.text === 'string' ? e.text.trim() : ''
    const decisions = Array.isArray(e.decisions) ? e.decisions : []
    if (!text && !decisions.length) throw new Error(`sdd-task: answers[${i}] needs text or decisions (or both)`)
    const noCode = e.noCode === true
    if (e.noCode !== undefined && e.noCode !== false && (!noCode || !/^fixer-r[1-9]\d*$/.test(at) || !text)) {
      throw new Error(`sdd-task: answers[${i}].noCode must be true on a fixer-r<r> entry with text (the controller's no-code ruling)`)
    }
    if (at === 'precondition' && decisions.length) throw new Error(`sdd-task: answers[${i}] carries decisions at a plain precondition stop; use the returned stopPoint (for example precondition:checker) as at`)
    for (const d of decisions) {
      if (!d || typeof d.item !== 'string' || !['fix', 'stands', 'verified'].includes(d.decision) || typeof d.reason !== 'string') {
        throw new Error(`sdd-task: answers[${i}].decisions entry ${JSON.stringify(d)} needs item, decision (fix | stands | verified) and reason`)
      }
      CONTROLLER.set(d.item, { decision: d.decision, reason: d.reason, fixInstruction: d.fixInstruction || '' })
      if (!isBudget && (pre ? ['', 'implementer', 'gate-0'].includes(pre[1] || '') : stopPos(at) <= 3)) EARLY_DECIDED.add(d.item)
    }
    if (isBudget) {
      // No consumer: the text is logged, never put in a prompt, so every call replays from cache.
      MAX_AGENTS += DEFAULT_MAX_AGENTS
      if (text) log(`budget: answers[${i}]: ${text}`)
      return { index: i, at, pos: -1, preLabel: null, text, delivered: true }
    }
    return { index: i, at, pos: pre ? -1 : stopPos(at), preLabel: pre ? pre[1] || '' : null, text, delivered: !text, noCode }
  })
  const raised = entries.filter((e) => e.at === 'budget').length
  if (raised) log(`budget: maxAgents ${MAX_AGENTS - raised * DEFAULT_MAX_AGENTS} raised to ${MAX_AGENTS} (${raised} answer(s) at budget, +${DEFAULT_MAX_AGENTS} each)`)
  ANSWERS = { entries, decisionsUsed: new Set() }
  log(`answers: ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'} (${entries.map((e) => e.at).join(', ')}), ${CONTROLLER.size} controller decision(s); earlier agent calls replay from cache`)
}
const answerBlock = (es, what) => `Controller answers to ${what} (binding):\n${es.map((e) => `* (stop point ${e.at}) ${e.text}`).join('\n')}`
// Delivers every undelivered text entry whose stop point is at or before consumerPos.
function answersFor(consumerPos) {
  if (!ANSWERS) return ''
  const es = ANSWERS.entries.filter((e) => !e.delivered && e.pos >= 0 && e.pos <= consumerPos)
  if (!es.length) return ''
  for (const e of es) e.delivered = true
  return answerBlock(es, 'the questions of the stopped run')
}
// For an agent that failed its precondition: the entries for precondition:<label>, else the first
// undelivered plain "precondition" entry.
function preconditionAnswers(label) {
  if (!ANSWERS) return ''
  let es = ANSWERS.entries.filter((e) => e.preLabel === label && !e.usedPre)
  if (!es.length) es = ANSWERS.entries.filter((e) => e.preLabel === '' && !e.usedPre).slice(0, 1)
  if (!es.length) return ''
  for (const e of es) {
    e.usedPre = true
    e.delivered = true
  }
  const withText = es.filter((e) => e.text)
  return withText.length ? answerBlock(withText, 'the precondition failure') : 'The controller reports the precondition failure resolved; check again.'
}

// Review stages only: the task's commits are already on the branch (base..implemented.head).
let IMPLEMENTED = null
if (A.implemented !== undefined && A.implemented !== null) {
  const head = A.implemented && typeof A.implemented.head === 'string' ? A.implemented.head.trim() : ''
  if (!head) throw new Error('sdd-task: implemented.head is missing or empty (the full sha of the task head, git rev-parse HEAD)')
  if (ANSWERS && ANSWERS.entries.some((e) => e.at === 'implementer' || e.preLabel === 'implementer')) {
    throw new Error('sdd-task: implemented skips the implementer, so answers for "implementer" or "precondition:implementer" cannot apply; drop them or drop implemented')
  }
  IMPLEMENTED = { head }
}

// ---------- roles ----------
const MODELS = ['haiku', 'sonnet', 'opus']
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const ROLE_NAMES = ['implementer', 'reviewer', 'ruler', 'checker', 'fixer', 'escalatedFixer', 'progressChecker', 'reReviewer', 'gate', 'verifyHead']
const COMMON_ROLES = {
  implementer: { model: 'sonnet', effort: 'medium' },
  reviewer: { model: 'opus', effort: 'medium' },
  ruler: { model: 'opus', effort: 'low' },
  checker: { model: 'sonnet', effort: 'low' },
  progressChecker: { model: 'sonnet', effort: 'low' },
  reReviewer: { model: 'sonnet', effort: 'medium' },
  gate: { model: 'sonnet', effort: 'low' },
  // Reads shas from git for the script (model only: the API rejects effort on Haiku).
  verifyHead: { model: 'haiku' },
}
// preset < profile.roles < tier roles < args.roles, merged per role.
const LAYERS = [PRESET.roles, PROFILE.roles, TIER_CFG.roles, A.roles].map((l) => (isObj(l) ? l : {}))
for (const l of LAYERS) for (const k of Object.keys(l)) if (!ROLE_NAMES.includes(k)) throw new Error(`sdd-task: unknown role "${k}" (roles: ${ROLE_NAMES.join(', ')})`)
const layered = (name) => LAYERS.reduce((acc, l) => (l[name] ? Object.assign(acc, l[name]) : acc), {})

function stepUp(r) {
  // No rung steps to xhigh or max: opus/high stays opus/high.
  const LADDER = {
    'haiku/': { model: 'sonnet', effort: 'medium' },
    'sonnet/low': { model: 'sonnet', effort: 'medium' },
    'sonnet/medium': { model: 'sonnet', effort: 'high' },
    'sonnet/high': { model: 'opus', effort: 'medium' },
    'sonnet/xhigh': { model: 'opus', effort: 'medium' },
    'opus/low': { model: 'opus', effort: 'medium' },
    'opus/medium': { model: 'opus', effort: 'high' },
    'opus/high': { model: 'opus', effort: 'high' },
  }
  return LADDER[`${r.model}/${r.effort || ''}`] || { model: r.model, effort: r.effort }
}
function resolve(name) {
  if (name === 'fixer') return Object.assign({}, resolve('implementer'), layered('fixer'))
  // The escalated fixer steps up from the fixer unless a layer names it.
  if (name === 'escalatedFixer') return Object.assign({}, stepUp(resolve('fixer')), layered('escalatedFixer'))
  return Object.assign({}, COMMON_ROLES[name], layered(name))
}
const warnedHotRoles = new Set()
// Returns { model, effort } for agent(); effort omitted for Haiku; throws on a bad model or effort.
function role(name) {
  const r = resolve(name)
  if (!r.model) throw new Error(`sdd-task: role "${name}" has no model`)
  if (!MODELS.includes(r.model)) throw new Error(`sdd-task: role "${name}" model "${r.model}" is not one of ${MODELS.join(', ')}`)
  if (r.model === 'haiku') return { model: 'haiku' }
  if (!r.effort) throw new Error(`sdd-task: role "${name}" (${r.model}) has no effort`)
  if (!EFFORTS.includes(r.effort)) throw new Error(`sdd-task: role "${name}" effort "${r.effort}" is invalid`)
  if ((r.effort === 'xhigh' || r.effort === 'max') && !warnedHotRoles.has(name)) {
    warnedHotRoles.add(name)
    log(`roles: "${name}" overridden to effort "${r.effort}" (xhigh or max; no default role uses it)`)
  }
  return { model: r.model, effort: r.effort }
}
const tierOf = (name) => {
  const r = role(name)
  return r.effort ? `${r.model}/${r.effort}` : r.model
}

// ---------- agent budget ----------
// Every agent call goes through call(); a parallel block reserves its calls first, so the budget
// never stops half a block. Past the cap, the run returns stopped "budget".
let agentsUsed = 0
function reserve(n, label, stage) {
  if (agentsUsed + n > MAX_AGENTS) {
    const e = new Error(`budget: agent ${agentsUsed + n} would exceed maxAgents ${MAX_AGENTS} at ${label} (${stage})`)
    e.budgetStop = { label, stage, count: agentsUsed }
    throw e
  }
}
async function call(prompt, opts) {
  reserve(1, opts.label, opts.phase)
  agentsUsed++
  return agent(prompt, opts)
}

// ---------- paths ----------
// Forward slashes throughout: Git Bash, PowerShell and the Windows file tools all accept C:/x/y.
const fwd = (p) => String(p).replace(/\\/g, '/')
const join = (...p) => p.map((s, i) => (i === 0 ? fwd(s).replace(/\/+$/, '') : fwd(s).replace(/^\/+|\/+$/g, ''))).join('/')
const REPO = fwd(A.repoDir)
const scratch = (label) => join(A.scratchRoot, A.runLabel, label)
const wjoin = (f) => join(A.workDir, f)

// ---------- schemas ----------
const STATUS = { type: 'string', enum: ['DONE', 'DONE_WITH_CONCERNS', 'BLOCKED', 'NEEDS_CONTEXT'] }
const COMMITS = { type: 'array', items: { type: 'object', properties: { sha: { type: 'string' }, subject: { type: 'string' } }, required: ['sha', 'subject'] } }
const WORK = {
  type: 'object',
  properties: {
    status: STATUS,
    commits: COMMITS,
    head: { type: 'string', description: 'full sha of HEAD after your commits (git rev-parse HEAD)' },
    testSummary: { type: 'string', description: 'one line, e.g. "142/142 passing, output pristine"' },
    concerns: {
      type: 'array',
      items: {
        type: 'object',
        properties: { kind: { type: 'string', enum: ['planVsSpec', 'correctness', 'observation'] }, text: { type: 'string' } },
        required: ['kind', 'text'],
      },
    },
    questions: { type: 'array', items: { type: 'string' } },
    preconditionFailed: { type: 'string', description: 'set (with what you found) only when the stated precondition does not hold; then change nothing' },
    // Fixer only: a finding it deliberately leaves unchanged, with the reason; it goes to the ruler.
    declined: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, kind: { type: 'string', enum: ['noChangeNeeded', 'needsDeveloper'] }, reason: { type: 'string' } },
        required: ['id', 'kind', 'reason'],
      },
    },
  },
  required: ['status', 'commits', 'head', 'testSummary', 'concerns', 'questions'],
}
const FINDING = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    severity: { type: 'string', enum: ['critical', 'important', 'minor'] },
    file: { type: 'string' },
    line: { type: 'string', description: 'line or range, e.g. "42" or "40-58"; "" if not line-bound' },
    summary: { type: 'string' },
    fix: { type: 'string' },
    planMandated: { type: 'boolean' },
    contestsRuling: { type: 'string', description: 'id of the ruling in force this finding contradicts; "" if none' },
  },
  required: ['id', 'severity', 'file', 'line', 'summary', 'fix', 'planMandated', 'contestsRuling'],
}
// The reviewer tags each finding and cannot-verify item with its kind; ids become spec:<id>,
// quality:<id> or critic:<id>.
const KIND = { type: 'string', enum: ['spec', 'quality', 'critic'], description: 'spec: spec compliance; quality: code quality; critic: a defect found by the adversarial critic lens' }
const REVIEW = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['pass', 'fail'] },
    findings: { type: 'array', items: { type: 'object', properties: Object.assign({}, FINDING.properties, { kind: KIND }), required: FINDING.required.concat(['kind']) } },
    cannotVerify: { type: 'array', items: { type: 'object', properties: { item: { type: 'string' }, check: { type: 'string' }, kind: KIND }, required: ['item', 'check', 'kind'] } },
  },
  required: ['verdict', 'findings', 'cannotVerify'],
}
// Agents that run after gate-0 (checker, ruler-review) report the repository state they leave.
const POST_GATE_PROPS = {
  head: { type: 'string', description: 'full sha from git rev-parse HEAD, run just before you reply' },
  treeClean: { type: 'boolean', description: 'true only when git status --porcelain prints nothing' },
  dirtyFiles: { type: 'array', items: { type: 'string' }, description: 'each path git status --porcelain prints; [] when clean' },
}
const CHECK = {
  type: 'object',
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'the item id exactly as given' },
          result: { type: 'string', enum: ['verified', 'failed', 'needsJudgment'] },
          evidence: { type: 'string', description: 'the command you ran and the lines of its output that decide the result' },
        },
        required: ['id', 'result', 'evidence'],
      },
    },
    ...POST_GATE_PROPS,
  },
  required: ['results', 'head', 'treeClean', 'dirtyFiles'],
}
const RULINGS = {
  type: 'object',
  properties: {
    rulings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          item: { type: 'string', description: 'the item id exactly as given' },
          decision: { type: 'string', enum: ['fix', 'stands', 'verified', 'escalate'] },
          reason: { type: 'string' },
          costIfWrong: { type: 'string' },
          fixInstruction: { type: 'string', description: 'required when decision is fix: the smallest change' },
          command: { type: 'string', description: 'required when decision is verified: the command you ran and its result' },
          carryForward: { type: 'array', items: { type: 'string' }, description: 'obligations a later task must meet because of this ruling' },
        },
        required: ['item', 'decision', 'reason', 'costIfWrong'],
      },
    },
  },
  required: ['rulings'],
}
const RULINGS_POST = { type: 'object', properties: Object.assign({}, RULINGS.properties, POST_GATE_PROPS), required: RULINGS.required.concat(['head', 'treeClean', 'dirtyFiles']) }
const GUARD_HITS = { type: 'array', items: { type: 'string' }, description: 'each gate-weakening change, "file:line: what"; [] when none' }
const PROGRESS = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    problems: { type: 'array', items: { type: 'string' } },
    head: { type: 'string', description: 'full sha from git rev-parse HEAD' },
    newCommits: COMMITS,
    testCount: { type: 'integer', description: 'passing tests in the full run; -1 if the run failed' },
    testFiles: { type: 'integer', description: 'passing test files in the same run; -1 if the run failed' },
    testRaw: { type: 'string', description: "the test run's summary lines, copied verbatim" },
    guardHits: GUARD_HITS,
  },
  required: ['ok', 'problems', 'head', 'newCommits', 'testCount', 'guardHits'],
}
const REREVIEW = {
  type: 'object',
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, verdict: { type: 'string', enum: ['ADDRESSED', 'NOT ADDRESSED'] }, evidence: { type: 'string', description: 'file:line' } },
        required: ['id', 'verdict', 'evidence'],
      },
    },
    newFindings: { type: 'array', items: FINDING },
    outOfScope: { type: 'array', items: { type: 'string' } },
  },
  required: ['verdicts', 'newFindings', 'outOfScope'],
}
const GATE_BASE_PROPS = {
  ok: { type: 'boolean' },
  head: { type: 'string', description: 'full sha from git rev-parse HEAD' },
  problems: { type: 'array', items: { type: 'string' } },
  preconditionFailed: { type: 'string', description: 'set only when the branch or HEAD check fails' },
}
const GATE = { type: 'object', properties: GATE_BASE_PROPS, required: ['ok', 'head', 'problems'] }
// A lean gate that also runs the progress checks over a fix range reports guard hits.
const GATE_PROGRESS = { type: 'object', properties: Object.assign({}, GATE_BASE_PROPS, { guardHits: GUARD_HITS }), required: ['ok', 'head', 'problems', 'guardHits'] }
const VERIFY_HEAD = {
  type: 'object',
  properties: {
    revParse: { type: 'string', description: 'the raw stdout of git rev-parse HEAD, copied exactly' },
    catFile: { type: 'string', description: 'the raw stdout of the cat-file check: EXISTS <sha> or MISSING' },
  },
  required: ['revParse', 'catFile'],
}

// ---------- shared prompt pieces ----------
const SHELL_NAME = SHELL === 'powershell' ? 'PowerShell' : 'bash (Git Bash on Windows)'
const GIT = `Shell: ${SHELL_NAME}. Run every git and shell command in ${REPO} (cd there, or use git -C "${REPO}"). Branch: ${A.branch}.`
// Every agent in this script can run shell commands, so every prompt carries NO_REMOTE through HOUSE
// (an implementer once pushed and opened a PR after reading project memory).
const NO_REMOTE = `Never run ${and(NO_REMOTE_CMDS.concat(['git merge into another branch']))}; the controller and the developer own the remote.`
const HOUSE = [
  'Rules:',
  '- Never dispatch subagents. Do all of this work yourself.',
  '- Finish every command before you reply; leave nothing running in the background. Wait for a long command once, never in a sleep loop.',
  '- No filesystem-wide searches: read the files named here and the files they lead you to.',
  `- ${NO_REMOTE}`,
].join('\n')
const READONLY = 'Your review is read-only on this checkout: do not change the working tree, the index, HEAD or any branch. Write only your review file and your scratch directory.'
const TRAILER = `End every commit message with the attribution trailer your session's system reminder gives; if it gives none, use:\n${trailerText}`
// A brief with no commit message got an improvised one and a deferred minor (run 10-23-26).
const COMMIT_MSG = `the brief's commit message (if it gives none: "feat(task-${N}): ${A.title}")`
const SELF_CHECK = `Before each commit run ${CMDS}, in that order${nonEmpty(PROFILE.formatFix) ? ` (fix formatting on the changed files only with ${PROFILE.formatFix})` : ''}. Do not commit on red. Report the commands and their results.`
const postGateCheck = (expected) => `Before you reply, run git rev-parse HEAD and git status --porcelain in ${REPO}. git rev-parse HEAD must equal ${expected}. Report head (full sha), treeClean (true only when git status --porcelain prints nothing) and dirtyFiles (each path it prints). You must leave both exactly as you found them.`
// Returns '' when res left the repository as gate-0 saw it, else what changed.
function postGateProblem(res, expected) {
  if (!res) return ''
  const h = String(res.head || ''), e = String(expected)
  const moved = h.length < Math.min(7, e.length) || !(h.startsWith(e) || e.startsWith(h))
  const dirty = res.treeClean !== true
  if (!moved && !dirty) return ''
  const parts = []
  if (moved) parts.push(`HEAD is ${h || '(not reported)'}, expected ${e} (the head gate-0 checked)`)
  if (dirty) parts.push(`tree dirty: ${(res.dirtyFiles || []).join(', ') || '(files not reported)'}`)
  return parts.join('; ')
}
// Moves that make a gate green without fixing the cause. Fixers are told not to make them; the
// progress check flags them, and a flag brings the re-reviewer into the next round.
const GUARD_WHAT = `${GUARD_FILES.length ? and(GUARD_FILES) : "the repo's test, lint, typecheck and build configuration"}, or coverage thresholds or excludes`
const SUPPRESS_WHAT = GUARD_SUPPRESS.length ? `suppression comments (${GUARD_SUPPRESS.join(', ')})` : 'lint, type or coverage suppression comments'
const GATE_GUARD = `Never change ${GUARD_WHAT}, never add ${SUPPRESS_WHAT}, and never delete the code a gate complains about, unless the brief or a ruling in force asks for it.`
const SKIP_WHAT = GUARD_SKIPS.length ? GUARD_SKIPS.join(' / ') : "the test framework's skip, focus or todo markers"
const GUARDED_RULE = nonEmpty(TIER_CFG.rulerRule)
  ? TIER_CFG.rulerRule
  : `This task is guarded (${TIER !== 'ordinary' ? `tier ${TIER}` : `budget ${BUDGET}`}). The ruler must escalate any ruling that would: (a) weaken a security, audit, credential or permission invariant; (b) change a contract or shape the plan or spec freezes; (c) keep a Critical finding with stands. Everything else it rules.`

// Shell-specific command blocks.
function diffCommand(base, head, out) {
  const dir = out.replace(/\/[^/]+$/, '')
  if (SHELL === 'powershell') {
    return [
      '```powershell',
      `New-Item -ItemType Directory -Force "${dir}" | Out-Null`,
      `& { "## Commits"; git -C "${REPO}" log --oneline ${base}..${head}; ""; "## Files changed"; git -C "${REPO}" diff --stat ${base}..${head}; ""; "## Diff"; git -C "${REPO}" diff -U10 ${base}..${head} } | Out-File -Encoding utf8 "${out}"`,
      '```',
    ]
  }
  return [
    '```bash',
    `mkdir -p "${dir}"`,
    `cd "${REPO}" && { echo "## Commits"; git log --oneline ${base}..${head}; echo; echo "## Files changed"; git diff --stat ${base}..${head}; echo; echo "## Diff"; git diff -U10 ${base}..${head}; } > "${out}"`,
    '```',
  ]
}
function catFileCommand() {
  return SHELL === 'powershell'
    ? `$sha = git -C "${REPO}" rev-parse HEAD; git -C "${REPO}" cat-file -e "$sha^{commit}"; if ($LASTEXITCODE -eq 0) { "EXISTS $sha" } else { "MISSING" }`
    : `sha=$(git -C "${REPO}" rev-parse HEAD) && git -C "${REPO}" cat-file -e "$sha^{commit}" && echo "EXISTS $sha" || echo MISSING`
}
// scope: the text that bounds reading outside the diff.
function diffStep(base, head, out, scope = DIFF_SCOPE) {
  return [`First build your diff file (${SHELL_NAME}), then read it once. It is your view of the change:`, ...diffCommand(base, head, out), scope].join('\n')
}
const COST_LIMIT = 'only for a concrete risk you can name, one focused check per risk'
const DIFF_SCOPE = `Diff scope: after the diff, read outside the diff only files that call or are called by the changed code, and ${COST_LIMIT}; ${SPEC ? `the spec lines in ${SPEC} and ` : ''}the rulings in force still apply; do not read unrelated files. Read a changed file separately only when a hunk you must judge is cut off; say so. Name each file you read outside the diff and the risk that sent you there.`
const REREVIEW_SCOPE = `Re-review scope: the fix diff. Read a caller or callee of the changed code ${COST_LIMIT}; ${SPEC ? `the spec lines in ${SPEC} and ` : ''}the rulings in force still apply; do not read unrelated files. Name each file you read outside the fix diff and the risk that sent you there.`
const TESTS_RULE = `The implementer already ran the tests and put the evidence in the report. Do not re-run the suite (an independent gate runs ${CMDS} on this same head). Run a focused test only for a specific doubt no existing run answers. Warnings or noise in reported test output are findings. Missing or garbled evidence is a gap to report, not a reason to re-run.`
const CALIBRATION = [
  'Severity: critical = broken behaviour, security or data risk; important = the task cannot be trusted until fixed (incorrect or fragile behaviour, a missed requirement, swallowed errors, tests that assert nothing, verbatim duplication of a logic block); minor = polish, broader coverage, style.',
  'If the brief or plan explicitly mandates something this rubric calls a defect, it is still a finding: report it as important with planMandated: true. The plan does not grade its own work.',
  'Treat the implementer report as unverified claims. A stated rationale ("YAGNI", "kept simple") never lowers a severity.',
  'Every finding cites file:line. id: short and unique within your review (e.g. S1, Q1, C1). contestsRuling: the id of a ruling in force that your finding contradicts, else "". A contested finding goes to the ruler, not the fixer.',
].join('\n')
const reqText = () => (REQ_DOC ? `the requirements doc "${REQ_DOC}"${A.ids ? ` for IDs ${A.ids}` : ''}` : '')
const findingsText = (fs) => fs.map((f) => `- [${f.id}] ${f.severity.toUpperCase()} ${f.file}${f.line ? ':' + f.line : ''}: ${f.summary}${f.fix ? ' Fix: ' + f.fix : ''}${f.lastVerdict ? ` (last re-review: ${f.lastVerdict})` : ''}`).join('\n')
const ticket = A.ticket ? ` (${A.ticket})` : ''

// ---------- state ----------
const state = {
  head: null,
  commits: [],
  rounds: 0,
  rulings: new Map(), // item id -> ruling in force (one per item)
  superseded: [], // { item, old, new }
  carryForward: [],
  deferredMinors: [],
  parked: [],
  questions: [],
  concerns: [],
  roundLog: [],
  preReviewProblems: [],
  controllerActions: [], // needsDeveloper items the controller must relay to the developer
}

// ---------- rulings: one in force per item; controller > ruler, later > earlier ----------
const inForce = () => [...state.rulings.values()]
function retire(item, by) {
  const old = state.rulings.get(item)
  if (!old) return
  if (old.source === 'controller' && by.source !== 'controller') {
    log(`rule: ${by.source} ruling on ${by.item} cannot supersede the controller ruling on ${item}; the controller ruling stays`)
    return
  }
  state.rulings.delete(item)
  state.superseded.push({ item, old, new: by })
  log(`rule: ruling on ${item} (${old.decision}) superseded by ${by.item} (${by.decision})`)
}
// Records a ruling. supersedes: the id of a ruling in force that this one replaces (a contested ruling).
function setRuling(rec, supersedes) {
  const old = state.rulings.get(rec.item)
  if (old && old.source === 'controller' && rec.source !== 'controller') {
    log(`rule: ${rec.source} ruling on ${rec.item} ignored; the controller ruling stays`)
    return false
  }
  if (old) {
    state.rulings.delete(rec.item)
    state.superseded.push({ item: rec.item, old, new: rec })
  }
  state.rulings.set(rec.item, rec)
  if (supersedes && supersedes !== rec.item && rec.decision !== 'stands' && rec.decision !== 'escalate') retire(supersedes, rec)
  return true
}
function fixFrom(it, instruction) {
  const f = it.finding || {}
  return { id: it.id, severity: f.severity === 'critical' ? 'critical' : 'important', file: f.file || '', line: f.line || '', summary: it.text, fix: instruction, planMandated: false, contestsRuling: '' }
}
// Applies answers.decisions to items. Returns { fixes, rest } where rest still needs the ruler.
function applyController(items) {
  const fixes = [], rest = []
  for (const it of items) {
    const d = CONTROLLER.get(it.id)
    if (!d) {
      rest.push(it)
      continue
    }
    ANSWERS.decisionsUsed.add(it.id)
    setRuling({ item: it.id, what: it.text.slice(0, 160), decision: d.decision, reason: d.reason, costIfWrong: 'controller decision', fixInstruction: d.fixInstruction, command: '', source: 'controller' }, it.contests)
    log(`rule: ${it.id} settled by controller decision: ${d.decision}`)
    if (d.decision === 'fix') fixes.push(fixFrom(it, d.fixInstruction || d.reason))
  }
  return { fixes, rest }
}
function rulingsText() {
  const list = inForce()
  if (!list.length) return ''
  return [
    'Rulings in force (binding; never reverse one; a finding that contradicts one sets contestsRuling to its id):',
    ...list.map((r) => `* [${r.item}] ${r.decision}${r.source === 'ruler' ? '' : ` (${r.source})`}: ${r.reason}`),
  ].join('\n')
}

// ---------- ledger + return ----------
// Ruling line format: "- Task N: Ruling: <what> {U+2014} <decision>: <why> {U+2014} <cost if wrong>".
function ledgerLines(result) {
  const out = []
  const b7 = String(A.base).slice(0, 7)
  const h7 = String(result.head || A.base).slice(0, 7)
  for (const r of inForce()) out.push(`- Task ${N}: Ruling${r.source === 'ruler' ? '' : ` (${r.source})`}: ${r.what} \u2014 ${r.decision}: ${r.reason} \u2014 ${r.costIfWrong}`)
  for (const s of state.superseded) out.push(`- Task ${N}: Ruling superseded: ${s.item} (${s.old.decision}) by ${s.new.item} (${s.new.decision}${s.new.source === 'controller' ? ', controller' : ''}): ${s.new.reason}`)
  for (const c of state.carryForward) out.push(`- Task ${N}: carry forward: ${c}`)
  for (const l of state.roundLog) out.push(`- Task ${N}: ${l}`)
  for (const m of state.deferredMinors) out.push(`- Task ${N}: minor (deferred): ${m}`)
  for (const a of state.controllerActions) out.push(`- Task ${N}: developer action: ${a.id} (ruled ${a.ruling}): ${a.reason}`)
  const ag = `; ${agentsUsed} agent${agentsUsed === 1 ? '' : 's'}, budget ${BUDGET}`
  if (result.status === 'complete') out.push(`- Task ${N}: complete (commits ${b7}..${h7}, review clean, gate green${ag})`)
  else if (result.status === 'parked') out.push(`- Task ${N}: complete (commits ${b7}..${h7}, ${result.parked.length} parked${ag})`)
  else out.push(`- Task ${N}: stopped at ${result.stopped} (head ${h7}); controller action needed`)
  return out.map((l) => l.replace(/[\r\n]+/g, ' '))
}
async function finish(result) {
  if (ANSWERS) {
    const unused = [...CONTROLLER.keys()].filter((k) => !ANSWERS.decisionsUsed.has(k))
    if (unused.length) log(`answers: decision(s) matched no item and were not applied: ${unused.join(', ')}`)
    const pending = ANSWERS.entries.filter((e) => !e.delivered)
    if (pending.length) {
      log(`answers not consumed: ${pending.map((e) => `answers[${e.index}] (${e.at})`).join(', ')} (no consumer ran in this run)`)
      result.answersUnconsumed = true
    }
  }
  result.ledgerLines = ledgerLines(result)
  log(`ledger: ${result.ledgerLines.length} lines returned as ledgerLines${A.ledgerPath ? ` for ${A.ledgerPath}` : ''}`)
  return result
}
function build(status, extra) {
  return Object.assign(
    {
      task: N,
      status,
      base: A.base,
      head: state.head || A.base,
      commits: state.commits,
      rounds: state.rounds,
      budget: BUDGET,
      rulings: inForce(),
      supersededRulings: state.superseded,
      carryForward: state.carryForward,
      deferredMinors: state.deferredMinors,
      parked: state.parked,
      controllerActions: state.controllerActions,
      questions: state.questions,
      concerns: state.concerns,
      agents: agentsUsed,
    },
    extra || {},
  )
}

// ---------- verifyHead ----------
// The only source of a head sha in this script. One Haiku agent reads git; the script accepts only
// a 40-hex value the agent confirmed exists (exactly one 40-hex run in revParse, tolerating a
// wrapped answer, and "EXISTS <that sha>" in catFile). agentHead, what an earlier agent reported, is
// only compared and logged.
const SHA40_IN = /(?<![0-9a-f])[0-9a-f]{40}(?![0-9a-f])/g
function confirmedSha(revParse, catFile) {
  const found = String(revParse || '').match(SHA40_IN) || []
  if (found.length !== 1) return null
  const sha = found[0]
  return new RegExp(`(?<![A-Za-z])EXISTS ${sha}(?![0-9a-f])`).test(String(catFile || '')) ? sha : null
}
const gitSha = (v) => confirmedSha(v && v.revParse, v && v.catFile)
const sameSha = (a, b) => {
  const x = String(a || '').trim().toLowerCase(), y = String(b || '').trim().toLowerCase()
  return x.length >= 7 && y.length >= 7 && (x.startsWith(y) || y.startsWith(x))
}
// exact: agentHead was named by the controller (implemented.head); a difference stops the run.
async function verifyHead(agentHead, label, exact = false) {
  const prompt = [
    `Read-only git check in ${REPO}. Run these two commands in ${SHELL_NAME} and return the raw stdout of each, copied exactly, with no interpretation. Change nothing.`,
    `1. git -C "${REPO}" rev-parse HEAD`,
    `2. ${catFileCommand()}`,
    'Return revParse (the stdout of command 1) and catFile (the stdout of command 2).',
    HOUSE,
  ].join('\n')
  const run = (p, l) => call(p, { label: l, phase: 'Verify', schema: VERIFY_HEAD, ...role('verifyHead') })
  let v = await run(prompt, label)
  let head = gitSha(v)
  if (!head) {
    const ans = preconditionAnswers('verifyHead')
    if (ans) {
      log(`verifyHead: ${label} returned no valid sha; retrying with the controller answer`)
      v = await run(`${prompt}\n\n${ans}`, `${label}-retry`)
      head = gitSha(v)
    }
  }
  if (!head) {
    const shown = v ? JSON.stringify({ revParse: String(v.revParse).slice(0, 60), catFile: String(v.catFile).slice(0, 20) }) : 'no result'
    throw Object.assign(new Error(`verifyHead: ${label} did not return a 40-hex sha that exists (${shown})`), {
      verifyStop: `verifyHead: ${label} did not return a 40-hex sha that exists in git (${shown}); check the repository in ${REPO}, then answer at precondition:verifyHead to re-run it once`,
    })
  }
  const a = String(agentHead || '').trim().toLowerCase()
  if (exact && !(a.length >= 7 && head.startsWith(a))) {
    throw Object.assign(new Error(`verifyHead: implemented.head ${a.slice(0, 16)} is not git HEAD ${head}`), {
      verifyStop: `verifyHead: implemented.head ${a.slice(0, 16)} is not git HEAD ${head} in ${REPO}; check out the named head or pass git's, then re-run`,
    })
  }
  if (a && !(a.length >= 7 && head.startsWith(a))) log(`agent-reported head ${a.slice(0, 16)}... differs from git; using git`)
  return head
}

// ---------- ruler ----------
// items: [{ id, kind, text, severity?, finding?, contests? }]. Controller decisions settle their items
// first; the rest go to the ruler. Returns { fixes, escalated, unruled }.
// postGateHead: set for ruler-review (it runs after gate-0); the ruler then reports head and tree,
// and a moved head or dirty tree returns { precondition } without applying any ruling.
async function runRuler(allItems, label, headNow, pos, postGateHead) {
  const pre = applyController(allItems)
  const items = pre.rest
  if (!items.length) {
    log(`rule: every item settled by controller decisions; no ${label} call`)
    return { fixes: pre.fixes, escalated: [], unruled: [] }
  }
  log(`rule: ${items.length} item(s) to the ruler (${tierOf('ruler')})`)
  const hasCv = items.some((it) => it.kind === 'cannot verify')
  const rulerPrompt = [
    `You are the ruler for Task ${N}: ${A.title}. Rule on each item below. ${SPEC ? 'The spec is binding; the plan is not when it conflicts with the spec.' : 'The brief is binding.'}`,
    `Read only what you need: the brief ${A.briefPath}, the implementer report ${A.reportPath}, ${SPEC_TEXT}${REQ_DOC ? `, ${reqText()}` : ''}, and the specific files an item names. Review files for this task are in ${A.workDir} (task-${N}-review*.md).`,
    A.carries ? `Controller rulings and interfaces already in force:\n${A.carries}` : '',
    rulingsText(),
    answersFor(pos),
    `Code under judgment: ${A.base}..${headNow}. ${GIT}`,
    '',
    'Items:',
    ...items.map((it) => `- [${it.id}] (${it.kind}${it.severity ? `, ${it.severity}` : ''}) ${it.text}`),
    '',
    'Decide each item:',
    '- fix: the code must change. Give fixInstruction: the smallest change that satisfies the spec.',
    '- stands: the code stays. Give the reason (spec or plan citation).',
    '- verified: a cannot-verify item you checked yourself and that passed. Put the command you ran and its result in command. A check that fails is fix, not verified.',
    '- escalate: only when every path is a guess, or the action is irreversible or security-sensitive.',
    hasCv ? 'A cannot-verify item names a suggested check: run it (or the closest read-only equivalent) and rule verified or fix on its result; needs-judgment items you rule as usual.' : '',
    GUARDED ? GUARDED_RULE : '',
    'costIfWrong: one line, what it costs if your ruling is wrong. carryForward: obligations a later task must meet because of your ruling; omit when none.',
    `You are read-only: you may run commands, but do not edit, commit or change any git state. Scratch, if needed: ${scratch(label)}`,
    postGateHead ? postGateCheck(postGateHead) : '',
    HOUSE,
    'Return one ruling per item, with item set to the id exactly as given.',
  ].filter(Boolean).join('\n')
  const schema = postGateHead ? RULINGS_POST : RULINGS
  let res = await call(rulerPrompt, { label, phase: 'Rule', schema, ...role('ruler') })
  if (postGateHead) {
    let bad = postGateProblem(res, postGateHead)
    const ans = bad ? preconditionAnswers(label) : ''
    if (ans) {
      log(`rule: cached ${label} left the repository changed (${bad}); retrying with the controller answer`)
      res = await call(`${rulerPrompt}\n\n${ans}`, { label: `${label}-retry`, phase: 'Rule', schema, ...role('ruler') })
      bad = postGateProblem(res, postGateHead)
    }
    if (bad) {
      log(`rule: ${label} precondition failed after gate-0: ${bad}; stopping, no ruling applied`)
      return { fixes: [], escalated: [], unruled: [], precondition: `${label}: ${bad}` }
    }
  }
  const byId = new Map()
  for (const r of (res && res.rulings) || []) byId.set(r.item.replace(/^\[|\]$/g, '').trim(), r)
  const fixes = pre.fixes.slice(), escalated = [], unruled = []
  for (const it of items) {
    let r = byId.get(it.id)
    if (!r) {
      unruled.push(it)
      continue
    }
    // Rule (c) never touches a controller decision: those items were settled above.
    if (GUARDED && it.severity === 'critical' && (r.decision === 'stands' || r.decision === 'verified')) {
      log(`rule: ${it.id} is critical on a guarded task and was ruled ${r.decision}; escalated by rule (c); answer with answers.decisions to settle it`)
      r = Object.assign({}, r, { decision: 'escalate', reason: `ruled ${r.decision} on a critical finding (guarded rule c): ${r.reason}` })
    }
    setRuling({ item: it.id, what: it.text.slice(0, 160), decision: r.decision, reason: r.reason, costIfWrong: r.costIfWrong, fixInstruction: r.fixInstruction || '', command: r.command || '', source: 'ruler' }, it.contests)
    for (const c of r.carryForward || []) state.carryForward.push(c)
    if (r.decision === 'escalate') escalated.push(Object.assign({ text: it.text }, r))
    if (r.decision === 'fix') fixes.push(fixFrom(Object.assign({}, it, { finding: it.finding || { severity: it.severity } }), r.fixInstruction || r.reason))
  }
  if (!res) log('rule: ruler returned null (skipped or died); every item is unruled')
  if (unruled.length) log(`rule: ${unruled.length} item(s) got no ruling and are parked: ${unruled.map((u) => u.id).join(', ')}`)
  return { fixes, escalated, unruled, probed: Boolean(postGateHead && res) }
}

// ---------- fixer, checker, progress checker, re-reviewer, gate ----------
async function runFixer(findings, label, roleName, roundTag, round) {
  return call(
    [
      `You are fixing review findings on Task ${N}: ${A.title} (${roundTag}). You are a fresh agent: read the brief ${A.briefPath} (your requirements, exact values), the implementer report ${A.reportPath}, and the review files in ${A.workDir} (task-${N}-review*.md, task-${N}-re-review-*.md) as you need them.`,
      A.carries ? `Controller rulings and interfaces in force:\n${A.carries}` : '',
      `Global constraints (binding):\n${globalConstraints}`,
      rulingsText(),
      'Never reverse a ruling. If a finding cannot be fixed without reversing one, leave it and say so in concerns (kind planVsSpec).',
      answersFor(label.startsWith('fixer-r') ? 10 + 2 * round : 2),
      '',
      'Findings to fix (all of them; a ruler fixInstruction is the change to make):',
      findingsText(findings),
      '',
      'TDD: for each behavioural finding, first write or tighten a test that fails for the defect, run it and see it fail, then fix, then see it pass. Run the tests that cover the amended code while iterating. A gate finding (a verify command, head, tree) is fixed at its cause.',
      SELF_CHECK,
      GATE_GUARD,
      `Append a "## Fix ${roundTag}" section to ${A.reportPath}: per finding id, what you changed (file:line), the covering tests, the commands and their output (RED and GREEN).`,
      `Commit only the files these fixes touch (git add <paths>, never git add -A) with a message "fix(task-${N}): ${roundTag} review findings" and a body listing the finding ids. ${TRAILER}`,
      GIT,
      HOUSE,
      'If you cannot fix a finding, say which and why in concerns (kind correctness) and use DONE_WITH_CONCERNS; use BLOCKED or NEEDS_CONTEXT with questions only when you cannot proceed at all.',
      'A finding that needs no change (a false alarm: say what you checked and what you found) or an action only the developer may take (a review comment, a push or a host step): leave the code as it is for that finding and list it in declined with its id, kind noChangeNeeded or needsDeveloper, and the reason. Never make an empty or cosmetic commit to satisfy a finding. The ruler decides declined findings; a needsDeveloper item is relayed to the developer whatever the ruling.',
    ].filter(Boolean).join('\n'),
    { label, phase: 'Fix', schema: WORK, ...role(roleName) },
  )
}

async function runChecker(items, headNow, expectedHead, answerText, label) {
  return call(
    [
      `You are the checker for Task ${N}: ${A.title}. The reviewer could not verify the items below from the diff alone. Run each item's suggested check (or the closest equivalent) and report what you found.`,
      `Context as you need it: the brief ${A.briefPath}, the implementer report ${A.reportPath}${REQ_DOC ? `, ${reqText()}` : ''}. Code under check: ${A.base}..${headNow}. ${GIT}`,
      '',
      'Items:',
      ...items.map((it) => `- [${it.id}] ${it.text}`),
      '',
      'Per item, result:',
      '- verified: the check ran and passed. evidence: the command and the output lines that show it.',
      '- failed: the check ran and failed. evidence: the command and the failing lines.',
      '- needsJudgment: the check cannot settle the item (it needs a reading of the spec or a design decision). evidence: why.',
      `You are read-only: you may run commands (tests, grep, git log, git diff, git show), but never edit a file, stage, commit or change any git state. Scratch, if needed: ${scratch('checker')}`,
      postGateCheck(expectedHead),
      HOUSE,
      'Return one result per item, with id set to the id exactly as given.',
      ...(answerText ? ['', answerText] : []),
    ].join('\n'),
    { label, phase: 'Check', schema: CHECK, ...role('checker') },
  )
}

// The progress checks a fix round must pass besides the gate. first: the number of the first line.
function progressChecks(first, range) {
  return [
    `${first}. No test was skipped or focused: git diff ${range} adds no ${SKIP_WHAT} (grep the + lines).`,
    `${first + 1}. No test file deleted or emptied: git diff --diff-filter=D --name-only ${range} and git diff --numstat ${range} show no ${TEST_FILES} deleted or left with no content.`,
    `${first + 2}. No gate weakening (report each hit in guardHits as "file:line: what", not in problems): git diff ${range} must not touch ${GUARD_WHAT}, and its + lines must not add ${SUPPRESS_WHAT}. Flag a hit even when the brief may allow it; a reviewer decides.`,
  ]
}
function countsText(prior) {
  return prior
    ? `Earlier counts from the same source (a previous progress check, ${TEST_CMD}): ${prior.tests} tests in ${prior.files} test files; its raw summary lines: ${prior.raw}. Fewer passing tests or fewer test files than that is a problem; the problem text must quote both raw summaries (theirs and yours).`
    : `No earlier ${TEST_CMD} count exists in this task: this run sets the baseline. Raise a count problem only if the run fails. The implementer's summary, context only (a different source, not comparable): ${state.implTests || 'none'}.`
}
// noCode: the controller (or a fixer that declined every finding with a reason) closed the round
// with no code change, so only check 1 is waived. prior: the counts an earlier progress check read.
async function runProgress(label, roundBase, prior, noCode = false) {
  return call(
    [
      `Check a fix round on Task ${N} in ${REPO}. Round base: ${roundBase}. ${GIT}`,
      'Checks (report each failure as one line in problems; ok is true only with no problems):',
      noCode
        ? `1. Check 1 does not apply this round: every open finding was closed with no code change, so no new commit is expected. Still list any commits from git log --oneline ${roundBase}..HEAD in newCommits (full sha, subject); an empty list is not a problem.`
        : `1. New commits exist: git log --oneline ${roundBase}..HEAD is not empty. List them in newCommits (full sha, subject).`,
      '2. Working tree clean: git status --porcelain prints nothing.',
      ...progressChecks(3, `${roundBase}..HEAD`).slice(0, 2),
      `5. Test count not lower, compared from the same source only: run ${TEST_CMD} once (full suite). Report the passing tests as testCount and the passing test files as testFiles (-1 each if the run failed), and copy ${TEST_SUMMARY} verbatim into testRaw. ${countsText(prior)}`,
      progressChecks(4, `${roundBase}..HEAD`)[2],
      'head: git rev-parse HEAD (full sha).',
      `You are read-only: change nothing, commit nothing. Scratch, if needed: ${scratch(label)}`,
      HOUSE,
    ].join('\n'),
    { label, phase: 'Fix', schema: PROGRESS, ...role('progressChecker') },
  )
}
function countsFrom(pc, prior) {
  return pc && pc.testCount >= 0 && Number.isInteger(pc.testFiles) && pc.testFiles >= 0
    ? { tests: pc.testCount, files: pc.testFiles, raw: String(pc.testRaw || '').replace(/\s*\n\s*/g, ' / ') }
    : prior
}

// gateFindings: gate findings still open in a mixed round; the re-reviewer sees them but does not
// verdict them (it does not re-run the suite); the next gate decides them.
async function runReReview(findings, gateFindings, label, roundBase, headNow, r) {
  const out = wjoin(`task-${N}-re-review-${r}.md`)
  return call(
    [
      `You are re-reviewing fix round ${r} of Task ${N}: ${A.title}. A review produced the findings below; a fixer attempted them. Verdict each finding against the fix diff (scope below).`,
      `Brief: ${A.briefPath}. Fix report: the "Fix" sections at the end of ${A.reportPath}.`,
      rulingsText(),
      '',
      'Findings under verification:',
      findingsText(findings),
      gateFindings.length ? `\nGate findings, not yours to verdict (gate-r${r} re-runs ${CMDS}); leave them out of verdicts:\n${findingsText(gateFindings).replace(/^- /gm, '* ')}` : '',
      '',
      diffStep(roundBase, headNow, join(scratch(label), 'fix.diff'), REREVIEW_SCOPE),
      READONLY,
      'Tests: the fixer appended RED/GREEN evidence. Confirm it names the covering tests and shows output; do not re-run the suite; a focused test only for a named doubt.',
      'Scope: verdict every finding (ADDRESSED only when the specific defect no longer exists; "attempted" is NOT ADDRESSED), with file:line evidence. List anything the fix itself broke as newFindings (severity by the usual rubric; planMandated false; contestsRuling set when it contradicts a ruling in force). Issues entirely outside the fix diff go in outOfScope; they do not block.',
      `Write your full re-review to ${out}: Finding Verdicts, New Breakage in the Fix Diff, Out-of-Scope Observations, Verdict. No preamble.`,
      HOUSE,
      'Return one verdict per finding id, exactly as given.',
    ].filter(Boolean).join('\n'),
    { label, phase: 'Fix', schema: REREVIEW, ...role('reReviewer') },
  )
}

// progressRange: lean only, the fix range whose progress checks this gate also runs.
async function runGate(label, expectedHead, answerText, progressRange) {
  const n = GATE_CMDS.length
  return call(
    [
      `You are the independent gate for Task ${N}: ${A.title}. Trust no earlier report; check the repository yourself. ${GIT}`,
      answerText,
      `Precondition: git branch --show-current is ${A.branch}, and git rev-parse HEAD equals ${expectedHead} (compare full shas; a short sha is a prefix match). If not, set preconditionFailed to what you found, ok false, and run nothing else.`,
      'Checks (one line per failure in problems; ok is true only with no problems):',
      '1. (precondition above)',
      '2. git status --porcelain prints nothing.',
      ...GATE_CMDS.map((c, i) => `${i + 3}. ${c} exits 0.`),
      `Run each command once, in that order, saving its full output under ${scratch(label)}. For a failure, put the command and its first error lines in problems (file paths, rule names and messages only; never field values or payloads).`,
      ...(progressRange ? ['Then the fix-round checks:', ...progressChecks(n + 3, progressRange)] : []),
      'head: git rev-parse HEAD (full sha).',
      'You are read-only: change nothing, commit nothing.',
      HOUSE,
    ].filter(Boolean).join('\n'),
    { label, phase: 'Gate', schema: progressRange ? GATE_PROGRESS : GATE, ...role('gate') },
  )
}

const guardFindings = (hits, tag) => hits.map((g, k) => ({ id: `${tag}-guard-${k + 1}`, severity: 'important', file: '', line: '', summary: `gate weakening: ${g}`, fix: 'revert the change, or show that the brief or a ruling in force asks for it', planMandated: false, contestsRuling: '', guard: true }))
// Settles one gate result: a precondition retry when answered, then stop, green, or red with
// problems (and a lean gate's guard hits) as open findings.
async function gateOutcome(gl, g, expectedHead, progressRange) {
  const pre = g && g.preconditionFailed ? preconditionAnswers(gl) : ''
  if (pre) {
    log(`gate: cached precondition failure (${g.preconditionFailed}); retrying ${gl} with the controller answer`)
    g = await runGate(`${gl}-retry`, expectedHead, pre, progressRange)
  }
  if (!g) {
    log(`gate: ${gl} returned null (skipped or died); stopping`)
    return { stop: await finish(build('stopped', { stopped: gl, questions: state.questions.concat([`${gl} returned no result; re-run (answers at "${gl}" go to the next fixer round)`]) })) }
  }
  if (g.preconditionFailed) {
    log(`gate: ${gl} precondition failed: ${g.preconditionFailed}; stopping, not a finding`)
    return { stop: await finish(build('stopped', { stopped: 'precondition', stopPoint: `precondition:${gl}`, problem: `${gl}: ${g.preconditionFailed}` })) }
  }
  const hits = guardFindings(g.guardHits || [], gl)
  if (hits.length) log(`gate: ${gl} flagged ${hits.length} gate-weakening change(s)`)
  // g.head is never taken: the gate's precondition already required HEAD to equal expectedHead.
  if (g.ok && !hits.length) {
    log(`gate: ${gl} green at ${String(state.head).slice(0, 7)}`)
    return { ok: true }
  }
  const problems = g.ok ? [] : g.problems.length ? g.problems : ['gate reported not ok but listed no problem; re-check the verify commands']
  if (problems.length) log(`gate: ${gl} red: ${problems.join('; ')}`)
  state.roundLog.push(`${gl} red (${problems.length} problem(s), ${hits.length} guard hit(s))`)
  const findings = problems.map((p, k) => ({ id: `${gl}:${k + 1}`, severity: 'important', file: '', line: '', summary: `gate: ${p}`, fix: 'fix the cause so the gate check passes', planMandated: false, contestsRuling: '' }))
  return { ok: false, findings: findings.concat(hits) }
}

// The flow runs inside one try so a budget or verifyHead stop anywhere returns a stopped result
// (the flow below is deliberately not re-indented).
let open = []
try {
// ================= 1. Implement =================
phase('Implement')
log(`task ${N} "${A.title}" on ${A.branch} from ${String(A.base).slice(0, 7)}; budget ${BUDGET}; tier ${TIER}${GUARDED ? ' (guarded)' : ''}${UI ? ', UI' : ''}; maxRounds ${MAX_ROUNDS}; maxAgents ${MAX_AGENTS}; profile ${PROFILE.name || '(unnamed)'}${KIT ? `, kit ${KIT.version}` : ', unstamped'}`)
log(`roles: implementer ${tierOf('implementer')}, reviewer ${tierOf('reviewer')}, ruler ${tierOf('ruler')}, fixer ${tierOf('fixer')}, escalated fixer ${tierOf('escalatedFixer')}, ${CHECKER_IS_RULER ? 'checker folded into the ruler' : `checker ${tierOf('checker')}`}, ${PROGRESS_IN_GATE ? 'progress checks folded into the gate' : `progress ${tierOf('progressChecker')}`}, re-review ${tierOf('reReviewer')}, gate ${tierOf('gate')}`)

// The implementer prompt never carries answers, so a re-run with answers replays it from cache.
const implPrompt = [
  `You are implementing Task ${N}: ${A.title}${ticket}.`,
  `Read your brief first: ${A.briefPath}. It is your requirements, with exact values; follow its steps, file list and commit message.`,
  A.ids ? `Requirement IDs this task serves: ${A.ids}.` : '',
  A.carries ? `Controller rulings and interfaces the brief cannot know (binding):\n${A.carries}` : '',
  `Global constraints from the plan (binding):\n${globalConstraints}`,
  '',
  `Precondition: git branch --show-current is ${A.branch}, git rev-parse HEAD is ${A.base}, and git status --porcelain prints nothing. If any is not so, change nothing, set preconditionFailed to what you found (for a dirty tree, name each untracked or modified file from git status --porcelain), and report BLOCKED.`,
  'Your job: implement exactly what the brief specifies, nothing more. TDD: write the failing test, run it and see it fail for the expected reason, implement, see it pass. While iterating run the focused test.',
  SELF_CHECK,
  `Commit only this task's files (git add <paths>, never git add -A) with ${COMMIT_MSG}. ${TRAILER}`,
  GIT,
  HOUSE,
  '',
  'Stop and report BLOCKED or NEEDS_CONTEXT (with specific questions) when the task needs an architectural decision the brief does not make, when you are unsure your approach is right, or when you keep reading files without progress. Bad work is worse than no work.',
  'Concerns: kind planVsSpec when the brief conflicts with the spec or requirements; kind correctness when you doubt your result is right; kind observation for anything else worth noting. A planVsSpec or correctness concern goes to a ruler before review.',
  '',
  'Before reporting, self-review your diff: completeness against the brief, names, YAGNI, existing patterns, tests that verify behaviour, pristine test output. Fix what you find.',
  `Write your full report to ${A.reportPath}: what you implemented, files changed, TDD evidence (RED: command, failing output, why expected; GREEN: command, passing output), the results of ${CMDS}, self-review findings, concerns.`,
  'Return: status, commits (full sha + subject), head (git rev-parse HEAD), a one-line test summary, concerns, questions.',
].filter(Boolean).join('\n')
// The implementer, its precondition retry and its continuation. Returns { impl } or { stop }.
async function implementStage() {
  let impl = await call(implPrompt, { label: 'implementer', phase: 'Implement', schema: WORK, ...role('implementer') })
  if (!impl) {
    log('implement: implementer returned null (skipped or died); stopping')
    return { stop: await finish(build('stopped', { stopped: 'implementer', questions: ['implementer returned no result'] })) }
  }
  const implPre = impl.preconditionFailed ? preconditionAnswers('implementer') : ''
  if (implPre) {
    log(`implement: cached precondition failure (${impl.preconditionFailed}); retrying the implementer with the controller answer`)
    impl = await call(`${implPrompt}\n\n${implPre}`, { label: 'implementer-retry', phase: 'Implement', schema: WORK, ...role('implementer') })
    if (!impl) return { stop: await finish(build('stopped', { stopped: 'implementer', questions: ['implementer retry returned no result'] })) }
  }
  if (impl.preconditionFailed) {
    log(`implement: precondition failed: ${impl.preconditionFailed}; stopping before any change`)
    return { stop: await finish(build('stopped', { stopped: 'precondition', stopPoint: 'precondition:implementer', problem: `implementer: ${impl.preconditionFailed}` })) }
  }
  const contAnswers = impl.status === 'BLOCKED' || impl.status === 'NEEDS_CONTEXT' ? answersFor(0) : ''
  if (contAnswers) {
    log(`implement: cached implementer stopped (${impl.status}); running the continue implementer with the controller answers`)
    const cont = await call(
      [
        `You are continuing Task ${N}: ${A.title}${ticket}. An earlier implementer stopped with ${impl.status}; the controller has answered.`,
        `Read the brief ${A.briefPath} (requirements, exact values) and the earlier report ${A.reportPath}. Check what is already committed: git log --oneline ${A.base}..HEAD. Build on those commits; do not redo committed work and do not reset or rewrite history.`,
        A.carries ? `Controller rulings and interfaces the brief cannot know (binding):\n${A.carries}` : '',
        `Global constraints from the plan (binding):\n${globalConstraints}`,
        '',
        'The questions the earlier implementer asked:',
        ...(impl.questions.length ? impl.questions.map((q) => `- ${q}`) : ['- (none recorded; see the report)']),
        impl.concerns.length ? `Its concerns:\n${impl.concerns.map((c) => `- ${c.kind}: ${c.text}`).join('\n')}` : '',
        contAnswers,
        '',
        'Finish the task exactly as the brief specifies, with TDD (failing test first, seen failing, then green).',
        SELF_CHECK,
        `Commit only this task's files (git add <paths>, never git add -A) with ${COMMIT_MSG}. ${TRAILER}`,
        `Append a "## Continuation" section to ${A.reportPath} with what you did, TDD evidence and the results of ${CMDS}.`,
        GIT,
        HOUSE,
        'Return: status, commits you created (full sha + subject), head, a one-line test summary, concerns, questions. BLOCKED or NEEDS_CONTEXT only when the answers still leave you unable to proceed.',
      ].filter(Boolean).join('\n'),
      { label: 'implementer-continue', phase: 'Implement', schema: WORK, ...role('implementer') },
    )
    if (!cont) {
      log('implement: continue implementer returned null; stopping')
      return { stop: await finish(build('stopped', { stopped: 'implementer', questions: ['continue implementer returned no result'] })) }
    }
    impl = Object.assign({}, cont, { commits: impl.commits.concat(cont.commits) })
  }
  return { impl }
}
let impl
if (IMPLEMENTED) {
  log(`implement: skipped (implemented.head ${IMPLEMENTED.head}); reviewing ${A.base}..${IMPLEMENTED.head}, review stages only`)
  impl = { status: 'DONE', commits: [], head: IMPLEMENTED.head, testSummary: `review-only re-run: no implementer evidence in this run; the gate re-runs ${CMDS}`, concerns: [], questions: [] }
} else {
  const stage = await implementStage()
  if (stage.stop) return stage.stop
  impl = stage.impl
}

state.commits.push(...impl.commits)
state.questions.push(...impl.questions)
state.head = await verifyHead(impl.head, 'verify-head-impl', Boolean(IMPLEMENTED))
log(`implement: ${impl.status}, ${impl.commits.length} commit(s), head ${String(state.head).slice(0, 7)}, tests: ${impl.testSummary}`)

if (impl.status === 'BLOCKED' || impl.status === 'NEEDS_CONTEXT') {
  state.concerns.push(...impl.concerns)
  return await finish(build('stopped', { stopped: 'implementer' }))
}
// git decides whether the implementer committed, not the list it reported.
if (!IMPLEMENTED && sameSha(state.head, A.base)) {
  log(`implement: git HEAD is still the base ${String(A.base).slice(0, 7)}${impl.commits.length ? ` although the implementer listed ${impl.commits.length} commit(s)` : ''}; stopping`)
  state.concerns.push(...impl.concerns)
  const q = impl.commits.length ? 'implementer listed commits but git HEAD is still the base' : 'implementer reported DONE with no commits'
  return await finish(build('stopped', { stopped: 'implementer', questions: state.questions.concat([q]) }))
}
if (!impl.commits.length && !IMPLEMENTED) {
  log(`implement: the implementer listed no commits but git HEAD moved to ${state.head.slice(0, 7)}; continuing with the head from git`)
  state.commits.push({ sha: state.head, subject: '(from git; implementer listed none)' })
}

for (const c of impl.concerns.filter((c) => c.kind === 'observation')) state.deferredMinors.push(`implementer observation: ${c.text}`)
const implConcerns = impl.concerns.filter((c) => c.kind !== 'observation').map((c, i) => ({ id: `IC${i + 1}`, kind: `implementer ${c.kind} concern`, text: c.text }))

// Same-source counts: only a progress checker's test run is a baseline.
let lastTests = null
state.implTests = impl.testSummary
// Lean: the range of a pre-review fix, whose progress checks gate-0 runs.
let preReviewRange = ''

if (implConcerns.length) {
  phase('Rule')
  const ruled = await runRuler(implConcerns, 'ruler-concerns', state.head, 1)
  state.parked.push(...ruled.unruled)
  if (ruled.escalated.length) {
    log(`rule: ${ruled.escalated.length} escalation(s); stopping`)
    return await finish(build('stopped', { stopped: 'ruler-concerns', escalated: ruled.escalated }))
  }
  if (ruled.fixes.length) {
    phase('Fix')
    const preBase = state.head
    const fx = await runFixer(ruled.fixes, 'fixer-pre', 'fixer', 'pre-review round', 0)
    if (!fx || fx.status === 'BLOCKED' || fx.status === 'NEEDS_CONTEXT') {
      if (fx) {
        state.questions.push(...fx.questions)
        state.concerns.push(...fx.concerns)
      }
      return await finish(build('stopped', { stopped: 'fixer-pre' }))
    }
    state.concerns.push(...fx.concerns.filter((c) => c.kind !== 'observation'))
    const pc = PROGRESS_IN_GATE ? null : await runProgress('progress-pre', preBase, lastTests)
    if (pc) {
      state.commits.push(...pc.newCommits)
      lastTests = countsFrom(pc, lastTests)
      if (pc.guardHits.length) state.preReviewProblems.push(...pc.guardHits.map((g) => `gate weakening: ${g}`))
      if (!pc.ok) {
        state.preReviewProblems.push(...pc.problems)
        log(`fix: pre-review progress problems (passed to the reviewer): ${pc.problems.join('; ')}`)
      }
    } else {
      state.commits.push(...fx.commits)
      if (!PROGRESS_IN_GATE) log('fix: pre-review progress checker returned null; the head still comes from git')
    }
    state.head = await verifyHead(pc ? pc.head : fx.head, 'verify-head-pre')
    if (PROGRESS_IN_GATE) {
      if (sameSha(state.head, preBase)) state.preReviewProblems.push('the pre-review fixer made no new commit')
      preReviewRange = `${preBase}..${state.head}`
    }
    state.roundLog.push(`fix round pre-review (ruled concerns ${ruled.fixes.map((f) => f.id).join(', ')}; head ${String(state.head).slice(0, 7)})`)
  }
}

// ================= 2. Review =================
phase('Review')
const reviewHead = state.head
const SPEC_CHECKS = [
  `Spec compliance: compare the diff with the brief${SPEC ? ` and with the spec sections ${SPEC}` : ''}.${A.ids ? ` Requirement IDs: ${A.ids}; cite each ID verbatim${REQ_DOC ? ` as it appears in "${REQ_DOC}"` : ''}${REQ_IDS ? ` (${REQ_IDS})` : ''}, never a paraphrase.` : ''}`,
  'Report Missing (skipped or claimed without implementing), Extra (unrequested features, over-engineering) and Misunderstood (right feature built wrong). If the brief lists several files each with its own change, check every listed file has its hunk; an untouched listed file is a Missing finding.',
  DATA_POLICY ? `Check every fixture and test value in the diff against this data policy (a breach is a critical finding): ${DATA_POLICY}` : '',
  // A real run spent a ruler on "RED order not visible in one commit", which the reviewer itself called optional.
  "TDD evidence: missing or implausible RED evidence for a behavioural change is an important finding. Plausible RED output in the implementer's report is the evidence: one commit holding both test and code is the normal shape, never a cannotVerify item; list only checks you would act on.",
].filter(Boolean)
const QUALITY_CHECKS = "Code quality: separation of concerns, error handling, DRY without premature abstraction, edge cases; tests verify real behaviour and cover the task's edge cases; each file has one responsibility and follows the plan's file structure; flag new files that are already large or files this change grew a lot."
const focusParts = []
if (nonEmpty(TIER_CFG.focus)) focusParts.push(TIER_CFG.focus)
if (UI) focusParts.push('UI risk (accessibility, keyboard paths, focus, states the brief names, regressions to existing components, tokens instead of literals)')
if (CRITIC_FOCUS) focusParts.push(CRITIC_FOCUS)
if (!focusParts.length) focusParts.push(DEFAULT_CRITIC_FOCUS)
const reviewPrompt = [
  `You are the reviewer for Task ${N}: ${A.title}. You are the only reviewer of this task: you do the spec-compliance review, the code-quality review and the critic's adversarial read in one pass. Task-scoped gate, not a merge review.`,
  `Brief (what was requested): ${A.briefPath}.`,
  `Global constraints that bind this task:\n${globalConstraints}`,
  A.carries ? `Controller rulings and interfaces in force:\n${A.carries}` : '',
  rulingsText(),
  state.preReviewProblems.length ? `Progress-check problems after the pre-review fix (judge whether each still holds):\n${state.preReviewProblems.map((p) => `* ${p}`).join('\n')}` : '',
  `Implementer report (unverified claims, fix sections at the end): ${A.reportPath}.`,
  `Base ${A.base}, head ${reviewHead}.`,
  diffStep(A.base, reviewHead, join(scratch('review'), 'review.diff')),
  READONLY,
  TESTS_RULE,
  CALIBRATION,
  `cannotVerify: requirements you cannot verify from the diff alone, each with the check to run. Do not broaden your search to settle them. The gate independently runs ${CMDS} on this same head: never list those checks, tests, coverage or the report's test counts as cannotVerify.`,
  HOUSE,
  '',
  ...SPEC_CHECKS,
  QUALITY_CHECKS,
  `Critic lens: read the whole diff adversarially; assume something is wrong and try to find it. Focus: ${focusParts.join('; ')}. Report only real defects with a concrete failure path; say how it fails.`,
  'Tag every finding and every cannotVerify item with kind: spec (spec compliance: requirements, IDs, fixtures, RED evidence), kind: quality (code quality) or kind: critic (a defect the critic lens found, with its failure path). Use S1, Q1 and C1 style ids.',
  'Minor findings never start a fix round: they are deferred to the controller. Spend your effort on critical and important defects.',
  `Write your full review to ${wjoin(`task-${N}-review.md`)}: Spec Compliance (verdict, file:line per finding, per-ID verdicts), Code Quality and Critic (Strengths; Issues by severity with file:line, failure path, how to fix), Cannot verify, Assessment. No preamble.`,
  'verdict: pass only with no critical or important finding of any kind.',
].filter(Boolean).join('\n')

// gate-0 runs in parallel with the reviewer on the same head.
log(`review: reviewer and gate-0 in parallel on ${String(reviewHead).slice(0, 7)}`)
reserve(2, 'review and gate-0', 'Review')
const [review, gate0Raw] = await parallel([
  () => call(reviewPrompt, { label: 'review', phase: 'Review', schema: REVIEW, ...role('reviewer') }),
  () => runGate('gate-0', reviewHead, '', preReviewRange),
])
if (!review) {
  log('review: the reviewer returned null (skipped or died); stopping, no clean verdict without it')
  return await finish(build('stopped', { stopped: 'review', questions: state.questions.concat(['the reviewer returned no result; re-run to resume']) }))
}
const gate0 = await gateOutcome('gate-0', gate0Raw, reviewHead, preReviewRange)
if (gate0.stop) return gate0.stop

open = []
const toRule = []
const cannotVerify = []
const where = (f) => `${f.file}${f.line ? ':' + f.line : ''}`
log(`review: ${review.verdict}, ${review.findings.length} finding(s), ${review.cannotVerify.length} cannot-verify`)
for (const f of review.findings) {
  const g = Object.assign({}, f, { id: `${f.kind}:${f.id}` })
  const contests = (g.contestsRuling || '').trim()
  const text = `${where(g)} ${g.summary} (reviewer fix: ${g.fix})`
  if (contests) toRule.push({ id: g.id, kind: `finding contesting ruling ${contests}`, severity: g.severity, text, finding: g, contests })
  else if (CONTROLLER.has(g.id)) toRule.push({ id: g.id, kind: 'finding with a controller decision', severity: g.severity, text, finding: g })
  else if (g.severity === 'minor') state.deferredMinors.push(`${g.id} ${where(g)} ${g.summary}`)
  else if (g.planMandated) toRule.push({ id: g.id, kind: 'plan-mandated finding', severity: g.severity, text, finding: g })
  else open.push(g)
}
const cvCount = {}
for (const c of review.cannotVerify) {
  cvCount[c.kind] = (cvCount[c.kind] || 0) + 1
  cannotVerify.push({ id: `${c.kind}:CV${cvCount[c.kind]}`, kind: 'cannot verify', text: `${c.item} (suggested check: ${c.check})` })
}
for (const f of gate0.findings || []) open.push(f)

// Cannot-verify items: controller decisions settle theirs first. Standard and strict: the checker
// runs the rest (verified -> a checker ruling; failed -> an open important finding; needsJudgment
// or no result -> the ruler). Lean: they go to the ruler, which runs the check itself.
const gateHead = state.head
// A null checker never reported HEAD and tree after gate-0; a ruler-review call that runs checks them.
let checkerUnprobed = false
if (cannotVerify.length) {
  const pre = applyController(cannotVerify.filter((it) => EARLY_DECIDED.has(it.id)))
  for (const f of pre.fixes) open.push(f)
  const toCheck = cannotVerify.filter((it) => !EARLY_DECIDED.has(it.id))
  if (toCheck.length && CHECKER_IS_RULER) {
    log(`check: ${toCheck.length} cannot-verify item(s) to the ruler (lean: no checker)`)
    toRule.push(...toCheck)
  } else if (toCheck.length) {
    phase('Check')
    log(`check: ${toCheck.length} cannot-verify item(s) to the checker (${tierOf('checker')})`)
    let ck = await runChecker(toCheck, reviewHead, gateHead, '', 'checker')
    let bad = postGateProblem(ck, gateHead)
    // A null checker takes only answers addressed to it (precondition:checker).
    const forChecker = ANSWERS ? ANSWERS.entries.some((e) => e.preLabel === 'checker' && !e.usedPre) : false
    const ans = bad || (!ck && forChecker) ? preconditionAnswers('checker') : ''
    if (ans) {
      log(`check: cached checker ${bad ? `left the repository changed (${bad})` : 'returned null'}; retrying with the controller answer`)
      ck = await runChecker(toCheck, reviewHead, gateHead, ans, 'checker-retry')
      bad = postGateProblem(ck, gateHead)
    }
    if (bad) {
      log(`check: precondition failed after gate-0: ${bad}; stopping, no check result applied`)
      return await finish(build('stopped', { stopped: 'precondition', stopPoint: 'precondition:checker', problem: `checker: ${bad}` }))
    }
    if (ck && forChecker && ANSWERS) {
      for (const e of ANSWERS.entries) {
        if (e.preLabel === 'checker' && !e.usedPre) {
          e.usedPre = true
          e.delivered = true
        }
      }
      log('check: checker returned a clean result; the pending precondition:checker answer is consumed')
    }
    if (!ck) {
      checkerUnprobed = true
      log('check: checker returned null (skipped or died); every item goes to the ruler')
    }
    const byId = new Map(((ck && ck.results) || []).map((x) => [x.id.replace(/^\[|\]$/g, '').trim(), x]))
    for (const it of toCheck) {
      const x = byId.get(it.id)
      if (CONTROLLER.has(it.id)) {
        // a decision given after the check (e.g. at ruler-review) overrides the checker's result
        toRule.push(Object.assign({}, it, { text: `${it.text} (checker: ${x ? x.result : 'no result'})` }))
      } else if (x && x.result === 'verified') {
        setRuling({ item: it.id, what: it.text.slice(0, 160), decision: 'verified', reason: x.evidence, costIfWrong: 'checker verified; a wrong check hides an unmet requirement', fixInstruction: '', command: x.evidence, source: 'checker' })
      } else if (x && x.result === 'failed') {
        open.push({ id: it.id, severity: 'important', file: '', line: '', summary: `check failed: ${it.text}: ${x.evidence}`, fix: 'make the failed check pass', planMandated: false, contestsRuling: '' })
      } else {
        toRule.push(Object.assign({}, it, { kind: 'cannot verify (checked)', text: `${it.text} (checker: ${x ? `needs judgment: ${x.evidence}` : 'no result'})` }))
      }
    }
    log(`check: ${toCheck.map((it) => `${it.id} ${byId.has(it.id) ? byId.get(it.id).result : 'no result'}`).join(', ')}`)
  }
}

// ================= 3. Ruler =================
if (toRule.length) {
  phase('Rule')
  const ruled = await runRuler(toRule, 'ruler-review', reviewHead, 4, gateHead)
  if (ruled.precondition) {
    return await finish(build('stopped', { stopped: 'precondition', stopPoint: 'precondition:ruler-review', problem: ruled.precondition }))
  }
  state.parked.push(...ruled.unruled)
  if (ruled.escalated.length) {
    log(`rule: ${ruled.escalated.length} escalation(s); stopping`)
    return await finish(build('stopped', { stopped: 'ruler-review', escalated: ruled.escalated, open }))
  }
  for (const f of ruled.fixes) open.push(f)
  if (ruled.probed) checkerUnprobed = false
} else {
  log('rule: nothing for the ruler after review')
}

// ================= 4. Fix loop and gate =================
const naCount = {}
let roundBase = state.head
// Lean: the head the last gate checked; the next gate's progress checks cover the commits since.
let lastGateHead = reviewHead
let gatePassed = false
if (!open.length && checkerUnprobed) {
  log('check: checker returned null and no later agent checked HEAD and tree after gate-0; stopping')
  return await finish(build('stopped', { stopped: 'precondition', stopPoint: 'precondition:checker', problem: 'checker: returned no result, and no later agent checked HEAD and tree after gate-0; confirm HEAD is the gate-0 head and the tree is clean, then answer at precondition:checker to re-run the checker once' }))
}
if (!open.length) {
  gatePassed = true
  log('gate: review clean and gate-0 green; no further gate')
}
while (!gatePassed) {
  while (open.length && state.rounds < MAX_ROUNDS) {
    phase('Fix')
    state.rounds++
    const r = state.rounds
    const repeated = open.filter((f) => (naCount[f.id] || 0) >= 2).map((f) => f.id)
    const escalate = r >= 4 || repeated.length > 0
    const roleName = escalate ? 'escalatedFixer' : 'fixer'
    log(`fix: round ${r}/${MAX_ROUNDS}, ${open.length} open (${open.map((f) => f.id).join(', ')}); fixer ${tierOf(roleName)}${repeated.length ? `; escalated for repeated ${repeated.join(', ')}` : r >= 4 ? '; escalated for round >= 4' : ''}`)

    const fx = await runFixer(open, `fixer-r${r}`, roleName, `round ${r}`, r)
    if (!fx || fx.status === 'BLOCKED' || fx.status === 'NEEDS_CONTEXT') {
      if (fx) {
        state.questions.push(...fx.questions)
        state.concerns.push(...fx.concerns)
      }
      state.roundLog.push(`fix round ${r}/${MAX_ROUNDS} (fixer ${fx ? fx.status : 'returned null'})`)
      log(`fix: round ${r} fixer ${fx ? fx.status : 'returned null'}; stopping`)
      state.parked.push(...open)
      return await finish(build('stopped', { stopped: `fixer-r${r}` }))
    }
    state.concerns.push(...fx.concerns.filter((c) => c.kind !== 'observation'))
    for (const c of fx.concerns.filter((c) => c.kind === 'observation')) state.deferredMinors.push(`fixer r${r} observation: ${c.text}`)

    // Findings the fixer declined with a reason skip the re-reviewer and go to the ruler.
    const cleanId = (id) => String(id).replace(/^\[|\]$/g, '').trim()
    // A gate problem is fixed at its cause, never declined; a gate's guard hit is a review matter.
    const isGateProblem = (f) => /^gate-/.test(f.id) && !f.guard
    const reviewIds = new Set(open.filter((f) => !isGateProblem(f)).map((f) => f.id))
    const declined = (fx.declined || []).map((d) => Object.assign({}, d, { id: cleanId(d.id) })).filter((d) => reviewIds.has(d.id))
    const declinedIds = new Set(declined.map((d) => d.id))
    const allDeclined = declined.length > 0 && open.every((f) => declinedIds.has(f.id))
    if (declined.length) log(`fix: round ${r}: the fixer declined ${declined.map((d) => `${d.id} (${d.kind})`).join(', ')}; ruler-r${r} decides them`)

    // Only an explicit controller ruling, or a fixer that declined every open finding with a reason,
    // waives the new-commits check.
    const noCode = !!ANSWERS && ANSWERS.entries.some((e) => e.noCode && e.at === `fixer-r${r}`)
    if (noCode) log(`fix: round ${r}: controller answered noCode; the new-commits check is waived`)
    else if (allDeclined) log(`fix: round ${r}: every open finding was declined with a reason; the new-commits check is waived`)
    const pc = PROGRESS_IN_GATE ? null : await runProgress(`progress-r${r}`, roundBase, lastTests, noCode || allDeclined)
    const progressProblems = []
    const guardHits = []
    if (pc) {
      state.commits.push(...pc.newCommits)
      lastTests = countsFrom(pc, lastTests)
      if (!pc.ok) progressProblems.push(...pc.problems)
      guardHits.push(...pc.guardHits)
    } else {
      state.commits.push(...fx.commits)
      if (!PROGRESS_IN_GATE) progressProblems.push('progress checker returned no result; round unchecked')
    }
    state.head = await verifyHead(pc ? pc.head : fx.head, `verify-head-r${r}`)
    // Lean: the script makes check 1 itself from the git head; the gate runs the rest.
    if (PROGRESS_IN_GATE && !noCode && !allDeclined && sameSha(state.head, roundBase)) progressProblems.push(`no new commit since the round base ${String(roundBase).slice(0, 7)}`)

    // Mechanical round: every open finding came from a gate or the progress check. The re-reviewer
    // is skipped; the next gate decides.
    const mechanical = open.every((f) => /^(gate-|progress-)/.test(f.id) && !f.guard)
    const next = []
    log(mechanical ? `fix: round ${r} is mechanical (gate and progress findings only); re-reviewer skipped` : `fix: round ${r} has review findings; re-reviewer runs`)
    const gateOpen = open.filter(isGateProblem)
    const reviewed = open.filter((f) => !isGateProblem(f) && !declinedIds.has(f.id))
    if (declined.length) {
      const items = declined.map((d) => {
        const f = open.find((o) => o.id === d.id)
        return { id: d.id, kind: `fixer declined: ${d.kind}`, severity: f.severity, finding: f, text: `${f.summary} (${where(f)}). The fixer made no change: ${d.reason}` }
      })
      const ruled = await runRuler(items, `ruler-r${r}`, state.head, 10 + 2 * r)
      const fixIds = new Set(ruled.fixes.map((x) => x.id))
      next.push(...ruled.fixes)
      const parkIds = new Set(ruled.escalated.map((e) => cleanId(e.item)).concat(ruled.unruled.map((u) => u.id)))
      for (const d of declined) {
        if (parkIds.has(d.id)) state.parked.push(open.find((o) => o.id === d.id))
        // A needsDeveloper item never closes silently: the controller relays it to the developer.
        if (d.kind === 'needsDeveloper' && !fixIds.has(d.id)) {
          const ruling = state.rulings.get(d.id)
          state.controllerActions.push({ id: d.id, reason: d.reason, ruling: ruling ? ruling.decision : 'unruled' })
          log(`fix: round ${r}: ${d.id} needs a controller action for the developer: ${d.reason}`)
        }
      }
      if (parkIds.size) log(`fix: round ${r}: ruler-r${r} escalated or left unruled ${[...parkIds].join(', ')}; parked`)
    }
    const skipReReview = mechanical || !reviewed.length
    const rr = skipReReview ? null : await runReReview(reviewed, gateOpen, `re-review-r${r}`, roundBase, state.head, r)
    if (skipReReview) {
      // closed unless a progress problem reopens them (below); the next gate checks the rest
    } else if (!rr) {
      log(`fix: round ${r} re-reviewer returned null; every finding stays open`)
      for (const f of reviewed) {
        naCount[f.id] = (naCount[f.id] || 0) + 1
        next.push(f)
      }
    } else {
      const v = new Map(rr.verdicts.map((x) => [x.id.replace(/^\[|\]$/g, '').trim(), x]))
      for (const f of reviewed) {
        const x = v.get(f.id)
        if (x && x.verdict === 'ADDRESSED') continue
        naCount[f.id] = (naCount[f.id] || 0) + 1
        next.push(Object.assign({}, f, { lastVerdict: x ? `r${r} NOT ADDRESSED (${naCount[f.id]}x): ${x.evidence}` : `r${r}: no verdict (${naCount[f.id]}x)` }))
      }
      rr.newFindings.forEach((f, k) => {
        const g = Object.assign({}, f, { id: `r${r}:${f.id || 'N' + (k + 1)}` })
        if ((g.contestsRuling || '').trim()) {
          log(`fix: ${g.id} contests ruling ${g.contestsRuling}; parked for the controller, not sent to the fixer`)
          state.parked.push(g)
        } else if (g.severity === 'minor') state.deferredMinors.push(`${g.id} ${where(g)} ${g.summary}`)
        else next.push(g)
      })
      for (const o of rr.outOfScope) state.deferredMinors.push(`r${r} out of scope: ${o}`)
    }
    // A gate-weakening hit is a review matter: it makes the next round non-mechanical.
    next.push(...guardFindings(guardHits, `progress-r${r}`))
    if (guardHits.length) log(`fix: round ${r} progress check flagged ${guardHits.length} gate-weakening change(s); the next round gets the re-reviewer`)
    progressProblems.forEach((p, k) => next.push({ id: `progress-r${r}-${k + 1}`, severity: 'important', file: '', line: '', summary: `progress check: ${p}`, fix: 'restore the invariant the progress check names', planMandated: false, contestsRuling: '' }))
    // While anything else is open, the gate findings stay open too (never dropped at the cap). When
    // only they would remain, the round closes them and the next gate decides.
    if (next.length && gateOpen.length) next.push(...gateOpen)

    const closed = open.length - open.filter((f) => next.some((n) => n.id === f.id)).length
    state.roundLog.push(`fix round ${r}/${MAX_ROUNDS} (${closed} addressed, ${next.length} open; head ${String(state.head).slice(0, 7)})`)
    log(`fix: round ${r} done: ${closed} addressed, ${next.length} open${progressProblems.length ? `, progress problems: ${progressProblems.join('; ')}` : ''}`)
    open = next
    roundBase = state.head
  }
  if (open.length) break

  // Independent gate after every fix loop that ends clean. A lean gate also runs the progress checks
  // over the commits since the last gate.
  phase('Gate')
  const gl = `gate-r${state.rounds}`
  const range = PROGRESS_IN_GATE ? `${lastGateHead}..${state.head}` : ''
  const out = await gateOutcome(gl, await runGate(gl, state.head, '', range), state.head, range)
  if (out.stop) return out.stop
  lastGateHead = state.head
  if (out.ok) {
    gatePassed = true
    break
  }
  open = out.findings
  roundBase = state.head
  if (state.rounds >= MAX_ROUNDS) break
}

// ================= 5. Return (ledgerLines for the controller) =================
if (open.length) {
  log(`cap: maxRounds ${MAX_ROUNDS} reached with ${open.length} open finding(s); parked for the controller: ${open.map((f) => f.id).join(', ')}`)
  state.parked.push(...open)
}
if (state.deferredMinors.length) log(`deferred: ${state.deferredMinors.length} minor(s) not fixed in this run, returned as deferredMinors and ledgered`)
if (state.carryForward.length) log(`carry forward: ${state.carryForward.length} obligation(s) for later tasks, returned as carryForward`)
if (state.parked.length || !gatePassed) return await finish(build('parked'))
return await finish(build('complete'))
} catch (e) {
  if (e && e.verifyStop) {
    if (open.length) state.parked.push(...open)
    log(`${e.message}; stopping`)
    return await finish(build('stopped', { stopped: 'precondition', stopPoint: 'precondition:verifyHead', problem: e.verifyStop }))
  }
  if (!e || !e.budgetStop) throw e
  // open findings come back as parked for visibility; a resume recomputes them from cache
  if (open.length) state.parked.push(...open)
  log(`${e.message}; stopping. Answer at "budget" to raise the cap by ${DEFAULT_MAX_AGENTS} and resume from cache`)
  return await finish(build('stopped', { stopped: 'budget', stopPoint: 'budget', problem: `${e.message}; ${agentsUsed} agent(s) ran. Answer { at: "budget", text } to raise the cap by ${DEFAULT_MAX_AGENTS} and resume where it stopped` }))
}
