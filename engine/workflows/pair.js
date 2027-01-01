export const meta = {
  name: 'pair',
  description: 'One contract read by both vendors; one writes checks while nothing is built, the other builds, and the engine runs the checks',
}

// The engine's own workflow for `pair`. Args: engine/src/pair.ts, PairArgs. It decides the order and holds the
// prompts. What is done to a folder, a command or a check's word is a free step (engine/src/pairsteps.ts), which
// only the engine's own start of a pair hands to it: one that is started another way has no yes for the commands.
//
// The one who builds works in a second folder. No prompt of its says where the checks are, that they are files of
// this name or that, or what run this is: each is made from the contract, the person's answers, the demands and,
// for a round of fixing, the words of the checks that failed.
if (typeof step !== 'function') throw new Error('a pair is started with "npm run engine -- pair", which asks for the two commands that the engine then runs')

const text = { type: 'string' }
const texts = { type: 'array', items: text }
const list = (properties) => ({ type: 'array', items: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false } })
const shape = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false })
const READING = shape({ lines: list({ says: text, example: text }), asks: texts })
const SORTED = shape({ demands: list({ says: text, from: texts }), differ: list({ question: text, from: texts }) })
const CHECKS = shape({ checks: list({ id: text, file: text }), cannotRunYet: list({ id: text, why: text }), asks: texts })
const WORK = shape({ message: text, left: text, asks: texts })
const FAULTS = shape({ faults: list({ demand: text, file: text, find: text, replace: text, breaks: text }) })

const answered = (at) => (args.answers ?? []).filter((a) => a.at === at).map((a) => a.text)
const part = (title, body) => `## ${title}\n\n${body}\n`
const quoted = (lines) => lines.map((l) => `- ${l}`).join('\n')
const CONTRACT = part('The contract', args.contract)

// ---------- how it ends ----------
// `more.answer`: an answer of the person's goes somewhere at this stop.
let head
const stop = (stopPoint, { problem, ...more }) => ({ status: 'stopped', stopPoint, questions: [], ...more, ...(problem ? { problem: problem.replace(/\s+/g, ' ') } : {}), ...(head ? { head } : {}) })
const failed = (at, label) => stop(at, { problem: `the call "${label}" failed` })

// ---------- two readings ----------
phase('Read')
const place = await step('place')
if (place.failed) return stop('readings', { problem: place.failed })
head = place.base
const READ = [
  'You read a contract for a piece of work before anything is built. Somebody else reads it too, apart from you, and the two readings are then laid beside each other. Build nothing, run nothing and change no file. You may read the project in this folder to understand the words.',
  CONTRACT,
  'Give back:',
  '- `lines`: what must be true when it is done, one thing in each line, in `says`. In `example` one input and what comes out of it, or what is done and what is then seen. Where the contract gives an example for it, give that one, word for word. Where there is none to give leave it empty: no "none" and no dash. At most 12 lines. Only what the contract asks for: nothing that would merely be nice.',
  '- `asks`: what the contract leaves open and cannot be built without knowing, each as a question. None is fine: `[]`.',
].join('\n\n')
const check = await agent(READ, { label: 'reading-check', schema: READING })
if (check === null) return failed('readings', 'reading-check')
const build = await agent(READ, { label: 'reading-build', schema: READING })
if (build === null) return failed('readings', 'reading-build')
const numbered = (letter, r) => r.lines.map((l, i) => `${letter}${i + 1}: ${l.says}\n   example: ${l.example}`).join('\n')
const sorted = await agent([
  'Two people read the same contract, apart from each other. Lay their readings beside each other. Decide nothing and add nothing of your own.',
  CONTRACT,
  part('The first reading', numbered('C', check)),
  part('The second reading', numbered('B', build)),
  'Give back:',
  '- `demands`: one for each thing that is asked for, in `says`, with the ids of the lines that say it in `from`. Lines of both readings go together only when they ask for the same. A line that only one of them has is a demand of its own.',
  '- `differ`: where the two cannot both be right, one question for the person who wrote the contract in `question`, with the ids of the lines in `from`.',
  'Every line is in one of the two, and in one demand or question alone: an id that you name again counts only where it came first. Leave none out, also one that you think is wrong.',
].join('\n\n'), { label: 'compare', schema: SORTED })
if (sorted === null) return failed('readings', 'compare')
const cover = await step('cover', { check, build, sorted, answers: answered('readings') })
if (cover.failed) return stop('readings', { problem: cover.failed })
if (cover.questions.length || cover.problem) return stop('readings', { questions: cover.questions, problem: cover.problem ?? undefined, demands: cover.demands.map((d) => d.id), answer: true })
const { demands } = cover
const LINE = (who) => (l) => `   ${who}: ${l.says} Example: ${l.example}`
const DEMANDS = part('What is asked for, line by line', demands.map((d) => [`${d.id}: ${d.says}`, ...d.check.map(LINE('one reader')), ...d.build.map(LINE('the other reader'))].join('\n')).join('\n'))
const ANSWERS = answered('readings').length ? part('What the person who wrote the contract answered when asked about it (this goes before the contract)', answered('readings').join('\n\n')) : ''
const ASKED = [CONTRACT, ANSWERS, DEMANDS].filter(Boolean).join('\n')

