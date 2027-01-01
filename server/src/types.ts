import type { SessionCost } from './cost.ts'

// What Claude Code posts to a hook. Only the fields the reducer reads are named; the rest ride along.
export interface HookEvent {
  hook_event_name: string
  session_id: string
  transcript_path?: string
  cwd?: string
  permission_mode?: string
  agent_id?: string
  agent_type?: string
  prompt?: string
  session_title?: string
  tool_name?: string
  tool_input?: unknown
  message?: string
  notification_type?: string
  last_assistant_message?: string
  background_tasks?: unknown
  error?: string
  error_details?: string
  model?: string
  reason?: string
  until?: number
  [key: string]: unknown
}

// permission: an agent is stopped until a tool call is allowed or refused.
// question:   an agent asked something and is stopped until it is answered.
// plan:       a plan is waiting for approval.
// failure:    the turn died on an error.
// turn_end:   the agent finished its turn; the next move is the developer's.
export type NeedKind = 'permission' | 'question' | 'plan' | 'failure' | 'turn_end'

export interface Need {
  kind: NeedKind
  since: number
  headline: string
  detail: string
  // Which agent raised it: null for the main thread, else the subagent's id.
  agent: string | null
  tool?: string
  // A permission request the host may still answer by itself. Confirmed by the vendor's own
  // "permission_prompt" notice, or by simply lasting.
  provisional?: boolean
  // The closing line of a final message, when it is a question.
  ask?: string
}

export type Status = 'working' | 'waiting' | 'idle'

// A paid call of an engine run that was reserved and has not ended.
export interface EngineCall {
  id: string // the call's key and attempt
  label: string
  seat: string
  // The process was started. False: it was only reserved, and may have run.
  started: boolean
}

// What an engine run's own journal has said so far. Present only on a run the engine started.
export interface EngineRun {
  script: string | null // the script's file name
  repo: string | null
  cap: number | null
  // What its launch was to do once it is complete: push its branch and open a pull request, or one of push and
  // pull request of which the engine keeps not which. Null: nothing, or that is not known.
  then: 'pr' | 'not said' | null
  attempts: number // paid attempts reserved
  // How the run ended, in the engine's word, or null while it has not.
  how: 'returned' | 'threw' | 'precondition' | 'capped' | 'interrupted' | 'unkept' | 'broke' | null
  // What a reader that knew the script made of its result, and what to do next. Null: no reader
  // knew it, and the script only "returned".
  what: 'complete' | 'parked' | 'stopped' | null
  next: 'nothing' | 'answer' | 'rule' | 'new-wave' | 'fresh-review' | 'adjudicate' | null
  stopPoint: string | null
  stoppedTask: string | null
  // The task at work, when the script's args name one.
  task: string | null
  calls: EngineCall[]
  // What the engine could not end, by the call's label or the step's name, in the order it was said.
  // A process of each may still be running.
  unended: string[]
  // The session ids the run's seats ran under. A hook session with one of these ids is the run's.
  sessions: string[]
}

// What a Codex session's rollout has said so far: a lane `codex exec` started, or a thread the
// developer opened (or one such a thread started).
export interface CodexLane {
  // The repository its workspace roots name, for when its folder (a worktree) is gone.
  repo: string | null
  branch: string | null
  effort: string | null
  // The last tool it ran, as one line.
  tool: string | null
  // How long its task took, in Codex's own count, once it is complete.
  durationMs: number | null
  // A thread, not a lane.
  thread: boolean
  // A turn is running: it started and has not ended or been stopped.
  open: boolean
  // The thread that started this one as its helper, or null.
  parent: string | null
  // The question a thread has put to the developer and has no answer to, in the turn that asked.
  asked: { id: string; title: string } | null
  // A thread's tokens as of its last turn that ended or was stopped, or null when none was counted.
  tokens: number | null
}

export interface SessionState {
  id: string
  cwd: string | null
  transcriptPath: string | null
  title: string | null
  model: string | null
  permissionMode: string | null
  status: Status
  need: Need | null
  seenAt: number
  snoozeUntil: number
  forgottenAt: number
  lastPrompt: string | null
  lastPromptAt: number
  lastMessage: string | null
  lastMessageAt: number
  firstEventAt: number
  lastEventAt: number
  lastEvent: string
  events: number
  turns: number
  turnStartedAt: number
  subagents: number
  // What was still running in the background when the last turn ended, as "type: description".
  background: string[]
  // The vendor's id of each line of background, in the same order, so a wake can take one out.
  backgroundIds: string[]
  ended: boolean
  endReason: string | null
  // Set when the session is a run the engine started, from its event names.
  engine: EngineRun | null
  // Set when the session is a Codex lane, from its event names. Absent in a state from before it.
  codex?: CodexLane | null
}

// What the desktop app's own session record adds: a title, a link back, and when it was last on screen.
export interface DesktopInfo {
  localId: string
  title: string | null
  cwd: string | null
  focusedAt: number
  archived: boolean
  link: string
}

