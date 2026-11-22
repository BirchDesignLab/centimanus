#!/usr/bin/env node
// Adds or removes this inbox's hooks in a Claude Code settings file.
//
//   npm run hooks -- print                    show what would be added; writes nothing
//   npm run hooks -- status                   say whether they are in place
//   npm run hooks -- install                  add them to ~/.claude/settings.json
//   npm run hooks -- uninstall                take them out again
//   ... --file <path>                         a different settings file (a project's, say)
//
// What gets added: for each event below, one "http" hook that posts the event to this machine's
// inbox. Nothing runs a command. The inbox answers every post with an empty 200, which Claude
// Code reads as "no opinion", so these hooks cannot allow, refuse or delay anything. If the
// inbox is not running the post fails at once and Claude Code carries on.
//
// Install keeps every other hook in the file, replaces its own earlier entries, and saves a
// copy of the file as it was first. Claude Code picks the change up in sessions that are
// already open.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { hookUrl, token } from '../server/src/config.ts'

// [event, matcher]. Chosen so that nothing fires per tool call except the two tools that stop
// and wait for the developer.
const WAITS = 'AskUserQuestion|ExitPlanMode'
const PLAN = [
  ['UserPromptSubmit'],
  ['PreToolUse', WAITS],
  ['PostToolUse', WAITS],
  ['PostToolUseFailure', WAITS],
  ['PermissionRequest'],
  ['PermissionDenied'],
  ['PostToolBatch'],
  ['Notification'],
  ['Stop'],
  ['StopFailure'],
  ['SubagentStart'],
  ['SubagentStop'],
  ['SessionEnd'],
]

// Seconds. A post to this machine answers in a millisecond; this only bounds a hung inbox.
const TIMEOUT = 2

// Ours: an http hook to this machine whose address ends in /hook/<token>. Told apart by shape,
// since a settings file has no room for a label.
const ours = (h) => h && h.type === 'http' && typeof h.url === 'string' && /^http:\/\/127\.0\.0\.1:\d+\/hook\/[\w-]{20,}$/.test(h.url)

function block(url) {
  const hooks = {}
  for (const [event, matcher] of PLAN) {
    const group = { hooks: [{ type: 'http', url, timeout: TIMEOUT }] }
    if (matcher) group.matcher = matcher
    hooks[event] = [group]
  }
  return hooks
}

function read(file) {
  if (!fs.existsSync(file)) return { settings: {}, text: null }
  const text = fs.readFileSync(file, 'utf8')
  try {
    const settings = JSON.parse(text.replace(/^﻿/, ''))
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('not an object')
    return { settings, text }
  } catch (err) {
    console.error(`${file} is not plain JSON (${err.message}). Nothing was changed.`)
    process.exit(1)
  }
}

// The settings with every hook of ours taken out, and how many that was.
function without(settings) {
  const out = structuredClone(settings)
  let removed = 0
  if (!out.hooks || typeof out.hooks !== 'object') return { out, removed }
  for (const [event, groups] of Object.entries(out.hooks)) {
    if (!Array.isArray(groups)) continue
    const kept = []
    for (const group of groups) {
      const list = Array.isArray(group?.hooks) ? group.hooks : null
      if (!list) {
        kept.push(group)
        continue
      }
      const rest = list.filter((h) => !ours(h))
      removed += list.length - rest.length
      if (rest.length) kept.push({ ...group, hooks: rest })
    }
    if (kept.length) out.hooks[event] = kept
    else delete out.hooks[event]
  }
  if (Object.keys(out.hooks).length === 0) delete out.hooks
  return { out, removed }
}

function found(settings) {
  const events = []
  const urls = new Set()
  for (const [event, groups] of Object.entries(settings.hooks ?? {})) {
    for (const group of Array.isArray(groups) ? groups : []) {
      for (const h of Array.isArray(group?.hooks) ? group.hooks : []) {
        if (ours(h)) {
          events.push(event)
          urls.add(h.url)
        }
      }
    }
  }
  return { events: [...new Set(events)], urls: [...urls] }
}

function write(file, settings, before) {
  if (before !== null) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const copy = `${file}.before-inbox-${stamp}`
    fs.writeFileSync(copy, before)
    console.log(`kept a copy of the file as it was: ${copy}`)
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`)
}

const args = process.argv.slice(2)
const command = args.find((a) => !a.startsWith('--')) ?? 'status'
const at = args.indexOf('--file')
const file = at >= 0 && args[at + 1] ? path.resolve(args[at + 1]) : path.join(os.homedir(), '.claude', 'settings.json')
const hide = (url) => url.replace(/\/hook\/.*$/, '/hook/<token>')

if (command === 'print') {
  const secret = token(false) ?? '<token: made when the inbox first starts>'
  console.log(JSON.stringify({ hooks: block(hide(hookUrl(secret))) }, null, 2))
} else if (command === 'status') {
  const { settings } = read(file)
  const { events, urls } = found(settings)
  const secret = token(false)
  console.log(`file    ${file}`)
  if (!events.length) console.log('hooks   not installed')
  else {
    console.log(`hooks   installed for ${events.length} of ${PLAN.length} events: ${events.join(', ')}`)
    console.log(`posts   ${urls.map(hide).join(', ')}`)
    if (!secret || urls.some((u) => u !== hookUrl(secret))) console.log('         this does not match the running inbox (port or token changed): install again')
  }
} else if (command === 'install') {
  const secret = token(true)
  const { settings, text } = read(file)
  const { out, removed } = without(settings)
  out.hooks = out.hooks ?? {}
  for (const [event, groups] of Object.entries(block(hookUrl(secret)))) out.hooks[event] = [...(out.hooks[event] ?? []), ...groups]
  write(file, out, text)
  console.log(`${removed ? 'replaced' : 'added'} hooks for ${PLAN.length} events in ${file}`)
  console.log(`they post to ${hide(hookUrl(secret))}; start the inbox with: npm start`)
} else if (command === 'uninstall') {
  const { settings, text } = read(file)
  const { out, removed } = without(settings)
  if (!removed) console.log(`no inbox hooks in ${file}`)
  else {
    write(file, out, text)
    console.log(`removed ${removed} hooks from ${file}`)
  }
} else {
  console.error(`unknown command "${command}". Use: print, status, install, uninstall`)
  process.exit(1)
}
