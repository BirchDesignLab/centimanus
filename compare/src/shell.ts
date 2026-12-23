// How an argument is written in a command the developer pastes: for PowerShell on Windows, for a POSIX
// shell elsewhere. Where every shell reads the plain double quotes alike they are used, so a command
// with nothing unusual in it works in any.

export type Shell = 'PowerShell' | 'a POSIX shell'
export const SHELL: Shell = process.platform === 'win32' ? 'PowerShell' : 'a POSIX shell'

export function quote(text: string, shell: Shell = SHELL): string {
  if (/^[\w.,:/# -]*$/.test(text)) return `"${text}"`
  // Between single quotes both take everything as it stands but the quote itself. To PowerShell the
  // curly ones are quotes too, and any of them written twice is one.
  return shell === 'PowerShell' ? `'${text.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'` : `'${text.replaceAll("'", "'\\''")}'`
}

/** The same, bare where it can be. */
export const argument = (text: string, shell: Shell = SHELL): string => (/^[\w./][\w.:/-]*$/.test(text) ? text : quote(text, shell))
