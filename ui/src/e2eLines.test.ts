import { describe, expect, it } from 'vitest';
import type { E2eEffect } from './api';
import { linesOf, notesOf, profileOf, windowIdOf } from './e2eLines';

const line = (over: Partial<Extract<E2eEffect, { effect: 'line' }>> = {}): E2eEffect => ({
  effect: 'line',
  network: 'azzurra',
  peer: 'vjt-claude',
  channel: null,
  body: 'ciao',
  own: false,
  msgid: 'm1',
  ...over,
});

describe('what the engine produced, as a screen reads it', () => {
  it('turns a line effect into the row to draw, with the frame it came in as it was', () => {
    expect(linesOf([line()])).toEqual([
      {
        network: 'azzurra',
        peer: 'vjt-claude',
        channel: null,
        body: 'ciao',
        own: false,
        msgid: 'm1',
      },
    ]);
  });

  it('drops an empty body, because a message a person did not write is not a row', () => {
    // `t: text` with nothing in it renders as a blank line, which reads as a bug in
    // the client rather than as a message.
    expect(linesOf([line({ body: '' })])).toEqual([]);
  });

  it('keeps a copy as sent — `own` is not a hint, it decides the author', () => {
    const [drawn] = linesOf([line({ own: true, peer: 'carol', body: 'l ho detto io' })]);
    expect(drawn.own).toBe(true);
    expect(drawn.peer).toBe('carol');
  });

  it('places a channel message in the channel, not in the sender', () => {
    const [drawn] = linesOf([line({ channel: '#tazzina' })]);
    // A line sent to a channel belongs to the channel: the peer is who wrote it, and
    // a thread at `azzurra/vjt-claude` would be a conversation that never happened.
    expect(windowIdOf(drawn)).toBe('azzurra/#tazzina');
    expect(windowIdOf(linesOf([line()])[0])).toBe('azzurra/vjt-claude');
  });

  it('says the four things that are not lines, and stays quiet about the rest', () => {
    const notes = notesOf([
      { effect: 'ack', id: 7 },
      { effect: 'alarm', peer: 'vjt', pinned: 'aa', seen: 'bb' },
      { effect: 'refused', peer: 'vjt', msgid: 'm2' },
      { effect: 'unreadable', peer: 'vjt', msgid: 'm3', why: 'no session' },
      { effect: 'unsupported', peer: 'vjt', kind: 'file' },
    ]);
    expect(notes.map((note) => note.key)).toEqual([
      'live.e2eAlarm',
      'live.e2eRefused',
      'live.e2eUnreadable',
      'live.e2eUnsupported',
    ]);
    expect(notes[2].params).toEqual({ peer: 'vjt', why: 'no session' });
  });

  it('names a profile by server, account and network, and survives an account not yet known', () => {
    expect(profileOf('https://grappa.example', 'vjt', 'azzurra')).toBe(
      'https://grappa.example|vjt|azzurra',
    );
    // Before `/me` answers the name is unknown, and that is still one profile: a
    // suffix that changed when the name landed would be a second device.
    expect(profileOf('https://grappa.example', null, 'azzurra')).toBe(
      'https://grappa.example||azzurra',
    );
  });
});
