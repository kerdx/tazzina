import { describe, expect, it } from 'vitest';
import { applyLive, membersFrom } from './live';
import type { LiveLine } from './live';

function frame(payload: Record<string, unknown>): LiveLine {
  return { type: 'frame', payload };
}

describe('names_reply', () => {
  it('carries the roster the server holds, not the one the client remembers', () => {
    // `SessionWire.names_reply/3`: one ephemeral answer for the whole 353/366
    // burst, on the user topic, naming its channel.
    const applied = applyLive(
      frame({
        kind: 'names_reply',
        network: 'azzurra',
        channel: '#tazzina',
        members: [
          { nick: 'kerd', modes: ['@'] },
          { nick: 'anna' },
        ],
      }),
      [],
      'kerd',
    );
    expect(applied.names?.channel).toBe('#tazzina');
    expect(applied.names?.network).toBe('azzurra');
    expect(applied.names?.members).toHaveLength(2);
    // A roster is not window state and never a row: the caller replaces a member
    // list, it does not append a line of chat.
    expect(applied.changed).toBe(false);
    expect(applied.row).toBeNull();
  });

  it('drops a reply that names no channel rather than filling the wrong window', () => {
    expect(
      applyLive(frame({ kind: 'names_reply', network: 'azzurra', members: [] }), [], 'k').names,
    ).toBeUndefined();
  });

  it('reads the reply through the same member projection every other path uses', () => {
    // `membersFrom` is the one place that turns `{nick, modes}` into a `Member`,
    // and `modes` are the **sigils** the wire spells (`@`, `+`, `%`), not the
    // letters a MODE carries: the REST read, `members_seeded` and this answer all
    // go through it, and the most senior sigil wins.
    const roster = membersFrom([
      { nick: 'kerd', modes: ['+', '@'] },
      { nick: 'anna', modes: [] },
    ]);
    expect(roster).toEqual([
      { nick: 'kerd', mode: '@' },
      { nick: 'anna', mode: '' },
    ]);
  });
});
