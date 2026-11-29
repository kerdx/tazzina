import { SettingsDialog } from './SettingsDialog';
import type { Display, Layout, Order, Startup } from '../settings';
import type { Theme } from '../theme';
import type { Locale } from '../i18n';

interface Props {
  theme: Theme;
  onTheme: (theme: Theme) => void;
  locale: Locale;
  onLocale: (locale: Locale) => void;
  display: Display;
  onDisplay: (display: Display) => void;
  onClose: () => void;
}

/**
 * The settings panel, wired to the app's own state.
 *
 * One place knows what each preference is made of — the theme lives in the theme
 * hook, the list choices in `display` — so the door and the chat open the same
 * screen with the same behaviour, and a new setting is one line here.
 */
export function SettingsSheet({
  theme,
  onTheme,
  locale,
  onLocale,
  display,
  onDisplay,
  onClose,
}: Props) {
  return (
    <SettingsDialog
      values={{
        theme,
        locale,
        order: display.order,
        layout: display.layout,
        notify: display.notify,
        startup: display.startup,
      }}
      onChange={(id, value) => {
        if (id === 'theme' && typeof value === 'string') onTheme(value as Theme);
        else if (id === 'locale' && typeof value === 'string') onLocale(value as Locale);
        else if (id === 'order' && typeof value === 'string')
          onDisplay({ ...display, order: value as Order });
        else if (id === 'layout' && typeof value === 'string')
          onDisplay({ ...display, layout: value as Layout });
        else if (id === 'startup' && typeof value === 'string')
          onDisplay({ ...display, startup: value as Startup });
        else if (id === 'notify' && typeof value === 'boolean')
          onDisplay({ ...display, notify: value });
      }}
      onClose={onClose}
    />
  );
}
