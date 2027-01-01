import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { NotAReport, readJunit } from '../src/junit.ts'
import { fixture } from './helpers.ts'

const kept = (name: string): string => fs.readFileSync(fixture(`junit/${name}`), 'utf8')
const one = (inside: string, attributes = ''): string => `<testsuites><testcase name="D1.1 x"${attributes}>${inside}</testcase></testsuites>`
const refuses = (text: string, why: RegExp, among = false): void => {
  assert.throws(() => readJunit(text, among), (e: unknown) => e instanceof NotAReport && why.test(e.message), text.slice(0, 200))
}

test('a report of pytest is read: passes, failures, a crash, an error of a fixture, what was skipped', () => {
  const got = readJunit(kept('pytest.xml'))
  assert.deepEqual(got.map((e) => [e.name.slice(0, 12), e.skipped, e.faults.map((f) => f.error)]), [
    ['test_D1_1_pa', false, []], ['test_D1_2_fa', false, [false]], ['test_D1_3_cr', false, [false]], ['test_D1_4_sk', true, []], ['test_D1_5_se', false, [true]],
    ['test_named[D', false, []], ['test_named[D', false, []], ['test_D1_8_in', false, [false]], ['test_D1_9_xf', true, []],
  ])
  assert.equal(got[1]?.faults[0]?.message?.split('\n')[0], "AssertionError: D1.2: an empty name is refused; got 'ok'")
  assert.equal(got[6]?.name, `test_named[D1.7 <&"'>]`)
  assert.equal(got[7]?.classname, 'tests.test_slug_pair.TestGroup')
})

test('a report in the form of vitest is read', () => {
  const got = readJunit(kept('vitest.xml'))
  assert.deepEqual(got.map((e) => [e.name, e.skipped, e.faults.length]), [
    ['D1.1 a name with a space gets a dash', false, 0], ['slug > D1.2 an empty name is refused', false, 1], ['slug > D1.3 a long name is cut', false, 1], ['slug > D1.4 not today', true, 0], ['slug > joins D1.1 and D9.9', false, 0],
  ])
  assert.equal(got[1]?.suite, 'src/slug.pair.test.ts')
})

test('entities, CDATA, comments, a mark at the start and no test at all are read as they are', () => {
  assert.equal(readJunit(`\uFEFF<?xml version='1.0' encoding='UTF-8'?><!-- a > b --><testsuite><testcase name='a &lt;&#65;&#x42;&amp;&quot;&apos;&gt;'/></testsuite>\n<!-- end -->\n`)[0]?.name, `a <AB&"'>`)
  assert.equal(readJunit(one('<failure message="m"><![CDATA[</failure></testcase><testcase name="D1.2"/> &no; ]]></failure>')).length, 1)
  // What node writes of a message with a color in it: the bare control character.
  assert.equal(readJunit(one('<failure message="D1.1: \u001b[31mred"/>'))[0]?.faults[0]?.message, 'D1.1: \u001b[31mred')
  assert.deepEqual(readJunit('<testsuites/>'), [])
})

test('what breaks off is no report, wherever it does', () => {
  for (const name of ['pytest.xml', 'vitest.xml']) {
    const text = kept(name).trimEnd()
    for (let n = 0; n < text.length; n += 7) refuses(text.slice(0, n), /./)
  }
})

