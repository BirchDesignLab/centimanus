#!/usr/bin/env node
// Reads the junit file `node --test` writes and says what happened: the counts, the time, the
// slowest ten tests, and each failure with its message and where it is.
//
//   node scripts/ci/report.mjs <junit.xml>... [--title <text>]
//
// Under GitHub Actions it appends the summary to $GITHUB_STEP_SUMMARY and prints an `::error`
// annotation for each failure (the first ten: GitHub shows no more than that per step). Run
// locally, where the variable is absent, it prints the summary. It exits 1 when a test failed.
// No dependency: the junit file is read with a small parser of its own.

import fs from 'node:fs'
import path from 'node:path'
import { annotate, cell, fence, repoPath, root, seconds, writeSummary } from './lib.mjs'

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }
const decode = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(n) ? String.fromCodePoint(n) : m
    }
    return ENTITIES[e] ?? m
  })

/**
 * A small XML reader: elements, attributes, text, CDATA, comments. A `>` may stand unescaped
 * inside an attribute value (node writes it so), so a tag ends at the first `>` outside quotes.
 * Returns a root holding the document's elements as { name, attrs, children, text }; a comment
 * is kept as { comment }.
 */
export function parseXml(src) {
  const top = { name: '#root', attrs: {}, children: [], text: '' }
  const stack = [top]
  let i = 0
  while (i < src.length) {
    const lt = src.indexOf('<', i)
    const cur = stack[stack.length - 1]
    if (lt < 0) {
      cur.text += decode(src.slice(i))
      break
    }
    if (lt > i) cur.text += decode(src.slice(i, lt))
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4)
      if (end < 0) break
      cur.children.push({ comment: src.slice(lt + 4, end).trim() })
      i = end + 3
    } else if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9)
      if (end < 0) break
      cur.text += src.slice(lt + 9, end)
      i = end + 3
    } else if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt + 2)
      if (end < 0) break
      i = end + 2
    } else if (src[lt + 1] === '/') {
      const end = src.indexOf('>', lt)
      if (end < 0) break
      if (stack.length > 1) stack.pop()
      i = end + 1
    } else {
      let j = lt + 1
      let quote = ''
      while (j < src.length) {
        const c = src[j]
        if (quote) {
          if (c === quote) quote = ''
        } else if (c === '"' || c === "'") quote = c
        else if (c === '>') break
        j += 1
      }
      if (j >= src.length) break
      let inner = src.slice(lt + 1, j)
      const selfClosing = inner.endsWith('/')
      if (selfClosing) inner = inner.slice(0, -1)
      const name = /^[^\s/>]+/.exec(inner)?.[0] ?? ''
      const attrs = {}
      for (const m of inner.slice(name.length).matchAll(/([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) attrs[m[1]] = decode(m[3] ?? m[4] ?? '')
      const el = { name, attrs, children: [], text: '' }
      cur.children.push(el)
      if (!selfClosing) stack.push(el)
      i = j + 1
    }
  }
  return top
}

const elements = (el) => el.children.filter((c) => c.name)

/** The first stack frame that is in this repo (not node's own, not a dependency), or null. */
export function frameFromStack(stack, cwd = root) {
  const re = /(file:\/\/\/)?((?:[A-Za-z]:)?[\\/][^\s:()]*?):(\d+):(\d+)/g
  for (const m of String(stack).matchAll(re)) {
    let file = m[2]
    if (m[1]) {
      try {
        file = decodeURIComponent(file)
      } catch {}
    }
    if (/node_modules/.test(file)) continue
    const abs = path.resolve(file.replace(/^[\\/](?=[A-Za-z]:)/, ''))
    const rel = path.relative(cwd, abs)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue
    return { file: rel.split(path.sep).join('/'), line: Number(m[3]) }
  }
  return null
}

/** Reads junit text into { tests, totals }. Each test: name, suite, file, line, time (ms), status, message, details. */
export function parseJunit(xml, cwd = root) {
  const tests = []
  const comments = {}
  const walk = (el, suite) => {
    for (const child of el.children) {
      if (child.comment !== undefined) {
        const m = /^(\w+)\s+([\d.]+)$/.exec(child.comment)
        if (m) comments[m[1]] = Number(m[2])
        continue
      }
      if (child.name === 'testsuite' || child.name === 'testsuites') {
        walk(child, child.name === 'testsuite' && child.attrs.name ? [...suite, child.attrs.name] : suite)
      } else if (child.name === 'testcase') {
        const bad = elements(child).find((c) => c.name === 'failure' || c.name === 'error')
        const skipped = elements(child).some((c) => c.name === 'skipped')
        const failed = Boolean(bad || child.attrs.failure)
        const details = bad ? bad.text.trim() : ''
        const message = (bad?.attrs.message || child.attrs.failure || '').trim()
        const file = child.attrs.file ? repoPath(child.attrs.file, cwd) : ''
        const frame = failed ? frameFromStack(details, cwd) : null
        tests.push({
          name: child.attrs.name ?? '(unnamed)',
          suite,
          file: frame?.file ?? file,
          line: frame?.line ?? (file ? 1 : 0),
          time: Number(child.attrs.time ?? 0) * 1000,
          status: failed ? 'failed' : skipped ? 'skipped' : 'passed',
          message,
          details,
        })
      }
    }
  }
  walk(parseXml(xml), [])
  const count = (s) => tests.filter((t) => t.status === s).length
  const sum = tests.reduce((a, t) => a + t.time, 0)
  return {
    tests,
    totals: { tests: tests.length, passed: count('passed'), failed: count('failed'), skipped: count('skipped'), ms: comments.duration_ms ?? sum },
  }
}

const label = (t) => [...t.suite, t.name].join(' > ')
const MAX_ANNOTATIONS = 10
const messageOf = (t) => (t.message || t.details.split('\n')[0] || 'no message').trim()

/** The markdown summary of one or more parsed junit results. */
export function summarize(results, { title = 'Tests' } = {}) {
  const tests = results.flatMap((r) => r.tests)
  const totals = results.reduce(
    (a, r) => ({ tests: a.tests + r.totals.tests, passed: a.passed + r.totals.passed, failed: a.failed + r.totals.failed, skipped: a.skipped + r.totals.skipped, ms: a.ms + r.totals.ms }),
    { tests: 0, passed: 0, failed: 0, skipped: 0, ms: 0 },
  )
  const failures = tests.filter((t) => t.status === 'failed')
  const out = []
  out.push(`### ${title}: ${totals.failed ? `${totals.failed} failed of ${totals.tests}` : `${totals.passed} passed`}`)
  out.push('')
  out.push('| Tests | Passed | Failed | Skipped | Duration |')
  out.push('| ---: | ---: | ---: | ---: | ---: |')
  out.push(`| ${totals.tests} | ${totals.passed} | ${totals.failed} | ${totals.skipped} | ${seconds(totals.ms)} |`)
  out.push('')
  if (failures.length) {
    out.push(`#### Failures (${failures.length})`)
    out.push('')
    failures.forEach((t, n) => {
      const where = t.file ? ` \`${t.file}${t.line ? ':' + t.line : ''}\`` : ''
      out.push(`${n + 1}. **${cell(label(t))}**${where}`)
      out.push(`   ${cell(messageOf(t)).slice(0, 400)}`)
      if (t.details) {
        out.push('')
        out.push('   <details><summary>Details</summary>')
        out.push('')
        out.push(fence(t.details.length > 3000 ? t.details.slice(0, 3000) + '\n...' : t.details).replace(/^/gm, '   '))
        out.push('')
        out.push('   </details>')
      }
      out.push('')
    })
  }
  const slow = tests.filter((t) => t.status !== 'skipped').sort((a, b) => b.time - a.time).slice(0, 10)
  if (slow.length) {
    out.push('#### Slowest ten')
    out.push('')
    out.push('| # | Test | File | Time |')
    out.push('| ---: | --- | --- | ---: |')
    slow.forEach((t, n) => out.push(`| ${n + 1} | ${cell(label(t))} | ${t.file ? '`' + t.file + '`' : ''} | ${seconds(t.time)} |`))
    out.push('')
  }
  return out.join('\n')
}

/** Prints an `::error` annotation for each failure, the first ten. Returns how many were left out. */
export function annotateFailures(results) {
  const failures = results.flatMap((r) => r.tests).filter((t) => t.status === 'failed')
  for (const t of failures.slice(0, MAX_ANNOTATIONS)) {
    annotate('error', { file: t.file, line: t.line, title: `Test failed: ${label(t)}` }, messageOf(t).slice(0, 600))
  }
  return Math.max(0, failures.length - MAX_ANNOTATIONS)
}

export function readJunit(file) {
  return parseJunit(fs.readFileSync(file, 'utf8'))
}

function main() {
  const args = process.argv.slice(2)
  let title = 'Tests'
  const files = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--title') title = args[++i] ?? title
    else files.push(args[i])
  }
  if (!files.length) {
    console.error('usage: node scripts/ci/report.mjs <junit.xml>... [--title <text>]')
    process.exit(2)
  }
  const results = []
  for (const f of files) {
    try {
      results.push(readJunit(f))
    } catch (e) {
      console.error(`cannot read ${f}: ${e.message}`)
      process.exit(2)
    }
  }
  const left = annotateFailures(results)
  writeSummary(summarize(results, { title }) + (left ? `\n${left} more failure(s) are not annotated.\n` : ''))
  process.exit(results.some((r) => r.totals.failed) ? 1 : 0)
}

if (import.meta.main) main()
