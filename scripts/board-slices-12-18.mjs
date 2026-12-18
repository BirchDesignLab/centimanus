// One-off, 12-18-26: board 9's Slice field gains options past the engine plan's 1 to 6, and every
// item gets one, as the developer approved in the session. GitHub replaces a single-select field's
// options when they change, which clears every value, so the old values are restored from the map.
// Ran 12-18-26 with --yes: 71 items, none left without a slice.
// Usage: node scripts/board-slices-12-18.mjs [--yes]   (without --yes it prints the map)
import { execFileSync } from 'node:child_process'

const PROJECT = 'PVT_kwHOEksGhs4BtEmH'
const FIELD = 'PVTSSF_lAHOEksGhs4BtEmHzhrQA5M'
const OPTIONS = [
  ['1', 'RED', 'Slice 1'], ['2', 'ORANGE', 'Slice 2'], ['3', 'YELLOW', 'Slice 3'], ['4', 'GREEN', 'Slice 4'], ['5', 'BLUE', 'Slice 5'], ['6', 'PURPLE', 'Slice 6'],
  ['7 Briefs and programs', 'PINK', 'engine brief, the conductor, run records'],
  ['8 Vendor parity', 'BLUE', 'Every Claude feature gets its Codex equivalent (#98)'],
  ['9 Tiers', 'GREEN', 'Model tiers and vendors as data (#124)'],
  ['10 Frontend', 'PURPLE', 'The interface beyond the inbox (#126)'],
  ['Repo', 'GRAY', 'Repo, CI, docs, board'],
]
const groups = {
  1: [1, 2, 3, 4, 5, 6, 7],
  2: [8, 9, 10, 17, 18, 19, 20, 21],
  3: [11, 15, 16, 31, 39, 40, 48, 49, 52, 53, 54, 55, 57, 62, 64, 66, 73, 74, 75, 79, 82, 83, 85, 90, 91, 108],
  4: [12], 5: [13], 6: [14],
  '7 Briefs and programs': [50, 56, 96, 110, 111, 112, 113, 120, 121, 122],
  '8 Vendor parity': [51, 98, 99, 100, 101, 102, 103, 104, 105, 106],
  '9 Tiers': [124, 125],
  '10 Frontend': [126],
  Repo: [22, 59, 77, 88],
}
const sliceOf = {}
for (const [s, ns] of Object.entries(groups)) for (const n of ns) sliceOf[n] = String(s)
const go = process.argv.includes('--yes')
const gh = (args) => execFileSync('gh', args, { encoding: 'utf8' })
const items = JSON.parse(gh(['project', 'item-list', '9', '--owner', 'BirchDesignLab', '--limit', '300', '--format', 'json'])).items
const missing = items.filter((i) => !sliceOf[i.content?.number]).map((i) => i.content?.number)
if (missing.length) {
  console.log(`no slice in the map for: ${missing.join(', ')}`)
  process.exit(1)
}
if (!go) {
  for (const i of items) console.log(`#${i.content.number} ${i.slice ?? '-'} -> ${sliceOf[i.content.number]}`)
  process.exit(0)
}
const opts = OPTIONS.map(([name, color, description]) => `{name:${JSON.stringify(name)},color:${color},description:${JSON.stringify(description)}}`).join(',')
const made = JSON.parse(gh(['api', 'graphql', '-f', `query=mutation{updateProjectV2Field(input:{fieldId:"${FIELD}",singleSelectOptions:[${opts}]}){projectV2Field{... on ProjectV2SingleSelectField{options{id name}}}}}`]))
const ids = Object.fromEntries(made.data.updateProjectV2Field.projectV2Field.options.map((o) => [o.name, o.id]))
for (const i of items) {
  const s = sliceOf[i.content.number]
  gh(['project', 'item-edit', '--project-id', PROJECT, '--id', i.id, '--field-id', FIELD, '--single-select-option-id', ids[s]])
  console.log(`#${i.content.number} -> ${s}`)
}
