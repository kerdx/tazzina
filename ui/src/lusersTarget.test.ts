import { describe, expect, it } from 'vitest';
import { lusersTarget } from './lusersTarget';
import type { GrappaWindow } from './types';

/**
 * `lusers_bundle` has two arrivals: asked for (`/lusers`) and pushed at connect.
 * The second used to be dropped for want of a `lastVerb` — PARITY §5's «a snapshot
 * that arrives at connect has nowhere to land».
 */
const window_ = (over: Partial<GrappaWindow>): GrappaWindow =>
  ({
    id: 'azzurra/$server',
    name: '$server',
    network: 'azzurra',
    networkId: 1,
    kind: 'server',
    topic: '',
    members: [],
    unread: 0,
    mention: false,
    muted: false,
    e2e: false,
    presence: null,
    lastActivity: '12:00',
    ...over,
  }) as GrappaWindow;

describe('lusersTarget', () => {
  it('answers the window the reader asked from, when there was one', () => {
    expect(
      lusersTarget({ id: 'azzurra/#prova' }, [window_({})], 'azzurra'),
    ).toBe('azzurra/#prova');
  });

  it('puts an unasked snapshot in the network’s own window', () => {
    // The push at connect: no verb, and the snapshot names its network.
    expect(lusersTarget(null, [window_({})], 'azzurra')).toBe('azzurra/$server');
  });

  it('does not borrow another network’s server window', () => {
    expect(
      lusersTarget(null, [window_({ id: 'libera/$server', network: 'libera' })], 'azzurra'),
    ).toBeNull();
  });

  it('drops a snapshot that names no network, rather than guessing', () => {
    expect(lusersTarget(null, [window_({})], undefined)).toBeNull();
    expect(lusersTarget(null, [window_({})], '')).toBeNull();
  });

  it('answers null when there is no server window at all', () => {
    expect(
      lusersTarget(null, [window_({ id: 'azzurra/#prova', name: '#prova', kind: 'channel' })], 'azzurra'),
    ).toBeNull();
  });
});
