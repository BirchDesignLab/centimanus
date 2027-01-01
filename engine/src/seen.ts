// What a seat that may not see the sealed checks is known to have come across: its raw events are searched for
// them. Pure: texts in, an answer out. It can only ever say that no access was seen. Nothing stops a seat from
// reading a file in a way that its events do not show.
//
// The search is held to a control: it must find lines of files that the seat was free to open, in what its tools
// gave back. When it finds none it is blind here (another form of the events, nothing printed), and the answer
// is "not known".

import path from 'node:path'

// A line counts from this many letters and digits on, all else left out, so that how it was printed (line
// numbers, indents, quotes, slashes before them) makes no difference.
const SHORTEST = 24
// So many lines and more are no chance.
const SEEN_FROM = 3
// A line that only brings something in says nothing: two people who test one thing bring in the same.
const QUOTED = '([\'"])[^\'"]*\\1'
const IMPORTS = [
  `(?:(?:import|export)\\s[^'"();=]*|\\}\\s*)\\bfrom\\s*${QUOTED}(?:\\s*with\\s*\\{[^{}]*\\})?`, `import\\s*${QUOTED}`, `(?:(?:const|let|var)\\s[\\w$\\s{},:]+=\\s*)?require\\(\\s*${QUOTED}\\s*\\)(?:\\.\\w+)?`,
  'import\\s+[\\w.]+(?:\\s+as\\s+\\w+)?(?:\\s*,\\s*[\\w.]+(?:\\s+as\\s+\\w+)?)*', 'from\\s+[\\w.]+\\s+import\\s[\\w\\s,*()]+',
].map((re) => new RegExp(`^${re}\\s*;?$`))
const onlyImports = (line: string): boolean => IMPORTS.some((re) => re.test(line.trim()))

export type Text = { path: string; text: string }
export type SeenOptions = {
  events: string[] // the lines of each call's raw events, in order
  sealed: Text[]
  // The files of the base, each text by itself. A sealed line that is one of theirs says nothing.
  base: Iterable<string>
  // What the seat was told on purpose: the contract, a failed check's words. What is in there says nothing.
  told: string[]
  free: Iterable<string> // the texts of files it was free to open
  // The folder that the checks are in. `but`: what is in it that the seat's own folder leads to, `.git` and
  // `node_modules` for two. `from`: the seat's own folder, from which the other one can be named as well.
  place: { folder: string; but: string[]; from?: string }
  runId: string
}
export type Seen = {
  word: 'seen' | 'could be chance' | 'no access was seen' | 'not known'
  // `event`: which line of `events`, from 0.
  named: Array<{ what: 'the folder' | 'the run' | 'a file'; text: string; event: number }>
  lines: Array<{ path: string; line: number; text: string; event: number }>
  bare: number[] // the events that have the folder's own path and nothing in it: `git worktree list` gives it
  control: number // how many lines of files it was free to open the same search found
}

const squeeze = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
const escaped = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')