export type Group = 'needs' | 'move' | 'working' | 'runs' | 'recent' | 'quiet'

export interface Row {
  id: string
  title: string
  project: string
  branch: string | null
  cwd: string | null
  group: Group
  kind: NeedKind | null
  headline: string
  ask: string | null
  tool: string | null
  since: number
  seen: boolean
  snoozeUntil: number
  status: Status
  lastEventAt: number
  lastEvent: string
  turnStartedAt: number
  subagents: number
  background: number
  ended: boolean
  // Run by hand in the desktop app (or nothing is known about the desktop app at all).
  firstClass: boolean
  link: string | null
  // Tokens over the session's transcripts, or null when none could be read.
  tokens: number | null
  // Set when the row is a run the engine started.
  engine: RowEngine | null
  // Set when the row is a Codex lane or thread.
  codex?: RowCodex | null
}

export interface RowCodex {
  model: string | null
  effort: string | null
  // It is in a turn (a lane: it never said its task was complete) and has said nothing for a long
  // while.
  notRunning: boolean
}

export interface RowEngine {
  script: string | null
  // How it ended, or null while it has not.
  how: EngineRun['how']
  next: EngineRun['next']
  what: EngineRun['what']
  stopPoint: string | null
  // Another run came after it in its checkout.
  followed: boolean
  // Its owner stopped touching the checkout's lock and the run never said it ended.
  notRunning: boolean
  task: string | null
  // The seats at work now, by label.
  seats: string[]
  attempts: number
  cap: number | null
  then: EngineRun['then']
}

export interface Inbox {
  now: number
  revision: number
  desktopKnown: boolean
  counts: Record<Group, number> & { unseen: number }
  rows: Row[]
  // Moves when what `/api/wire` answers does: the page fetches it again then.
  wire?: number
}

// What a journaled event is, for the trail's filters. Taken from the event's name and whether a
// subagent sent it, never from what an agent wrote.
//   you:   the developer's prompts, and their marks on the row
//   turn:  a turn ending or failing, a wake-up, the session starting or ending
//   need:  a permission, question, plan or notice
//   agent: anything a subagent or a workflow's agent did
//   tool:  a batch of tool calls coming back
export type TrailKind = 'you' | 'turn' | 'need' | 'agent' | 'tool'
export type TrailCounts = Record<TrailKind, number>

export interface TrailItem {
  id: number
  at: number
  event: string
  agent: string | null
  kind: TrailKind
  summary: string
}

export interface TrailPage {
  items: TrailItem[]
  // True when older events of the kinds asked for were left out.
  more: boolean
}

// One journaled event as it was kept.
export interface JournalEvent {
  id: number
  at: number
  event: string
  session: string
  agent: string | null
  payload: unknown
}

export interface Detail {
  row: Row
  need: Need | null
  lastPrompt: string | null
  lastPromptAt: number
  lastMessage: string | null
  lastMessageAt: number
  permissionMode: string | null
  model: string | null
  transcriptPath: string | null
  turns: number
  events: number
  firstEventAt: number
  background: string[]
  // The newest few events worth reading first: the developer's, turns and waits. The rest is a page away.
  trail: TrailItem[]
  trailCounts: TrailCounts
  cost: SessionCost | null
  // The session's workflow runs, newest first: empty when nothing is known.
  runs: RunSummary[]
}

// What one agent of a workflow run returned, read from the enums of its result. "done" is
// neither a yes nor a no.
export type RunOutcome = 'pass' | 'fail' | 'blocked' | 'concerns' | 'done'

// A need one of the run's agents raised, and when it was cleared (null while it stands).
export interface RunStop {
  at: number
  until: number | null
  kind: NeedKind
  agentId: string
}

export type RunList = 'cases' | 'checks' | 'findings' | 'results'

export interface RunAgent {
  id: string
  label: string
  phase: string
  model: string | null
  start: number | null
  end: number | null
  state: 'running' | 'returned' | 'failed' | 'lost'
  // When the state became visible: null while running.
  seenAt: number | null
  outcome: RunOutcome | null
  fails: number | null
  of: number | null
  what: RunList | null
  asks: number
  wants: number
  held: 'blocked' | 'needs context' | null
  // True once some billing of this agent's has been given in burn.
  usageKnown: boolean
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number }
  burn: Array<[slice: number, input: number, output: number, cacheRead: number, cacheWrite: number]>
  // The hook times as the events gave them, so a cut can tell a hook start or stop from a file's.
  // For an engine run, the times its own journal gave: the reservation and the end.
  hook: { start: number | null; stop: number | null }
  // Whose CLI ran it: "claude" for a workflow run inside Claude Code, the seat for an engine run.
  vendor: string | null
  // The effort it was asked to run at, when its record says.
  effort: string | null
  // Which try of the same call this was: 1 unless the engine tried again.
  attempt: number
  // Commands it was refused, as its vendor reported at its end. Null until then, and when not reported.
  denials: number | null
  // The kit task it belongs to, as the script's args named it, and the trail of the workflow that
  // ran that task: two runs of one task number are two groups. Null outside any task.
  task: string | null
  group: string | null
  // The engine could not end it: its process may still be running.
  unended: boolean
}

