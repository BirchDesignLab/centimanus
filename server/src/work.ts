// A build on the page: where each step of a program stands.

export const WORK_MAX_NAME = 200

/**
 * A project's or a program's name as a page may give it, or null. It goes to a child process as an
 * argument: never one a command could take for an option, and no control characters.
 */
export function workName(value: unknown): string | null {
  // eslint-disable-next-line no-control-regex
  const odd = /[\u0000-\u001f\u007f-\u009f]/
  return typeof value === 'string' && value !== '' && value.length <= WORK_MAX_NAME && !value.startsWith('-') && !odd.test(value) ? value : null
}
