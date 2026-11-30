/**
 * The breadcrumb a crash leaves behind.
 *
 * A webview has no terminal, and the window it leaves on screen is black: when
 * a render threw, nothing said why. `Crash.tsx` draws the message, and this
 * string is the half that survives a reload, so the failure can be read from
 * outside the window:
 *
 * ```sh
 * strings -e l ~/.local/share/app.tazzina.desktop/localstorage/*.localstorage* \
 *   | grep -o '20[0-9-]*T[^ ]* .*'
 * ```
 */
export const CRASH_KEY = 'tazzina.crash';

/** Long enough for a stack, short enough to stay one readable line block. */
const LIMIT = 2000;

/**
 * What to write down about a crash: when, what, where.
 *
 * The component stack is the useful half — the message alone says «cannot read
 * properties of undefined» and leaves the tree to guess which line.
 */
export function crashReport(
  error: unknown,
  componentStack?: string | null,
  now: Date = new Date(),
): string {
  const head = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const stack = error instanceof Error && error.stack ? `\n${error.stack}` : '';
  const where = componentStack ? `\n${componentStack.trim()}` : '';
  return `${now.toISOString()} ${head}${stack}${where}`.slice(0, LIMIT);
}
