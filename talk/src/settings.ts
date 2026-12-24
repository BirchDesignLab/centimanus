// Who answers, by one setting. `CENTIMANUS_TALK` names somebody: `offline`. Unset, nobody answers. `codex`
// is a name this version knows and has no way to: the adapter is not here yet.

import { createOffline } from './offline.ts'
import type { Provider } from './provider.ts'

export function providerOf(env: Record<string, string | undefined>): { provider: Provider | null; why?: string } {
  const who = env.CENTIMANUS_TALK ?? ''
  if (who === 'offline') {
    const pace = Number(env.CENTIMANUS_TALK_PACE || NaN)
    return { provider: createOffline(Number.isSafeInteger(pace) && pace >= 0 && pace <= 60_000 ? { pace } : {}) }
  }
  if (who === 'codex') return { provider: null, why: 'Nobody answers here: Codex cannot be asked by this version yet.' }
  return { provider: null, why: who ? 'Nobody answers here: CENTIMANUS_TALK is not "offline".' : 'Nobody answers here: CENTIMANUS_TALK is not set.' }
}
