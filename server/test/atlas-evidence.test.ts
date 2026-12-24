// An imported report as the page holds it: made by the real comparison, checked whole, and asked
// what is saved, what is newer, what is not known and what waits on a person.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keyOf, parseKey } from '../../atlas/src/ids.ts'
import type { Ref } from '../../atlas/src/ids.ts'
import { go, here, linkOf, look, overview, resume, start } from '../../atlas/src/nav/index.ts'
import { AT, HEAD, LATER, NEXT, after, alone, away, before, changeKey, evidence, hold, jobIn, pr, readingOf, runAt, second, sinceOf, slow, work } from '../../atlas/test/since/example.ts'
import { first } from '../../atlas/test/evidence/example.ts'
import { known } from '../../conductor/src/known.ts'
import { about, beside, came, isReport, isThere, leftAt, markers, named, nameOf, opened, parts, placeLeft, readings, returned, roleOf, runOf, said, toReport, ways } from '../../web/src/atlas/evidence.ts'
import type { Report } from '../../web/src/atlas/evidence.ts'
import { decode, encode, fromReport, initial, isExample, within } from '../../web/src/atlas/workspace.ts'

type Loose = Record<string, any>
const source = sinceOf(before, after, away())
const raw = (of: unknown = source): Loose => JSON.parse(JSON.stringify(of)) as Loose
const read = (v: unknown): Report => { const got = toReport(v); return got.ok ? got.report : assert.fail(got.why) }
const why = (change: (r: Loose) => void): string => { const r = raw(); change(r); const got = toReport(r); return got.ok ? 'it was read' : got.why }
const report = read(raw())
const at = (key: string): Ref => parseKey(key) ?? assert.fail(key)
const texts = (r: Report, ref: Ref) => Object.fromEntries(about(r, ref).map(s => [s.id, s.items.map(i => i.text)]))

test('a report of the real comparison is held whole, each entry under what it is', () => {
  assert.ok(isReport(raw()))
  const all = texts(report, { kind: 'project', project: report.project })
  for (const [id, entries] of [['decisions', source.decisions], ['unknowns', source.unknowns], ['changes', source.changes], ['next', source.next], ['clear', source.independent.clear]] as const) {
    assert.ok(entries.length > 0, id)
    assert.deepEqual(all[id], entries.map(e => e.text), id)
  }
  assert.equal(report.extent, source.extent)
  assert.deepEqual(read(JSON.parse(JSON.stringify(report))), report, 'what is kept is read again as it is')
})

test('the saved result, a newer one of the same commit and one of another commit are told apart', () => {
  const saved = roleOf(report, keyOf(slow))
  assert.ok(saved.is === 'saved' && saved.subject?.then?.conclusion === 'failure')
  const newer = saved.subject.newer
  assert.deepEqual(newer.map(n => [n.covers, n.revision]), [['another revision', NEXT], ['the same revision', HEAD]])
  for (const n of newer) {
    const role = roleOf(report, n.job?.ref ?? n.run)
    assert.ok(role.is === 'newer' && role.newer === n && role.of === saved.subject)
    assert.equal(roleOf(report, n.run).is, 'newer', 'and the run it is of')
    assert.ok(n.cannotTell.length > 0)
  }
  assert.equal(roleOf(report, changeKey('docs')).is, 'read')
  assert.equal(nameOf(report, slow), 'slow')
  assert.equal(nameOf(report, second.ref), 'Run 700 · attempt 2')
  assert.equal(nameOf(report, at(changeKey('receipt'))), 'receipt')
})

const place = (ref: Ref, selection: Ref | null = null) => overview(look(go(start({ kind: 'project', project: 'lab' }), ref), { selection }))
const since = (b: Parameters<typeof sinceOf>[0], a: Parameters<typeof sinceOf>[1], nav?: Parameters<typeof sinceOf>[2]) => read(JSON.parse(JSON.stringify(sinceOf(b, a, nav))))
const writers = at(changeKey('writers')), docs = at(changeKey('docs'))