test('what is not known is refused, not guessed at', () => {
  refuses('', /empty/)
  refuses('<!DOCTYPE x [<!ENTITY a "b">]><testsuites/>', /doctype/)
  refuses(one('<failure message="&a;"/>'), /entity/)
  refuses(one('<failure message="a & b"/>'), /entity/)
  refuses(one('<failure message="&#0;"/>'), /entity/)
  refuses(one('<failure message="&#xD800;"/>'), /entity/)
  refuses('<?xml version="1.0" encoding="UTF-16"?><testsuites/>', /encoding is "UTF-16"/)
  refuses('<\0t\0e\0', /not UTF-8/)
  refuses(one('<rerunFailure message="m"/>'), /<rerunFailure>/)
  refuses(one('<testcase name="D1.2"/>'), /<testcase>/)
  refuses('<html/>', /<html>/)
  refuses('<testsuites/><testsuites/>', /<testsuites>/)
  refuses('<testsuites><testcase/></testsuites>', /no name/)
  refuses('<testsuites><testcase name="a" name="b"/></testsuites>', /twice/)
  refuses('<testsuites><testcase name=a /></testsuites>', /cannot be read/)
  refuses('<testsuites><testsuite></testsuites></testsuite>', /in order/)
  refuses('<testsuites>all good</testsuites>', /text where/)
  refuses('<testsuites/>all good', /text where/)
  refuses('<testsuites><?php x ?></testsuites>', /markup/)
})

test('a test that says of itself that it did not pass, and shows no failure, is no pass', () => {
  for (const attributes of [' status="notrun"', ' result="suppressed"', ' status="run" result="error"', ' failure="x"']) refuses(one('', attributes), /shows no failure/)
  refuses('<testsuites><testcase name="a" status="failed"/></testsuites>', /"failed"/)
  assert.equal(readJunit(one('', ' status="run" result="completed"')).length, 1)
  assert.equal(readJunit(one('<skipped/>', ' status="notrun"'))[0]?.skipped, true)
  assert.equal(readJunit(one('<failure message="x"/>', ' failure="x"')).length, 1)
})

test('a test that says of itself that it passed, and shows a failure, tells neither', () => {
  for (const attributes of [' status="passed"', ' status="run" result="Success"', ' result="ok" status="failed"', ' status="pass"']) for (const fault of ['<failure message="D1.1: x"/>', '<error message="x"/>']) refuses(one(fault, attributes), /says "\w+" and shows a failure/)
  // That it ran says nothing of how it ended.
  for (const attributes of [' status="run"', ' status="run" result="completed"', ' status="failed"']) assert.equal(readJunit(one('<failure message="x"/>', attributes))[0]?.faults.length, 1)
  assert.equal(readJunit(one('', ' status="passed"'))[0]?.faults.length, 0)
})

test('a very deep report is refused, and a very long one is read in its time', () => {
  refuses('<testsuites>' + '<testsuite>'.repeat(100_000), /too deep/)
  assert.equal(readJunit('<testsuites>' + '<testsuite>'.repeat(40) + '<testcase name="a"/>' + '</testsuite>'.repeat(40) + '</testsuites>').length, 1)
  // Each of these is over in milliseconds when it is read once, and would take hours if it were read again and again.
  const long = 'x'.repeat(4_000_000)
  assert.equal(readJunit(one(`<failure message="${long}">${long}</failure>`))[0]?.faults[0]?.message?.length, 4_000_000)
  refuses(`<testsuites><testcase name="${long}`, /cannot be read/)
  refuses(`<testsuites><testcase ${' '.repeat(4_000_000)}`, /breaks off|cannot be read/)
  refuses(`<testsuites>${'<!-- '.repeat(800_000)}`, /breaks off/)
  refuses(one(`<failure message="${'&'.repeat(1_000_000)}"/>`), /entity/)
})

test('in what a command printed, exactly one report is looked for', () => {
  const report = kept('pytest.xml')
  assert.equal(readJunit(`> pkg@1.0.0 test\n> node --test\n\n${report}\nbye <b>\n`, true).length, 9)
  refuses('> pkg@1.0.0 test\nall good\n', /no report was printed/, true)
  refuses(`${report}\n${report}`, /more than one/, true)
  refuses(`<testsuites><testcase name="D1.1 x"/></testsuites>\n${report}`, /more than one/, true)
  refuses(`<?xml version="1.0"?><note/>\n${report}`, /<note>/, true)
  // A line of the project's own in the middle of it.
  refuses(report.replace('</testsuite>', 'listening on 80</testsuite>'), /text where/, true)
  refuses(`\n${report.slice(0, -20)}`, /breaks off/, true)
})
