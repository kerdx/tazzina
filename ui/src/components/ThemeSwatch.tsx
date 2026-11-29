import { themeAttributes } from '../theme';
import type { Theme } from '../theme';

/**
 * The miniature a theme is chosen by.
 *
 * Painted with the theme's own `data-*` attributes, so the preview is drawn by
 * the palette it advertises and cannot drift from it. One component, used by the
 * door's menu and by the settings row: the same choice looks the same in both.
 */
export function ThemeSwatch({ theme }: { theme: Theme }) {
  return (
    <span className="theme-swatch" aria-hidden="true" {...themeAttributes(theme)}>
      <span className="sw-side">
        <i />
        <i />
        <i />
      </span>
      <span className="sw-main">
        <i className="in" />
        <i className="out" />
      </span>
    </span>
  );
}