test('what is newer says whether the result ran again, and is no result where the source has none to match', () => {
  const said = (jobs: Parameters<typeof runAt>[4]) => {
    const n = since(before, { ...after, evidence: [readingOf(NEXT, [runAt(NEXT, '701', 1, '2026-12-10T14:00:00Z', jobs, { conclusion: 'success' })])] }, away()).back!.subjects[0]!.newer[0]!
    return [beside(n, slow), n.text] as const
  }
  assert.deepEqual(said([['slow', 'success']])[0], { tag: 'Newer · another revision', is: 'success', run: null })
  // The run came to success each time. The result that was saved did not.
  for (const jobs of [[['quick', 'success']], [['slow', 'skipped', 'not started'], ['quick', 'success']], [['slow', 'failure'], ['slow', 'success']]] as Parameters<typeof runAt>[4][]) {
    const [b, text] = said(jobs)
    assert.deepEqual(b, { tag: 'Newer run · another revision', is: 'no result to put beside it', run: 'success' })
    assert.match(text, /Looked for by its name alone/)
  }
  assert.equal(said([['slow', 'success', 'not known']])[0].is, 'success, whether it ran there is not known')
  const quick = since(before, after, away(jobIn(first, 'quick').ref)).back!.subjects[0]!.newer.find(n => n.covers === 'the same revision')!
  assert.deepEqual(beside(quick, slow), { tag: 'Listed again · the same revision', is: 'success, from an earlier attempt', run: null })
  assert.deepEqual(beside(quick, runOf(slow)!), { tag: 'Newer · the same revision', is: came(quick.outcome), run: null }, 'of a run left, the run is what is newer')
})

test('a place in one change with a selection in another is read, and each keeps its own head', () => {
  const heads = { ...after, work: known(work({ at: LATER, prs: [hold, pr(2, 'writers', NEXT), pr(3, 'docs', '4'.repeat(40))] })) }
  const r = since(before, heads, place(docs, slow))
  assert.equal(r.back!.head!.now, '4'.repeat(40))
  assert.deepEqual(r.back!.subjects.flatMap(s => s.newer.map(n => n.head)), ['yes', 'no'])
})

test('what was left and what was picked there are told apart, and neither is lost', () => {
  const r = since(before, after, place(docs, slow)), left = leftAt(r)!
  assert.deepEqual([left.ref, left.subject, left.picked!.ref, left.picked!.subject!.then!.conclusion], [docs, null, slow, 'failure'])
  assert.deepEqual([leftAt(report)!.ref, leftAt(report)!.subject!.name, leftAt(report)!.picked], [slow, 'slow', null], 'picking the place itself is no second thing')
  assert.deepEqual(leftAt(since(before, after, place(writers, docs)))!.picked, { ref: docs, subject: null })
  assert.equal(leftAt(since(before, after, look(start({ kind: 'project', project: 'lab' }), { viewport: { x: 5, y: 5, zoom: 2 } }))), null, 'the whole map is no place to return to')
  // Something picked on the whole map is one, with the map as it was.
  const over = since(before, after, look(start({ kind: 'project', project: 'lab' }), { selection: slow, viewport: { x: 5, y: 5, zoom: 2 } }))
  assert.deepEqual([leftAt(over)!.ref.kind, leftAt(over)!.picked!.ref, leftAt(over)!.picked!.subject!.name], ['project', slow, 'slow'])
  const away2 = go(opened(over), second.ref), home = returned(over, away2)
  assert.ok(!isThere(over, away2) && isThere(over, home))
  assert.deepEqual(here(home).viewport, { x: 5, y: 5, zoom: 2 })
})

