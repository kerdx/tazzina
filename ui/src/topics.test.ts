import { describe, expect, it } from 'vitest';
import {
  knownTopic,
  nickOf,
  parseBook,
  topicKey,
  needsTopicAsk,
  topicsToRemember,
  withKnownTopics,
  withTopic,
} from './topics';
import type { GrappaWindow } from './types';

const channel = (over: Partial<GrappaWindow> = {}): GrappaWindow => ({
  id: 'azzurra/#tazzina',
  name: '#tazzina',
  network: 'azzurra',
  kind: 'channel',
  unread: 0,
  mention: false,
  muted: false,
  e2e: false,
  lastActivity: '12:00',
  members: [],
  ...over,
});

describe('topicKey', () => {
  it('folds the channel name the way IRC does', () => {
    expect(topicKey('azzurra', '#Tazzina')).toBe(topicKey('azzurra', '#tazzina'));
    expect(topicKey('azzurra', '#tazzina')).not.toBe(topicKey('libera', '#tazzina'));
  });
});

describe('nickOf', () => {
  it('keeps the nick and drops the mask behind it', () => {
    expect(nickOf('tazzina')).toBe('tazzina');
    expect(nickOf('tazzina!~u@host.irc')).toBe('tazzina');
    expect(nickOf(null)).toBeUndefined();
    expect(nickOf('')).toBeUndefined();
  });
});

describe('parseBook', () => {
  it('reads a book and ignores everything that is not one', () => {
    expect(parseBook(null)).toEqual({});
    expect(parseBook('not json')).toEqual({});
    expect(parseBook('[1,2]')).toEqual({});
    const raw = JSON.stringify({
      'http://box:4000': { 'azzurra/#prova': { text: 'ciao', by: 'kerd', at: '2026-11-29' } },
      broken: 'nope',
    });
    expect(parseBook(raw)).toEqual({
      'http://box:4000': { 'azzurra/#prova': { text: 'ciao', by: 'kerd', at: '2026-11-29' } },
    });
  });

  it('drops an entry with no text, because a topic is its text', () => {
    expect(parseBook(JSON.stringify({ s: { k: { by: 'kerd' } } }))).toEqual({ s: {} });
  });
});

describe('withTopic', () => {
  it('returns the same book when nothing changed, so nothing is written', () => {
    const book = withTopic({}, 'srv', 'azzurra', '#prova', { text: 'ciao' });
    expect(withTopic(book, 'srv', 'azzurra', '#prova', { text: 'ciao' })).toBe(book);
    expect(withTopic(book, 'srv', 'azzurra', '#PROVA', { text: 'ciao' })).toBe(book);
  });

  it('replaces the topic of one channel and leaves the others alone', () => {
    const first = withTopic({}, 'srv', 'azzurra', '#a', { text: 'uno' });
    const second = withTopic(first, 'srv', 'azzurra', '#b', { text: 'due' });
    const third = withTopic(second, 'srv', 'azzurra', '#a', { text: 'tre' });
    expect(knownTopic(third, 'srv', 'azzurra', '#a')?.text).toBe('tre');
    expect(knownTopic(third, 'srv', 'azzurra', '#b')?.text).toBe('due');
    // Another server is another world, even with the same channel names.
    expect(knownTopic(third, 'other', 'azzurra', '#a')).toBeUndefined();
  });
});

describe('withKnownTopics', () => {
  const book = withTopic({}, 'srv', 'azzurra', '#prova', { text: 'dal libro', by: 'kerd' });

  it('fills a window the wire said nothing about', () => {
    const [window] = withKnownTopics([channel({ name: '#prova' })], 'srv', book);
    expect(window.topic).toBe('dal libro');
    expect(window.topicBy).toBe('kerd');
  });

  it('never overwrites what the wire said, empty answer included', () => {
    const said = channel({ name: '#prova', topic: '' });
    const [window] = withKnownTopics([said], 'srv', book);
    expect(window).toBe(said);
    expect(window.topic).toBe('');
  });

  it('leaves a DM alone, and returns the same array when nothing is filled', () => {
    const windows = [channel({ name: '#altro' }), channel({ kind: 'dm', name: 'pippo' })];
    expect(withKnownTopics(windows, 'srv', book)).toBe(windows);
  });
});

describe('topicsToRemember', () => {
  it('names only the windows whose topic the book does not have yet', () => {
    const book = withTopic({}, 'srv', 'azzurra', '#prova', { text: 'uguale' });
    const windows = [
      channel({ name: '#prova', topic: 'uguale' }),
      channel({ id: 'b', name: '#nuovo', topic: 'fresco', topicBy: 'kerd' }),
      // Unknown is not a topic: nothing to remember.
      channel({ id: 'c', name: '#muto' }),
      channel({ id: 'd', kind: 'dm', name: 'pippo', topic: 'ignorato' }),
    ];
    expect(topicsToRemember(windows, 'srv', book)).toEqual([
      { network: 'azzurra', channel: '#nuovo', topic: { text: 'fresco', by: 'kerd' } },
    ]);
  });
});

describe('needsTopicAsk', () => {
  it('asks only for a channel nobody has answered for', () => {
    // `undefined` is «nobody said»; `''` is the server saying «no topic».
    expect(needsTopicAsk(channel())).toBe(true);
    expect(needsTopicAsk(channel({ topic: '' }))).toBe(false);
    expect(needsTopicAsk(channel({ topic: 'ciao' }))).toBe(false);
    // A DM's join reply never carries a topic, so asking would be noise.
    expect(needsTopicAsk(channel({ kind: 'dm', name: 'pippo' }))).toBe(false);
    expect(needsTopicAsk(undefined)).toBe(false);
  });
});
