// The inbox on its own port and data folder, reading this machine's real Codex rollouts, to look
// at Codex lanes without touching the real journal. Read only for Codex's files.
//
//   node --disable-warning=ExperimentalWarning scripts/probes/codex-look.mjs [port]

import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..', '..')
process.env.CENTIMANUS_PORT = process.argv[2] ?? '7722'
process.env.CENTIMANUS_DATA = path.join(root, 'sandbox', 'codex-look', 'data')
// No desktop records: every lane is shown as the developer's own anyway.
process.env.CENTIMANUS_DESKTOP_DIR ??= ''
await import('../../server/src/main.ts')
