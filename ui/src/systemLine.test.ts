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

  it('never leaves a count untranslated when the locale changes', () => {
    // `tc` is what the rest of the chrome uses; this pins the same expectation
    // for the sentence a system line prints.
    expect(tc('door.noteWindows', 2)).toBe('2 conversazioni');
    setLocale('en');
    expect(tc('door.noteWindows', 2)).toBe('2 conversations');
    expect(t('rows.quit', { sender: 'vjt' })).toBe('vjt disconnected');
  });
});