test('the latest reading is the latest by its time, not by which observation holds it', () => {
  const job = { ...jobIn(first, 'slow'), status: 'in_progress', conclusion: null, completedAt: null }
  const running = { ...alone, status: 'in_progress', conclusion: null, jobs: known({ complete: false, why: 'goes on', total: 3, jobs: [job] }) } as unknown as typeof alone
  const older = since(before, { ...after, evidence: [evidence([running], { at: AT - 3600e3, recorded: true })] }, away()).back!.subjects[0]!
  assert.equal(readings(older).latest!.conclusion, 'failure')
  assert.match(readings(older).later, /^in_progress, no result yet · .* · an older reading$/)
  const same = since(before, { ...after, evidence: before.evidence }, away()).back!.subjects[0]!
  assert.match(readings(same).later, /^the same reading, not read again$/)
  const gone = report.back!.subjects[0]!
  assert.deepEqual([readings(gone).latest!.conclusion, readings({ ...gone, now: null }).later, readings({ ...gone, then: null, now: null })], ['failure', 'not read', { latest: null, earlier: 'not read', later: 'not read' }])
})

test('a run of many jobs is read whole, and a report has a bound on what it names', () => {
  const jobs = Array.from({ length: 256 }, (_, i): [string, string] => ['test (windows-latest, node 24, shard ' + i + ' of 256, chromium, some longer configuration name here)', 'success'])
  const r = since(before, { ...after, evidence: [readingOf(NEXT, [runAt(NEXT, '701', 1, '2026-12-10T14:00:00Z', jobs)])] }, away())
  assert.ok(r.changes.some(c => c.text.length > 24000))
  assert.match(why(r => { r.changes[0].text = 'x'.repeat(200_001) }), /changes\[0\]\.text is too long/)
  assert.match(why(r => { r.changes[0].refs = Array.from({ length: 501 }, (_, i) => 'p/lab/c/' + i) }), /more than 500 changes/)
  // A change and the commits it was at have one marker.
  assert.equal(why(r => { r.back = null; r.changes[0].refs = Array.from({ length: 480 }, (_, i) => ['p/lab/c/' + i + '@' + HEAD, 'p/lab/c/' + i + '@' + NEXT]).flat() }), 'it was read')
  assert.match(why(r => { r.changes[0].refs = Array.from({ length: 10_001 }, () => 'p/lab/c/a') }), /more than 10,000 things/)
  assert.match(why(r => { r.changes[0].change = '..' }), /changes\[0\]\.change names nothing/)
})

test('when a decision was read, what it rests on and how much room there was are kept', () => {
  assert.deepEqual(report.decisions.map(d => [d.read, d.records]), source.decisions.map(d => [d.read, d.records]))
  assert.deepEqual(report.next.map(d => d.read), source.next.map(d => d.read))
  assert.ok(report.decisions.every(d => typeof d.read === 'number'))
  assert.equal(since(before, { ...after, work: known(work({ at: LATER, atOnce: 1 })) }).independent.room, 1)
  // One entry that says nothing of records does not cost a person every atlas they keep.
  const r = raw()
  delete r.decisions[0].records
  assert.deepEqual(read(r).decisions[0]!.records, [])
})

test('an outcome in words that are not the source\'s own is shown as a quotation', () => {
  assert.equal(came({ status: 'completed', conclusion: 'timed_out' }), 'timed_out')
  assert.equal(came({ status: 'completed', conclusion: 'approved by the developer' }), '"approved by the developer"')
  assert.equal(came({ status: 'done', conclusion: null }), '"done", no result yet')
})

test('an entry leads past a result known by its number alone when its run is there', () => {
  const run = keyOf(second.ref), nameless = run + '/o/999', where = at(changeKey('writers'))
  assert.deepEqual(ways(report, [run, nameless, keyOf(where)], where).map(keyOf), [run])
  assert.deepEqual(ways(report, [nameless], where).map(keyOf), [nameless], 'with no run it is the only way there')
  assert.deepEqual(ways(report, [keyOf(runOf(slow)!), keyOf(slow)], where).map(keyOf), [keyOf(runOf(slow)!), keyOf(slow)], 'one with a name stays')
  assert.deepEqual(ways(report, [run], second.ref), [])
})

