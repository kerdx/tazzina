import { SettingsDialog } from './SettingsDialog';
import type { Display } from '../settings';
import { displayValues, withDisplayField } from '../preferences';
import type { SettingsPush } from '../settingsPush';
import type { Bundle, ServerFacts } from '../serverFacts';
import type { Theme } from '../theme';
import type { Locale } from '../i18n';
import type { WatchState } from '../watch';
import type { NetworkRef } from '../boot';

interface Props {
  theme: Theme;
  onTheme: (theme: Theme) => void;
  locale: Locale;
  onLocale: (locale: Locale) => void;
  display: Display;
  onDisplay: (display: Display) => void;
  onClose: () => void;
  /** The watch list and its presence: absent at the door, where nobody is in. */
  watch?: WatchState;
  watchNetworks?: NetworkRef[];
  onWatchSet?: (network: string, nick: string, watching: boolean) => void;
  /** The keyword highlights: `null` until the server has answered once. */
  highlights?: string[] | null;
  highlightsError?: string | null;
  onHighlightSet?: (pattern: string, watching: boolean) => void;
  /** The identity's command aliases, and their way back from the settings screen. */
  aliases?: Record<string, string>;
  onAliasesSet?: (next: Record<string, string>) => void;
  /** Address and bearer, for the rows that fetch on their own (the ignore list). */
  session?: { server: string; token: string };
  /**
   * What this network calls the session.
   *
   * The E2E pins live beside the session, in a profile keyed by `(server, account,
   * network)` — the same three values `e2e_engine` opens — so the page that reads them
   * needs the nick, and it is not derivable from the slug.
   */
  account?: string | null;
  /**
   * A network was attached: the app re-reads `/boot`, because the server's
   * answer carries no network at all.
   */
  onAttached?: () => void;
  /**
   * A `keep_nick_changed` from another device: the pane draws it instead of
   * waiting for its next read.
   */
  keepNick?: { slug: string; keepNick: boolean };
  /** Bumped by `e2e_request`/`e2e_request_gone`: the consent pane re-reads. */
  consentPing?: number;
  /** A setting another device changed (§4d): the pane draws the value it pushed. */
  settingsPush?: SettingsPush | null;
  /** `presence_error` per network id: the server's tracking list is full. */
  watchErrors?: Record<string, string>;
  /** The operator's block, as `server_settings_changed` pushed it. */
  serverFacts?: ServerFacts | null;
  /** `bundle_hash`: the front-end bundle the server serves. */
  bundle?: Bundle | null;
  /** Move the local half of `strip_formatting` with the server's. */
  onStrip?: (strip: boolean) => void;
  /**
   * `recover` (#581) for one network: the ask travels on the socket, so the app
   * sends it and the settings pane only offers the button.
   */
  onRecover?: (slug: string) => void;
  /** `oper`: the pair goes upstream once and is never stored. */
  onOper?: (slug: string, name: string, password: string) => void;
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
  watch,
  watchNetworks,
  onWatchSet,
  highlights,
  highlightsError,
  onHighlightSet,
  aliases,
  onAliasesSet,
  session,
  account = null,
  onAttached,
  keepNick,
  consentPing,
  settingsPush,
  watchErrors = {},
  serverFacts = null,
  bundle = null,
  onStrip,
  onRecover,
  onOper,
}: Props) {
  return (
    <SettingsDialog
      values={{ theme, locale, ...displayValues(display) }}
      onChange={(id, value) => {
        // The theme and the language live in their own hooks; every choice of
        // the list half is a field of `display`, and the pair of functions below
        // is what makes that list single: a row added to `PREFERENCES` without a
        // line in `withDisplayField` answers `null` here instead of doing
        // nothing in silence.
        if (id === 'theme' && typeof value === 'string') {
          onTheme(value as Theme);
          return;
        }
        if (id === 'locale' && typeof value === 'string') {
          onLocale(value as Locale);
          return;
        }
        const next = withDisplayField(display, id, value);
        if (next !== null) onDisplay(next);
      }}
      onClose={onClose}
      watch={watch}
      watchNetworks={watchNetworks}
      onWatchSet={onWatchSet}
      highlights={highlights}
      highlightsError={highlightsError}
      onHighlightSet={onHighlightSet}
      aliases={aliases}
      onAliasesSet={onAliasesSet}
      session={session}
      account={account}
      onAttached={onAttached}
      keepNick={keepNick}
      consentPing={consentPing}
      settingsPush={settingsPush}
      watchErrors={watchErrors}
      serverFacts={serverFacts}
      bundle={bundle}
      onStrip={onStrip}
      onRecover={onRecover}
      onOper={onOper}
    />
  );
}
