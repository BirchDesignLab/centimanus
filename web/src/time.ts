// How long, the way a person would say it at a glance: "now", "40s", "12m", "3h 05m", "2d".
export function ago(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 5) return 'now'
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ${String(m % 60).padStart(2, '0')}m`
  return `${Math.floor(h / 24)}d`
}

export function clock(at: number, seconds = false): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: seconds ? '2-digit' : undefined })
}

// Today as a time, any other day as a date and a time.
export function stamp(at: number, now: number): string {
  const d = new Date(at)
  if (d.toDateString() === new Date(now).toDateString()) return clock(at)
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${clock(at)}`
}
