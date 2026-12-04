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

/**
 * Is a modal dialog on screen?
 *
 * Every dialog in the app says `aria-modal="true"`, so this is the one question
 * the global shortcuts have to ask: ⌘K, ⌘F and ⌘, are listeners on `window` and
 * `document`, and they fired while a dialog was open — the search field took the
 * keyboard out of the trap, behind the panel the reader was in. A shortcut that
 * rearranges the window underneath a modal is not a shortcut, it is a leak.
 */
export function modalOpen(root: ParentNode = document): boolean {
  return root.querySelector('[aria-modal="true"]') !== null;
}