test('a thing shows only what is said of it, and a commit nothing of another commit', () => {
  const receipt = texts(report, at(changeKey('receipt')))
  assert.ok(receipt.changes!.length > 0 && Object.values(receipt).flat().every(t => t.includes('receipt')))
  for (const revision of [HEAD, NEXT]) {
    const items = about(report, { ...at(changeKey('writers')), revision } as Ref).flatMap(s => s.items)
    assert.ok(items.length > 0 && items.every(i => i.refs.some(r => r.includes('@' + revision))), revision)
  }
  assert.deepEqual(parts(report, at(changeKey('writers'))).map(r => 'revision' in r && r.revision).sort(), [HEAD, HEAD, NEXT])
  // The name of one change can begin with the name of another.
  const r = raw()
  r.unknowns.push({ kind: 'x', change: 'first/writers-2', text: 'of the other', refs: [changeKey('writers-2')], records: [], urls: [] })
  assert.ok(!texts(read(r), at(changeKey('writers'))).unknowns!.includes('of the other'))
})

test('it opens on the whole program, and the way back is to the exact place, whatever came between', () => {
  const left = here(resume(away()))
  assert.deepEqual(placeLeft(report), left)
  const fresh = opened(report)
  assert.equal(here(fresh).ref.kind, 'project')
  assert.deepEqual(here(returned(report, fresh)), left)
  assert.deepEqual(here(resume(fresh)), left, 'it waits with its own view and time')

  // After moving the view on the saved one, an overview of its own, a newer result and another change.
  const newer = report.back!.subjects[0]!.newer[0]!
  let nav = returned(report, fresh)
  assert.ok(isThere(report, nav))
  nav = look(nav, { viewport: { x: 400, y: 9, zoom: 2 } })
  assert.equal(isThere(report, nav), false)
  nav = overview(nav)
  nav = go(nav, at(newer.job?.ref ?? newer.run))
  nav = go(nav, at(changeKey('receipt')))
  assert.deepEqual(here(returned(report, nav)), left)
  assert.equal(linkOf(here(returned(report, nav))), source.back!.link)
})

test('a report with no place left, or with a place that is no result, still opens', () => {
  const none = read({ ...raw(), back: null })
  assert.equal(opened(none).left, null)
  assert.equal(returned(none, opened(none)).at, 0, 'nowhere to go back to')
  const whole = bare(r => {
    r.back.place = { ref: 'p/lab', selection: null }
    r.back.link = linkOf({ ...placeLeft(report)!, ref: at('p/lab'), area: null, selection: null })
    r.back.head = null
    r.back.subjects = []
  })
  assert.equal(placeLeft(whole), null, 'the whole project is no place to return to')
  const change = go(overview(away()), at(changeKey('docs')))
  const other = read(JSON.parse(JSON.stringify(sinceOf(before, after, { ...change, left: null }))))
  assert.deepEqual([other.back!.subjects, here(returned(other, opened(other))).ref], [[], at(changeKey('docs'))])
})

test('each change has one marker, the one that was left first, with what is to be decided and not known counted', () => {
  const m = markers(report)
  assert.equal(new Set(m.map(x => x.ref)).size, m.length)
  assert.deepEqual(m.map(x => x.ref).sort(), [...named(report)].filter(k => /\/c\/[^@]*$/.test(k)).sort())
  assert.match(m[0]!.text, /^writers · your place/)
  assert.match(m.find(x => x.ref === changeKey('release'))!.text, /1 to decide/)
})