// What a run's own record says about where it came from. A workflow run inside Claude Code has no
// start of its own; an engine run does, and its start is the run's, not its first agent's.
export type RunSource = 'workflow' | 'engine'

export interface Run {
  id: string
  source: RunSource
  // The run's own start, when its record has one: an engine run's first line. Null for a workflow run.
  openedAt: number | null
  // How an engine run ended, in its last line's own word: returned, threw, precondition, capped,
  // interrupted, unkept, broke, or one this inbox does not know. Null until it has, and for a workflow run.
  how: string | null
  // Why the engine ended an engine run, in its own words: the reason of its end, when it gave one.
  // Null otherwise, and for a workflow run.
  endedWhy: string | null
  name: string | null
  nameAt: number | null
  state: 'running' | 'ended' | 'unconfirmed'
  status: 'completed' | 'failed' | 'killed' | null
  unconfirmedWhy: 'session ended' | 'no word' | null
  startedAt: number | null
  endedAt: number | null
  lastWordAt: number | null
  asOf: number
  slice: number
  timesFrom: 'hooks' | 'files' | 'both'
  // When the run's session ended, if it has, so a cut can work out the state again.
  sessionEndedAt: number | null
  stops: RunStop[]
  agents: RunAgent[]
}

// How far a run's files have been read: agents whose files are all read, of the agents its journal
// has started so far.
export interface RunReading {
  done: number
  of: number
}

// One attempt of one seat, as an engine run's books close it. Usage is known or it is null, never
// zero for unknown. A price is the vendor's own figure, or null where it reports none.
export interface BookLine {
  agentId: string
  label: string
  vendor: string
  model: string | null
  effort: string | null
  // The seat could read the web (a brief's `--web`: WebFetch and WebSearch). Absent when it could not.
  web?: true
  attempt: number
  task: string | null
  // finished: it ended and said it succeeded. failed: it ended and did not. not started: its process
  // never started. may have run: reserved, and the run ended or stopped with no end for it.
  // running: no end yet in a run still going.
  state: 'finished' | 'failed' | 'not started' | 'may have run' | 'running'
  start: number | null
  end: number | null
  ms: number | null
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number } | null
  costUsd: number | null
  denials: number | null
  // What the call moved its vendor's windows, in points, from the reading before it to the one at its
  // end (#91). `overlapped`: other calls of the vendor out at the same time, so the split is
  // approximate. A window null where it reset between the readings. Null when the journal has none:
  // a journal from before, a call with no reading at its end, or one still running.
  points: BookPoints | null
}

export interface BookPoints {
  fiveHour: number | null
  weekly: number | null
  overlapped: number
}

// One vendor's attempts in the books, added up.
export interface VendorBooks {
  vendor: string
  attempts: number
  // Attempts whose usage was reported, and the four counts over them.
  known: number
  input: number
  cacheWrite: number
  cacheRead: number
  output: number
  // The calls' own points added up; null when none of its calls has any.
  fiveHour: number | null
  weekly: number | null
  // Some call's points were shared with calls out at the same time, some window reset between
  // readings, or some call ended with none: the sum is approximate.
  approximate: boolean
  // What the run's end said the vendor's windows moved, from its first reading to its last; null
  // until the run's end says it, and in a journal from before.
  run: { fiveHour: number | null; weekly: number | null; readings: number; reset: boolean } | null
}

export interface Books {
  lines: BookLine[]
  // Every attempt reserved: what counts against the cap.
  attempts: number
  // Attempts whose usage was reported, and those whose was not.
  known: number
  unknown: number
  // Input, output and cache write over the attempts known. Cache reads apart.
  tokens: number
  cacheRead: number
  // The sum of the prices reported, and how many attempts with usage known reported none.
  costUsd: number | null
  unpriced: number
  denials: number
  // Each vendor's attempts, in the order the vendors first appear.
  vendors: VendorBooks[]
  // When the run's end that says each vendor's windows was written, so a cut before it leaves them out.
  usedAt: number | null
}

// A run as the server answers it: reading is null once every file of it has been read. Books are an
// engine run's, and null for a workflow run.
export type ServedRun = Run & { reading: RunReading | null; books: Books | null }

// One run as a list line shows it. Everything the line shows comes from here.
export interface RunSummary {
  id: string
  name: string | null
  state: Run['state']
  status: Run['status']
  startedAt: number | null
  endedAt: number | null
  lastWordAt: number | null
  agents: number
  // Agents running, in a run that is running. None in a run that ended or whose end is unconfirmed.
  atWork: number
  // Every token billed, the four counts added.
  tokens: number
  // Agents whose check said no.
  noes: number
  // What the records hold for the developer: each agent that returned questions, stopped blocked,
  // marked something for the developer or was refused a command, and each agent that failed or
  // never reported.
  toLookAt: number
}

