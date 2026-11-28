import type { Identity } from '../types';
import { LogoutIcon, MoonIcon, SlidersIcon, SunIcon } from './Icons';

interface Props {
  identity: Identity;
  live: boolean;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onDisconnect: () => void;
}

export function TopBar({ identity, live, theme, onToggleTheme, onDisconnect }: Props) {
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

      <button
        className="icon-button"
        onClick={onToggleTheme}
        aria-label={theme === 'dark' ? 'Tema chiaro' : 'Tema scuro'}
        title="Tema"
      >
        {theme === 'dark' ? <SunIcon size={18} /> : <MoonIcon size={18} />}
      </button>
      <button className="icon-button" aria-label="Impostazioni" title="Impostazioni">
        <SlidersIcon size={18} />
      </button>
      <button className="icon-button" onClick={onDisconnect} aria-label="Disconnetti" title="Esci">
        <LogoutIcon size={18} />
      </button>
    </header>
  );
}
