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

  it('names the victim of a kick, who is the argument and not the sender', () => {
    // The sender is who kicked; the member list removes `args[0]`. Before
    // this, the thread said the kicker had been kicked while the rail removed
    // the victim — two contradictory facts about one row.
    expect(systemLine('kick', 'eve', { args: ['dave'] })).toBe('eve ha espulso dave');
    setLocale('en');
    expect(systemLine('kick', 'eve', { args: ['dave'] })).toBe('eve has kicked dave');
    // A kick row with no argument says nothing rather than naming the kicker
    // as the victim.
    expect(systemLine('kick', 'eve', {})).toBe(null);
  });

  it('answers null for a kind it does not know, rather than inventing a sentence', () => {
    expect(systemLine('bounce', 'x')).toBe(null);
  });

  it('says the reason a part or a quit carried, and the nick a rename became', () => {
    // The fold ships the reason in `meta.body` (see `row_to_message`): a sentence that
    // dropped it said less than the wire did.
    expect(systemLine('part', 'anna', { body: 'vado a mangiare' })).toBe(
      'anna è uscito (vado a mangiare)',
    );
    expect(systemLine('quit', 'anna', { body: 'Ping timeout' })).toBe(
      'anna si è disconnesso (Ping timeout)',
    );
    expect(systemLine('part', 'anna', {})).toBe('anna è uscito');
    // Who they became is `args[0]`, the same field the member list renamed them from.
    expect(systemLine('nick_change', 'anna', { args: ['anna_'] })).toBe('anna ora è anna_');
    expect(systemLine('nick_change', 'anna', {})).toBe('anna ha cambiato nick');
    setLocale('en');
    expect(systemLine('quit', 'anna', { body: 'Ping timeout' })).toBe(
      'anna disconnected (Ping timeout)',
    );
    expect(systemLine('nick_change', 'anna', { args: ['anna_'] })).toBe('anna is now anna_');
  });

  it('spells out the new topic rather than only saying that it moved', () => {
    expect(systemLine('topic', 'vjt', { body: 'benvenuti' })).toBe(
      'vjt ha impostato il topic: benvenuti',
    );
    expect(systemLine('topic', 'vjt', {})).toBe('vjt ha cambiato il topic');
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

  it('prints one row per member of a who roster, and says when nobody matches', () => {
    const user = {
      nick: 'pippo',
      user: 'pippo',
      host: 'host.example',
      server: 'azzurra',
      modes: 'H@',
      hops: 0,
      realname: 'Pippo',
      channel: '#prova',
    };
    // The order is the one a reader scans: who, mode, who they are, where.
    expect(systemLine('who', 'pippo', { user })).toBe(
      'pippo (H@) · pippo@host.example · azzurra · (Pippo) · #prova',
    );
    // A sparse row still reads: no server and no realname means two fields.
    expect(systemLine('who', 'pippo', { user: { nick: 'pippo', user: 'p', host: 'h' } })).toBe(
      'pippo · p@h',
    );
    expect(systemLine('who', '*!*@host.example', { empty: true })).toBe(
      '*!*@host.example: nessuno corrisponde',
    );
  });

  it('reads a lusers snapshot as three rows, with an em dash for a field the ircd skipped', () => {
    const counts = {
      total_users: 12,
      invisible: 3,
      channels_formed: 4,
      servers: 2,
      operators: 1,
      local_clients: 9,
      local_servers: 1,
      current_local: 10,
      max_local: 42,
      current_global: 11,
      max_global: 99,
      // `unknown_connections` is optional (RPL_LUSERUNKNOWN is 253): absent
      // here, and the row says so rather than printing nothing.
    };
    expect(systemLine('lusers', 'azzurra', { section: 'users', counts })).toBe(
      'utenti 12 · invisibili 3 · canali 4',
    );
    expect(systemLine('lusers', 'azzurra', { section: 'servers', counts })).toBe(
      'server 2 · operatori 1',
    );
    expect(systemLine('lusers', 'azzurra', { section: 'connections', counts })).toBe(
      'locali 10/42 · globali 11/99 · client locali 9 · server locali 1 · connessioni sconosciute —',
    );
    setLocale('en');
    expect(systemLine('lusers', 'azzurra', { section: 'users', counts })).toBe(
      'users 12 · invisible 3 · channels 4',
    );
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
