// One-off, 12-18-26: fill board 9's empty Priority, Area and Size fields, and fix stale Status, from
// the issues' labels and a size estimate per item. Slice is left for the developer's scheme.
// Ran 12-18-26 with --yes: 90 fields set.
// Usage: node scripts/board-fill-12-18.mjs [--yes]   (without --yes it prints what it would set)
import { execFileSync } from 'node:child_process'

const P = 'PVT_kwHOEksGhs4BtEmH'
const F = {
  status: ['PVTSSF_lAHOEksGhs4BtEmHzhrPwSY', { Done: '61cc3ad6' }],
  priority: ['PVTSSF_lAHOEksGhs4BtEmHzhrQA4A', { P0: 'ab425240', P1: '43578f52', P2: 'b01584c8' }],
  area: ['PVTSSF_lAHOEksGhs4BtEmHzhrQA4o', { Engine: '760f226e', Server: '77396414', Web: 'd0bb7768', Hooks: 'f5ded097', Kit: '56ce86cf', Repo: '5d05b608', Conductor: 'ae23bb51', Records: '3a106fc9' }],
  size: ['PVTSSF_lAHOEksGhs4BtEmHzhrQA5s', { XS: '49a5a8bf', S: '200be09c', M: 'ae2fdd42', L: '86418f0b', XL: '3daba899' }],
}
const SIZE = { 31: 'L', 39: 'L', 40: 'M', 48: 'M', 49: 'M', 50: 'M', 51: 'M', 52: 'M', 53: 'M', 54: 'S', 55: 'M', 56: 'L', 57: 'XS', 59: 'S', 62: 'S', 64: 'M', 66: 'S', 73: 'M', 74: 'M', 75: 'M', 77: 'L', 79: 'S', 82: 'M', 83: 'S', 85: 'M', 88: 'M', 90: 'M', 91: 'M', 96: 'M', 98: 'XL', 99: 'M', 100: 'M', 101: 'L', 102: 'M', 103: 'M', 104: 'L', 105: 'M', 106: 'S', 108: 'M', 110: 'M', 111: 'M', 112: 'S', 113: 'M', 120: 'M', 121: 'S', 122: 'XS', 124: 'XL', 125: 'L' }
const EXTRA_PRIORITY = { 98: 'P1', 125: 'P2' } // no priority label: the epic takes its tasks' top, the stub is later
const go = process.argv.includes('--yes')
const gh = (args) => execFileSync('gh', args, { encoding: 'utf8' })
const items = JSON.parse(gh(['project', 'item-list', '9', '--owner', 'BirchDesignLab', '--limit', '300', '--format', 'json'])).items
const issues = Object.fromEntries(JSON.parse(gh(['issue', 'list', '--state', 'all', '--limit', '300', '--json', 'number,state,labels'])).map((i) => [i.number, i]))
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1)
for (const it of items) {
  const n = it.content?.number
  const x = issues[n]
  if (!x) continue
  const labels = x.labels.map((l) => l.name)
  const set = []
  if (x.state === 'CLOSED' && it.status !== 'Done') set.push(['status', 'Done'])
  const p = labels.find((l) => l.startsWith('priority: '))?.slice(10).toUpperCase() ?? EXTRA_PRIORITY[n]
  if (p && it.priority !== p) set.push(['priority', p])
  const a = labels.find((l) => l.startsWith('area: '))?.slice(6)
  if (a && !it.area) set.push(['area', cap(a)])
  if (!it.size && SIZE[n]) set.push(['size', SIZE[n]])
  for (const [k, v] of set) {
    const [field, opts] = F[k]
    console.log(`#${n} ${k} ${it[k] ?? '-'} -> ${v}`)
    if (go) gh(['project', 'item-edit', '--project-id', P, '--id', it.id, '--field-id', field, '--single-select-option-id', opts[v]])
  }
}