// What happened since the developer last looked, counted as the inbox would have shown it.
export interface DigestCounts {
  failures: number
  stops: number
  turnsEnded: number
  started: number
  ended: number
}

export interface DigestSession {
  id: string
  title: string
  failures: number
  stops: number
  turnsEnded: number
  started: boolean
  ended: boolean
}

export interface DigestProject extends DigestCounts {
  project: string
  sessions: DigestSession[]
}

export interface Digest {
  since: number | null
  until: number
  // Added up here, so the page never adds anything up itself.
  totals: DigestCounts & { projects: number; sessions: number }
  projects: DigestProject[]
}

// ---------- the room ----------
// What `npm run engine -- room --json` prints, as the page reads it. The engine computes every figure;
// these types only say what is there. A sign-in is a state and a plain step: never a token.
export type RoomSignInState = 'signed in' | 'signed in with user token' | 'signed out' | 'failed' | 'timed out'
export type RoomSource = 'default' | 'limits.json' | 'seat map'
export interface RoomFigure {
  value: number
  source: RoomSource
}
export interface RoomWindow {
  usedPercent: number | null
  // ms since the epoch
  resetsAt: number | null
}
// Claude's figures as the canvas's conversations left them. They have a sign-in of their own, so these are kept
// apart from the runs'. `old`: what is said to a person of figures that are old or not there. `mayStart`:
// what a message would be told now, by these figures and by the runs'.
export interface ConversationsRoom {
  windows: { fiveHour: RoomWindow; weekly: RoomWindow }
  figuresAt: number | null
  ageMinutes: number | null
  old: string | null
  mayStart: { ok: boolean; refusal: string | null }
}
export interface VendorRoom {
  name: string
  signIn: { state: RoomSignInState; step: string | null }
  windows: { fiveHour: RoomWindow; weekly: RoomWindow }
  figuresAt: number | null
  ageMinutes: number | null
  // Where the window figures came from: read live from the account, or what the last call heard.
  source: 'live' | 'last call' | null
  // Claude only; null for Codex.
  conversations: ConversationsRoom | null
  limits: { fiveHour: RoomFigure; weekly: RoomFigure }
  reserves: { fiveHour: RoomFigure; weekly: RoomFigure }
  // Claude only: how old its figures may be, in minutes, before a launch with a Claude seat pings first. 0 never.
  pingAfterMin: RoomFigure | null
  callsOut: number
  mayStart: { ok: boolean; refusal: string | null }
}
export interface RoomReport {
  at: number
  vendors: { claude: VendorRoom; codex: VendorRoom }
  problems: string[]
  dataFolder: { dir: string; why: string }
  limitsFile: { path: string; exists: boolean }
}
// `GET /api/room`: the engine's answer, or that the room is not known and why.
export type RoomAnswer = { known: true; room: RoomReport } | { known: false; reason: string }
// `POST /api/room/set`: the engine's result line, or why not. `key`: it was the pairing key that was refused.
export type RoomSetAnswer = { ok: true; line: string } | { ok: false; error: string; key: boolean }

// ---------- the wire ----------
// What the page is shown of the wire (`wire/README.md`). The wire's own command computes all of it
// (`wire state --page`); the server keeps the answer and copies none of the wire's rules.

// A hand (`claude:<session id>`, `codex:<thread id>`, `human:<name>`) and the short name shown for
// it. The wire's own notices are from hand `wire:wire`, with the handle `the wire`.
export interface Named {
  hand: string
  handle: string
}

export interface WireClaim extends Named {
  id: number
  thing: string
  show: string
  why: string | null
  since: number
  until: number | null
}

// A hand that is here now. `human:` hands are left out: each command makes one for half a minute.
export interface WireHand extends Named {
  vendor: 'claude' | 'codex' | 'human' | 'other'
  project: string | null
  worktree: string | null
  doing: string | null
  claims: WireClaim[]
}

// Turned away: who was, from what, by whom, when last and how often.
export interface WireRefusal extends Named {
  thing: string
  show: string
  by: Named
  at: number
  times: number
  // The claim that caused it, while it stands.
  claim: number | null
}

// An open question to the developer. `here`: the asker is here now.
export interface WireAsk extends Named {
  id: number
  at: number
  text: string
  options: string[]
  here: boolean
}

// An answered question. Named is who asked, `at` when it was answered, `heard` whether the asker has
// been shown the answer. `noTerminal`: the answer is not shown to be the developer's.
export interface WireReply extends Named {
  ask: number
  question: string
  text: string
  at: number
  heard: boolean
  noTerminal?: true
}

export type WireStanding = 'open' | 'heard' | 'answered' | 'done' | 'refused' | 'gone'

