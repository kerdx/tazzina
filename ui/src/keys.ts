/**
 * Which modifier a shortcut hint names.
 *
 * Every shortcut here fires on `metaKey || ctrlKey`, so the handler is already
 * platform-free and only the label has to follow the machine: a reader on Linux
 * told "⌘K" looks for a key the keyboard does not have. The navigator is a
 * parameter, the way `theme.ts` takes a root, so both answers are testable
 * without a browser.
 */
type Platform = Pick<Navigator, 'platform' | 'userAgent'>;

export function isMac(source: Platform): boolean {
  return /Mac|iPhone|iPad|iPod/.test(`${source.platform} ${source.userAgent}`);
}

/** `⌘` where the command key exists, `Ctrl+` everywhere else. */
export function modLabel(source: Platform = navigator): string {
  return isMac(source) ? '⌘' : 'Ctrl+';
}
