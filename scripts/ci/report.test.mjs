import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { annotationCommand } from './lib.mjs'
import { frameFromStack, parseJunit, parseXml, summarize } from './report.mjs'
import { tscErrors } from './check.mjs'

const cwd = path.resolve('/repo')
const at = (rel) => path.join(cwd, rel)

// The shape node 24's junit reporter writes: a `>` unescaped inside an attribute, nested suites,
// a failure with a stack, a skipped test, totals as comments.
const XML = `<?xml version="1.0" encoding="utf-8"?>
<testsuites>
	<testcase name="top ok" time="0.5" classname="test" file="${at('server/test/a.test.ts')}"/>
	<testcase name="top &lt;fail> &amp; &quot;q&quot;" time="0.001" classname="test" file="${at('server/test/a.test.ts')}" failure="Expected values to be strictly equal:&#10;&#10;1 !== 2&#10;">
		<failure type="testCodeFailure" message="Expected values to be strictly equal:&#10;&#10;1 !== 2">
Error: nope
    at TestContext.&lt;anonymous> (file:///${at('server/test/a.test.ts').replace(/\\/g, '/')}:12:7)
    at Test.run (node:internal/test_runner/test:1402:25)
		</failure>
	</testcase>
	<testsuite name="suite A" time="0.3" tests="3" failures="0" skipped="1">
		<testcase name="inner ok" time="2.25" classname="suite A" file="${at('engine/test/b.test.ts')}"/>
		<testcase name="skipped one" time="0" classname="suite A" file="${at('engine/test/b.test.ts')}">
			<skipped type="skipped" message="true"/>
		</testcase>
	</testsuite>
	<testcase name="hung" time="60" classname="test" file="${at('engine/test/c.test.ts')}" failure="test timed out after 60000ms">
		<failure type="testTimeoutFailure" message="test timed out after 60000ms">[Error: test timed out after 60000ms]</failure>
	</testcase>
	<!-- tests 5 -->
	<!-- duration_ms 63000 -->
</testsuites>
`

test('the xml reader keeps a bare > inside an attribute and decodes entities', () => {
  const root = parseXml('<a x="1 > 0 &amp; &quot;y&quot;"><b/><!-- note 3 --><c>t &lt;1&gt;</c></a>')
  const a = root.children[0]
  assert.equal(a.attrs.x, '1 > 0 & "y"')
  assert.equal(a.children[0].name, 'b')
  assert.deepEqual(a.children[1], { comment: 'note 3' })
  assert.equal(a.children[2].text, 't <1>')
})

test('the xml reader takes CDATA as text and tolerates a file cut short', () => {
  assert.equal(parseXml('<a><![CDATA[x < y]]></a>').children[0].text, 'x < y')
  assert.doesNotThrow(() => parseXml('<testsuites><testcase name="x" time="1"'))
  assert.doesNotThrow(() => parseXml('<testsuites><testcase name="x" time="1">'))
})

test('junit: counts, status, nested suite names, time and the stated duration', () => {
  const { tests, totals } = parseJunit(XML, cwd)
  assert.deepEqual({ ...totals }, { tests: 5, passed: 2, failed: 2, skipped: 1, ms: 63000 })
  assert.equal(tests[1]?.name, 'top <fail> & "q"')
  assert.deepEqual(tests[2]?.suite, ['suite A'])
  assert.equal(tests[2]?.time, 2250)
  assert.equal(tests[3]?.status, 'skipped')
  assert.equal(tests[4]?.status, 'failed')
})

test('junit: a failure takes its file and line from the stack, else the test file', () => {
  const { tests } = parseJunit(XML, cwd)
  assert.equal(tests[1]?.file, 'server/test/a.test.ts')
  assert.equal(tests[1]?.line, 12)
  assert.equal(tests[4]?.file, 'engine/test/c.test.ts')
  assert.equal(tests[4]?.line, 1)
  assert.match(tests[1]?.message ?? '', /1 !== 2/)
})

test('a stack frame in node itself or node_modules is not where the test failed', () => {
  const stack = ['at x (node:internal/test_runner/test:1:1)', `at y (${at('node_modules/z/i.js')}:3:4)`, `at t (${at('server/test/q.test.ts')}:9:2)`].join('\n')
  assert.deepEqual(frameFromStack(stack, cwd), { file: 'server/test/q.test.ts', line: 9 })
  assert.equal(frameFromStack('at x (node:internal/a:1:1)', cwd), null)
  assert.equal(frameFromStack('no frames at all', cwd), null)
})

test('the summary: counts, failures with message and place, the slowest first', () => {
  const md = summarize([parseJunit(XML, cwd)], { title: 'Tests' })
  assert.match(md, /### Tests: 2 failed of 5/)
  assert.match(md, /\| 5 \| 2 \| 2 \| 1 \| 1 min 3 s \|/)
  assert.match(md, /#### Failures \(2\)/)
  assert.match(md, /`server\/test\/a\.test\.ts:12`/)
  assert.match(md, /test timed out after 60000ms/)
  const slow = md.slice(md.indexOf('#### Slowest ten'))
  assert.ok(slow.indexOf('hung') < slow.indexOf('suite A > inner ok'))
  assert.ok(!slow.includes('skipped one'))
})

test('the summary of a clean run has no failures section', () => {
  const md = summarize([parseJunit('<testsuites><testcase name="a" time="0.1"/></testsuites>', cwd)])
  assert.match(md, /### Tests: 1 passed/)
  assert.ok(!md.includes('Failures'))
})

test('an annotation escapes what GitHub reads as syntax', () => {
  const line = annotationCommand('error', { file: 'a,b:c.ts', line: 3, title: 'T: x' }, '100%\nnext')
  assert.equal(line, '::error file=a%2Cb%3Ac.ts,line=3,title=T%3A x::100%25%0Anext')
  assert.equal(annotationCommand('error', {}, 'plain'), '::error::plain')
})

test('tsc errors: path made the repo own, continuation lines joined, web paths found', () => {
  const log = ["server/src/x.ts(12,5): error TS2322: Type 'a' is not assignable to type 'b'.", "  Type 'a' is missing.", 'src/App.tsx(3,1): error TS2304: Cannot find name q.', 'Found 2 errors.'].join('\n')
  const errors = tscErrors(log)
  assert.equal(errors.length, 2)
  assert.deepEqual([errors[0]?.file, errors[0]?.line, errors[0]?.col, errors[0]?.code], ['server/src/x.ts', 12, 5, 'TS2322'])
  assert.match(errors[0]?.text ?? '', /missing/)
  assert.equal(errors[1]?.file, 'web/src/App.tsx')
})
