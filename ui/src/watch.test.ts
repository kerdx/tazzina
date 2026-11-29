import { describe, expect, it } from 'vitest';
import { emptyWatch, foldWatch, isWatched, presenceOf } from './watch';

describe('foldWatch', () => {
  it('reads notify_list keyed by numeric network id as a string', () => {
    const next = foldWatch(emptyWatch, {
      kind: 'notify_list',
      networks: { '1': [{ network_id: 1, nick: 'ax', added_at: '…' }, { network_id: 1, nick: 'n' }] },
    });
    expect(next.lists['1'].sort()).toEqual(['ax', 'n']);
    expect(isWatched(next, 1, 'AX')).toBe(true);
    expect(isWatched(next, 2, 'ax')).toBe(false);
  });

  it('replaces the whole list on every notify_list, so removals land', () => {
    const withTwo = foldWatch(emptyWatch, {
      kind: 'notify_list',
      networks: { '1': [{ network_id: 1, nick: 'ax' }, { network_id: 1, nick: 'n' }] },
    });
    const after = foldWatch(withTwo, {
      kind: 'notify_list',
      networks: { '1': [{ network_id: 1, nick: 'n' }] },
    });
    expect(after.lists['1']).toEqual(['n']);
  });

  it('folds presence_snapshot as the full map for one network', () => {
    const next = foldWatch(emptyWatch, {
      kind: 'presence_snapshot',
      network_id: 1,
      nicks: { ax: 'online', n: 'offline' },
    });
    expect(presenceOf(next, '1', 'ax')).toBe('online');
    expect(presenceOf(next, 1, 'n')).toBe('offline');
    expect(presenceOf(next, 1, 'ghost')).toBeNull();
  });

  it('merges one presence_changed into the network map', () => {
    const snap = foldWatch(emptyWatch, {
      kind: 'presence_snapshot',
      network_id: 1,
      nicks: { ax: 'offline' },
    });
    const next = foldWatch(snap, {
      kind: 'presence_changed',
      network_id: 1,
      nick: 'ax',
      presence: 'online',
      initial: false,
      source: 'watch',
    });
    expect(presenceOf(next, 1, 'AX')).toBe('online');
  });

  it('ignores frames that are not watch events', () => {
    expect(foldWatch(emptyWatch, { kind: 'message' })).toBe(emptyWatch);
    expect(foldWatch(emptyWatch, { kind: 'presence_changed', network_id: 1 })).toBe(emptyWatch);
  });
});