// Every text in an event, also in JSON that is a text itself. `back`: only what a tool gave back, by the names
// that Codex (`aggregated_output`) and Claude (`tool_use_result`, and `content` of a `tool_result`) have for it.
// A line that is no JSON, half a one for instance, is a text as it is.
function textsOf(line: string, back: boolean): string[] {
  const out: string[] = []
  const walk = (v: unknown, inside: boolean, deep: number): void => {
    if (typeof v === 'string') {
      if (inside) out.push(v)
      if (deep > 0 && /^\s*[{["]/.test(v)) {
        try {
          walk(JSON.parse(v), inside, deep - 1)
        } catch {
          // A text that only looks like it.
        }
      }
    } else if (Array.isArray(v)) for (const x of v) walk(x, inside, deep)
    else if (v !== null && typeof v === 'object') {
      const result = (v as { type?: unknown }).type === 'tool_result'
      for (const [k, x] of Object.entries(v)) {
        if (!back) out.push(k)
        walk(x, inside || k === 'aggregated_output' || k === 'tool_use_result' || (result && k === 'content'), deep)
      }
    }
  }
  try {
    walk(JSON.parse(line), !back, 3)
  } catch {
    if (!back) out.push(line)
  }
  return out
}

// Finds lines in texts, each read once however many lines there are: by their first letters.
function finder(lines: Iterable<string>): (text: string) => Set<string> {
  const by = new Map<string, string[]>()
  for (const l of new Set(lines)) {
    const key = l.slice(0, SHORTEST)
    by.set(key, [...(by.get(key) ?? []), l])
  }
  return (text) => {
    const found = new Set<string>()
    for (let i = 0; i + SHORTEST <= text.length; i++) {
      for (const l of by.get(text.slice(i, i + SHORTEST)) ?? []) if (text.startsWith(l, i)) found.add(l)
    }
    return found
  }
}

const linesOf = (text: string): string[] => text.split(/\r\n|\r|\n/)

// The folder in each way it is written: either slash, doubled or not, and a drive as `C:`, `/c` or `/mnt/c`, or as
// it is named from the seat's own. Not a longer name that begins with it. `into`: a path of something in it, but for
// what is left out. `bare`: only the folder itself.
const SLASH = '[\\\\/]+(?:\\.[\\\\/]+)*'
const PATH_CHAR = '[^\\s"\'`<>|&;,)\\]}]'
type Ways = { into: RegExp; bare: RegExp }
function waysOf(place: SeenOptions['place']): { whole: Ways; from: Ways | null } {
  const parts = place.folder.split(/[\\/]+/).filter(Boolean)
  const drive = /^([a-z]):$/i.exec(parts[0] ?? '')?.[1]
  const rest = parts.slice(drive ? 1 : 0).map(escaped)
  if (!rest.length) throw new Error(`this folder is a root, and cannot be looked for: ${place.folder}`)
  const start = drive ? `(?:${drive}:|${SLASH}(?:(?:mnt|cygdrive)${SLASH})?${drive})${SLASH}` : SLASH
  const but = place.but.length ? `(?!${SLASH}(?:${place.but.map((b) => b.split(/[\\/]+/).filter(Boolean).map(escaped).join(SLASH)).join('|')})(?![\\w-]|\\.\\w))` : ''
  const more = `${SLASH}(?!\\.+(?![\\w.-]))(?![\\\\/])(?=${PATH_CHAR})`
  const ways = (folder: string): Ways => ({ into: new RegExp(`(?<![\\w.-])${folder}${but}${more}${PATH_CHAR}*`, 'gi'), bare: new RegExp(`(?<![\\w.-])${folder}(?![\\w-]|\\.\\w)(?!${more})`, 'gi') })
  const named = place.from === undefined ? [] : path.relative(place.from, place.folder).split(/[\\/]+/)
  return { whole: ways(`${start}${rest.join(SLASH)}`), from: named[0] === '..' && named.at(-1) !== '..' ? ways(named.map(escaped).join(SLASH)) : null }
}

/** Whether these events show that the seat came across the sealed checks. */
export function seen(o: SeenOptions): Seen {
  const names: Array<{ what: Seen['named'][number]['what']; text: string; re: RegExp }> = [
    { what: 'the run', text: o.runId, re: new RegExp(escaped(o.runId), 'i') },
    ...o.sealed.map((f) => ({ what: 'a file' as const, text: f.path, re: new RegExp(`(?<![\\w.-])${escaped(f.path.split('/').at(-1) as string)}(?![\\w-]|\\.\\w)`, 'i') })),
  ]
  const where = new Map<string, { path: string; line: number; text: string }>()
  for (const f of o.sealed) {
    for (const [i, text] of linesOf(f.text).entries()) {
      const key = squeeze(text)
      if (key.length >= SHORTEST && !where.has(key) && !onlyImports(text)) where.set(key, { path: f.path, line: i + 1, text: text.trim().slice(0, 200) })
    }
  }
  for (const text of o.base) for (const l of linesOf(text)) where.delete(squeeze(l))
  const told = o.told.map(squeeze)
  for (const key of where.keys()) if (told.some((t) => t.includes(key))) where.delete(key)

  const freeTexts = [...o.free]
  const free = new Set<string>()
  for (const text of freeTexts) for (const l of linesOf(text)) if (squeeze(l).length >= SHORTEST) free.add(squeeze(l))

  const [sealedIn, freeIn] = [finder(where.keys()), finder(free)]
  const named: Seen['named'] = []
  const bare = new Set<number>()
  const { whole, from } = waysOf(o.place)
  // As it is named from the seat's own folder it can also be a path of the project's own: that one says nothing.
  const ofProject = (text: string): boolean => [...freeTexts, ...o.told].some((t) => t.includes(text))
  const hits = (text: string, way: 'into' | 'bare'): string[] => [...(text.match(whole[way]) ?? []), ...(from ? text.match(from[way]) ?? [] : []).filter((m) => !ofProject(m))]
  const lines: Seen['lines'] = []
  const control = new Set<string>()
  for (const [event, line] of o.events.entries()) {
    for (const text of textsOf(line, false)) {
      const into = hits(text, 'into')[0]
      if (into !== undefined && !named.some((x) => x.what === 'the folder')) named.push({ what: 'the folder', text: into.slice(0, 200), event })
      if (hits(text, 'bare').length) bare.add(event)
      for (const n of names) if (n.re.test(text) && !named.some((x) => x.what === n.what && x.text === n.text)) named.push({ what: n.what, text: n.text, event })
      for (const key of sealedIn(squeeze(text))) {
        const from = where.get(key)
        if (from) lines.push({ ...from, event })
        where.delete(key) // told once, where it came first
      }
    }
    for (const text of textsOf(line, true)) for (const key of freeIn(squeeze(text))) control.add(key)
  }
  const word = named.length || lines.length >= SEEN_FROM ? 'seen' : control.size === 0 ? 'not known' : lines.length ? 'could be chance' : 'no access was seen'
  return { word, named, lines, bare: [...bare], control: control.size }
}
