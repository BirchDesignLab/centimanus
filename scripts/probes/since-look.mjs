#!/usr/bin/env node
// Look at "since you looked" against the real journal without moving the real "last looked".
//
//   node --disable-warning=ExperimentalWarning scripts/probes/since-look.mjs [hours] [port]
//
// It copies the live journal into sandbox/since-look/ (SQLite's own VACUUM INTO, so a journal that
// is being written is copied whole), sets "last looked" in the copy to some hours ago (default 6),
// and serves the built page on its own port (default 7719) with the desktop app's real records.
// Nothing is written to the live journal, and no hook points at this port, so the copy stands still.

import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { dataDir, ROOT } from '../../server/src/config.ts'
import { DesktopIndex } from '../../server/src/desktop.ts'
import { createApp } from '../../server/src/http.ts'
import { Store } from '../../server/src/store.ts'

const hours = Number(process.argv[2] ?? 6)
const port = Number(process.argv[3] ?? 7719)
const live = path.join(dataDir(), 'journal.db')
const dir = path.join(ROOT, 'sandbox', 'since-look')
const copy = path.join(dir, 'journal.db')

fs.rmSync(dir, { recursive: true, force: true })
fs.mkdirSync(dir, { recursive: true })
const source = new DatabaseSync(live, { readOnly: true })
source.exec(`VACUUM INTO '${copy.replaceAll("'", "''")}'`)
source.close()

const store = new Store(copy)
store.setLooked(Date.now() - hours * 3600_000)
const desktop = new DesktopIndex()
desktop.refresh()

const app = createApp({ store, desktop, token: 'since-look-since-look-since-look', webRoot: path.join(ROOT, 'web', 'dist') })
app.server.listen(port, '127.0.0.1', () => {
  const { events, sessions } = store.stats()
  console.log(`since-look  http://127.0.0.1:${port}/  (${events} events, ${sessions} sessions, last looked ${hours}h ago)`)
})