// ---------- the checks ----------
phase('Checks')
const CHECK = [
  'You write the checks for a piece of work that nobody has built yet. Somebody else builds it, apart from you, and sees neither your files nor that they are there. The engine runs your files itself and goes by what the report says.',
  ASKED,
  part('How they are run', `From the top of this folder, with your files in the place of {files}:\n\n    ${args.check}`),
  part('What they must be', quoted([
    'New files only, where this project keeps its tests and named as it names them, with `pair` in the name of each: `slug.pair.test.ts`, `test_slug_pair.py`. In a name and its folders only letters, digits and . _ - /. Change no file that is there. Every new file you leave is taken for one of the checks, so leave nothing else.',
    'At least one check for each demand, and at most three. The first for D1 has the id D1.1, the next D1.2. One test each, and its name begins with the id: `D1.1 an empty name is refused`.',
    'The message of every assertion begins with the id and a colon, and says what was asked and what came: `D1.1: an empty name is refused; got "ok"`. The builder is told that message and nothing else of the check.',
    'What is not there yet is loaded inside the test, and that it is not there is caught and becomes the failed assertion of that check: on the folder as it is now each check fails at its own assertion, or passes where the thing is true already.',
    'Any other error that the demand does not ask for goes through: do not catch it and do not turn it into a value, so that it reads as a check that broke off and not as one that failed.',
    'Check what the contract asks for, by what goes in and what comes out. Not how it is built, and no name or place that the contract does not give.',
    'They come out the same each time: no network, no clock, no order between them.',
    'Do not run `git add`, `git commit` or `git stash`, and do not build the thing itself, not as a draft either.',
  ])),
  'Run them, and see that each fails at its own assertion. Then give back:',
  '- `checks`: each `id` with its `file`, from the top of the folder.',
  '- `cannotRunYet`: the ids that cannot even be started before the thing is there, in a language that will not build without it, each with why. Else `[]`.',
  '- `asks`: what you cannot check without an answer. Then write the others and ask for this. Else `[]`.',
].join('\n\n')
let made = null
let checks = []
let base = null
let more = ''
let repaired = false
const forChecks = answered('checks')
for (let n = 1; ; n++) {
  const label = n === 1 ? 'checks' : `checks-${n}`
  const got = await agent(more ? `${CHECK}\n\n${more}` : CHECK, { label, schema: CHECKS, ...(made ? { lay: made.draft } : {}) })
  if (got === null) {
    const left = await step('look at git', { nth: n })
    return left.never ? stop('checks', { problem: left.never }) : failed('checks', label)
  }
  checks = got.checks
  made = await step('seal', { nth: n, checks, demands: demands.map((d) => d.id) })
  if (made.failed || made.never) return stop('checks', { problem: made.failed ?? made.never })
  base = made.seal ? await step('judge the base', { seal: made.seal, checks, cannotRunYet: got.cannotRunYet }) : null
  const unknown = base?.failed ?? base?.unknown
  const why = [...made.why, ...(base?.why ?? [])]
  if (!unknown && !why.length && !got.asks.length) break
  if (!unknown && !got.asks.length && !repaired) {
    repaired = true
    more = part('Your files as they are cannot be used', `They are in the folder again as you left them. Put this right, and give back the whole list anew:\n\n${quoted(why)}`)
    continue
  }
  const answer = forChecks.shift()
  if (answer === undefined) return stop('checks', { questions: got.asks, problem: unknown ? `the checks could not be run on what is there now: ${unknown}` : why.length ? `the checks cannot be used: ${why.join('; ')}` : undefined, answer: true })
  more = [
    why.length || unknown ? part('What was wrong with your files', quoted(why.length ? why : [unknown])) : '',
    got.asks.length ? part('You asked', quoted(got.asks)) : '',
    part('The person who wrote the contract says', answer),
    'Your files are in the folder again as you left them. Go on from there, and give back the whole list anew.',
  ].filter(Boolean).join('\n')
}
const { seal } = made

