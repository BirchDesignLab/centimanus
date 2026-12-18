// Environment variables are named CENTIMANUS_*. The old ONETOOL_* name of each is still read when
// the new one is not set, with one line on stderr naming the new variable, once per process per
// variable. When both are set the new one wins and nothing is said. A set but empty variable is
// set (callers decide what empty means). This is a small copy of its own in server/src/env.ts,
// engine/src/env.ts and records/src/env.ts (no package imports another); a test in each holds it.

export type Env = Record<string, string | undefined>

const NEW = 'CENTIMANUS_'
const OLD = 'ONETOOL_'

/** A reader with its own once-only notices. `say` is for tests; the default writes to stderr. */
export function makeEnvReader(say: (line: string) => void = (line) => process.stderr.write(`${line}\n`)): (name: string, env?: Env) => string | undefined {
  const told = new Set<string>()
  return (name, env = process.env) => {
    if (!name.startsWith(NEW)) throw new Error(`${name} is not a ${NEW}* variable`)
    const fresh = env[name]
    if (fresh !== undefined) return fresh
    const old = OLD + name.slice(NEW.length)
    const value = env[old]
    if (value !== undefined && !told.has(name)) {
      told.add(name)
      try {
        say(`${old} is read for now; set ${name} instead`)
      } catch {
        // A notice that cannot be written changes nothing.
      }
    }
    return value
  }
}

/** The value of a CENTIMANUS_* variable, else the old ONETOOL_* one (with a notice, once). */
export const envVar = makeEnvReader()
