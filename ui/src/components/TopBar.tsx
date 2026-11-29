import type { Theme } from '../theme';
import type { Identity } from '../types';
import { LogoutIcon, SlidersIcon } from './Icons';
import { useT } from '../i18n';
import { modLabel } from '../keys';
import { ThemePicker } from './ThemePicker';

interface Props {
  identity: Identity;
  /** `/me`'s badge_count: zero hides the chip entirely. */
  badge?: number;
  theme: Theme;
  onTheme: (theme: Theme) => void;
  onSettings: () => void;
  onDisconnect: () => void;
}

export function TopBar({
  identity,
  badge = 0,
  theme,
  onTheme,
  onSettings,
  onDisconnect,
}: Props) {
  const tr = useT();
  return (
    <header className="top-bar" data-tauri-drag-region>
      <span className="wordmark">
        tazzina<span className="dot">.</span>
      </span>

      <span className="status-chip is-live">
        <span className="status-dot" aria-hidden="true" />
        {`${identity.nick} @ ${identity.server.replace(/^https?:\/\//, '')}`}
      </span>

      <span className="protocol">{tr('shell.protocol', { n: identity.protocol })}</span>
      {badge > 0 && (
        <span className="badge-chip" title={tr('shell.unreadChip', { n: badge })}>
          {badge}
        </span>
      )}

      <span className="top-spacer" />

      <ThemePicker theme={theme} onTheme={onTheme} />
      <button
        className="icon-button"
        onClick={onSettings}
        aria-label={tr('common.settings')}
        title={tr('shell.settingsHint', { mod: modLabel() })}
      >
        <SlidersIcon size={18} />
      </button>
      <button
        className="icon-button"
        onClick={onDisconnect}
        aria-label={tr('shell.disconnect')}
        title={tr('shell.signOut')}
      >
        <LogoutIcon size={18} />
      </button>
    </header>
  );
}
