import type { Usage } from './usage.ts'

// Dollars per million tokens, keyed by a model id prefix. The longest matching prefix wins.
export type PriceTable = Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }>

// Empty on purpose: no price is known here. Fill it from the vendor's price list, and set the date.
export const PRICES: PriceTable = {}
export const PRICES_AS_OF: string | null = null

// The cost of this usage, or null unless every model in it has a price (a partial sum would be a wrong number).
export function dollarsFor(usage: Usage, prices: PriceTable): number | null {
  const models = Object.entries(usage.models)
  if (models.length === 0) return null
  let sum = 0
  for (const [model, u] of models) {
    let best: string | null = null
    for (const prefix of Object.keys(prices)) {
      if (model.startsWith(prefix) && (best === null || prefix.length > best.length)) best = prefix
    }
    const p = best === null ? undefined : prices[best]
    if (!p) return null
    sum += (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite) / 1e6
  }
  return sum
}