test('a report that contradicts itself about a commit, a run or a place is refused with the reason', () => {
  const n = (r: Loose, i = 1): Loose => r.back.subjects[0].newer[i]
  assert.equal(why(() => {}), 'it was read')
  assert.match(why(r => { n(r).covers = 'another revision' }), /says it covers another revision, and it does not/)
  assert.match(why(r => { n(r).revision = NEXT }), /another commit than its run/)
  assert.match(why(r => { n(r).job.ref = keyOf(slow) }), /no result of that run/)
  assert.match(why(r => { n(r).run = keyOf(slow) }), /no run of the change/)
  assert.match(why(r => { n(r).run = n(r).run.replace('writers', 'docs') }), /no run of the change/)
  assert.match(why(r => { n(r).run = n(r).run.replace(/-2$/, '-1') }), /is the run that was left/)
  assert.match(why(r => { r.back.subjects[0].ref = n(r).job.ref }), /is not what was left/)
  assert.match(why(r => { r.back.place.ref = n(r).job.ref }), /opens another place/)
  assert.match(why(r => { r.back.link = r.back.link.slice(0, -4) }), /back\.link does not open/)
  assert.match(why(r => { r.back.head.moved = !r.back.head.moved }), /whether it moved/)
  assert.match(why(r => { n(r).head = n(r).head === 'yes' ? 'no' : 'yes' }), /disagree about the head/)
  assert.match(why(r => { n(r).read = r.to + 1 }), /after the report/)
  assert.match(why(r => { r.back.head = null; for (const x of r.back.subjects[0].newer) x.head = 'yes' }), /two commits are the head of one change/)
  assert.match(why(r => { n(r).job.ref = n(r).run }), /no result of that run/)
  assert.match(why(r => { n(r).attempt = 9 }), /says attempt 9, and its run is attempt 2/)
  assert.match(why(r => { r.back.subjects.push(structuredClone(r.back.subjects[0])) }), /says what was left twice/)
  // The attempt before the one that was saved is not newer than it.
  const later = raw(JSON.parse(JSON.stringify(sinceOf(before, after, away(jobIn(second, 'slow').ref)))) as Loose)
  const old = structuredClone(raw().back.subjects[0].newer[1])
  Object.assign(old, { run: keyOf(first.ref), attempt: 1, job: null, head: 'no' })
  later.back.subjects[0].newer = [old]
  const got = toReport(later)
  assert.match(got.ok ? 'read' : got.why, /is an earlier attempt than the one left/)
  // The first attempt of a run made later is newer than the second of the one before it.
  const other = since(before, after, away(jobIn(second, 'slow').ref)).back!.subjects[0]!.newer
  assert.deepEqual(other.map(n => [n.attempt, n.revision]), [[1, NEXT]])
  assert.match(why(r => { r.back.place.selection = null }), /opens another place/)
  assert.equal(why(r => { for (const x of r.back.subjects[0].newer) x.head = 'not known' }), 'it was read', 'a head that is not known disagrees with nothing')
})

// A report that says nothing but where one left off, so nothing else can name the thing asked for.
const bare = (change: (r: Loose) => void = () => {}): Report => {
  const r = raw()
  Object.assign(r, { decisions: [], unknowns: [], changes: [], next: [], independent: { read: null, room: null, clear: [] } })
  change(r)
  return read(r)
}
const entry = (more: Loose): Loose => ({ kind: 'x', change: null, text: 'said', refs: [], records: [], urls: [], ...more })