export interface WireMessage {
  id: number
  at: number
  from: Named
  // What the sender wrote as the receiver: a handle, `all`, `project:<name>`.
  said: string
  text: string
  blocking: boolean
  re: number | null
  // How many files it points at.
  files: number
  to: (Named & { state: WireStanding; reply: number | null })[]
  // From a command line with no terminal: not shown to be the developer.
  noTerminal?: true
}

// How many of each were left out of the answer for room.
export interface WireMore {
  messages: number
  refusals: number
  asks: number
  answered: number
}

// `GET /api/wire`. `used` false: nothing on this machine has joined the wire, and the page draws
// nothing of it. `at`: when it was read; a kept answer keeps its time while later reads fail.
export type WireAnswer =
  | { known: true; used: boolean; at: number; hands: WireHand[]; claims: WireClaim[]; refusals: WireRefusal[]; asks: WireAsk[]; answered: WireReply[]; messages: WireMessage[]; more: WireMore }
  | { known: false; reason: string }

// The body of `POST /api/wire/answer`.
export interface WireAnswerInput {
  key: string
  ask: number
  text: string
}

// `key`: it was the pairing key that was refused, so the page forgets the one it keeps.
export type WireAnswerResult = { ok: true } | { ok: false; error: string; key: boolean }

// Whether a key is the one a browser was paired with, as the wire says.
export type KeyCheck = (key: string) => Promise<WireAnswerResult>

export interface Wire {
  // Moves when `view` would say something other than it did, times of day aside.
  version(): number
  // What is kept, at once.
  view(): WireAnswer
  // Called while a page is open: reads again when there is something to read.
  tick(): void
  answer(input: WireAnswerInput): Promise<WireAnswerResult>
}

// ---------- a build: where a program stands ----------
// What `atlas programs --json` and `atlas work --json` print (atlas/src/work), written out here because
// the server imports nothing of the atlas. A test holds the two to each other. Every time is in
// milliseconds since 1970.

export type WorkKnown<T> = { known: true; value: T } | { known: false; why: string }

export interface WorkProgramRow {
  project: string
  name: string
  // null when the program cannot be read.
  repo: string | null
  steps: number | null
  // When its current version was written.
  written: number
  trouble: { is: 'unreadable' | 'split'; why: string } | null
}
export interface WorkPrograms {
  at: number
  programs: WorkProgramRow[]
}

export interface WorkPrRef {
  number: number
  url: string
}
// Who a need that does not hold waits on: `merge` another step's pull request, `ruling` or `developer`
// the developer, `pull-request` the step's own finished run, which has none.
export interface WorkBlocker {
  on: 'merge' | 'ruling' | 'developer' | 'pull-request'
  need: string
  text: string
  step?: string
  ruling?: string
  pr?: WorkPrRef
  runId?: string
}
export interface WorkReview {
  why: string
  args: 'same' | 'new' | 'either'
  head: string | null
}
// What GitHub says of an open pull request, for the commit it stands at: what its checks came to (`running`
// beside those that failed: others have not ended), and whether it has conflicts.
export interface WorkStanding {
  head: string | null
  checks: { is: 'passed' | 'running' | 'none' } | { is: 'failed'; failed: { name: string; url: string }[]; running: boolean } | { is: 'not known'; why: string }
  conflicts: 'yes' | 'no' | 'not known'
}
// The conductor's state of a step. `reason` says it in words.
export type WorkEligibility = { step: string; reason: string } & (
  | { kind: 'done'; by: 'merge' | 'said'; pr?: WorkPrRef }
  | { kind: 'waits'; blockers: WorkBlocker[] }
  | { kind: 'ready'; owner: 'conductor' | 'developer' }
  | { kind: 'running'; runId: string }
  | { kind: 'stopped'; runId: string; how: string; asks: string[]; died: boolean; returned: boolean; next: string | null; stopPoint: string | null; isReview?: true; review?: WorkReview; before?: { runId: string; complete: boolean } }
  // `after`: the step's newest run, beside a pull request that cannot be merged, when that run stopped or died.
  | { kind: 'in review'; pr: WorkPrRef; note?: string; standing?: WorkStanding; after?: { runId: string; died: boolean; how: string } }
  | { kind: 'not known'; because: string[]; holdsSlot: boolean; ended?: string }
)

