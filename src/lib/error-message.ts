/** The message of a thrown value, whatever it turned out to be. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Only what a failed child process (e.g. `gh`) said on stderr, or `''` when it said
 * nothing or never ran. `execFileSync` attaches captured stderr as a string or
 * Buffer. The error's own message is no substitute: Node builds it from the full
 * command line, so it carries every argument.
 */
export function capturedStderr(error: unknown): string {
  const stderr = (error as { stderr?: unknown } | null)?.stderr;
  return stderr === undefined || stderr === null ? '' : String(stderr).trim();
}

/**
 * What to show a human about a failed child process: its stderr, falling back to
 * the error's message. Preferring stderr keeps the full command line (and its
 * arguments) out of PR comments. To decide anything from the text, use
 * `capturedStderr`, which never falls back to the arguments.
 */
export function stderrOf(error: unknown): string {
  return capturedStderr(error) || errorMessage(error);
}