test('what a report names is every thing in it with the run, the commit and the change it is of, and nothing else', () => {
  const n = bare().back!.subjects[0]!.newer
  const of = (key: string) => [key, key.replace(/\/o\/.*/, ''), key.replace(/\/r\/.*/, ''), key.replace(/@.*/, '')]
  assert.deepEqual([...named(bare())].sort(), [...new Set(['p/lab', ...of(keyOf(slow)), ...n.flatMap(x => of(x.job?.ref ?? x.run))])].sort())
  const none = (r: Loose) => { r.back = null }
  assert.deepEqual([...named(bare(none))], ['p/lab'])
  const alone = bare(r => { none(r); r.unknowns = [entry({ change: 'docs' })] })
  assert.deepEqual([...named(alone)], ['p/lab', 'p/lab/c/docs'], 'a change named with no ref')
  assert.deepEqual(about(alone, at('p/lab/c/docs')).flatMap(s => s.items.map(i => i.text)), ['said'])
  assert.deepEqual(about(alone, at('p/lab/c/docs@' + HEAD)).flatMap(s => s.items), [], 'it is said of no commit of it')
  // One place, with something else picked at it.
  const picked = bare(r => {
    r.back.place.selection = keyOf(runOf(slow)!)
    r.back.link = linkOf({ ...placeLeft(report)!, selection: runOf(slow) })
    r.back.subjects = []
  })
  assert.deepEqual([slow, runOf(slow)!].map(r => roleOf(picked, keyOf(r)).is), ['saved', 'saved'])
  const elsewhere = bare(r => {
    r.back.place = { ref: changeKey('docs'), selection: keyOf(slow) }
    r.back.link = linkOf({ ...placeLeft(report)!, ref: at(changeKey('docs')), area: null })
    r.back.head = null
    r.back.subjects = []
  })
  assert.ok(named(elsewhere).has(keyOf(slow)) && named(elsewhere).has(changeKey('docs')))
})

test('a report has a bound, so that one file cannot fill the page', () => {
  const many = (n: number) => why(r => { r.changes = Array.from({ length: n }, () => entry({})); r.decisions = r.unknowns = r.next = r.independent.clear = [] })
  assert.equal(many(2000), 'it was read')
  assert.match(many(2001), /more than 2,000 entries/)
})

test('a report cut short, of another version, of two projects or with no project is refused, and nothing throws', () => {
  assert.match(why(r => { r.v = 2 }), /another version/)
  assert.match(why(r => { r.to = r.from - 1 }), /the earlier one/)
  assert.match(why(r => { r.project = null }), /names no project/)
  assert.match(why(r => { r.changes[0].refs = ['p/other/c/x'] }), /changes\[0\]\.refs\[0\] is of another project/)
  assert.match(why(r => { r.unknowns[0].refs = ['nonsense'] }), /names nothing/)
  assert.match(why(r => { r.decisions = [{}] }), /decisions\[0\]/)
  let tried = 0
  const o = raw()
  const walk = (v: unknown): void => {
    if (typeof v !== 'object' || v === null) return
    for (const k of Object.keys(v)) {
      const held = (v as Loose)[k]
      for (const other of [undefined, null, 7, '', [], {}]) {
        ;(v as Loose)[k] = other
        assert.doesNotThrow(() => { const got = toReport(o); if (got.ok) { opened(got.report); markers(got.report) } })
        tried += 1
      }
      ;(v as Loose)[k] = held
      walk(held)
    }
  }
  walk(o)
  for (const v of [null, [], 'x', 7]) assert.equal(toReport(v).ok, false)
  assert.ok(tried > 1000)
})

test('only an https address is a link, and a text is kept as it was written', () => {
  const r = raw()
  r.changes[0].urls = ['javascript:alert(1)', 'http://example.test/', 'https://example.test/a', 'not one']
  r.changes[0].text = '<img src=x onerror=alert(1)>'
  r.back.subjects[0].newer[0].url = 'data:text/html,x'
  const got = read(r)
  assert.deepEqual([got.changes[0]!.urls, got.changes[0]!.text, got.back!.subjects[0]!.newer[0]!.url], [['https://example.test/a'], '<img src=x onerror=alert(1)>', ''])
})

test('a brief of a thing says what is saved, newer and not known, and that the snapshot is no permission', () => {
  const text = said(report, slow).join('\n')
  assert.match(text, /^Imported snapshot, read .* It may be stale and gives no permission\./)
  assert.match(text, /\nSaved: .*failure/)
  assert.match(text, /\nNewer: run 700 attempt 2 on the same revision/)
  assert.match(text, /\nNot known: which commits/)
})

