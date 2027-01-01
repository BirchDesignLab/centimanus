// A JUnit report, read as data that somebody else's code wrote. Pure: a text in, its tests out. It reads
// what `node --test`, pytest and vitest write and no more: whatever it does not know (a doctype, an entity
// of its own, another element, another encoding, a report that breaks off) is no report, never a guess.

// `faults`: its <failure> and <error> elements. `message`: the attribute alone, null when there is none.
export type Entry = {
  name: string
  classname: string | null
  file: string | null
  suite: string | null // the name of the suite it is right in
  skipped: boolean
  faults: Array<{ error: boolean; message: string | null }>
}

export class NotAReport extends Error {}

function no(why: string): never {
  throw new NotAReport(why)
}

const DEEPEST = 50
// Where a report begins in what a command printed around it.
const START = /<\?xml|<testsuites?(?=[\s/>])/
const TOP = ['testsuites', 'testsuite']
// What may stand in what. An element that is not named here is not known. Those with an empty list hold text.
const HOLDS: Record<string, string[]> = {
  testsuites: ['testsuite', 'testcase', 'properties', 'system-out', 'system-err'],
  testsuite: ['testsuite', 'testcase', 'properties', 'system-out', 'system-err'],
  testcase: ['failure', 'error', 'skipped', 'properties', 'system-out', 'system-err'],
  properties: ['property'],
  property: [],
  failure: [],
  error: [],
  skipped: [],
  'system-out': [],
  'system-err': [],
}
// What a runner may say of a test that ran and has no failure. Another word beside no failure is not a pass.
const PASSED = ['passed', 'pass', 'success', 'ok']
const RAN = ['run', 'completed', ...PASSED]

const NAMED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }
function decode(text: string): string {
  return text.replace(/&(?:([A-Za-z]{2,4}|#\d{1,7}|#x[0-9A-Fa-f]{1,6});)?/g, (_, ref: string | undefined) => {
    const named = ref === undefined ? undefined : NAMED[ref]
    if (named !== undefined) return named
    const code = ref?.startsWith('#x') ? parseInt(ref.slice(2), 16) : ref?.startsWith('#') ? Number(ref.slice(1)) : 0
    if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return no('it has an entity that is not known')
    return String.fromCodePoint(code)
  })
}

/** The tests of a report. `among`: it stands in what a command printed, with other text before and after. */
export function readJunit(whole: string, among = false): Entry[] {
  const text = whole.replace(/^\uFEFF/, '')
  if (text.includes('\0')) no('it is not UTF-8 text')
  let at = 0
  const take = (re: RegExp): RegExpExecArray | null => {
    re.lastIndex = at
    const got = re.exec(text)
    if (got) at = re.lastIndex
    return got
  }
  // Up to `end`, which must come.
  const upTo = (end: string): string => {
    const to = text.indexOf(end, at)
    if (to < 0) no('it breaks off')
    const got = text.slice(at, to)
    at = to + end.length
    return got
  }
  if (among) {
    at = text.search(START)
    if (at < 0) no('no report was printed')
  }
  if (take(/<\?xml(?=\s)/y)) {
    const encoding = /\sencoding\s*=\s*["']([^"']*)["']/.exec(upTo('?>'))?.[1]
    if (encoding !== undefined && !/^(?:utf-?8|us-ascii)$/i.test(encoding)) no(`its encoding is ${JSON.stringify(encoding.slice(0, 40))}, not UTF-8`)
  }

  const out: Entry[] = []
  const open: Array<{ tag: string; name: string | null }> = []
  let entry: Entry | null = null
  // What the open test says of itself that is no pass. It must then show a failure, or that it was skipped.
  let odd: string | null = null
  let passed: string | null = null // and what it says that is one: it may then show none
  const testOver = (): void => {
    if (entry && odd !== null && !entry.skipped && !entry.faults.length) no(`a test in it says ${JSON.stringify(odd.slice(0, 40))} and shows no failure`)
    if (entry?.faults.length && passed !== null) no(`a test in it says ${JSON.stringify(passed)} and shows a failure`)
    entry = null
  }
  let root = false
  const ATTRIBUTE = /\s+([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y
  while (at < text.length && !(root && !open.length && among)) {
    const inside = open.at(-1)
    if (text[at] !== '<') {
      const next = text.indexOf('<', at)
      const said = decode(text.slice(at, next < 0 ? text.length : next))
      if (said.trim() && (!inside || (HOLDS[inside.tag] as string[]).length)) no('it has text where a report has none')
      at = next < 0 ? text.length : next
    } else if (take(/<!--/y)) upTo('-->')
    else if (take(/<!\[CDATA\[/y)) {
      const said = upTo(']]>')
      if (!inside || (said.trim() && (HOLDS[inside.tag] as string[]).length)) no('it has text where a report has none')
    } else if (take(/<\//y)) {
      const tag = take(/([\w-]+)\s*>/y)?.[1]
      if (!inside || tag !== inside.tag) no(tag === undefined ? 'it breaks off' : 'its elements do not close in order')
      open.pop()
      if (tag === 'testcase') testOver()
    } else {
      const tag = take(/<([A-Za-z][\w:.-]*)/y)?.[1]
      if (tag === undefined) return no(text.startsWith('<!', at) ? 'it has a doctype' : 'it has markup that is not known')
      if (!(inside ? (HOLDS[inside.tag] as string[]) : root ? [] : TOP).includes(tag)) no(`it has a <${tag.slice(0, 40)}> where that is not known`)
      root = true
      const has = new Map<string, string>()
      for (let a = take(ATTRIBUTE); a; a = take(ATTRIBUTE)) {
        if (has.has(a[1] as string)) no('an element has one attribute twice')
        has.set(a[1] as string, decode(a[2] ?? a[3] ?? ''))
      }
      const end = take(/\s*(\/?)>/y)
      if (!end) return no(/^\s*$/.test(text.slice(at, at + 100)) ? 'it breaks off' : 'an element of it cannot be read')
      if (tag === 'testcase') {
        const name = has.get('name')
        if (name === undefined) return no('a test in it has no name')
        entry = { name, classname: has.get('classname') ?? null, file: has.get('file') ?? null, suite: inside?.name ?? null, skipped: false, faults: [] }
        const says = [has.get('status'), has.get('result')].filter((w) => w !== undefined)
        odd = says.find((w) => !RAN.includes(w.toLowerCase())) ?? has.get('failure') ?? null
        passed = says.find((w) => PASSED.includes(w.toLowerCase())) ?? null
        out.push(entry)
      } else if (tag === 'skipped' && entry) entry.skipped = true
      else if ((tag === 'failure' || tag === 'error') && entry) entry.faults.push({ error: tag === 'error', message: has.get('message') ?? null })
      if (end[1]) {
        if (tag === 'testcase') testOver()
      } else open.push({ tag, name: has.get('name') ?? null })
      if (open.length > DEEPEST) no('it is too deep')
    }
  }
  if (!root || open.length) no(root ? 'it breaks off' : 'it is empty')
  if (among && START.test(text.slice(at))) no('more than one report was printed')
  return out
}
