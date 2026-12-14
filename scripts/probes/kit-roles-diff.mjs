// Which installed kit versions describe their roles the way engine/src/kit.ts does. For each
// version of the tare plugin found under a cache folder, and for each kit workflow, it prints a
// hash of the parts that decide the roles: the call labels, the preset and role tables, the
// ladder, and what the wave hands each task. Two versions with one hash describe their roles
// alike. Run: node scripts/probes/kit-roles-diff.mjs [<tare cache folder>]. Read only.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'

const cache = process.argv[2] ?? path.join(os.homedir(), '.claude', 'plugins', 'cache', 'tare', 'tare')
const block = (src, from, to) => {
  const a = src.search(from)
  if (a < 0) return ''
  const rest = src.slice(a)
  const b = rest.search(to)
  return b < 0 ? rest : rest.slice(0, b)
}
const parts = {
  'sdd-task': (s) => [block(s, /^const PRESETS = /m, /^const BUDGET/m), block(s, /^const ROLE_NAMES/m, /^const layered/m), block(s, /^function stepUp/m, /^const warnedHotRoles/m), s.match(/label: [`'][^`']*[`']/g)?.sort().join('\n') ?? ''],
  'branch-review': (s) => [block(s, /^const PRESET_ORDER/m, /^const BUDGET|^const FAST_PATH/m), s.match(/label: [`'][^`']*[`']/g)?.sort().join('\n') ?? ''],
  'sdd-wave': (s) => [s.match(/label: [`'][^`']*[`']/g)?.sort().join('\n') ?? '', block(s, /^function childArgs|^const childArgs|taskArgs/m, /^}\n/m)],
}
const versions = fs.readdirSync(cache).filter((v) => /^\d/.test(v)).sort((x, y) => x.localeCompare(y, undefined, { numeric: true }))
// The kit installed in this checkout, stamped, is a row of its own.
const installed = path.join(process.cwd(), '.claude', 'sdd-kit')
const rows = []
for (const v of [...versions, ...(fs.existsSync(installed) ? ['(this checkout)'] : [])]) {
  const dir = v === '(this checkout)' ? installed : path.join(cache, v, 'sdd', 'workflows')
  const row = { version: v }
  for (const [name, f] of Object.entries(parts)) {
    try {
      row[name] = crypto.createHash('sha1').update(f(fs.readFileSync(path.join(dir, `${name}.js`), 'utf8')).join('\n--\n')).digest('hex').slice(0, 8)
    } catch {
      row[name] = '(none)'
    }
  }
  rows.push(row)
}
console.table(rows)
