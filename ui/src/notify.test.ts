import { describe, expect, it } from 'vitest';
import { mentions, notificationOf, shouldNotify } from './notify';
import type { GrappaWindow, Message } from './types';

const window_ = (over: Partial<GrappaWindow> = {}): GrappaWindow => ({
  id: 'azzurra/#tazzina',
  name: '#tazzina',
  network: 'azzurra',
  kind: 'channel',
  unread: 0,
  mention: false,
  muted: false,
  e2e: false,
  presence: null,
  lastActivity: '12:00',
  members: [],
  ...over,
});

const said = (over: Partial<Message> = {}): Message => ({
  id: '1',
  windowId: 'azzurra/#tazzina',
  author: 'alice',
  time: '12:00',
  body: 'ehi tazzina, ci sei?',
  kind: 'message',
  ...over,
});

describe('mentions', () => {
  it('finds a nick as a word, not as a prefix of a longer one', () => {
    expect(mentions('tazzina: ci sei?', 'tazzina')).toBe(true);
    expect(mentions('ehi TAZZINA', 'tazzina')).toBe(true);
    expect(mentions('(tazzina)', 'tazzina')).toBe(true);
    expect(mentions('tazzinaro ha detto', 'tazzina')).toBe(false);
    expect(mentions('tazzina_2 ha detto', 'tazzina')).toBe(false);
  });

  it('says no for an empty nick and for a body that does not name it', () => {
    expect(mentions('ciao', '')).toBe(false);
    expect(mentions('ciao a tutti', 'tazzina')).toBe(false);
  });
});

describe('shouldNotify', () => {
  it('stays quiet while the app is on screen', () => {
    expect(shouldNotify({ row: said(), window: window_(), me: 'tazzina', hidden: false, alerts: true })).toBe(false);
  });

  it('notifies a mention that arrived while hidden', () => {
    expect(shouldNotify({ row: said(), window: window_(), me: 'tazzina', hidden: true, alerts: true })).toBe(true);
  });

  it('says nothing at all when the reader turned the switch off', () => {
    expect(
      shouldNotify({ row: said(), window: window_(), me: 'tazzina', hidden: true, alerts: false }),
    ).toBe(false);
  });

  it('ignores your own line, a muted window and a line that is not traffic', () => {
    expect(shouldNotify({ row: said({ own: true }), window: window_(), me: 'tazzina', hidden: true, alerts: true })).toBe(false);
    expect(shouldNotify({ row: said(), window: window_({ muted: true }), me: 'tazzina', hidden: true, alerts: true })).toBe(false);
    expect(shouldNotify({ row: said({ kind: 'system' }), window: window_(), me: 'tazzina', hidden: true, alerts: true })).toBe(false);
    expect(shouldNotify({ row: null, window: window_(), me: 'tazzina', hidden: true, alerts: true })).toBe(false);
  });
});

describe('notificationOf', () => {
  it('names the channel and the person in a channel, and the person alone in a DM', () => {
    expect(notificationOf(said(), window_())).toEqual({
      title: '#tazzina',
      body: 'alice: ehi tazzina, ci sei?',
    });
    expect(notificationOf(said(), window_({ name: 'alice', kind: 'dm' }))).toEqual({
      title: 'alice',
      body: 'ehi tazzina, ci sei?',
    });
  });
});