// ---------- the build ----------
phase('Build')
// All that was told to who builds: what of it turns up later is no sign that a check was seen.
const told = []
const away = (prompt, opts) => {
  told.push(prompt)
  return agent(prompt, opts)
}
const RULES = part('How', quoted([
  'Build it as this project builds things, with tests of your own as it keeps them. Run what you can before you return.',
  'Somebody else checks it, by the demands above. Do not look for how: work in this folder alone.',
  'Make no file with `pair` in its name.',
  'Do not run `git add`, `git commit` or `git stash`, and do not change the branch: the engine commits your work when you return.',
]))
const GIVE = [
  'Give back:',
  '- `message`: the commit message, a short first line, then a blank one and why, as this project writes them.',
  '- `left`: what is asked for and you did not do, and why. Else an empty text.',
  '- `asks`: what you cannot build without an answer, or what you are told to do that the contract does not ask for. Else `[]`.',
].join('\n')
const rounds = []
const forBuild = answered('build')
let task = ['Build this.', ASKED, RULES, GIVE].join('\n\n')
let byItself = 2
for (let r = 0; ; r++) {
  const label = r === 0 ? 'implementer' : `fixer-r${r}`
  const got = await away(task, { label, schema: WORK })
  if (got === null) return failed('build', label)
  const landed = await step('land', { label, message: got.message, head })
  if (landed.failed) return stop('build', { problem: landed.failed })
  head = landed.head
  const j = await step('judge the build', { seal, checks, head })
  const unknown = j.failed ?? j.unknown
  rounds.push({ label, head, left: got.left, asks: got.asks, red: j.fell ?? [] })
  if (unknown) return stop('build', { problem: `whether the build holds is not known: ${unknown}` })
  if (j.passed) break
  const red = part('What does not hold', quoted(j.red))
  let answer
  if (byItself > 0 && !got.asks.length && landed.files.length) byItself -= 1
  else {
    answer = forBuild.shift()
    if (answer === undefined) return stop('build', { questions: got.asks, problem: `the build is on the branch and does not pass (${landed.files.length ? '' : 'the last round changed nothing; '}${j.told.length ? `${j.red.length} of ${checks.length} checks` : j.fell.join(', ')}): ${j.red.join('; ')}`, answer: true })
  }
  task = [
    'A piece of work in this folder is built and committed, and was checked by somebody else. Some of it does not hold. Put that right, and keep what holds.',
    ASKED,
    red,
    ...(got.asks.length ? [part('What was asked on the way', quoted(got.asks))] : []),
    ...(answer === undefined ? [] : [part('The person who wrote the contract says', answer)]),
    RULES,
    GIVE,
  ].join('\n\n')
}

// ---------- faults ----------
// Before any check is in git. With nothing that shows that a fault builds none would count, so none is paid for.
phase('Faults')
let planted = []
if (args.build !== 'none') {
  const diff = await step('diff', { head })
  if (diff.failed) return stop('faults', { problem: diff.failed })
  const got = await away([
    'A piece of work was built and holds. To learn whether the checks that somebody wrote for it would see a mistake, name mistakes to put into it. You do not see those checks. Change no file yourself and run nothing: the engine puts each in, one at a time, and takes it out again.',
    ASKED,
    part('What was built', `\`\`\`diff\n${diff.text}\n\`\`\``),
    part('What they must be', quoted([
      'One for each demand, in `demand` by its id: the slip a person in a hurry makes, so that this demand no longer holds. Not a broken file: everything still builds and loads. What comes out is a wrong result and not an error, unless the demand is that something is refused.',
      '`file`: a file that was built here, from the top of the folder, and no test.',
      '`find`: the lines to change, word for word as they are in the file, and long enough to be there only once. `replace`: what stands there instead.',
      '`breaks`: in one sentence, what goes in and what then comes out wrong.',
    ])),
  ].join('\n\n'), { label: 'faults', schema: FAULTS })
  if (got === null) return failed('faults', 'faults')
  const before = await step('original', { seal, checks, head, when: 'before' })
  if (before.failed ?? before.unknown) return stop('faults', { problem: `the build as it is could not be shown to pass before a fault was put in: ${before.failed ?? before.unknown}` })
  // One for each demand, whatever came, and each has the name of its demand.
  const first = demands.map((d) => got.faults.find((f) => f.demand === d.id)).filter(Boolean)
  for (const [i, f] of first.entries()) {
    const fault = { id: `F${i + 1}`, ...f }
    const came = await step(`plant ${fault.id}`, { fault, seal, checks, head, base: base.told, loaded: before.loaded, ran: before.ran })
    if (came.failed ?? came.unknown) return stop('faults', { problem: `what came of fault ${fault.id} is not known: ${came.failed ?? came.unknown}` })
    planted.push({ ...fault, ...came })
  }
  const after = await step('original', { seal, checks, head, when: 'after' })
  if (after.failed ?? after.unknown) return stop('faults', { problem: `the build as it is did not pass any more once the faults were out again, so none of them counts: ${after.failed ?? after.unknown}` })
}

// ---------- the end ----------
phase('End')
const whole = await step('commit the checks', { seal, checks, head })
if (whole.failed ?? whole.unknown) return stop('faults', { problem: `the checks could not be committed: ${whole.failed ?? whole.unknown}` })
const seen = await step('look', { seal, base: place.base, head, but: place.but, told })
const built = head
head = whole.head
const end = await step('account', { cover, place, seal, checks, base: base.told, rounds, built, head, commit: whole, planted, seen })
return end.failed ? stop('faults', { problem: `the account could not be written: ${end.failed}` }) : end