// A real report of this project has the example's own project name.
const own = () => file(read(JSON.parse(JSON.stringify(raw()).replaceAll('"lab"', '"centimanus"').replaceAll('p/lab/', 'p/centimanus/'))), 'own')
const file = (r: Report, id: string) => fromReport(r, id, markers(r).map((_, i) => ({ x: i * 10, y: 0 })), i => id + i)

test('an evidence atlas is saved and opened again whole, and is never taken for the example', () => {
  const mine = file(report, 'mine')
  const db = { active: 'mine', workspaces: [...initial().workspaces, mine, own()] }
  assert.deepEqual(db.workspaces.map(isExample), [true, false, false])
  assert.deepEqual(decode(encode(db)), db)
  const again = decode(encode({ ...db, workspaces: [{ ...mine, nav: returned(report, mine.nav) }] }))!
  assert.deepEqual(here(again.workspaces[0]!.nav), here(resume(away())))
})

test('a saved evidence atlas that was changed to name what its report does not is refused', () => {
  const save = (change: (w: Loose) => void): unknown => {
    const o = JSON.parse(encode({ active: 'mine', workspaces: [file(report, 'mine')] })) as Loose
    change(o.workspaces[0])
    return decode(JSON.stringify(o))
  }
  assert.ok(save(() => {}))
  assert.equal(save(w => { w.nav = w.nav.replaceAll(HEAD, 'f'.repeat(40)) }), null)
  assert.equal(save(w => { w.board.notes[0].ref = changeKey('nowhere') }), null)
  assert.equal(save(w => { w.report.back.subjects[0].newer[0].covers = 'the same revision' }), null)
  assert.equal(save(w => { delete w.report }), null)
  // Nothing but the report is kept with it.
  const kept = save(w => { w.report.more = 'x'; w.report.changes[0].urls = ['javascript:alert(1)'] }) as Loose
  assert.deepEqual([kept.workspaces[0].report.more, kept.workspaces[0].report.changes[0].urls], [undefined, []])
  // A view a terminal kept can be closer than the map's own buttons go, and it is still the place left.
  assert.ok(save(w => {
    w.report.back.link = w.report.back.link.replace('view=12,-3,5', 'view=12,-3,40')
    w.nav = w.nav.replaceAll('"zoom":5', '"zoom":40')
  }))
})

test('a step from a place left very close stays in reach of the map, so the file opens again', () => {
  const close = since(before, after, overview(look(go(start({ kind: 'project', project: 'lab' }), slow), { viewport: { x: 1, y: 1, zoom: 40 } })))
  const w = file(close, 'mine')
  const nav = returned(close, w.nav), step = go(nav, second.ref, { viewport: within(here(nav).viewport) })
  assert.deepEqual([here(nav).viewport.zoom, here(step).viewport], [40, { x: 1, y: 1, zoom: 5 }])
  assert.ok(decode(encode({ active: 'mine', workspaces: [{ ...w, nav: step }] })))
})

test('a report of this very project gets none of the example with it, even damaged', () => {
  const save = (change: (w: Loose) => void): unknown => {
    const o = JSON.parse(encode({ active: 'own', workspaces: [own()] })) as Loose
    change(o.workspaces[0])
    return decode(JSON.stringify(o))
  }
  assert.ok(save(() => {}))
  assert.equal(save(w => { w.board.links = [[w.board.notes[0].id, 'records']] }), null, 'it has no regions to link to')
  const example = (JSON.parse(encode(initial())) as Loose).workspaces[0]
  assert.equal(save(w => { Object.assign(w, { report: {}, nav: example.nav, board: { ...w.board, notes: [] } }) }), null, 'a damaged report does not become the example')
})
