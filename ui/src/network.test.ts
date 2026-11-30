import { describe, expect, it } from 'vitest';
import {
  applyKeepNick,
  BLANK_DRAFT,
  draftOf,
  identityChange,
  knownState,
  mergeCredential,
  profileChange,
} from './network';
import type { Credential, NetworkRow } from './api';

const row = (over: Partial<NetworkRow> = {}): NetworkRow => ({
  slug: 'azzurra',
  nick: 'kerd',
  ident: 'kerd',
  realname: 'Kerd',
  connection_state: 'connected',
  keep_nick: true,
  age: null,
  gender: null,
  location: null,
  languages: null,
  custom: null,
  ...over,
});

const credential = (over: Partial<Credential> = {}): Credential => ({
  network: 'azzurra',
  nick: 'kerd2',
  ident: 'kerd',
  realname: 'Kerd',
  sasl_user: null,
  auth_method: null,
  auth_command_template: null,
  autojoin_channels: [],
  connection_state: 'connected',
  connection_state_reason: null,
  connection_state_changed_at: null,
  age: null,
  gender: null,
  location: null,
  languages: null,
  custom: null,
  keep_nick: true,
  avatar_url: null,
  inserted_at: null,
  updated_at: null,
  ...over,
});

describe('draftOf', () => {
  it('shows null columns as empty boxes, not as the word null', () => {
    const draft = draftOf(row({ realname: null }));
    expect(draft.realname).toBe('');
    expect(draft.nick).toBe('kerd');
  });

  it('is blank without a row', () => {
    expect(draftOf(null)).toEqual(BLANK_DRAFT);
  });
});

describe('identityChange', () => {
  it('sends nothing when nothing was typed: an untouched save is not a request', () => {
    expect(identityChange(row(), draftOf(row()))).toEqual({});
  });

  it('sends only the box that changed, so the untouched ones survive', () => {
    const draft = { ...draftOf(row()), nick: 'kerd2' };
    expect(identityChange(row(), draft)).toEqual({ nick: 'kerd2' });
  });

  it('sends the empty string when a box was cleared: the wire reads it as «erase»', () => {
    const draft = { ...draftOf(row()), realname: '' };
    expect(identityChange(row(), draft)).toEqual({ realname: '' });
  });

  it('never touches the profile fields', () => {
    const draft = { ...draftOf(row()), age: '40', nick: 'kerd2' };
    expect(identityChange(row(), draft)).toEqual({ nick: 'kerd2' });
  });

  it('sends nothing at all with no row to compare against', () => {
    expect(identityChange(null, { ...BLANK_DRAFT, nick: 'kerd2' })).toEqual({});
  });
});

describe('profileChange', () => {
  it('carries the five CTCP USERINFO fields and not the ident', () => {
    const draft = { ...draftOf(row()), location: 'Roma', nick: 'kerd2' };
    expect(profileChange(row(), draft)).toEqual({ location: 'Roma' });
  });

  it('sends every field that changed in one request', () => {
    const draft = { ...draftOf(row()), age: '40', languages: 'it, en' };
    expect(profileChange(row(), draft)).toEqual({ age: '40', languages: 'it, en' });
  });
});

describe('mergeCredential', () => {
  it('takes the saved values from the answer', () => {
    const merged = mergeCredential(
      row(),
      credential({ realname: 'Kerd B.', custom: 'tè freddo', keep_nick: false }),
    );
    expect(merged.realname).toBe('Kerd B.');
    expect(merged.custom).toBe('tè freddo');
    expect(merged.keep_nick).toBe(false);
  });

  it('keeps the live nick: the credential carries the stored one', () => {
    // The two diverge after a NickServ ghost recovery; copying the stored nick
    // over would make the pane name a nick the session is not using.
    const merged = mergeCredential(row({ nick: 'kerd_' }), credential({ nick: 'kerd' }));
    expect(merged.nick).toBe('kerd_');
  });

  it('keeps the network names the credential does not carry', () => {
    const merged = mergeCredential(
      row({ id: 7, slug: 'azzurra', services_flavor: 'atheme' }),
      credential(),
    );
    expect(merged.id).toBe(7);
    expect(merged.slug).toBe('azzurra');
    expect(merged.services_flavor).toBe('atheme');
  });
});

describe('knownState', () => {
  it('knows the two states a client may set', () => {
    expect(knownState(row({ connection_state: 'connected' }))).toBe('connected');
    expect(knownState(row({ connection_state: 'parked' }))).toBe('parked');
  });

  it('does not claim `failed` or a blank: those are not ours to offer', () => {
    expect(knownState(row({ connection_state: 'failed' }))).toBeNull();
    expect(knownState(row({ connection_state: null }))).toBeNull();
    expect(knownState(null)).toBeNull();
  });
});

describe('applyKeepNick', () => {
  it('turns the switch the socket reported, and only that network', () => {
    const rows = [row(), row({ slug: 'libera', keep_nick: true })];
    const after = applyKeepNick(rows, { slug: 'libera', keepNick: false });
    expect(after.map((entry) => entry.keep_nick)).toEqual([true, false]);
    // The other row is the same object: a frame about one network is not a
    // rewrite of the rest.
    expect(after[0]).toBe(rows[0]);
  });

  it('matches the slug, not the id the payload also carries', () => {
    // `keep_nick_changed` names the network on both fields; the rows are keyed by
    // the slug, and an id here would match no row at all.
    const rows = [row({ id: 1, slug: 'azzurra', keep_nick: true })];
    const after = applyKeepNick(rows, { slug: '1', keepNick: false });
    expect(after[0].keep_nick).toBe(true);
    expect(after[0]).toBe(rows[0]);
  });
});
