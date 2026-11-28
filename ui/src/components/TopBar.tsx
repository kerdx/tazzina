import type { Theme } from '../theme';
import type { Identity } from '../types';
import { LogoutIcon, SlidersIcon } from './Icons';
import { ThemePicker } from './ThemePicker';

interface Props {
  identity: Identity;
  live: boolean;
  theme: Theme;
  onTheme: (theme: Theme) => void;
  onDisconnect: () => void;
}

export function TopBar({ identity, live, theme, onTheme, onDisconnect }: Props) {
  return (
    <header className="top-bar" data-tauri-drag-region>
      <span className="wordmark">
        tazzina<span className="dot">.</span>
      </span>

      <span className={`status-chip ${live ? 'is-live' : 'is-demo'}`}>
        <span className="status-dot" aria-hidden="true" />
        {live ? `${identity.nick} @ ${identity.server.replace(/^https?:\/\//, '')}` : 'demo'}
      </span>

      <span className="protocol">protocollo {identity.protocol}</span>

      <span className="top-spacer" />

      <ThemePicker theme={theme} onTheme={onTheme} />
      <button className="icon-button" aria-label="Impostazioni" title="Impostazioni">
        <SlidersIcon size={18} />
      </button>
      <button className="icon-button" onClick={onDisconnect} aria-label="Disconnetti" title="Esci">
        <LogoutIcon size={18} />
      </button>
    </header>
  );
}