export interface WorkHolding {
  request: string
  branch: string | null
  worktree: string | null
  // The ids of the records that say it, when it was recorded, and their free words.
  records: number[]
  at: number
  words: string
}
// Who says they have a step. It is what somebody said, never proof that anything runs.
export interface WorkOwnership {
  holders: (WorkHolding & { who: string; revisions: string[] })[]
  offers: (WorkHolding & { to: string; by: string; revision: string | null })[]
  trouble: { text: string; records: number[] }[]
  named: { what: 'branch' | 'worktree'; name: string; request: string; open: boolean; records: number[] }[]
  requests: string[]
  released: string[]
  voided: number[]
  notes: string[]
}
export interface WorkPull {
  branch: string
  number: number
  url: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  base: string
  head: string | null
  mergedAt: string | null
  // Whether its branch is another repository's, null where gh did not say.
  fork: boolean | null
}
export interface WorkEngineRun {
  run: string
  folder: string
  is: 'live' | 'ended' | 'died' | 'never began' | 'not known'
  how: string | null
  cameTo: string | null
  why?: string
  review?: { next: 'adjudicate' | 'fresh-review'; why: string | null }
}
export interface WorkProcess {
  seen: 'live' | 'ended' | 'none' | 'not known'
  runs: string[]
  lookedIn: string[]
  text: string
}
export interface WorkTold {
  who: string
  request: string
  says: 'offer' | 'accept'
  records: number[]
  recorded: number
  old: boolean
  about: 'this head' | 'another revision' | 'no revision said' | 'head not known'
}
export interface WorkReason {
  source: 'conductor' | 'pull requests' | 'engine runs' | 'assignments' | 'program'
  text: string
  records?: number[]
}
// `merged` and `done` name a step, `ruled` a ruling.
export interface WorkNeed {
  kind: 'merged' | 'done' | 'ruled'
  name: string
}
// A start as a list of arguments, what the step leaves out, and the folder it is worked in.
export interface WorkLaunch {
  args: string[]
  missing: { what: string; hole: string }[]
  then: 'push' | 'pr' | null
  place: { repo: string; branch: string; base: string; at: string }
}
export interface WorkStep {
  step: string
  kind: 'wave' | 'session' | 'you'
  change: { kind: 'change'; project: string; change: string; revision?: string }
  // As the program has them: what the step is, what it needs, the vendor of a session and the cap.
  what: string | null
  needs: WorkNeed[]
  on: 'claude' | 'codex' | null
  cap: number | null
  branch: string | null
  // The start it would have, whatever is against it now; null for a `you` step. Whether it may start is `dispatch` alone.
  launch: WorkLaunch | null
  // The newest head known of its branch.
  revision: WorkKnown<{ id: string; pull: number; state: 'OPEN' | 'CLOSED' | 'MERGED'; url: string }>
  eligibility: WorkEligibility
  // Of a step in review: what its runs left open beside the pull request, and that this is not known of one. Or null.
  unsettled: string | null
  unsure: string | null
  ownership: WorkKnown<WorkOwnership>
  evidence: { pulls: WorkKnown<WorkPull[]>; runs: WorkKnown<WorkEngineRun[]> }
  process: WorkProcess
  freshness: { records: number; pulls: number; runs: number; statements: WorkTold[] }
  // `again`: only its newest run, which died, keeps it from being clear, and this is the launch it would have.
  dispatch: { answer: 'clear'; reasons: []; command: string; launch: WorkLaunch } | { answer: 'withheld'; reasons: WorkReason[]; again?: { run: string; launch: WorkLaunch } }
  // Its pull request mended, where that is red. `on`: who does it, null where the person is to say. `run`: the step's newest run.
  // `commands`: what settles a branch that is not at the commit of its pull request.
  mend: { answer: 'clear'; on: 'claude' | 'codex' | null; pull: number; standing: WorkStanding; run: string | null; place: WorkLaunch['place'] } | { answer: 'withheld'; reasons: WorkReason[]; commands: string[] } | null
  // Its branch reviewed, where a wave is complete. `on`: who reviews, where the step names one. `builds`: who it says builds
  // it. `pull`: its red pull request, which the push updates. `head`: the commit that is read, the one that pull request
  // stands at. `commands`: free ones, each with what it is for after a `#`.
  review: { answer: 'clear'; command: string; launch: WorkLaunch; on: 'claude' | 'codex' | null; builds: 'claude' | 'codex' | null; pull: { number: number; head: string } | null; head: string; run: string } | { answer: 'withheld'; reasons: WorkReason[]; commands: string[] } | null
}
// One thing that waits on the developer. `red`: a pull request that cannot be merged as it stands. `commands` are the lines `conduct status` prints for it.
export interface WorkWaiting {
  kind: 'red' | 'merge' | 'answer' | 'look' | 'pull-request' | 'you' | 'ruling'
  step: string | null
  ruling: string | null
  text: string
  asks: string[]
  runId: string | null
  pull: WorkPrRef | null
  commands: string[]
}
export interface WorkSource {
  source: 'records' | 'pull requests' | 'engine runs'
  at: number
  known: boolean
  cut: boolean
  why?: string
}
export interface WorkView {
  project: string
  program: string
  // The branch that the steps' pull requests are to be merged into, and the one that the engine opens them into: origin's
  // default, null where that is not known.
  base: string
  into: string | null
  // The id of the program's record: another one is another version of the program.
  version: number
  at: number
  // A statement older than this is marked old.
  oldAfter: number
  sources: WorkSource[]
  // What is wrong with the program as a whole.
  problems: WorkReason[]
  atOnce: number
  room: number
  // The places of `atOnce` that nothing takes, ready steps or none.
  free: number
  // In the program's own order.
  steps: WorkStep[]
  // In the conductor's order. `unsure`: why more may wait. Only with both empty does nothing wait.
  waiting: { items: WorkWaiting[]; unsure: WorkReason[] }
}

