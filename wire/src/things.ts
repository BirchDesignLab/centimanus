// What a hand claims: a path on this machine, or a name for anything else (`gpu`, `port:9443`,
// `host:box:~/web`). Two spellings of one thing have to come out the same here, or two hands hold
// it at once and neither is told. Pure: no files and no clock. The platform is an argument so a
// test can read Windows and POSIX paths on either.
//
// A path is not followed: a link or a junction to a folder is a thing of its own.

import path from 'node:path'

export const MAX_THING = 300

export type Thing = { thing: string; show: string }
export type ThingResult = ({ ok: true } & Thing) | { ok: false; refused: string }

const DRIVE = /^[a-z]:[\\/]/i
const DOTTED = /^\.\.?(?:[\\/]|$)/
// What starts a name that holds a slash. A capital is taken too when the prefix is two characters
// or more: `Host:box/web` read as a folder here would never clash with `host:box/web`.
const PREFIXED = /^(?:[a-z]|[A-Za-z][A-Za-z0-9-]+):/
// A drive as Git Bash (`/c/x`) and WSL (`/mnt/c/x`) spell it.
const SHELL_DRIVE = /^\/(?:mnt\/)?([a-z])(?:\/|$)/i
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

// `~` alone, or before a slash: the home folder. `~x` is left as it is.
const HOME = /^~(?=$|[\\/])/

const isPath = (s: string): boolean => DRIVE.test(s) || /^[\\/]/.test(s) || DOTTED.test(s) || (/[\\/]/.test(s) && !PREFIXED.test(s))
const tidy = (s: string): string => s.replace(/\\/g, '/').replace(/\/+$/, '') || '/'

/** The thing `what` names, for a hand working in `cwd` on a machine with the home folder `home`, or why it names none. */
export function thingOf(what: string, cwd: string, platform: NodeJS.Platform = process.platform, home?: string): ThingResult {
  const said = what.trim()
  if (!said) return { ok: false, refused: 'name the thing: a path, or a name like gpu or port:9443' }
  if (said.length > MAX_THING) return { ok: false, refused: `a thing is ${MAX_THING} characters at most` }
  if (CONTROL.test(said)) return { ok: false, refused: 'a thing holds no control characters' }
  const rules = platform === 'win32' ? path.win32 : path.posix
  const atHome = HOME.test(said)
  if (atHome && !(home && rules.isAbsolute(home))) return { ok: false, refused: 'there is no full home folder to read ~ against: give the full path' }
  const spelled = atHome ? said.replace(HOME, () => home as string) : said
  if (!isPath(spelled)) {
    const show = tidy(spelled)
    return { ok: true, thing: show.toLowerCase(), show }
  }
  if (!rules.isAbsolute(cwd)) return { ok: false, refused: `a path is read against the folder the hand works in, and "${cwd}" is not a full one` }
  const full = platform === 'win32' ? spelled.replace(SHELL_DRIVE, (_, drive: string) => `${drive.toUpperCase()}:/`) : spelled
  const show = tidy(rules.resolve(cwd, full.replace(/\\/g, '/')))
  return { ok: true, thing: platform === 'win32' ? show.toLowerCase() : show, show }
}

/** Whether what was said is a path that is read against a folder. `file`: it is meant as a path, so a bare word is one. */
export function isRelative(what: string, file = false): boolean {
  const said = what.trim()
  return !HOME.test(said) && !DRIVE.test(said) && !/^[\\/]/.test(said) && (file || isPath(said))
}

/** The full path `what` names, for a file or a folder: as `thingOf`, but a bare word is a path too, and a name is refused. */
export function pathOf(what: string, cwd: string, platform: NodeJS.Platform = process.platform, home?: string): { ok: true; path: string } | { ok: false; refused: string } {
  const said = what.trim()
  if (!said) return { ok: false, refused: 'name the file or folder by its path' }
  const spelled = isPath(said) || HOME.test(said)
  if (!spelled && PREFIXED.test(said)) return { ok: false, refused: `"${said.slice(0, MAX_THING)}" is not a path on this machine` }
  const t = thingOf(spelled ? said : `./${said}`, cwd, platform, home)
  // A drive's own root keeps its slash: `C:` alone is not a full folder to read against.
  return t.ok ? { ok: true, path: /^[a-z]:$/i.test(t.show) ? `${t.show}/` : t.show } : t
}

/** Whether `a` is `b` or a folder over it. */
export const covers = (a: string, b: string): boolean => a === b || b.startsWith(a.endsWith('/') ? a : `${a}/`)

/** Whether two things cannot be held by two hands at once. */
export const clashes = (a: string, b: string): boolean => covers(a, b) || covers(b, a)
