import { afterEach, describe, expect, it } from 'vitest';
import { setLocale, t, tc } from './i18n';
import { systemLine } from './systemLine';

afterEach(() => setLocale('it'));

describe('systemLine', () => {
  it('says what happened, in the language of the moment', () => {
    expect(systemLine('join', 'Sonic')).toBe('Sonic è entrato');
    setLocale('en');
    expect(systemLine('join', 'Sonic')).toBe('Sonic joined');
  });

  it('keeps the mode letters, which are the only content a mode row has', () => {
    const meta = { modes: '+v', args: ['tazzina'] };
    expect(systemLine('mode', 'tazzina', meta)).toBe('tazzina ha impostato +v tazzina');
    setLocale('en');
    expect(systemLine('mode', 'tazzina', meta)).toBe('tazzina set +v tazzina');
  });

  it('has a line for a mode change with no letters', () => {
    expect(systemLine('mode', 'x', {})).toBe('x ha cambiato i mode');
  });

  it('answers null for a kind it does not know, rather than inventing a sentence', () => {
    expect(systemLine('bounce', 'x')).toBe(null);
  });

  it('reads out a whowas answer, and says so when there is nothing to read', () => {
    // Every field the bundle may carry, in the order a reader wants them.
    const meta = {
      user: 'pippo',
      host: 'host.example',
      realname: 'Pippo',
      logoff_time: 'Thu Nov 27 21:14:02 2026',
    };
    expect(systemLine('whowas', 'pippo', meta)).toBe(
      'pippo era pippo!pippo@host.example · (Pippo) · uscito Thu Nov 27 21:14:02 2026',
    );
    // A server that remembers the nick but not the host still gets a sentence,
    // and it names the nick rather than inventing a mask.
    expect(systemLine('whowas', 'pippo', { not_found: false })).toBe('pippo era pippo');
    expect(systemLine('whowas', 'pippo', { not_found: true })).toBe(
      'pippo: nessun ricordo su questo server',
    );
    setLocale('en');
    expect(systemLine('whowas', 'pippo', { not_found: true })).toBe(
      'pippo: this server remembers nobody by that name',
    );
  });

  it('prints one ban per row, and names the one who set it', () => {
    expect(systemLine('banlist', '#prova', { entry: { mask: '*!*@evil.example', setter: 'tazzina' } })).toBe(
      '#prova · *!*@evil.example (da tazzina)',
    );
    // A mask with no setter is the common case on networks that drop it.
    expect(systemLine('banlist', '#prova', { entry: { mask: '*!*@evil.example' } })).toBe(
      '#prova · *!*@evil.example',
    );
    expect(systemLine('banlist', '#prova', { empty: true })).toBe('#prova: elenco vuoto');
    // A row without a mask names nothing: no sentence beats a wrong one.
    expect(systemLine('banlist', '#prova', { entry: {} })).toBe(null);
  });

  it('never leaves a count untranslated when the locale changes', () => {
    // `tc` is what the rest of the chrome uses; this pins the same expectation
    // for the sentence a system line prints.
    expect(tc('door.noteWindows', 2)).toBe('2 conversazioni');
    setLocale('en');
    expect(tc('door.noteWindows', 2)).toBe('2 conversations');
    expect(t('rows.quit', { sender: 'vjt' })).toBe('vjt disconnected');
  });
});