// What the server answers. `at`: when the facts were read, by this server, as the read began. `failed`:
// a later read that did not work, beside the last answer that did.
export interface WorkFailed {
  at: number
  reason: string
}
export type WorkProgramsAnswer = { known: true; at: number; programs: WorkProgramRow[]; failed: WorkFailed | null } | { known: false; at: number; reason: string }
export type WorkProgramAnswer = { known: true; at: number; view: WorkView; failed: WorkFailed | null } | { known: false; at: number; reason: string }

export interface Work {
  programs(): Promise<WorkProgramsAnswer>
  program(project: string, name: string, fresh: boolean): Promise<WorkProgramAnswer>
}

// ---------- start, answer, stop, done and rule, from the page ----------

// What a run left to be ruled on (left.ts). `decide`: what its stop takes decisions on, all of them or none.
// `others`: what it left beside those, only shown, with how many `more`. `problem`: its own words for why it
// stopped. `asIs`: a review may be made again with the args it has, null for what is no review. `severity` only where it was said.
export interface LeftItem {
  id: string
  text: string
  severity: string | null
}
export type RunLeft = { known: true; decide: LeftItem[]; others: LeftItem[]; more: number; problem: string | null; asIs: boolean | null } | { known: false; why: string }

export interface GoDecision {
  item: string
  decision: 'fix' | 'stands' | 'verified'
  reason: string
}
// How a run is gone on from: as it is, with an answer to its question, or with a decision on each finding
// it left. Which of them is the run's own is `runWaits` in go.ts.
// `push`: when it is complete, push its branch and open a pull request: of a wave, once a review approves it. `of`: the
// step it is a run of, where the page has it, so that the look can say which pull request that goes to.
export type GoStep = { project: string; program: string; id: string }
export type GoRun = { run: string; cap?: number; push?: true; of?: GoStep } | { run: string; answer: string; cap?: number; push?: true; of?: GoStep } | { run: string; decisions: GoDecision[]; cap?: number; push?: true; of?: GoStep }
// What is to be looked at: a step to start, or a run to go on from. `on` and `cap` only where the step names
// none; `push`: when it is complete, push it and open a pull request; `after`: the step's newest run, which
// died, when the step is to be started again. `mend`, with `on` at most: the step's red pull request is mended.
// `review`, with `on` at most: its branch is reviewed.
export type GoWhat = { step: GoStep; on?: 'claude' | 'codex'; cap?: number; push?: boolean; after?: string; mend?: true; review?: true } | GoRun

// Where what is pushed for a step goes, as it was when the look was made. `base`: the branch that the step's pull request is
// to be merged into. `into`: the one that the engine opens it into, origin's default, null where that is not known.
// `pull`: the step's own pull request that is open into `base`, by its number and the commit it stands at, or null where
// none is. Left out: not known. `other`: the same of the one into `into`, where that is another branch.
export interface GoDest {
  base: string
  into: string | null
  pull?: { number: number; head: string | null } | null
  other?: { number: number; head: string | null } | null
}

// The launch as the engine would make it, in the engine's words. `folder`: whether the step's folder was
// made for it, and from what; null for a run, which goes on where it was.
export interface GoLook {
  title: string
  repo: string
  branch: string | null
  head: string | null
  cap: number
  follows: { run: string; answered: number } | null
  then: string | null
  wait: boolean
  seats: string[]
  problems: string[]
  notes: string[]
  notChecked: string[]
  // Whether each vendor with a seat has room now, whatever `wait` says. `until`: when its window opens, if known.
  room: { vendor: 'claude' | 'codex'; ok: boolean; why: string | null; until: number | null }[]
  folder: { made: boolean; from: string | null } | null
  // The whole brief, where it was made for this look: with the logs that are in it, which are somebody else's words.
  brief?: string
  // Left out for a run whose step was not named or is not known to have it.
  dest?: GoDest
}

// `key`: it was the pairing key that was refused.
export type GoRefused = { ok: false; error: string; key: boolean }
// `ticket`: what starts this very launch, once, within ten minutes. Null when there is a problem.
// `asks`: it was refused only since the person is to say who reviews: the engine cannot tell who built.
export type GoLookAnswer = { ok: true; look: GoLook; ticket: string | null } | (GoRefused & { asks?: 'on' })
// `began`: what is known of the engine when there is no run to name. 'no': it was not started. 'ended': it
// was, and ended with no run, `error` having its own words. 'not known': it is still on its way.
export type GoStartAnswer = { ok: true; run: string } | (GoRefused & { began: 'no' | 'ended' | 'not known' })
export type GoActAnswer = { ok: true; line: string } | GoRefused

