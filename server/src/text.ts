export function clip(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max)}\n[${s.length - max} more characters not kept]`
}

export function oneLine(s: string, max = 160): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`
}

// A line of markdown as plain words, or '' when the line holds none (rules, fences, table bars).
function plain(line: string): string {
  if (/^\s*(```|~~~)/.test(line)) return ''
  if (/^[\s|:=_*-]+$/.test(line)) return ''
  return line
    .replace(/^\s{0,3}(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s?)+/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|\*|_|`)/g, '')
    .replace(/<[^>]+>/g, '')
    .trim()
}

export function firstLine(s: string, max = 160): string {
  for (const raw of s.split('\n')) {
    const t = plain(raw)
    if (t) return oneLine(t, max)
  }
  return ''
}

export function lastLine(s: string, max = 200): string {
  const lines = s.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const t = plain(lines[i] ?? '')
    if (t) return oneLine(t, max)
  }
  return ''
}

// "C:\src\lab\.claude\worktrees\page-8b63" is the project "lab" on the worktree "page-8b63".
export function projectOf(cwd: string | null): { project: string; branch: string | null } {
  if (!cwd) return { project: 'unknown', branch: null }
  const parts = cwd.split(/[\\/]+/).filter(Boolean)
  const at = parts.findIndex((p, i) => p === '.claude' && parts[i + 1] === 'worktrees')
  if (at > 0 && parts[at + 2]) return { project: parts[at - 1] ?? 'unknown', branch: parts[at + 2] ?? null }
  return { project: parts[parts.length - 1] ?? cwd, branch: null }
}