// ---------- run until it needs me ----------
// One yes to several steps of a build: each is started when it becomes clear, until something is the person's to
// decide. The rules are in ahead.ts. `on`, `cap` and `push` as in GoWhat, only where the step names none.
export interface AheadStep {
  id: string
  on?: 'claude' | 'codex'
  cap?: number
  push?: boolean
}
// `cap`: the most paid calls for all of them together. `hours`: after so many nothing is started.
export interface AheadWhat {
  project: string
  program: string
  steps: AheadStep[]
  cap: number
  hours: number
}
// A step as the yes covers it: the vendor of a brief, the cap of its run with that of the review after it, the
// small calls that may come first beside it (`small`), what both make (`most`), what is done once it is complete,
// who is paid in the engine's words, and the file that says what is to be done.
export interface AheadCovers {
  step: string
  on: 'claude' | 'codex' | null
  cap: number
  small: number
  most: number
  then: 'push' | 'pr' | null
  seats: string[]
  file: string
}
// `left`: what was asked and is not covered, and why. `sure`: how many steps the cap covers whatever they take,
// and `all`: what all of them can take. `until`: the end, were the yes to come now; after it the end itself.
export interface AheadLook {
  steps: AheadCovers[]
  left: { step: string; why: string }[]
  cap: number
  hours: number
  until: number
  sure: number
  all: number
}
export type AheadLookAnswer = { ok: true; look: AheadLook; ticket: string } | GoRefused
// `spent`: what it paid for once its engine has ended, null while it is out or where that cannot be read. Then
// `most` counts.
export interface AheadStarted {
  step: string
  run: string | null
  at: number
  most: number
  spent: number | null
  out: boolean
  // When its engine ended, null while it is out. A pull request it was to open may show a little after that.
  ended: number | null
}
export interface Ahead {
  project: string
  program: string
  asked: AheadStep[]
  look: AheadLook
  at: number
  live: boolean
  started: AheadStarted[]
  // What it waits for, and since when where a step stands could not be read. Only while it is live.
  waits: string[]
  unknown: { since: number; why: string } | null
  // `time`: its hours were over. `you`: the person ended it. `restart`: a start of the inbox did.
  ended: { at: number; how: 'done' | 'time' | 'stop' | 'you' | 'restart'; step: string | null; why: string } | null
  // The steps not done when it last looked.
  left: string[]
  // Only while it is live in another inbox over the same data folder: that one's port, where it is known.
  other: { port: number | null } | null
}

export interface Go {
  look(input: { key: string; what: GoWhat }): Promise<GoLookAnswer>
  start(input: { key: string; ticket: string }): Promise<GoStartAnswer>
  stop(input: { key: string; run: string }): Promise<GoActAnswer>
  // What a run that died left, as the engine says it; with `release`, its checkout is given back.
  clear(input: { key: string; run: string; release: boolean }): Promise<GoActAnswer>
  done(input: { key: string; project: string; program: string; step: string }): Promise<GoActAnswer>
  rule(input: { key: string; project: string; program: string; ruling: string; text: string }): Promise<GoActAnswer>
}

// ---------- a plan goes in, from the page ----------

// What the page names: the plan's file by its full path, the program, and what `conduct plan` takes besides, as
// it was typed. One that is left out is the conductor's to fill in.
export interface PlanWhat {
  file: string
  program: string
  repo?: string
  base?: string
  atOnce?: string
}
// `kept`: a step of the program that no row of the plan names.
export interface PlanStep {
  id: string
  kind: string
  is: 'new' | 'changed' | 'same' | 'kept'
  needs: string[]
  branch: string | null
  on: string | null
  cap: number | null
  // What comes after a step that is done; null: nothing is pushed.
  then: 'push' | 'pr' | null
  // A `you` step's words, where it has some.
  what: string | null
}
// What `conduct plan --show --json` says would be kept. `writes`: which of the two records would get a new
// version. `digest`: what Keep is held to.
export interface PlanLook {
  name: string
  project: string
  repo: string
  base: string
  atOnce: number
  plan: string
  writes: { program: boolean; plan: boolean }
  steps: PlanStep[]
  changes: string[]
  notes: string[]
  digest: string
}
// A table for a plan that has none, to copy into it, and what is to be looked at in it.
export interface PlanDraft {
  says: string[]
  text: string
}
// `look` is null when there are problems.
export type PlanLookAnswer = { ok: true; look: PlanLook | null; problems: string[]; draft: PlanDraft | null } | GoRefused
export type PlanKeepAnswer = { ok: true; project: string; name: string } | (GoRefused & { kept: 'no' | 'not known' })

export interface PlanIn {
  look(input: { key: string } & PlanWhat): Promise<PlanLookAnswer>
  keep(input: { key: string; digest: string } & PlanWhat): Promise<PlanKeepAnswer>
}
